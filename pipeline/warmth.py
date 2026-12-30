"""How warm a day a look can take, from its pieces (no AI).

Models play safe: they give a tee with shorts one narrow band, often "mild". This widens the range
upwards where the pieces allow it, and never makes a look colder. Looks with outerwear, or with a
piece whose warmth isn't labelled, keep the range they have. Tights are for mild days at most.
"""

from __future__ import annotations

import re

from .pairing import is_tights

HOT, WARM, MILD = 35, 26, 20  # °C, "feels like"
_SHORTS = re.compile(r"\bshorts\b")
_BOOTS = re.compile(r"\b(boots?|booties)\b")


def _text(g: dict) -> str:
    return f"{g.get('subcategory') or ''} {g.get('name') or ''}".lower()


def warmest(pieces: list[dict]) -> int | None:
    """The highest temperature the look is still comfortable in, or None when that can't be told."""
    body = [g for g in pieces if g.get("category") in ("top", "dress", "bottom")]
    upper = [g for g in body if g["category"] != "bottom"]
    if not upper or any(g.get("category") == "outerwear" for g in pieces) or any(not g.get("warmth") for g in body):
        return None
    if len(upper) == 1 and upper[0]["warmth"] <= 2 and upper[0].get("layer") != "mid":
        summery = all(g["warmth"] <= 2 and "summer" in (g.get("seasons") or []) for g in body)
        boots = any(g.get("category") == "shoes" and _BOOTS.search(_text(g)) for g in pieces)
        if any(is_tights(g) for g in pieces):
            return MILD
        return HOT if summery and not boots else WARM
    return MILD if all(g["warmth"] <= 3 for g in upper) else None


def comfortable_range(temp_c: list[float], pieces: list[dict]) -> list[float]:
    """`temp_c` widened to what the pieces can take. Summery looks with shorts also start at warm."""
    lo, hi = temp_c
    top = warmest(pieces)
    if top is None:
        return [lo, hi]
    hi = max(hi, top)
    if top == HOT and any(g.get("category") == "bottom" and _SHORTS.search(_text(g)) for g in pieces):
        lo = max(lo, MILD)
    return [lo, hi]
