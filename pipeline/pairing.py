"""Pairings that never work, whatever the model says (no AI). Checked on every look, new or old.

- Leggings are for working out: such a look is only for an active day.
- Gym bottoms go with sneakers or other sporty shoes, not flats, loafers or dressy boots.
- A puffer vest doesn't go with a dress.
- A cardigan or sweater doesn't go over wide sleeves. For a dress whose sleeves aren't labelled
  yet, assume they might be wide.
"""

from __future__ import annotations

import re

WORKOUT_OCCASION = "active"

_LEGGINGS = re.compile(r"\b(leggings?|tights|yoga pants|track ?pants|athletic (\w+ )?(pants|joggers))\b")
_GYM = re.compile(r"\b(athletic|gym|running|workout|yoga)\b")
_SPORT_SHOES = re.compile(r"\b(sneakers?|trainers?|running|hiking|tennis|athletic|gym)\b")
_VEST = re.compile(r"\b(vest|gilet)\b")
_PUFFER = re.compile(r"\b(puffer|quilted|padded|down)\b")


def _text(g: dict, *keys: str) -> str:
    return " ".join(str(g.get(k) or "") for k in keys or ("subcategory", "name")).lower()


def is_leggings(g: dict) -> bool:
    """Also under the names the labelling model gives them, such as "athletic joggers"."""
    return g.get("category") == "bottom" and bool(_LEGGINGS.search(_text(g)))


def is_gym_bottom(g: dict) -> bool:
    return is_leggings(g) or (g.get("category") == "bottom" and bool(_GYM.search(_text(g))))


def is_dressy_shoe(g: dict) -> bool:
    if g.get("category") != "shoes" or not (g.get("subcategory") or g.get("styles")):
        return False  # not labelled: can't tell
    return "sporty" not in (g.get("styles") or []) and not _SPORT_SHOES.search(_text(g))


def is_puffer_vest(g: dict) -> bool:
    return bool(_VEST.search(_text(g)) and _PUFFER.search(_text(g, "subcategory", "name", "texture")))


def workout_only(pieces: list[dict]) -> bool:
    return any(is_leggings(g) for g in pieces)


def pairing_problems(pieces: list[dict]) -> list[str]:
    out = []
    dresses = [g for g in pieces if g.get("category") == "dress"]
    if any(is_gym_bottom(g) for g in pieces) and any(is_dressy_shoe(g) for g in pieces):
        out.append("gym clothes with shoes that aren't sporty")
    if dresses and any(is_puffer_vest(g) for g in pieces):
        out.append("puffer vest with a dress")
    knits = [g for g in pieces if g.get("category") == "top" and g.get("layer") == "mid"]
    under = [g for g in pieces if g.get("category") in ("top", "dress")]
    if any(k is not u and u.get("sleeves") == "wide" for k in knits for u in under):
        out.append("cardigan or sweater over wide sleeves")
    elif knits and any(not d.get("sleeves") for d in dresses):
        out.append("cardigan or sweater over a dress whose sleeves aren't labelled")
    return out


def swap_works(ids: list[str], old: str, new: str, garments: dict[str, dict]) -> bool:
    """Whether the look still goes together with `new` instead of `old`."""
    swapped = [garments[new if g == old else g] for g in ids if g in garments or g == old]
    return not pairing_problems(swapped)


def for_workouts(facets: dict) -> dict | None:
    """The facets of a leggings look: only the active day stays, or None if it isn't for one."""
    if WORKOUT_OCCASION not in (facets.get("occasion") or []):
        return None
    return {**facets, "occasion": [WORKOUT_OCCASION]}
