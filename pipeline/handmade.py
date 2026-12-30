"""Looks the user puts together by hand (no AI): what is odd about them, tags worked out from the
pieces, and which pieces would go with the rest.

The rules are the ones AI looks must pass (pairing.py), but here they only advise: the user decides.
"""

from __future__ import annotations

import colorsys
from collections import Counter

from .common import EXTRAS, temperature_bands
from .pairing import is_cardigan, is_leggings, pairing_problems
from .schemas import normalize_hex
from .validate_outfits import bands_for_range
from .warmth import comfortable_range, warmest

UNKNOWN_RANGE = [7, 20]  # no warmth labelled
_LOWEST = ((2, 15), (3, 10), (4, 7), (5, 5), (6, 3), (8, 0))  # warmth of tops, dress and coat together -> °C
_ONE = {"bottom": "bottoms", "dress": "dresses", "shoes": "pairs of shoes", "outerwear": "coats or jackets",
        "bag": "bags", "umbrella": "umbrellas"}


def _cats(pieces: list[dict]) -> Counter:
    return Counter(g.get("category") for g in pieces)


def missing(pieces: list[dict]) -> list[str]:
    """What the look still needs to be worn as it is."""
    cats = _cats(pieces)
    out = []
    if not cats["dress"]:
        if not cats["top"] and not cats["bottom"]:
            out.append("no clothes yet: a top and a bottom, or a dress")
        elif not cats["top"]:
            out.append("no top")
        elif not cats["bottom"]:
            out.append("no bottom")
    if not cats["shoes"]:
        out.append("no shoes")
    return out


def clashes(pieces: list[dict], occasions: list[str] | None = None) -> list[str]:
    """Pieces that don't go together, by the rules for AI looks."""
    cats = _cats(pieces)
    out = [f"{cats[c]} {name}" for c, name in _ONE.items() if cats[c] > 1]
    if cats["top"] > 2:
        out.append(f"{cats['top']} tops")
    pairs = pairing_problems(pieces)
    out += pairs
    if sum(g.get("category") == "top" and g.get("layer") == "mid" for g in pieces) > 1 and not any(
            p in ("a sweater or hoodie over another", "two cardigans") for p in pairs):
        out.append("two mid layers")
    if set(occasions or []) - {"active"} and any(is_leggings(g) for g in pieces):
        out.append("leggings outside a workout")
    return out


def temp_range(pieces: list[dict]) -> list[float]:
    """The temperatures the look suits, from how warm its pieces are."""
    upper = [g for g in pieces if g.get("category") in ("top", "dress")]
    coats = [g for g in pieces if g.get("category") == "outerwear"]
    if not upper or any(not g.get("warmth") for g in [*upper, *coats]):
        return list(UNKNOWN_RANGE)
    total = sum(g["warmth"] for g in [*upper, *coats])
    lo = next((t for most, t in _LOWEST if total <= most), -5)
    if coats:
        hi = 20 if total <= 4 else 16 if total <= 6 else 12 if total <= 8 else 8
    else:
        lo = max(lo, 7)  # colder than this needs a coat
        hi = warmest(pieces) or 15
    return comfortable_range([lo, max(hi, lo + 5)], pieces)


def _hue(g: dict) -> str | None:
    """neutral, or a rough colour family, of the main colour."""
    hx = next((h for c in (g.get("colors") or [])[:1] if (h := normalize_hex(c.get("hex")))), None)
    if hx is None:
        return None
    r, gr, b = (int(hx[i:i + 2], 16) / 255 for i in (1, 3, 5))
    h, light, s = colorsys.rgb_to_hls(r, gr, b)
    return "neutral" if s < 0.22 or light < 0.16 or light > 0.92 else f"hue{int(h * 6 + 0.5) % 6}"


def derive(pieces: list[dict], occasions: list[str]) -> dict:
    """facets, temp_c, palette and scores for the look, in the shape AI looks have."""
    temp = [int(t) if t == int(t) else t for t in temp_range(pieces)]
    cats = _cats(pieces)
    clothes = [g for g in pieces if g.get("category") not in EXTRAS]
    formality = [g["formality"] for g in clothes if g.get("formality")]
    level = sum(formality) / len(formality) if formality else 2
    styles = [s for s, _ in Counter(s for g in clothes for s in g.get("styles") or []).most_common(2)]
    hues = {h for g in clothes if (h := _hue(g))} - {"neutral"}
    weather = ["dry"]
    if cats["outerwear"]:
        weather.append("windy")
    if cats["umbrella"] or any(g.get("category") == "outerwear" and "rain" in f"{g.get('name')} {g.get('subcategory')}".lower() for g in pieces):
        weather.append("rainy")
    if cats["outerwear"] or any(is_cardigan(g) for g in pieces):
        weather.append("temperature-swing")
    palette = list(dict.fromkeys(h for g in clothes for c in (g.get("colors") or [])[:1] if (h := normalize_hex(c.get("hex")))))
    return {
        "facets": {
            "occasion": list(occasions),
            "temperature": bands_for_range(*temp, temperature_bands()),
            "weather": weather,
            "palette": ["colorful" if len(hues) > 1 else "neutral"] if clothes else [],
            "style": styles,
            "effort": ["grab-and-go" if level < 2 else "everyday" if level < 3.2 else "dressed-up"],
        },
        "temp_c": temp,
        "palette": palette[:4],
        "scores": {"comfort": 0.6, "style": 0.6, "versatility": 0.5},
        "substitutions": [],
    }


def suggest_occasions(pieces: list[dict]) -> list[str]:
    """Occasions every piece is labelled for (up to three), or else the most common ones."""
    lists = [g.get("occasions") or [] for g in pieces if g.get("occasions") and g.get("category") not in EXTRAS]
    if not lists:
        return []
    if any(is_leggings(g) for g in pieces):
        return ["active"]
    count = Counter(x for li in lists for x in li)
    shared = [x for x in lists[0] if count[x] == len(lists)]
    return (shared or [x for x, _ in count.most_common(2)])[:3]


def matches(pieces: list[dict], garments: list[dict], occasions: list[str] | None = None,
            instead_of: dict | None = None) -> list[dict]:
    """Every other piece, the best to add first: {id, problems}. `pieces` is the rest of the look;
    `instead_of` is the piece being swapped, whose warmth is a guide."""
    have = {g["id"] for g in pieces} | ({instead_of["id"]} if instead_of else set())
    known = Counter(clashes(pieces, occasions))
    clothes = [g for g in pieces if g.get("category") not in EXTRAS]
    formality = [g["formality"] for g in clothes if g.get("formality")]
    styles = {s for g in clothes for s in g.get("styles") or []}
    wanted = set(occasions or suggest_occasions(clothes))
    hues = {h for g in clothes if (h := _hue(g))} - {"neutral"}
    patterned = any(g.get("pattern") not in (None, "", "solid", "textured") for g in clothes)
    warmths = [g["warmth"] for g in ([instead_of] if instead_of else clothes) if g.get("warmth")]

    def score(g: dict, odd: list[str]) -> float:
        s = -5.0 * len(odd)
        if formality and g.get("formality"):
            s -= 0.8 * abs(g["formality"] - sum(formality) / len(formality))
        if styles:
            s += 0.5 * len(styles & set(g.get("styles") or []))
        if wanted:
            s += 1.5 * len(wanted & set(g.get("occasions") or [])) / len(wanted)
        if warmths and g.get("warmth"):
            s -= 0.5 * abs(g["warmth"] - sum(warmths) / len(warmths))
        hue = _hue(g)
        if hues and hue not in (None, "neutral", *hues):
            s -= 0.8
        if patterned and g.get("pattern") not in (None, "", "solid", "textured"):
            s -= 1.2
        return s

    out = []
    for g in garments:
        if g["id"] in have:
            continue
        odd = list((Counter(clashes([*pieces, g], occasions)) - known).elements())
        out.append((score(g, odd), {"id": g["id"], "problems": odd}))
    return [m for _, m in sorted(out, key=lambda x: (-x[0], x[1]["id"]))]
