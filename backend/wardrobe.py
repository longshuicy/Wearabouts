"""Turn database rows into the JSON shapes the web app reads."""

from __future__ import annotations

from typing import Any

from sqlmodel import Session, select

from pipeline.common import DATA_VERSION, load_facets, load_occasions, load_preferences, load_wear_rules, temperature_bands
from pipeline.handmade import clashes, derive, missing
from pipeline.pairing import for_workouts, label_check, pairing_problems, swap_works, workout_only
from pipeline.types import type_names, type_of
from pipeline.validate_outfits import bands_for_range
from pipeline.warmth import comfortable_range

from .models import Analysis, Garment, Outfit, PlannerState
from .storage import media_url


# Shown until the AI (or you) fills a label in, so the web app never sees a missing field.
LABEL_DEFAULTS: dict[str, Any] = {
    "name": "New piece", "category": None, "subcategory": "", "wear_group": None, "colors": [],
    "pattern": None, "texture": None, "silhouette": None, "sleeves": None, "length": None, "styles": [], "formality": None, "warmth": None,
    "seasons": [], "layer": None, "occasions": [], "material": None, "comfort": None, "care": None,
}


def garment_json(g: Garment, enhance_on: bool = False) -> dict[str, Any]:
    """Labels merged with user fields (user wins), plus image URL and status. The enhanced
    cut-out is shown when enhancement is on in Settings and not turned off for this piece."""
    merged = {**g.inferred, **g.user_fields}
    for key, default in LABEL_DEFAULTS.items():
        if merged.get(key) is None:
            merged[key] = default
    use_enhanced = enhance_on and bool(g.enhanced_hash) and g.image_settings.get("enhance", True) is not False
    image = media_url(g.id, g.enhanced_hash, enhanced=True) if use_enhanced else media_url(g.id, g.image_hash)
    return {
        **merged,
        "type": type_of({**merged, "user_set": list(g.user_fields)}),
        "label_check": label_check({**merged, "user_set": list(g.user_fields)}),
        "id": g.id,
        "image": image,
        "basic_image": media_url(g.id, g.image_hash),
        "status": g.status,
        "reviewed": g.reviewed,
        "user_set": sorted(g.user_fields),
        "error": g.error,
        "image_settings": {k: v for k, v in g.image_settings.items()
                           if k in ("rotate", "no_clean", "light", "enhance", "enhance_note", "enhance_look")},
        "rotate_home": g.image_settings.get("_rotate_home", g.image_settings.get("rotate") or 0),
        "enhanced": use_enhanced,
        "enhance_status": g.enhance_status,
        "enhance_error": g.enhance_error,
    }


def garment_out(session: Session, g: Garment) -> dict[str, Any]:
    from .ai_settings import enhance_on

    return garment_json(g, enhance_on(session))


def list_garments(session: Session) -> list[dict[str, Any]]:
    from .ai_settings import enhance_on

    on = enhance_on(session)
    rows = session.exec(select(Garment).order_by(Garment.position, Garment.id)).all()
    return [garment_json(g, on) for g in rows]


def list_outfits(session: Session) -> list[dict[str, Any]]:
    rows = session.exec(select(Outfit).order_by(Outfit.position, Outfit.id)).all()
    garments = {g.id: garment_json(g) for g in session.exec(select(Garment)).all()}
    return [o for o in (wearable({**r.data, "id": r.id}, garments) for r in rows) if o]


def wearable(o: dict[str, Any], garments: dict[str, dict]) -> dict[str, Any] | None:
    """The look as shown, or None for a pairing that never works. Looks made before these rules
    are only hidden here; the next build drops them."""
    pieces = [garments[g] for g in o.get("garments", []) if g in garments]
    if o.get("handmade"):
        return handmade_out(o, pieces)
    if pairing_problems(pieces):
        return None
    subs = [{**s, "with": [a for a in s.get("with") or []
                           if a in garments and swap_works(o["garments"], s["replace"], a, garments)]}
            for s in o.get("substitutions") or [] if s.get("replace") in garments]
    o = {**o, "substitutions": [s for s in subs if s["with"]]}
    if len(temp := o.get("temp_c") or []) == 2 and (wider := comfortable_range(temp, pieces)) != temp:
        o = {**o, "temp_c": wider,
             "facets": {**(o.get("facets") or {}), "temperature": bands_for_range(*wider, temperature_bands())}}
    if not workout_only(pieces):
        return o
    facets = for_workouts(o.get("facets") or {})
    return {**o, "facets": facets, "workout_only": True} if facets else None


def handmade_out(o: dict[str, Any], pieces: list[dict]) -> dict[str, Any]:
    """A look the user made: always shown. Its tags follow the pieces as they are labelled now, and
    what is odd about it is only said. `complete`: can be worn as it is, so it may be planned."""
    occasions = (o.get("facets") or {}).get("occasion") or []
    lacking = missing(pieces)
    return {**o, **derive(pieces, occasions), "problems": [*lacking, *clashes(pieces, occasions)],
            "complete": not lacking, "workout_only": workout_only(pieces)}


def get_analysis(session: Session) -> dict[str, Any] | None:
    row = session.get(Analysis, 1)
    if not row:
        return None
    return {**row.data, "version": DATA_VERSION, "stale": row.stale, "computed_at": row.computed_at.isoformat()}


def app_config() -> dict[str, Any]:
    """Vocabulary and preferences: config/*.yaml, same shape the export step wrote to config.json."""
    return {
        "version": DATA_VERSION,
        **load_facets(),
        **load_occasions(),
        **load_wear_rules(),
        "types": type_names(),
        "preferences": load_preferences(),
    }


def planner_json(row: PlannerState | None) -> dict[str, Any]:
    if not row:
        return {"state": None, "revision": 0, "updated_at": None}
    return {"state": row.state, "revision": row.revision, "updated_at": row.updated_at.isoformat()}
