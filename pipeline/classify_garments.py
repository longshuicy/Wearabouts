"""Label one garment photo with a vision model (the backend's "label" job).

The model gets the 480 px cut-out and the label schema (categories, styles and occasions from
config/), and replies with structured JSON. Replies are cached by hash of (image, prompt,
model), so asking again costs nothing unless something changed; the user's corrections are
stored separately and always win (backend/wardrobe.py).
"""

from __future__ import annotations

from pathlib import Path

from . import llm
from .common import (
    CATEGORIES,
    JsonCache,
    get_logger,
    load_facets,
    load_occasions,
    load_wear_rules,
    occasion_ids,
    read_prompt,
    sha256_file,
    with_user_rules,
)
from .schemas import garment_schema, normalize_garment
from .types import type_names

log = get_logger("classify")

PROMPT_FILE = "classify_garment.md"

# Field order for output.
FIELDS = [
    "id", "name", "category", "subcategory", "wear_group", "colors", "pattern", "texture", "silhouette", "sleeves", "length",
    "styles", "formality", "warmth", "seasons", "layer", "occasions", "material", "comfort", "care",
]


def render_prompt(styles: list[str], occasions_cfg: dict) -> str:
    occ_lines = "\n".join(f"- {o['id']}: {o['label']}" for o in occasions_cfg.get("occasions", []))
    types = "\n".join(f"  - {cat}: {', '.join(names)}" for cat, names in type_names().items() if names)
    return read_prompt(PROMPT_FILE).replace("{{TYPES}}", types).replace("{{STYLES}}", ", ".join(styles)).replace("{{OCCASIONS}}", occ_lines)


def ask_labels(gid: str, img: Path, prompt: str, schema: dict, cache: JsonCache,
                    choice: llm.LLMChoice) -> tuple[dict, bool]:
    content = [
        llm.image_block(img.read_bytes(), "image/webp"),
        llm.text_block(f"Garment photo for id `{gid}`. Describe this garment."),
    ]
    return llm.call_json(
        system=prompt, content=content, schema=schema, cache=cache,
        cache_parts=["classify", sha256_file(img)], effort="low", max_tokens=8000,
        label=f"classify {gid}", choice=choice,
    )


# --------------------------------------------------------------------------- merge


def finalize(gid: str, inferred: dict, default_groups: dict, wear_groups: dict) -> dict:
    """Fill defaults (name, empty lists, wear_group from the category) around the model's labels."""
    g: dict = {k: None for k in FIELDS}
    g.update({k: v for k, v in inferred.items() if v not in (None, [], "")})
    g["id"] = gid
    if not g.get("name"):
        g["name"] = gid.replace("-", " ").capitalize()
    for k in ("colors", "styles", "seasons", "occasions"):
        if g.get(k) is None:
            g[k] = []
    if not g.get("wear_group"):
        g["wear_group"] = default_groups.get(g.get("category"))
    if g.get("wear_group") and g["wear_group"] not in wear_groups:
        log.warning("%s: wear_group '%s' is not defined in wear_rules.yaml", gid, g["wear_group"])
    if g.get("category") not in CATEGORIES:
        log.warning("%s: missing or unknown category %r", gid, g.get("category"))
    extra = [k for k in g if k not in FIELDS]
    return {**{k: g[k] for k in FIELDS}, **{k: g[k] for k in extra}}


def classify_image(gid: str, img: Path, choice: llm.LLMChoice, force: bool = False,
                   rules: str | None = None) -> tuple[dict, bool]:
    """Label one garment image with the vision model picked in Settings.

    Returns (labels without id/image, cache_hit). Raises on API errors.
    """
    facets_cfg, occasions_cfg, wear_cfg = load_facets(), load_occasions(), load_wear_rules()
    styles = list(facets_cfg.get("facets", {}).get("style", []))
    occasions = occasion_ids(occasions_cfg)
    cache = JsonCache(f"classify-{choice.provider}", force=force)
    raw, hit = ask_labels(gid, img, with_user_rules(render_prompt(styles, occasions_cfg), rules),
                               garment_schema(styles, occasions),
                               cache, choice)
    inferred = normalize_garment(raw, styles, occasions)
    labels = finalize(gid, inferred, wear_cfg.get("default_group_by_category", {}), wear_cfg.get("wear_groups", {}))
    return {k: v for k, v in labels.items() if k not in ("id", "image")}, hit
