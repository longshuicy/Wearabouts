"""JSON schemas for structured LLM output, plus normalizers that coerce model output
(from any provider) into the data contracts.

Structured-output schemas may not use numeric/string/array-length constraints, so ranges
(1–5, 0–1, two-element temp_c) are enforced by the normalizers and validate_outfits.
"""

from __future__ import annotations

import re
from typing import Any

from .common import CATEGORIES, LAYERS, LENGTHS, SEASONS, SLEEVES

HEX_RE = re.compile(r"^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$")


def upright_schema() -> dict:
    return _obj({
        "item": {"type": "string"},
        "evidence": {"type": "string"},
        "kind": {"type": "string", "enum": ["clothing", "shoes", "other"]},
        "upright": {"type": "string", "enum": ["A", "B", "C", "D", "unclear"]},
    })


def _obj(props: dict, required: list[str] | None = None) -> dict:
    return {
        "type": "object",
        "properties": props,
        "required": required if required is not None else list(props),
        "additionalProperties": False,
    }


def _str_enum(values: list[str]) -> dict:
    return {"type": "string", "enum": list(values)}


def _arr(items: dict) -> dict:
    return {"type": "array", "items": items}


# --------------------------------------------------------------------------- garments


def garment_schema(styles: list[str], occasions: list[str]) -> dict:
    """Inferred garment fields. id/material/comfort/care/image are not inferred."""
    return _obj({
        "name": {"type": "string", "description": "Short natural name, e.g. 'Ivory silk blouse'"},
        "category": _str_enum(CATEGORIES),
        "subcategory": {"type": "string"},
        "colors": _arr(_obj({
            "name": {"type": "string"},
            "hex": {"type": "string", "description": "#RRGGBB"},
            "share": {"type": "number", "description": "fraction of visible garment area, 0-1"},
        })),
        "pattern": {"type": "string"},
        "texture": {"type": "string"},
        "silhouette": {"type": "string"},
        "sleeves": _str_enum([*SLEEVES, "none"]),
        "length": _str_enum([*LENGTHS, "none"]),
        "styles": _arr(_str_enum(styles)),
        "formality": {"type": "integer", "description": "1 casual … 5 formal"},
        "warmth": {"type": "integer", "description": "1 light … 5 very warm"},
        "seasons": _arr(_str_enum(SEASONS)),
        "layer": _str_enum(LAYERS),
        "occasions": _arr(_str_enum(occasions)),
    })


def _clamp_int(v: Any, lo: int, hi: int, default: int) -> int:
    try:
        return max(lo, min(hi, int(round(float(v)))))
    except (TypeError, ValueError):
        return default


def normalize_hex(v: Any) -> str | None:
    if not isinstance(v, str):
        return None
    m = HEX_RE.match(v.strip())
    if not m:
        return None
    h = m.group(1)
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    return "#" + h.upper()


def _str_list(v: Any, allowed: list[str] | None = None) -> list[str]:
    if isinstance(v, str):
        v = [v]
    if not isinstance(v, list):
        return []
    out = []
    for x in v:
        if not isinstance(x, str):
            continue
        x = x.strip().lower()
        if allowed is not None and x not in allowed:
            continue
        if x not in out:
            out.append(x)
    return out


def normalize_colors(colors: Any) -> list[dict]:
    out = []
    for c in colors if isinstance(colors, list) else []:
        if not isinstance(c, dict):
            continue
        hx = normalize_hex(c.get("hex"))
        if not hx:
            continue
        try:
            share = max(0.0, float(c.get("share", 0)))
        except (TypeError, ValueError):
            share = 0.0
        out.append({"name": str(c.get("name") or "unknown").strip().lower(), "hex": hx, "share": share})
    total = sum(c["share"] for c in out)
    if out:
        if total <= 0:
            for c in out:
                c["share"] = round(1 / len(out), 3)
        else:
            for c in out:
                c["share"] = round(c["share"] / total, 3)
    return sorted(out, key=lambda c: -c["share"])


def normalize_garment(raw: dict, styles: list[str], occasions: list[str]) -> dict:
    """Coerce an inferred garment dict into contract shape; unknown values are dropped."""
    raw = raw if isinstance(raw, dict) else {}
    cat = str(raw.get("category") or "").strip().lower()
    layer = str(raw.get("layer") or "").strip().lower()
    length = str(raw.get("length") or "").strip().lower()
    sleeves = str(raw.get("sleeves") or "").strip().lower()
    out = {
        "name": str(raw.get("name") or "").strip() or None,
        "category": cat if cat in CATEGORIES else None,
        "subcategory": (str(raw.get("subcategory")).strip().lower() or None) if raw.get("subcategory") else None,
        "colors": normalize_colors(raw.get("colors")),
        "pattern": (str(raw.get("pattern")).strip().lower() or None) if raw.get("pattern") else None,
        "texture": (str(raw.get("texture")).strip().lower() or None) if raw.get("texture") else None,
        "silhouette": (str(raw.get("silhouette")).strip().lower() or None) if raw.get("silhouette") else None,
        "sleeves": sleeves if sleeves in SLEEVES else None,
        "length": length if length in LENGTHS and cat == "top" else None,
        "styles": _str_list(raw.get("styles"), styles),
        "formality": _clamp_int(raw.get("formality"), 1, 5, 2),
        "warmth": _clamp_int(raw.get("warmth"), 1, 5, 2),
        "seasons": _str_list(raw.get("seasons"), SEASONS),
        "layer": layer if layer in LAYERS else None,
        "occasions": _str_list(raw.get("occasions"), occasions),
    }
    return out


# --------------------------------------------------------------------------- outfits


def outfit_schema(garment_ids: list[str], vocab: dict[str, list[str]]) -> dict:
    """One outfit. Garment ids and facet tags are enum-constrained."""
    facets = _obj({k: _arr(_str_enum(v)) for k, v in vocab.items()})
    return _obj({
        "id": {"type": "string", "description": "lowercase kebab-case, from the name"},
        "name": {"type": "string", "description": "short neutral label, 2-4 words, e.g. 'Casual workday'"},
        "garments": _arr(_str_enum(garment_ids)),
        "facets": facets,
        "temp_c": _arr({"type": "number"}),
        "palette": _arr({"type": "string"}),
        "scores": _obj({
            "comfort": {"type": "number"},
            "style": {"type": "number"},
            "versatility": {"type": "number"},
        }),
        "substitutions": _arr(_obj({"replace": _str_enum(garment_ids), "with": _arr(_str_enum(garment_ids))})),
        "note": {"type": "string"},
    })


def outfits_batch_schema(garment_ids: list[str], vocab: dict[str, list[str]]) -> dict:
    return _obj({"outfits": _arr(outfit_schema(garment_ids, vocab))})
