"""Deterministic outfit validation (no AI): used on every new look and when pieces change.

Fixes: drops unknown garment ids and out-of-vocabulary tags, clamps scores to 0–1,
normalizes temp_c to [lo, hi] and makes it consistent with temperature tags (deriving
one from the other if missing), cleans palette and substitutions, dedupes ids.

Rejects: incomplete looks (needs top + bottom or a dress, plus shoes), two items in an
exclusive slot (shoes, bottom, dress, bag), no valid occasion, no temperature information,
pairings that never work (pairing.py) and duplicates (same garment set ignoring accessories).
"""

from __future__ import annotations

from collections import Counter

from .common import (
    EXTRAS,
    get_logger,
    slugify,
    temperature_bands,
    vocabulary,
)
from .pairing import for_workouts, pairing_problems, swap_works, workout_only
from .schemas import normalize_hex
from .warmth import comfortable_range

log = get_logger("validate")

EXCLUSIVE_SLOTS = {"shoes": 1, "bottom": 1, "dress": 1, "bag": 1, "umbrella": 1}
IGNORED_FOR_DEDUPE = set(EXTRAS)
DERIVED_RANGE_LIMITS = (-15.0, 38.0)  # clamp open-ended bands when deriving temp_c from tags
SCORE_KEYS = ("comfort", "style", "versatility")
DEFAULT_SCORE = 0.5


def bands_for_range(lo: float, hi: float, bands: dict[str, tuple[float, float]]) -> list[str]:
    """Bands whose [band_lo, band_hi) interval overlaps [lo, hi]. A zero-width range picks its band."""
    if lo == hi:
        return [b for b, (blo, bhi) in bands.items() if blo <= lo < bhi]
    return [b for b, (blo, bhi) in bands.items() if lo < bhi and hi > blo]


def range_for_bands(tags: list[str], bands: dict[str, tuple[float, float]]) -> list[float]:
    lo = min(bands[t][0] for t in tags)
    hi = max(bands[t][1] for t in tags)
    return [max(lo, DERIVED_RANGE_LIMITS[0]), min(hi, DERIVED_RANGE_LIMITS[1])]


def _num(v) -> float | None:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if f == f else None  # NaN guard


def validate_outfit(o: dict, garments: dict[str, dict], vocab: dict[str, list[str]],
                    bands: dict[str, tuple[float, float]]) -> tuple[dict | None, list[str], list[str]]:
    """Return (clean_outfit_or_None, fixes, reject_reasons)."""
    fixes: list[str] = []
    rejects: list[str] = []
    if not isinstance(o, dict):
        return None, [], ["not an object"]

    # --- garments
    raw_ids = o.get("garments") if isinstance(o.get("garments"), list) else []
    ids: list[str] = []
    for gid in raw_ids:
        if gid not in garments:
            fixes.append(f"dropped unknown garment '{gid}'")
        elif gid in ids:
            fixes.append(f"dropped repeated garment '{gid}'")
        else:
            ids.append(gid)
    cats = Counter(garments[g].get("category") for g in ids)
    for slot, limit in EXCLUSIVE_SLOTS.items():
        if cats[slot] > limit:
            rejects.append(f"{cats[slot]} items in exclusive slot '{slot}'")
    has_body = cats["dress"] >= 1 or (cats["top"] >= 1 and cats["bottom"] >= 1)
    if not has_body:
        rejects.append("incomplete: needs top + bottom or a dress")
    if cats["shoes"] < 1:
        rejects.append("incomplete: no shoes")
    pieces = [garments[g] for g in ids]
    rejects += pairing_problems(pieces)

    # --- facets
    raw_facets = o.get("facets") if isinstance(o.get("facets"), dict) else {}
    facets: dict[str, list[str]] = {}
    for k in raw_facets:
        if k not in vocab:
            fixes.append(f"dropped unknown facet '{k}'")
    for k, allowed in vocab.items():
        vals = raw_facets.get(k) or []
        if isinstance(vals, str):
            vals = [vals]
        kept = []
        for v in vals:
            v2 = v.strip().lower() if isinstance(v, str) else v
            if v2 in allowed and v2 not in kept:
                kept.append(v2)
            elif v2 not in allowed:
                fixes.append(f"dropped {k} tag '{v}'")
        facets[k] = kept
    if not facets.get("occasion"):
        rejects.append("no valid occasion tag")
    elif workout_only(pieces):
        active = for_workouts(facets)
        if active is None:
            rejects.append("leggings outside a workout")
        elif active != facets:
            fixes.append("leggings: only for an active day")
            facets = active

    # --- temperature: temp_c <-> tags
    temp = o.get("temp_c")
    nums = [_num(x) for x in temp] if isinstance(temp, list) else []
    nums = [x for x in nums if x is not None]
    temp_c: list[float] | None = None
    if len(nums) >= 2:
        temp_c = [min(nums[0], nums[1]), max(nums[0], nums[1])]
        if len(nums) != 2 or nums[0] > nums[1]:
            fixes.append("normalized temp_c to [lo, hi]")
    elif len(nums) == 1:
        temp_c = [nums[0], nums[0]]
        fixes.append("temp_c had one value; used it as both bounds")
    tags = facets.get("temperature", [])
    if temp_c is None and tags:
        temp_c = range_for_bands(tags, bands)
        fixes.append(f"derived temp_c {temp_c} from temperature tags")
    if temp_c is None:
        rejects.append("no temperature range or tags")
    else:
        wider = comfortable_range(temp_c, pieces)
        if wider != temp_c:
            fixes.append(f"temp_c {temp_c} -> {wider}: what the pieces can take")
            temp_c, tags = wider, []
        derived = bands_for_range(temp_c[0], temp_c[1], bands)
        order = list(bands)
        derived.sort(key=order.index)
        if not tags:
            fixes.append(f"derived temperature tags {derived} from temp_c")
        elif set(derived) != set(tags):
            fixes.append(f"temperature tags {tags} -> {derived} to match temp_c {temp_c}")
        facets["temperature"] = derived
        temp_c = [round(temp_c[0], 1), round(temp_c[1], 1)]
        temp_c = [int(t) if t == int(t) else t for t in temp_c]

    # --- scores
    raw_scores = o.get("scores") if isinstance(o.get("scores"), dict) else {}
    scores = {}
    for k in SCORE_KEYS:
        v = _num(raw_scores.get(k))
        if v is None:
            fixes.append(f"missing score '{k}' set to {DEFAULT_SCORE}")
            v = DEFAULT_SCORE
        elif v < 0 or v > 1:
            fixes.append(f"clamped score '{k}' {v}")
            v = min(1.0, max(0.0, v))
        scores[k] = round(v, 2)

    # --- palette
    palette = []
    for c in o.get("palette") or []:
        hx = normalize_hex(c)
        if hx and hx not in palette:
            palette.append(hx)
        elif not hx:
            fixes.append(f"dropped palette value '{c}'")
    if not palette and ids:
        for g in ids:
            for c in (garments[g].get("colors") or [])[:1]:
                hx = normalize_hex(c.get("hex"))
                if hx and hx not in palette:
                    palette.append(hx)
        if palette:
            fixes.append("derived palette from garment colors")

    # --- substitutions
    subs = []
    for s in o.get("substitutions") or []:
        if not isinstance(s, dict) or s.get("replace") not in ids:
            fixes.append("dropped substitution for a garment not in the outfit")
            continue
        target_cat = garments[s["replace"]].get("category")
        alts = [a for a in (s.get("with") or [])
                if a in garments and a not in ids and garments[a].get("category") == target_cat
                and swap_works(ids, s["replace"], a, garments)]
        if len(alts) != len(s.get("with") or []):
            fixes.append(f"dropped invalid alternatives for '{s['replace']}'")
        if alts:
            subs.append({"replace": s["replace"], "with": alts})

    name = str(o.get("name") or "").strip()
    oid = slugify(str(o.get("id") or name or "outfit"))
    if not name:
        name = oid.replace("-", " ").title()
        fixes.append("derived name from id")
    note = str(o.get("note") or "").strip()

    if rejects:
        return None, fixes, rejects
    clean = {
        "id": oid,
        "name": name,
        "garments": ids,
        "facets": facets,
        "temp_c": temp_c,
        "palette": palette,
        "scores": scores,
        "substitutions": subs,
        "note": note,
    }
    return clean, fixes, []


HOME_OCCASIONS = {"home", "lounge", "wfh"}


def check_layers(o: dict, garments: dict[str, dict], bands: dict[str, tuple[float, float]]) -> tuple[list[str], list[str]]:
    """Layering rules for new looks: (fixes, reject reasons). Without outerwear a look isn't for
    cold weather, so its range is raised, unless it is only worn at home."""
    cats = Counter(garments[g].get("category") for g in o["garments"])
    rejects = [f"{cats[c]} pieces of {c}" for c, most in (("top", 2), ("outerwear", 1)) if cats[c] > most]
    if sum(garments[g].get("category") == "top" and garments[g].get("layer") == "mid" for g in o["garments"]) > 1:
        rejects.append("two mid layers")
    fixes: list[str] = []
    coat_below = bands["cold"][1] if "cold" in bands else None
    at_home = set(o["facets"].get("occasion", [])) <= HOME_OCCASIONS
    if coat_below is None or cats["outerwear"] or at_home:
        return fixes, rejects
    lo, hi = o["temp_c"]
    if hi <= coat_below:
        rejects.append("cold weather without outerwear")
    elif lo < coat_below:
        o["temp_c"] = [int(coat_below) if coat_below == int(coat_below) else coat_below, hi]
        o["facets"]["temperature"] = bands_for_range(*o["temp_c"], bands)
        fixes.append(f"no outerwear: not for below {coat_below:g} °C")
    return fixes, rejects


def dedupe_key(outfit: dict, garments: dict[str, dict]) -> frozenset:
    return frozenset(g for g in outfit["garments"] if garments[g].get("category") not in IGNORED_FOR_DEDUPE)


def validate_all(raw: list[dict], garments_list: list[dict], vocab: dict[str, list[str]] | None = None,
                 bands: dict[str, tuple[float, float]] | None = None,
                 existing: list[dict] | None = None, layering: bool = False) -> tuple[list[dict], list[dict]]:
    """Validate a list of outfits. Returns (kept, report_rows).

    `existing` outfits (already valid) count for duplicate detection and id uniqueness
    but are not returned; used when testing hypothetical purchases. `layering` also applies the
    layering rules: for new looks only, so looks the user already has are never dropped by them.
    """
    vocab = vocab if vocab is not None else vocabulary()
    bands = bands if bands is not None else temperature_bands()
    garments = {g["id"]: g for g in garments_list}
    seen: dict[frozenset, str] = {dedupe_key(o, garments): o["id"] for o in existing or [] if
                                  all(g in garments for g in o["garments"])}
    used_ids = {o["id"] for o in existing or []}
    kept, report = [], []
    for i, o in enumerate(raw):
        label = (o.get("id") or o.get("name") or f"#{i}") if isinstance(o, dict) else f"#{i}"
        clean, fixes, rejects = validate_outfit(o, garments, vocab, bands)
        if clean is not None and layering:
            more, layer_rejects = check_layers(clean, garments, bands)
            fixes += more
            if layer_rejects:
                rejects, clean = layer_rejects, None
        if clean is not None:
            key = dedupe_key(clean, garments)
            if key in seen:
                rejects = [f"duplicate of '{seen[key]}'"]
                clean = None
        if clean is None:
            report.append({"id": label, "status": "rejected", "reasons": rejects, "fixes": fixes})
            continue
        base, n = clean["id"], 2
        while clean["id"] in used_ids:
            clean["id"] = f"{base}-{n}"
            n += 1
        if clean["id"] != base:
            fixes.append(f"renamed id to '{clean['id']}' (duplicate id)")
        used_ids.add(clean["id"])
        seen[dedupe_key(clean, garments)] = clean["id"]
        kept.append(clean)
        report.append({"id": clean["id"], "status": "fixed" if fixes else "kept", "reasons": [], "fixes": fixes})
    return kept, report
