"""Background jobs: a `jobs` table plus one worker thread per lane.

Lanes keep heavy work apart: `process` (rembg cut-out + cleanup; memory-heavy, one at a time),
`label` (AI labelling; network-bound) and `enhance` (optional AI retouch; slow, paid).
Jobs live in the database, so queued work survives
a restart; jobs that were running when the app stopped are queued again on start.

Each job runs in three steps so that no database transaction is held during slow work:
claim (mark running) -> run the task with a snapshot of the garment -> apply the result.
"""

from __future__ import annotations

import logging
import tempfile
import threading
import traceback
from dataclasses import dataclass, field, replace
from datetime import datetime
from pathlib import Path
from typing import Any, Callable

from sqlalchemy.engine import Engine
from sqlalchemy import case, or_, update
from sqlmodel import Session, select

from pipeline.common import JsonCache, hash_inputs
from pipeline.retouch import StopBatch

from . import ai_settings, storage
from .crypto import KeyUnreadable
from .models import AiUsage, AppSetting, Garment, Job, Photo, utcnow
from .settings import Settings

log = logging.getLogger("wearabouts.jobs")

LANES: dict[str, tuple[str, ...]] = {
    "process": ("process",), "label": ("label",), "enhance": ("enhance",), "looks": ("looks", "analysis"),
}
# Jobs about the whole wardrobe rather than one piece (see looks.py).
GLOBAL_KINDS = ("looks", "analysis")
ACTIVE = ("queued", "running")
# Goes ahead of a batch of new uploads: a change to a piece that already has a picture, or one the
# user started or retried by hand.
ASKED_FOR = or_(Garment.image_hash.is_not(None), Job.params["force"].as_boolean())


# The steps every piece goes through, which Pause stops.
PAUSABLE = ("process", "label", "enhance")
_UNFINISHED = (Job.kind.in_(PAUSABLE), Job.status.in_((*ACTIVE, "held")))


# --------------------------------------------------------------------------- queueing


def enqueue(session: Session, kind: str, garment_id: str | None, **params: Any) -> Job:
    """Queue a job (the caller commits, then calls worker.wake()). A queued job of the same kind
    for the same garment is reused, with its params merged, instead of queueing twice."""
    existing = session.exec(
        select(Job).where(Job.kind == kind, Job.garment_id == garment_id, Job.status.in_(("queued", "held")))
    ).first()
    if existing:
        existing.status = "queued"  # asking for a paused piece starts it
        existing.params = {**existing.params, **{k: v or existing.params.get(k) for k, v in params.items()}}
        session.add(existing)
        job = existing
    else:
        job = Job(kind=kind, garment_id=garment_id, params=params)
        fresh = kind in PAUSABLE and not session.exec(select(Job.id).where(*_UNFINISHED).limit(1)).first()
        session.add(job)
        if fresh:  # nothing else to do: progress is counted from here
            session.flush()
            row = session.get(AppSetting, "batch") or AppSetting(key="batch")
            row.value, row.updated_at = {"from": job.id}, utcnow()
            session.add(row)
    if garment_id and (g := session.get(Garment, garment_id)):
        if kind == "enhance":
            g.enhance_status, g.enhance_error = "queued", None
            session.add(g)
            return job
        if kind == "process":
            g.status = "processing"
        elif kind == "label" and g.status != "processing":
            g.status = "labelling"
        g.error = None
        g.updated_at = utcnow()
        session.add(g)
    return job


# ---- pause: one switch for every step a piece goes through
#
# While it is on, workers start nothing except pieces the user asked for by hand (their jobs carry
# "now"). Waiting jobs are also marked "held", so each piece can show that it is paused.

def is_paused(session: Session) -> bool:
    return session.get(AppSetting, "paused") is not None


def follow_up(session: Session, kind: str, garment_id: str, after: Job | None = None, **params: Any) -> Job:
    """Queue a step that happens by itself. It waits while everything is paused, unless the step
    before it (`after`) was started by hand."""
    now = bool(after and after.params.get("now"))
    job = enqueue(session, kind, garment_id, **params, **({"now": True} if now else {}))
    if is_paused(session) and not job.params.get("now"):
        _hold(session)
    return job


def _hold(session: Session) -> int:
    session.flush()
    n = session.exec(update(Job).where(Job.kind.in_(PAUSABLE), Job.status == "queued",
                                       Job.params["now"].as_boolean().is_not(True)).values(status="held")).rowcount

    def pieces(*kinds: str, status: str):
        return select(Job.garment_id).where(Job.kind.in_(kinds), Job.status == status)

    session.exec(update(Garment).where(
        Garment.status.in_(("processing", "labelling")), Garment.id.in_(pieces("process", "label", status="held")),
        Garment.id.not_in(pieces("process", "label", status="running")),
        Garment.id.not_in(pieces("process", "label", status="queued"))).values(status="paused"))
    session.exec(update(Garment).where(
        Garment.enhance_status == "queued", Garment.id.in_(pieces("enhance", status="held"))).values(enhance_status="paused"))
    return n


def progress(session: Session) -> dict[str, Any] | None:
    """How far the current batch is, counted in pieces: one is done when none of its steps is left.
    `now` is being worked on and `next` comes after it. None when there is nothing to do."""
    unfinished = session.exec(
        select(Job).join(Garment, Garment.id == Job.garment_id).where(*_UNFINISHED)
        .order_by(case((ASKED_FOR, 0), else_=1), Job.id)).all()
    if not unfinished:
        return None
    row = session.get(AppSetting, "batch")
    first = row.value["from"] if row else unfinished[0].id
    left = {j.garment_id for j in unfinished}
    finished = set(session.exec(
        select(Job.garment_id).join(Garment, Garment.id == Job.garment_id)
        .where(Job.kind.in_(PAUSABLE), Job.id >= first, Job.status == "done")).all()) - left
    step = lambda j: {"id": j.garment_id, "kind": j.kind}  # noqa: E731
    waiting = [j for j in unfinished if j.status != "running"]
    return {"total": len(left | finished), "done": len(finished),
            "now": [step(j) for j in unfinished if j.status == "running"], "next": step(waiting[0]) if waiting else None}


def pause(session: Session) -> int:
    """Stop every step. What is being worked on right now finishes. Returns how many jobs wait."""
    if not is_paused(session):
        session.add(AppSetting(key="paused", value={"at": utcnow().isoformat()}))
    # Pieces started by hand before this stop too; only ones started from now on go ahead.
    for job in session.exec(select(Job).where(Job.status.in_(ACTIVE), Job.params["now"].as_boolean().is_(True))).all():
        job.params = {k: v for k, v in job.params.items() if k != "now"}
        session.add(job)
    return _hold(session)


def resume(session: Session) -> int:
    """Continue everything where it stopped. Returns how many jobs were waiting."""
    if row := session.get(AppSetting, "paused"):
        session.delete(row)
    held = session.exec(select(Job).where(Job.kind.in_(PAUSABLE), Job.status == "held").order_by(Job.id)).all()
    for job in held:
        job.status = "queued"
        session.add(job)
        piece = session.get(Garment, job.garment_id)
        if piece is None:
            continue
        if job.kind == "enhance":
            clear_enhance_notice(session)
            if piece.enhance_status == "paused":
                piece.enhance_status = "queued"
        elif job.kind == "process" or piece.status == "paused":
            piece.status = "processing" if job.kind == "process" else "labelling"
        session.add(piece)
    return len(held)


# ---- looks builds have their own pause and stop
#
# The new status is set at once, and the worker notices it after the request it is waiting for.
# AI answers are saved, so continuing (or building again after a stop) reuses the finished ones.

class Interrupted(Exception):
    """The looks build was paused or stopped."""


def _set_looks(session: Session, old: tuple[str, ...], **new: Any) -> bool:
    return session.exec(update(Job).where(Job.kind.in_(GLOBAL_KINDS), Job.status.in_(old)).values(**new)).rowcount > 0


def pause_looks(session: Session) -> bool:
    return _set_looks(session, ACTIVE, status="held")


def resume_looks(session: Session) -> bool:
    return _set_looks(session, ("held",), status="queued")


def building_looks(session: Session) -> bool:
    """A looks build is waiting or running. Pieces can't be changed or deleted meanwhile, since the
    build works with them as they were when it started. A paused one reads them again on continuing."""
    return session.exec(select(Job.id).where(Job.kind == "looks", Job.status.in_(ACTIVE)).limit(1)).first() is not None


def stop_looks(session: Session) -> bool:
    return _set_looks(session, (*ACTIVE, "held"), status="stopped", finished_at=utcnow())


# How long after the last upload to wait: photos arrive one by one, and one build should cover all.
UPLOAD_QUIET_SECONDS = 15


def want_looks(session: Session) -> None:
    """New photos came in: with one-stop on, remember to build looks when they are all done."""
    if ai_settings.get_ai(session)["one_stop"]:
        row = session.get(AppSetting, "looks_due") or AppSetting(key="looks_due")
        row.value, row.updated_at = {"at": utcnow().isoformat()}, utcnow()
        session.add(row)


def build_due_looks(session: Session, quiet: float = UPLOAD_QUIET_SECONDS) -> bool:
    """Queue the looks build that `want_looks` asked for, once no photo is waiting, paused or being
    labelled. It is asked for once per batch, so a failed build isn't repeated. The caller commits."""
    from . import looks

    row = session.get(AppSetting, "looks_due")
    if not row or is_paused(session):
        return False
    if not ai_settings.get_ai(session)["one_stop"] or not ai_settings.task_ready(session, "looks"):
        session.delete(row)  # switched off meanwhile
        return False
    if (utcnow() - datetime.fromisoformat(row.value["at"])).total_seconds() < quiet:
        return False
    unfinished = select(Job.id).where(
        Job.kind.in_(("process", "label", *GLOBAL_KINDS)), Job.status.in_((*ACTIVE, "held"))).limit(1)
    if session.exec(unfinished).first():
        return False
    session.delete(row)
    todo = looks.pending(session)
    if not (todo["new"] or todo["changed"]):
        return False
    enqueue(session, "looks", None, full=False)
    return True


def active_jobs(session: Session) -> list[Job]:
    return list(session.exec(select(Job).where(Job.status.in_(ACTIVE)).order_by(Job.id)).all())


# --------------------------------------------------------------------------- tasks


@dataclass
class Snapshot:
    """What a task needs to know about a garment, read before the slow work starts."""

    id: str
    image_hash: str | None
    image_settings: dict[str, Any]
    photo_path: Path | None
    photo_sha256: str | None
    label_choice: Any = None  # llm.LLMChoice from Settings, or None
    enhance_choice: Any = None  # retouch.RetouchChoice from Settings, or None
    description: str | None = None  # the labels in words, for the image model
    rules: str | None = None  # the user's own rules for this task, from Settings
    key_error: str | None = None  # the chosen provider's saved key can't be read
    used: list[dict] = field(default_factory=list)  # paid requests made, saved even if the task fails


def image_rotation(image_settings: dict[str, Any]) -> float:
    """The rotation the current cut-out was made with. It differs from the "rotate" setting while
    a rotation is still waiting to be processed."""
    return float(image_settings.get("_image_rotate", image_settings.get("rotate")) or 0)


def turn_now(session: Session, settings: Settings, g: Garment) -> list[tuple[str, bool]] | None:
    """Apply a new "rotate" setting at once by turning the saved images, when it is a quarter turn
    and no cut-out is waiting. Returns the replaced images as (hash, enhanced), for the caller to
    remove after committing, or None when it takes a new cut-out instead."""
    target = float(g.image_settings.get("rotate") or 0)
    turn = (target - image_rotation(g.image_settings)) % 360
    if turn % 90 or not storage.has_image(settings, g.id, g.image_hash):
        return None
    if g.enhanced_hash and not storage.has_image(settings, g.id, g.enhanced_hash, enhanced=True):
        return None
    if session.exec(select(Job).where(Job.garment_id == g.id, Job.kind == "process", Job.status.in_(ACTIVE))).first():
        return None
    if not turn:
        return []
    replaced = [(g.image_hash, False)]
    g.image_hash = storage.turn_image(settings, g.id, g.image_hash, turn)
    if g.enhanced_hash:
        replaced.append((g.enhanced_hash, True))
        g.enhanced_hash = storage.turn_image(settings, g.id, g.enhanced_hash, turn, enhanced=True)
    g.image_settings = {**g.image_settings, "_image_rotate": target}
    current = {(g.image_hash, False), (g.enhanced_hash, True)}
    return [r for r in replaced if r not in current]


def only_turned_or_lit(params: dict) -> bool:
    """A process job that only rotates or changes the light: the enhanced picture is kept."""
    return bool(params.get("rotated")) and not (params.get("then_label") or params.get("changed") or params.get("force"))


def task_process(settings: Settings, g: Snapshot, params: dict) -> dict:
    """Photo -> cleaned cut-out (rembg + traditional cleanup) -> hashed WebPs."""
    from pipeline.process_images import ProcessOptions, cutout, downscale, load_oriented, measure_light

    s = g.image_settings
    rotate, light = float(s.get("rotate") or 0), s.get("light") or "auto"
    has_photo = bool(g.photo_path and g.photo_path.exists())
    if (only_turned_or_lit(params) and (params.get("recolour") or not has_photo)
            and storage.has_image(settings, g.id, g.image_hash)):
        made = {"light": s.get("_image_light") or light, "rotate": image_rotation(s)}
        image_hash, base = storage.relight_image(settings, g.id, g.image_hash, made, light, rotate,
                                                 s.get("_wb"), s.get("_light_base"))
        return {"image_hash": image_hash, "rotate": rotate, "light": light, "wb": s.get("_wb"), "light_base": base,
                "cached": False}
    if not g.photo_path or not g.photo_path.exists():
        raise RuntimeError("this piece has no photo")
    opts = ProcessOptions.for_light(light, clean=not s.get("no_clean", False))
    key = hash_inputs("backend-process", g.photo_sha256, opts.cache_params(rotate))
    cache = JsonCache("backend-images")
    cached = cache.get(key)
    if cached and not params.get("force") and storage.has_image(settings, g.id, cached.get("hash")):
        return {"image_hash": cached["hash"], "rotate": rotate, "light": light, "wb": cached.get("wb"), "cached": True}
    wb = [round(float(x), 4) for x in measure_light(downscale(load_oriented(g.photo_path), 512))]
    rgba, _ = cutout(g.photo_path, opts, rotate)
    image_hash = storage.save_processed(settings, g.id, rgba)
    cache.set(key, {"hash": image_hash, "wb": wb})
    return {"image_hash": image_hash, "rotate": rotate, "light": light, "wb": wb, "cached": False}


def task_label(settings: Settings, g: Snapshot, params: dict) -> dict:
    """AI labels for the garment's current cut-out, after turning it upright the first time (a
    sideways blouse gets labelled as a scarf). Without a configured model, the piece is kept
    unlabelled for the user to fill in."""
    from pipeline.classify_garments import classify_image
    from pipeline.orient import upright_turn

    if not g.image_hash:
        raise RuntimeError("no processed image to label yet")
    if g.label_choice is None:
        return {"inferred": None,
                "note": "Not labelled: no labelling model is set up in Settings. Fill in the labels yourself."}
    small = storage.image_files(settings, g.id, g.image_hash)[1]
    turn = None
    if not g.image_settings.get("_upright"):  # never checked, and not turned by the user
        try:
            turn = upright_turn(g.id, small, g.label_choice)
        except Exception as e:  # noqa: BLE001 - labels matter more; it is checked again next time
            log.warning("%s: couldn't check which way is up: %s", g.id, e)
    with tempfile.TemporaryDirectory() as tmp:
        if turn:
            small = _turned_copy(small, turn, Path(tmp))
        labels, hit = classify_image(g.id, small, force=bool(params.get("force")), choice=g.label_choice,
                                     rules=g.rules)
    return {"inferred": labels, "cached": hit, "turn": turn, "image_hash": g.image_hash}


def _turned_copy(src: Path, turn: int, folder: Path) -> Path:
    from PIL import Image

    out = folder / src.name
    with Image.open(src) as im:
        im.convert("RGBA").rotate(turn, expand=True).save(out, "WEBP", quality=90)
    return out


def describe(g: Garment) -> str | None:
    """What the piece is, for the image model: it tidies better when it knows. "Check me" is only
    a reminder, so unchecked labels count too. No colours: the photo shows them better."""
    labels = {**g.inferred, **g.user_fields}
    kind, category = labels.get("subcategory"), labels.get("category")
    if not (kind or category):
        return None
    parts = [f"Item: {kind} ({category})" if kind and category else f"Item: {kind or category}"]
    parts += [f"{name}: {labels[key]}" for name, key in (("Pattern", "pattern"), ("Texture", "texture"), ("Fit", "silhouette"))
              if labels.get(key)]
    return ". ".join(parts) + "."


def task_enhance(settings: Settings, g: Snapshot, params: dict) -> dict:
    """AI retouch of the cleaned cut-out; the result must again be a cut-out (no background)."""
    from PIL import Image

    from pipeline.process_images import ProcessOptions, binary_mask, crop_to_content, get_session, remove_background
    from pipeline.retouch import retouch

    choice = g.enhance_choice
    if choice is None:
        raise StopBatch("AI enhancement is off or has no key in Settings")
    if not g.image_hash:
        raise RuntimeError("no cut-out to enhance yet")
    hint = (g.image_settings.get("enhance_note") or "").strip()
    note = g.description
    key = hash_inputs("backend-enhance", g.image_hash, choice.provider, choice.model, choice.quality, note, hint,
                      *([g.rules] if g.rules else []), *([list(choice.look)] if choice.look else []))
    cache = JsonCache("backend-enhance")
    cached = cache.get(key)
    if cached and not params.get("force") and storage.has_image(settings, g.id, cached.get("hash"), enhanced=True):
        return {"enhanced_hash": cached["hash"], "rotate": image_rotation(g.image_settings), "cached": True}

    large = storage.image_files(settings, g.id, g.image_hash)[0]
    with Image.open(large) as im:
        src = im.convert("RGBA")
    out, hit = retouch(src, choice, note=note, force=bool(params.get("force")), transparent=True,
                       used=g.used, rules=g.rules, hint=hint or None)
    opts = ProcessOptions()
    if out.mode == "RGBA" and out.getchannel("A").getextrema()[0] < 250:
        cut = out  # the model returned a transparent background
    else:
        cut = remove_background(out, get_session(opts.model))  # white background: cut it out locally
    if binary_mask(cut).getbbox() is None:
        raise RuntimeError("the enhanced image came back empty")
    cut = crop_to_content(cut, opts.padding)
    enhanced_hash = storage.save_processed(settings, g.id, cut, enhanced=True)
    cache.set(key, {"hash": enhanced_hash})
    return {"enhanced_hash": enhanced_hash, "rotate": image_rotation(g.image_settings), "cached": hit}


TASKS: dict[str, Callable[[Settings, Snapshot, dict], dict]] = {
    "process": task_process, "label": task_label, "enhance": task_enhance,
}


# --------------------------------------------------------------------------- applying results


def drop_enhanced(session: Session, g: Garment) -> None:
    if g.enhanced_hash:
        for p in storage.image_files(session.info["settings"], g.id, g.enhanced_hash, enhanced=True):
            p.unlink(missing_ok=True)
    g.enhanced_hash, g.enhance_status, g.enhance_error = None, "none", None


def turn_upright(session: Session, g: Garment, result: dict) -> None:
    """Apply the turn found while labelling, unless the picture changed or the user turned it
    meanwhile. It counts as a rotation, so "Restore original rotation" undoes it, and it is only
    ever done once per photo."""
    turn, before = result.get("turn"), g.image_settings
    if turn is None or before.get("_upright") or g.image_hash != result["image_hash"]:
        return
    g.image_settings = {**before, "_upright": True}
    if not turn:
        return
    at = before.get("rotate") or 0
    g.image_settings = {**g.image_settings, "_image_rotate": image_rotation(before),
                        "_rotate_home": before.get("_rotate_home", at), "rotate": (at + turn) % 360}
    replaced = turn_now(session, session.info["settings"], g)
    if replaced is None:  # a new cut-out is on its way: leave the rotation alone
        g.image_settings = before
        return
    g.reviewed = False
    for image_hash, enhanced in replaced:
        storage.remove_image(session.info["settings"], g.id, image_hash, enhanced)


def backfill_candidates(session: Session) -> list[Garment]:
    """Pieces without an enhanced picture that could get one."""
    rows = session.exec(select(Garment).where(Garment.status == "ready")).all()
    return [g for g in rows if g.image_hash and not g.enhanced_hash
            and g.image_settings.get("enhance", True) is not False
            and g.enhance_status not in ("queued", "running")]


def stop_enhancing(session: Session, current: Garment, reason: str) -> None:
    """The provider won't take any more: drop the waiting enhancements instead of failing one by
    one. The pieces keep the picture they have, and "Enhance existing pieces" takes them up again."""
    on = ai_settings.enhance_on(session)
    if on:
        current.enhance_status, current.enhance_error, current.updated_at = "failed", reason, utcnow()
        session.add(current)
        row = session.get(AppSetting, "enhance_stopped") or AppSetting(key="enhance_stopped")
        row.value, row.updated_at = {"reason": reason, "at": utcnow().isoformat()}, utcnow()
        session.add(row)
    pieces = [] if on else [current]  # switched off by the user: nothing to report
    for job in session.exec(select(Job).where(Job.kind == "enhance", Job.status == "queued")).all():
        job.status, job.error, job.finished_at = "failed", reason, utcnow()
        session.add(job)
        if g := session.get(Garment, job.garment_id):
            pieces.append(g)
    for g in pieces:
        g.enhance_status, g.enhance_error, g.updated_at = "done" if g.enhanced_hash else "none", None, utcnow()
        session.add(g)


def enhance_notice(session: Session) -> dict[str, Any] | None:
    """Why enhancement stopped and how many pieces have no enhanced picture, until the user
    enhances again or dismisses it."""
    row = session.get(AppSetting, "enhance_stopped")
    return {"reason": row.value["reason"], "left": len(backfill_candidates(session))} if row else None


def clear_enhance_notice(session: Session, since: datetime | None = None) -> None:
    """`since`: only a notice older than that (one from before a request that then worked)."""
    row = session.get(AppSetting, "enhance_stopped")
    if row and (since is None or since.replace(tzinfo=None) > datetime.fromisoformat(row.value["at"]).replace(tzinfo=None)):
        session.delete(row)


def maybe_enhance(session: Session, g: Garment, after: Job) -> bool:
    """Queue enhancement of a new cut-out, if Settings says to do that without being asked and it
    isn't turned off for this piece."""
    if g.image_hash and ai_settings.auto_enhance(session) and g.image_settings.get("enhance", True) is not False:
        follow_up(session, "enhance", g.id, after)
        return True
    return False


def apply_result(session: Session, job: Job, g: Garment, result: dict) -> None:
    if job.kind == "enhance":
        if g.enhanced_hash and g.enhanced_hash != result["enhanced_hash"]:
            for p in storage.image_files(session.info["settings"], g.id, g.enhanced_hash, enhanced=True):
                p.unlink(missing_ok=True)
        enhanced = result["enhanced_hash"]
        if turn := (image_rotation(g.image_settings) - result["rotate"]) % 360:  # rotated meanwhile
            straight, enhanced = enhanced, storage.turn_image(session.info["settings"], g.id, enhanced, turn, enhanced=True)
            storage.remove_image(session.info["settings"], g.id, straight, enhanced=True)
        g.enhanced_hash, g.enhance_status, g.enhance_error = enhanced, "done", None
        clear_enhance_notice(session, since=job.created_at)  # it works again
        g.updated_at = utcnow()
        session.add(g)
        return
    if job.kind == "process":
        old = g.image_hash
        turn = (result["rotate"] - image_rotation(g.image_settings)) % 360
        g.image_hash = result["image_hash"]
        g.image_settings = {**g.image_settings, "_image_rotate": result["rotate"], "_image_light": result["light"],
                            "_wb": result["wb"], "_light_base": result.get("light_base")}
        # Only rotated or lit differently: the enhanced image is turned and recoloured here instead
        # of paying for a new one, and a piece that was never enhanced stays that way.
        only_rotated = only_turned_or_lit(job.params)
        if job.params.get("then_label"):
            g.status = "labelling"
            session.add(g)
            follow_up(session, "label", g.id, job, then_enhance=True)
        else:
            g.status = "ready"
        if old and old != g.image_hash:
            for p in storage.image_files(session.info["settings"], g.id, old):
                p.unlink(missing_ok=True)
            if not only_rotated:
                drop_enhanced(session, g)  # it was made from the old cut-out
        if only_rotated and g.enhanced_hash and turn:
            before = g.enhanced_hash
            g.enhanced_hash = storage.turn_image(session.info["settings"], g.id, before, turn, enhanced=True)
            storage.remove_image(session.info["settings"], g.id, before, enhanced=True)
        if only_rotated and job.params.get("recolour") and g.enhanced_hash:
            before = g.enhanced_hash
            g.enhanced_hash = storage.recolour_enhanced(session.info["settings"], g.id, before, g.image_hash)
            if g.enhanced_hash != before:
                storage.remove_image(session.info["settings"], g.id, before, enhanced=True)
        if not g.enhanced_hash and not only_rotated and not job.params.get("then_label"):
            maybe_enhance(session, g, job)
    elif job.kind == "label":
        if result.get("inferred") is not None:
            g.inferred = result["inferred"]
            g.error = None
        else:
            g.error = result.get("note")
        turn_upright(session, g, result)
        g.status = "ready"
        if job.params.get("then_enhance") and not g.enhanced_hash:
            maybe_enhance(session, g, job)  # after labelling, so the image model gets it upright
    # More work queued for this piece meanwhile (e.g. rotated again): show that instead.
    waiting = session.exec(
        select(Job).where(Job.garment_id == g.id, Job.status.in_(("queued", "held")), Job.id != job.id)
    ).all()
    pending = {j.kind for j in waiting if j.status == "queued"}
    if not pending & {"process", "label"} and any(j.kind != "enhance" and j.status == "held" for j in waiting):
        g.status = "paused"
    elif "process" in pending:
        g.status = "processing"
    elif "label" in pending:
        g.status = "labelling"
    g.updated_at = utcnow()
    session.add(g)
    if job.kind == "label" and result.get("inferred") is not None:
        from . import looks

        session.flush()
        looks.revalidate(session, [g.id])  # new labels may break some of its looks


# --------------------------------------------------------------------------- worker


class Worker:
    def __init__(self, settings: Settings, engine: Engine):
        self.settings = settings
        self.engine = engine
        self._stop = threading.Event()
        self._wake = {lane: threading.Event() for lane in LANES}
        self._threads: list[threading.Thread] = []

    def session(self) -> Session:
        s = Session(self.engine)
        s.info["settings"] = self.settings
        return s

    def recover(self) -> None:
        """Jobs that were running when the app stopped are queued again."""
        with self.session() as s:
            for job in s.exec(select(Job).where(Job.status == "running")).all():
                job.status = "queued"
                s.add(job)
                if job.kind == "enhance" and job.garment_id and (g := s.get(Garment, job.garment_id)):
                    g.enhance_status = "queued"
                    s.add(g)
            if is_paused(s):
                _hold(s)
            s.commit()

    def start(self) -> None:
        self.recover()
        for lane in LANES:
            t = threading.Thread(target=self._loop, args=(lane,), name=f"jobs-{lane}", daemon=True)
            t.start()
            self._threads.append(t)

    def stop(self) -> None:
        self._stop.set()
        for e in self._wake.values():
            e.set()
        for t in self._threads:
            t.join(timeout=5)

    def wake(self) -> None:
        for e in self._wake.values():
            e.set()

    def _loop(self, lane: str) -> None:
        while not self._stop.is_set():
            try:
                if lane == "looks":
                    with self.session() as s:
                        build_due_looks(s)
                        s.commit()
                ran = self.run_next(LANES[lane])
            except Exception:  # never let the lane die
                log.exception("job lane %s crashed; continuing", lane)
                ran = False
            if not ran:
                self._wake[lane].wait(timeout=2)
                self._wake[lane].clear()

    def run_pending(self) -> int:
        """Run every queued job in this thread (tests, scripts). Returns how many ran."""
        n = 0
        while self.run_next(tuple(TASKS) + GLOBAL_KINDS):
            n += 1
        return n

    def _progress(self, job_id: int, text: str | None = None, plan: list[list[str]] | None = None) -> None:
        """Save how far a looks build is; raises Interrupted once it was paused or stopped."""
        with self.session() as s:
            job = s.get(Job, job_id)
            if text:
                job.params = {**job.params, "progress": text, **({"plan": plan} if plan is not None else {})}
                s.add(job)
                s.commit()
            if job.status != "running":
                raise Interrupted

    def run_global(self, job_id: int) -> None:
        """A looks refresh or analysis: snapshot, run without a transaction, apply."""
        from . import looks

        inp, result, error = None, None, None
        with self.session() as s:
            job = s.get(Job, job_id)
            try:
                inp = looks.snapshot(s, self.settings, job)
            except Exception as e:
                error = str(e)
        if inp is not None:
            try:
                result = looks.run(inp, on_progress=lambda t=None, **kw: self._progress(job_id, t, **kw))
            except Interrupted:
                return
            except (Exception, SystemExit) as e:
                log.warning("job %s %s failed: %s", job_id, inp.kind, e)
                log.debug("%s", traceback.format_exc())
                error = str(e) or e.__class__.__name__
        with self.session() as s:
            job = s.get(Job, job_id)
            if job.status != "running":  # paused or stopped during the last request
                return
            if error:
                job.status, job.error = "failed", error
            else:
                summary = looks.apply(s, result)
                job.status, job.params = "done", {**job.params, "result": summary, "progress": None, "plan": None}
            job.finished_at = utcnow()
            s.add(job)
            s.commit()

    def run_next(self, kinds: tuple[str, ...]) -> bool:
        # 1. claim
        with self.session() as s:
            job = s.exec(
                select(Job).outerjoin(Garment, Garment.id == Job.garment_id)
                .where(Job.status == "queued", Job.kind.in_(kinds),
                       or_(Job.kind.in_(GLOBAL_KINDS), Job.params["now"].as_boolean().is_(True)) if is_paused(s) else True)
                .order_by(case((ASKED_FOR, 0), else_=1), Job.id).limit(1)
            ).first()
            if not job:
                return False
            job.status, job.started_at, job.attempts = "running", utcnow(), job.attempts + 1
            s.add(job)
            if job.kind in GLOBAL_KINDS:
                s.commit()
                job_id = job.id
                self.run_global(job_id)
                self.wake()
                return True
            g = s.get(Garment, job.garment_id) if job.garment_id else None
            snap = None
            if g:
                photo = s.exec(
                    select(Photo).where(Photo.garment_id == g.id).order_by(Photo.id.desc())
                ).first()
                snap = Snapshot(
                    id=g.id, image_hash=g.image_hash, image_settings=dict(g.image_settings),
                    photo_path=self.settings.data_dir / photo.path if photo else None,
                    photo_sha256=photo.sha256 if photo else None,
                )
                if job.kind == "label":
                    try:
                        snap.label_choice = ai_settings.llm_choice(s, self.settings, "labelling")
                    except KeyUnreadable as e:
                        snap.key_error = str(e)
                    snap.rules = ai_settings.get_ai(s)["rules"]["labelling"]
                elif job.kind == "enhance":
                    try:
                        snap.enhance_choice = ai_settings.enhance_choice(s, self.settings)
                    except KeyUnreadable as e:
                        snap.key_error = str(e)
                    if snap.enhance_choice and (look := g.image_settings.get("enhance_look")) is not None:
                        snap.enhance_choice = replace(snap.enhance_choice, look=tuple(look))  # its own
                    snap.description = describe(g)
                    snap.rules = ai_settings.get_ai(s)["rules"]["enhance"]
                    g.enhance_status = "running"
                    s.add(g)
            s.commit()
            job_id = job.id

        # 2. run (no database transaction open)
        result, error, stop = None, None, False
        if snap is None:
            error = "garment no longer exists"
        elif snap.key_error:  # no other enhancement would work either
            error, stop = snap.key_error, job.kind == "enhance"
        else:
            try:
                result = TASKS[job.kind](self.settings, snap, job.params)
            except (Exception, SystemExit) as e:  # library code may still sys.exit; never kill the lane
                log.warning("job %s %s %s failed: %s", job_id, job.kind, job.garment_id, e)
                log.debug("%s", traceback.format_exc())
                error = str(e) or e.__class__.__name__
                stop = isinstance(e, StopBatch)

        # 3. apply
        with self.session() as s:
            job = s.get(Job, job_id)
            for u in snap.used if snap else []:
                s.add(AiUsage(garment_id=job.garment_id, **u))
            g = s.get(Garment, job.garment_id) if job.garment_id else None
            if g is None and result and result.get("image_hash"):
                # Deleted while processing: drop the files just written.
                for p in storage.image_files(self.settings, job.garment_id, result["image_hash"]):
                    p.unlink(missing_ok=True)
            if error or g is None:
                job.status, job.error = "failed", error or "garment no longer exists"
                if g is not None and stop:
                    stop_enhancing(s, g, error)
                elif g is not None and job.kind == "enhance":
                    # The piece itself is fine; keep showing its basic cut-out.
                    g.enhance_status, g.enhance_error, g.updated_at = "failed", error, utcnow()
                    s.add(g)
                elif g is not None:
                    g.status, g.error, g.updated_at = "failed", error, utcnow()
                    s.add(g)
            else:
                apply_result(s, job, g, result)
                job.status = "done"
            job.finished_at = utcnow()
            s.add(job)
            s.commit()
        self.wake()
        return True
