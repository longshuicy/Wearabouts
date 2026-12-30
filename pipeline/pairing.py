"""Pairings that never work, whatever the model says (no AI). Checked on every look, new or old.

- Leggings are for working out: such a look is only for an active day.
- Leggings don't go with a cropped top: by its length label, or its other labels when that is missing.
- Gym bottoms, sweatpants, joggers and any other bottom in a sporty style go with sneakers or other sporty shoes, not flats, loafers or dressy boots.
- A dress doesn't go with sneakers, hiking boots or other sporty shoes, nor with crocs.
- A puffer vest doesn't go with a dress.
- A cardigan or sweater doesn't go over wide sleeves. For a dress whose sleeves aren't labelled
  yet, assume they might be wide.
- One pullover at a time: no sweater, sweatshirt or hoodie over another, and no two cardigans. This
  goes by what the piece is called too, because a sweater labelled "base" still doesn't fit under one.
- A dress is worn without a bottom, and the only top that goes with it is a cardigan. Tights are an
  accessory, not a bottom, so they do go under one; athletic tights are leggings.

`label_check` finds labels that contradict a piece's own name, since the rules depend on them.
"""

from __future__ import annotations

import re

WORKOUT_OCCASION = "active"

_LEGGINGS = re.compile(r"\b(leggings?|tights|yoga pants|track ?pants|athletic (\w+ )?(pants|joggers))\b")
_TIGHTS = re.compile(r"\b(tights|stockings|pantyhose)\b")
_GYM = re.compile(r"\b(athletic|gym|running|workout|yoga|sweatpants|joggers?|bike shorts)\b")
_CROPPED = re.compile(r"\b(crop|cropped|bralette|sports bra)\b")
_SPORT_SHOES = re.compile(r"\b(sneakers?|trainers?|running|hiking|hikers?|trail|tennis|athletic|gym)\b")
_CROCS = re.compile(r"\bcrocs?\b")
_VEST = re.compile(r"\b(vest|gilet)\b")
_PULLOVER = re.compile(r"\b(sweath?ers?|sweatshirts?|hoodies?|pullovers?|jumpers?)\b")
_CARDIGAN = re.compile(r"\b(cardigans?|shrugs?|boleros?)\b")
_DRESS = re.compile(r"\b(dress(es)?(?! (shirt|pants|trousers|shoes?|boots?|socks?))|jumpsuit|romper|gown)\b")
_TOP = re.compile(r"\b(t-?shirt|tee|shirt|blouse|tank top|top|sweath?er|sweatshirt|hoodie|cardigan|pullover)\b")
_EXTRAS = {  # what it is: the last word
    "accessory": re.compile(r"\b(scarf|belt|hat|beanie|gloves|sunglasses)$"),
    "jewelry": re.compile(r"\b(necklace|bracelet|earrings|brooch|watch)$"),
    "bag": re.compile(r"\b(tote|purse|bag|handbag|backpack|clutch)$"),
    "umbrella": re.compile(r"\bumbrella$"),
}
_PUFFER = re.compile(r"\b(puffer|quilted|padded|down)\b")


def _text(g: dict, *keys: str) -> str:
    return " ".join(str(g.get(k) or "") for k in keys or ("subcategory", "name")).lower()


def is_leggings(g: dict) -> bool:
    """Also under the names the labelling model gives them, such as "athletic joggers"."""
    return g.get("category") == "bottom" and bool(_LEGGINGS.search(_text(g)))


def is_tights(g: dict) -> bool:
    """Worn under a dress or skirt. Those labelled as a bottom are leggings."""
    return g.get("category") == "accessory" and bool(_TIGHTS.search(_text(g)))


def is_gym_bottom(g: dict) -> bool:
    return is_leggings(g) or (g.get("category") == "bottom" and (
        "sporty" in (g.get("styles") or []) or bool(_GYM.search(_text(g)))))


def is_dressy_shoe(g: dict) -> bool:
    if g.get("category") != "shoes" or not (g.get("subcategory") or g.get("styles")):
        return False  # not labelled: can't tell
    return "sporty" not in (g.get("styles") or []) and not _SPORT_SHOES.search(_text(g))


def is_sporty_shoe(g: dict) -> bool:
    return g.get("category") == "shoes" and (
        "sporty" in (g.get("styles") or []) or bool(_SPORT_SHOES.search(_text(g)) or _CROCS.search(_text(g))))


def is_puffer_vest(g: dict) -> bool:
    return bool(_VEST.search(_text(g)) and _PUFFER.search(_text(g, "subcategory", "name", "texture")))


def is_cropped(g: dict) -> bool:
    if g.get("category") != "top":
        return False
    if g.get("length"):
        return g["length"] == "cropped"
    return bool(_CROPPED.search(_text(g, "subcategory", "name", "silhouette")))


def is_cardigan(g: dict) -> bool:
    return g.get("category") == "top" and bool(_CARDIGAN.search(_text(g)))


def is_pullover(g: dict) -> bool:
    """A sweater, sweatshirt or hoodie, unless the user said themselves that it is a base layer."""
    if g.get("category") != "top" or is_cardigan(g):
        return False
    if g.get("layer") == "base" and "layer" in (g.get("user_set") or []):
        return False
    return bool(_PULLOVER.search(_text(g)))


def label_check(g: dict) -> dict | None:
    """A label that contradicts the piece's name: {field, sounds_like, value}, where `value` is the
    label that would fit. None when they agree, or when the user set that label themselves."""
    mine = g.get("user_set") or []
    name, category = _text(g, "name"), g.get("category")
    if category and "category" not in mine:
        what = name.split(" with ")[0].strip()
        for value, words in _EXTRAS.items():
            if category != value and (found := words.search(what)):
                return {"field": "category", "sounds_like": found.group(), "value": value}
        if (category == "bottom" and _TIGHTS.search(what) and not _GYM.search(_text(g))
                and "sporty" not in (g.get("styles") or [])):
            return {"field": "category", "sounds_like": "pair of tights", "value": "accessory"}
        if category in ("top", "bottom") and _DRESS.search(name):
            return {"field": "category", "sounds_like": "dress", "value": "dress"}
        if category == "dress" and _TOP.search(name) and not _DRESS.search(name):
            return {"field": "category", "sounds_like": "top", "value": "top"}
    if category == "top" and g.get("layer") == "base" and "layer" not in mine:
        if is_cardigan(g):
            return {"field": "layer", "sounds_like": "cardigan", "value": "mid"}
        if is_pullover(g):
            return {"field": "layer", "sounds_like": "sweater", "value": "mid"}
    return None


def workout_only(pieces: list[dict]) -> bool:
    return any(is_leggings(g) for g in pieces)


def pairing_problems(pieces: list[dict]) -> list[str]:
    out = []
    dresses = [g for g in pieces if g.get("category") == "dress"]
    if any(is_gym_bottom(g) for g in pieces) and any(is_dressy_shoe(g) for g in pieces):
        out.append("gym clothes with shoes that aren't sporty")
    if any(is_leggings(g) for g in pieces) and any(is_cropped(g) for g in pieces):
        out.append("leggings with a cropped top")
    if dresses and any(is_sporty_shoe(g) for g in pieces):
        out.append("a dress with sneakers, hiking boots or other sporty shoes")
    if dresses and any(is_puffer_vest(g) for g in pieces):
        out.append("puffer vest with a dress")
    if sum(is_pullover(g) for g in pieces) > 1:
        out.append("a sweater or hoodie over another")
    if sum(is_cardigan(g) for g in pieces) > 1:
        out.append("two cardigans")
    if dresses and any(g.get("category") == "bottom" for g in pieces):
        out.append("a bottom with a dress")
    if dresses and any(g.get("category") == "top" and not is_cardigan(g) for g in pieces):
        out.append("a top other than a cardigan with a dress")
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
