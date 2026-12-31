"""Looks: refresh from the button, keep them valid as pieces change.

- Refresh (job "looks"): re-check every look against the current pieces, ask the looks model
  for new looks anchored on pieces that are new or changed since the last refresh, then redo
  the wardrobe analysis. `full` anchors every piece instead (existing looks are kept).
- Start over (`replace`): new looks from every piece take the place of the old ones, except
  favourites and looks locked or picked from today on. If any request fails, nothing changes.
- Analysis only (job "analysis"): statistics and notes for the current looks.
- Corrections re-check the piece's looks at once (deterministic, no AI); invalid ones drop.
- Deleting a piece swaps in a substitute the look recorded if the look still holds,
  otherwise the look goes.

What counts as "changed" is the piece's summary the looks model sees; signatures from the last
refresh are kept in the settings table under "looks".
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any
from uuid import uuid4

from sqlalchemy import func, update
from sqlmodel import Session, delete, select

from pipeline.common import garment_summary, hash_inputs, temperature_bands, vocabulary

from . import ai_settings
from .models import Analysis, AppSetting, Garment, Job, Outfit, OutfitGarment, PlannerState, utcnow
from .wardrobe import garment_json, list_outfits

MAX_PER_BATCH = 8
MIN_PER_BATCH = 4


# --------------------------------------------------------------------------- reading


def looks_state(session: Session) -> dict[str, Any]:
    row = session.get(AppSetting, "looks")
    return dict(row.value) if row else {"seen": {}, "refreshed_at": None}


def save_looks_state(session: Session, value: dict[str, Any]) -> None:
    row = session.get(AppSetting, "looks") or AppSetting(key="looks")
    row.value = value
    row.updated_at = utcnow()
    session.add(row)


def signature(g: dict) -> str:
    # Without the length of a top: it only matters next to leggings, and filling it in for many
    # tops shouldn't ask for a rebuild of all their looks.
    return hash_inputs("looks-v1", {k: v for k, v in garment_summary(g).items() if k != "length"})[:16]


def usable_garments(session: Session) -> list[dict]:
    """Pieces that can be in a look: ready and with a category."""
    rows = session.exec(select(Garment).where(Garment.status == "ready").order_by(Garment.position, Garment.id))
    return [d for d in (garment_json(g) for g in rows.all()) if d.get("category")]


def outfit_rows(session: Session) -> list[Outfit]:
    return list(session.exec(select(Outfit).order_by(Outfit.position, Outfit.id)).all())


def write_lock(session: Session) -> None:
    """Take SQLite's write lock before reading looks that are then written back, so one saved in
    between by another request can't be lost. (An update that matches nothing is enough.)"""
    session.exec(update(AppSetting).where(AppSetting.key == "").values(key=""))
    session.expire_all()


def handmade_rows(session: Session) -> list[Outfit]:
    return [o for o in outfit_rows(session) if o.data.get("handmade")]


def outfit_dict(o: Outfit) -> dict:
    return {**o.data, "id": o.id}


def kept_by_user(session: Session) -> set[str]:
    """Looks starting over must keep: ones made by hand, favourites, and those locked or picked for
    a day to come, or set aside while that day is special."""
    row = session.get(PlannerState, 1)
    state = row.state if row else {}
    since = (utcnow() - timedelta(days=1)).date().isoformat()  # the user's today may be yesterday in UTC
    days = {**(state.get("picks") or {}), **{f"{d} ": o for d, o in (state.get("locks") or {}).items()},
            **{f"{d}  ": x["outfit"] for d, x in (state.get("setAside") or {}).items()}}
    return {o.id for o in handmade_rows(session)} | set(state.get("favourites") or []) | {o for d, o in days.items() if d.strip() >= since}


def pending(session: Session) -> dict[str, Any]:
    """What a refresh would do, for the Wardrobe page."""
    state = looks_state(session)
    seen: dict[str, str] = state.get("seen") or {}
    garments = usable_garments(session)
    in_looks: dict[str, int] = {}
    mine = {o.id for o in handmade_rows(session)}  # the AI hasn't seen a piece only you have used
    for gid in session.exec(select(OutfitGarment.garment_id).where(OutfitGarment.outfit_id.not_in(mine))).all():
        in_looks[gid] = in_looks.get(gid, 0) + 1
    new, changed = [], []
    for g in garments:
        sig = seen.get(g["id"])
        if sig is None:
            if not in_looks.get(g["id"]):  # imported pieces already in looks count as seen
                new.append(g["id"])
        elif sig != signature(g):
            changed.append(g["id"])
    affected = set(session.exec(select(OutfitGarment.outfit_id).where(OutfitGarment.garment_id.in_(changed))).all())
    rows = session.exec(select(Garment.status)).all()
    job = session.exec(select(Job).where(Job.kind.in_(("looks", "analysis"))).order_by(Job.id.desc())).first()
    analysis = session.get(Analysis, 1)
    return {
        "new": new,
        "changed": changed,
        "affected_looks": len(affected),
        "looks": (total := len(shown := {o["id"] for o in list_outfits(session)})),
        "replaceable": total - len(shown & kept_by_user(session)),
        "not_ready": sum(1 for s in rows if s in ("processing", "labelling")),
        "unlabelled": sum(1 for g in session.exec(select(Garment).where(Garment.status == "ready")).all()
                          if not garment_json(g).get("category")),
        "model": ai_settings.task_ready(session, "looks"),
        "analysis_stale": bool(analysis and analysis.stale),
        "refreshed_at": state.get("refreshed_at"),
        "due": session.get(AppSetting, "looks_due") is not None,  # one-stop: builds by itself soon
        "job": None if job is None else {
            "id": job.id, "kind": job.kind, "status": job.status, "error": job.error,
            "progress": (job.params or {}).get("progress"),  # "steps done/all steps", then "analysis"
            "plan": (job.params or {}).get("plan"),  # the piece ids each step builds around
            "replace": bool((job.params or {}).get("replace")),
            "finished_at": job.finished_at.isoformat() if job.finished_at else None,
        },
    }


# --------------------------------------------------------------------------- changing the table


def _vocab_bands():
    return vocabulary(), temperature_bands()


def replace_outfits(session: Session, outfits: list[dict]) -> None:
    """Make the outfits table exactly `outfits`, in this order (keeping creation times)."""
    old = {o.id: o for o in outfit_rows(session)}
    session.exec(delete(OutfitGarment))
    keep = {o["id"] for o in outfits}
    for oid, row in old.items():
        if oid not in keep:
            session.delete(row)
    session.flush()
    for pos, o in enumerate(outfits):
        row = old.get(o["id"]) or Outfit(id=o["id"])
        row.position = pos
        row.data = {k: v for k, v in o.items() if k != "id"}
        session.add(row)
        for gid in o["garments"]:
            session.add(OutfitGarment(outfit_id=o["id"], garment_id=gid))
    session.flush()


def mark_analysis_stale(session: Session) -> None:
    if analysis := session.get(Analysis, 1):
        analysis.stale = True
        session.add(analysis)


def revalidate(session: Session, garment_ids: list[str] | None = None) -> list[str]:
    """Re-check looks (those with any of `garment_ids`, or all) against the current pieces.
    Looks that no longer hold are dropped, except handmade ones; fixed ones are updated. Returns
    dropped look ids."""
    from pipeline.validate_outfits import validate_outfit

    write_lock(session)
    vocab, bands = _vocab_bands()
    garments = {g["id"]: g for g in usable_garments(session)}
    rows = outfit_rows(session)
    targets = set(garment_ids or [])
    out, dropped, changed = [], [], False
    for row in rows:
        o = outfit_dict(row)
        if o.get("handmade") or garment_ids is not None and not targets & set(o.get("garments", [])):
            out.append(o)
            continue
        clean, _fixes, rejects = validate_outfit(o, garments, vocab, bands)
        if clean is None:
            dropped.append(row.id)
            changed = True
            continue
        clean["id"] = row.id
        merged = {**o, **clean}
        if merged != o:
            changed = True
        out.append(merged)
    if changed:
        replace_outfits(session, out)
    if dropped:  # tidied data alone (e.g. a derived temperature range) doesn't change the analysis
        mark_analysis_stale(session)
    return dropped


def remove_garment(session: Session, garment_id: str) -> tuple[list[str], list[str], list[str]]:
    """Before deleting a piece: swap in a recorded substitute where the look still holds,
    drop the other looks that use it. Handmade looks stay, without the piece, unless nothing is
    left of them. Returns the ids of looks (swapped, removed, kept without the piece)."""
    from pipeline.validate_outfits import dedupe_key, validate_outfit

    write_lock(session)
    vocab, bands = _vocab_bands()
    garments = {g["id"]: g for g in usable_garments(session) if g["id"] != garment_id}
    rows = outfit_rows(session)
    out = [outfit_dict(r) for r in rows]
    others = [o for o in out if garment_id not in o.get("garments", [])]
    seen = {dedupe_key(o, garments) for o in others if all(g in garments for g in o["garments"])}
    swapped, removed, trimmed, result = [], [], [], []
    for o in out:
        if garment_id not in o.get("garments", []):
            result.append(o)
            continue
        if o.get("handmade"):
            if rest := [g for g in o["garments"] if g != garment_id]:
                trimmed.append(o["id"])
                result.append({**o, "garments": rest})
            else:
                removed.append(o["id"])
            continue
        replacement = None
        for sub in o.get("substitutions") or []:
            if sub.get("replace") != garment_id:
                continue
            for alt in sub.get("with") or []:
                if alt not in garments or alt in o["garments"]:
                    continue
                cand = {**o, "garments": [alt if g == garment_id else g for g in o["garments"]],
                        "substitutions": [s for s in o.get("substitutions") or [] if s.get("replace") != garment_id]}
                clean, _, rejects = validate_outfit(cand, garments, vocab, bands)
                if clean is not None and dedupe_key(clean, garments) not in seen:
                    clean["id"] = o["id"]
                    replacement = {**cand, **clean}
                    break
            if replacement:
                break
        if replacement:
            seen.add(dedupe_key(replacement, garments))
            swapped.append(o["id"])
            result.append(replacement)
        else:
            removed.append(o["id"])
    if swapped or removed or trimmed:
        replace_outfits(session, result)
        mark_analysis_stale(session)
    return swapped, removed, trimmed


# --------------------------------------------------------------------------- made by hand


def handmade_data(name: str, note: str, garment_ids: list[str], occasions: list[str], based_on: str | None,
                  garments: dict[str, dict]) -> dict[str, Any]:
    from pipeline.handmade import derive

    return {"name": name, "garments": garment_ids, "note": note, "handmade": True, "based_on": based_on,
            **derive([garments[g] for g in garment_ids], occasions)}


def save_handmade(session: Session, data: dict[str, Any], outfit_id: str | None = None) -> str:
    """Add a look the user made (first in the lookbook), or change it."""
    write_lock(session)
    row = session.get(Outfit, outfit_id) if outfit_id else None
    if row is None:
        first = session.exec(select(func.min(Outfit.position))).one()
        row = Outfit(id=outfit_id or f"mine-{uuid4().hex[:10]}", position=(first or 0) - 1)
    if (row.data or {}).get("garments") != data["garments"]:
        mark_analysis_stale(session)
    row.data = data
    session.add(row)
    session.flush()
    session.exec(delete(OutfitGarment).where(OutfitGarment.outfit_id == row.id))
    for gid in data["garments"]:
        session.add(OutfitGarment(outfit_id=row.id, garment_id=gid))
    session.flush()
    return row.id


# --------------------------------------------------------------------------- refresh job


@dataclass
class LooksInput:
    kind: str  # looks | analysis
    garments: list[dict]
    outfits: list[dict]
    anchors: set[str] | None  # None: every piece
    choice: Any = None  # llm.LLMChoice or None
    signatures: dict[str, str] = field(default_factory=dict)
    rules: dict[str, str] = field(default_factory=dict)  # the user's own, from Settings
    keep: set[str] | None = None  # starting over: the only old looks to keep
    salt: str = ""
    wears: dict[str, int] = field(default_factory=dict)  # the user's own wears before a wash, by wear group


def own_wears(session: Session) -> dict[str, int]:
    """The laundry rules changed on the Laundry tab, saved with the planner state."""
    row = session.get(PlannerState, 1)
    laundry = (row.state or {}).get("laundry") if row else None
    wears = laundry.get("wears") if isinstance(laundry, dict) else None
    return {k: v for k, v in wears.items() if type(v) is int and v > 0} if isinstance(wears, dict) else {}


def snapshot(session: Session, settings, job: Job) -> LooksInput:
    from pipeline.handmade import derive, missing

    garments = usable_garments(session)
    by_id = {g["id"]: g for g in garments}
    outfits = []
    for o in map(outfit_dict, outfit_rows(session)):
        if o.get("handmade"):  # only for the AI to know about, so half a look is left out
            pieces = [by_id[g] for g in o["garments"] if g in by_id]
            if len(pieces) < len(o["garments"]) or missing(pieces):
                continue
            o = {**o, **derive(pieces, o["facets"].get("occasion") or [])}
        outfits.append(o)
    choice = ai_settings.llm_choice(session, settings, "looks")
    if job.kind == "looks" and choice is None:
        raise RuntimeError("no looks model is set up in Settings")
    p = pending(session)
    anchors = None if job.params.get("full") else set(p["new"]) | set(p["changed"])
    return LooksInput(job.kind, garments, outfits, anchors, choice, {g["id"]: signature(g) for g in garments},
                      ai_settings.get_ai(session)["rules"],
                      keep=kept_by_user(session) if job.params.get("replace") else None,
                      # A retry after a failure reuses the answers it already got; starting over again doesn't.
                      salt=f"start-{looks_state(session).get('starts', 0)}" if job.params.get("replace") else "",
                      wears=own_wears(session))


def run(inp: LooksInput, on_progress=None) -> dict[str, Any]:
    """The slow part, outside any database transaction."""
    from pipeline.analyze_wardrobe import analysis_args, analyze
    from pipeline.generate_outfits import anchor_batches, generate
    from pipeline.validate_outfits import validate_all

    if not inp.garments:
        raise RuntimeError("no labelled pieces yet")
    vocab, bands = _vocab_bands()
    mine = [o for o in inp.outfits if o.get("handmade")]  # known to the AI, never checked or changed
    made = [o for o in inp.outfits if not o.get("handmade")]
    old = made if inp.keep is None else [o for o in made if o["id"] in inp.keep]
    kept, _ = validate_all(old, inp.garments, vocab, bands)
    dropped = sorted({o["id"] for o in made} - {o["id"] for o in kept})
    new: list[dict] = []
    if inp.kind == "looks":
        batches = anchor_batches(inp.garments, anchors=MAX_PER_BATCH, only=inp.anchors)
        if batches:
            per_batch = max(MIN_PER_BATCH, min(MAX_PER_BATCH, 2 * max(len(b) for b in batches)))
            total = len(batches) + 1
            if on_progress:  # which pieces each request is about; the analysis comes last
                on_progress(f"0/{total}", plan=batches)
            _, new = generate(inp.garments, batches, per_batch, existing=mine + kept, choice=inp.choice, rules=inp.rules.get("looks"),
                              persona=inp.rules.get("persona"), strict=inp.keep is not None, salt=inp.salt,
                              on_batch=(lambda i, n: on_progress(f"{i}/{total}")) if on_progress else None)
        if inp.keep is not None and len(new) < max(1, len(batches)):
            raise RuntimeError("too few new looks came back, so your current looks were kept")
        if on_progress:
            on_progress("analysis")
    outfits = kept + new
    analysis = analyze(inp.garments, mine + outfits, analysis_args(
        inp.choice, use_llm=inp.choice is not None, rules=inp.rules.get("analysis"), looks_rules=inp.rules.get("looks"),
        persona=inp.rules.get("persona"), check=on_progress, wears=inp.wears))
    if failed := analysis.pop("failed", None):  # e.g. the provider is down
        if inp.kind == "analysis":
            raise RuntimeError(f"the analysis stayed as it was: {failed}")
        analysis["unwritten"] = True
    return {"outfits": outfits, "mine": {o["id"]: o["garments"] for o in mine}, "analysis": analysis, "added": [o["id"] for o in new], "dropped": dropped,
            "signatures": inp.signatures if inp.kind == "looks" else {}, "replace": inp.keep is not None}


def apply(session: Session, result: dict[str, Any]) -> dict[str, Any]:
    """Store a refresh, re-checked against the pieces as they are now (they may have changed
    or been deleted while the model was working). Handmade looks are kept as they are now, also
    ones made, changed or deleted meanwhile."""
    from pipeline.handmade import missing
    from pipeline.validate_outfits import validate_all

    write_lock(session)
    vocab, bands = _vocab_bands()
    garments = usable_garments(session)
    wanted = result["outfits"]
    if result.get("replace"):  # looks the user made a favourite or planned while the model was working
        added = set(result["added"])
        have = {o["id"] for o in wanted if o["id"] not in added}
        late = [outfit_dict(r) for r in outfit_rows(session)
                if r.id in kept_by_user(session) - have and not r.data.get("handmade")]
        wanted = [o for o in wanted if o["id"] not in added] + late + [o for o in wanted if o["id"] in added]
    kept, _ = validate_all(wanted, garments, vocab, bands)
    by_id = {g["id"]: g for g in garments}
    mine = [outfit_dict(r) for r in handmade_rows(session)]
    known = {o["id"]: o["garments"] for o in mine
             if all(g in by_id for g in o["garments"]) and not missing([by_id[g] for g in o["garments"]])}
    replace_outfits(session, mine + kept)
    row = session.get(Analysis, 1) or Analysis(id=1)
    unwritten = result["analysis"].pop("unwritten", False)  # looks were made, but the model didn't write the notes
    if not (unwritten and row.data):  # the notes from last time say more than statistics alone
        row.data = {k: v for k, v in result["analysis"].items() if k not in ("stale", "computed_at")}
        row.computed_at = utcnow()
    row.stale = unwritten or len(kept) != len(result["outfits"]) or known != result["mine"]
    session.add(row)
    if result.get("signatures"):
        state = looks_state(session)
        state["seen"] = {**(state.get("seen") or {}), **result["signatures"]}
        if result.get("replace"):
            state["starts"] = state.get("starts", 0) + 1
        state["refreshed_at"] = utcnow().isoformat()
        save_looks_state(session, state)
    ids = {o["id"] for o in kept}
    return {"added": [i for i in result["added"] if i in ids], "dropped": result["dropped"],
            "looks": len(mine) + len(kept)}
