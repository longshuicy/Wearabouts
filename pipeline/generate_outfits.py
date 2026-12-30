"""Compose looks from existing garment ids, in batches (the backend's "Build new looks").

Each batch "anchors" a few garments (each anchor must appear in some of the batch's
outfits). A refresh anchors only new or changed pieces; existing looks are shown to the
model as progress, so it avoids duplicates and fills thin occasion/temperature coverage.
The wardrobe is sent as a cached prefix. Every reply goes through validate_outfits.
"""

from __future__ import annotations

import json
from collections import Counter

from . import llm
from .common import (
    EXTRAS,
    JsonCache,
    garment_summary,
    get_logger,
    load_facets,
    load_occasions,
    read_prompt,
    temperature_bands,
    vocabulary,
    with_user_rules,
)
from .schemas import outfits_batch_schema
from .validate_outfits import validate_all

log = get_logger("outfits")
PROMPT_FILE = "outfit_generation.md"
PERSONA_FILE = "stylist_persona.md"


def persona_text(own: str | None = None) -> str:
    """Who the stylist is: the built-in description, then what the owner added in Settings."""
    text, own = read_prompt(PERSONA_FILE).strip(), (own or "").strip()
    if not own:
        return text
    return f"{text}\n\nThe owner describes the stylist they want like this. Where it differs from the above, it wins:\n\n{own}"


def render_system(vocab: dict[str, list[str]], facets_cfg: dict, occasions_cfg: dict, persona: str | None = None) -> str:
    vocab_lines = "\n".join(f"- {k}: {', '.join(v)}" for k, v in vocab.items())
    band_items = list(temperature_bands(facets_cfg).items())
    band_lines = []
    for i, (k, (lo, hi)) in enumerate(band_items):
        if i == 0:
            band_lines.append(f"- {k}: below {hi:g} °C")
        elif i == len(band_items) - 1:
            band_lines.append(f"- {k}: {lo:g} °C and above")
        else:
            band_lines.append(f"- {k}: {lo:g} to {hi:g} °C")
    bands = "\n".join(band_lines)
    occ = "\n".join(f"- {o['id']}: {o['label']}" for o in occasions_cfg.get("occasions", []))
    return (read_prompt(PROMPT_FILE).replace("{{VOCABULARY}}", vocab_lines)
            .replace("{{TEMPERATURE_BANDS}}", bands).replace("{{OCCASIONS}}", occ)
            .replace("{{PERSONA}}", persona_text(persona)))  # last: the owner's text is never a template


def wardrobe_text(garments: list[dict]) -> str:
    lines = [json.dumps(garment_summary(g), ensure_ascii=False, sort_keys=False) for g in garments]
    return "Wardrobe (one garment per line):\n" + "\n".join(lines)


def anchor_order(garments: list[dict]) -> list[str]:
    """Interleave categories so each batch mixes tops, bottoms, shoes, etc. Accessories,
    jewelry and bags are left out."""
    by_cat: dict[str, list[str]] = {}
    for g in sorted(garments, key=lambda g: g["id"]):
        if g.get("category") in EXTRAS:
            continue
        by_cat.setdefault(g.get("category") or "other", []).append(g["id"])
    order, queues = [], [list(v) for _, v in sorted(by_cat.items())]
    while any(queues):
        for q in queues:
            if q:
                order.append(q.pop(0))
    return order


def progress_text(kept: list[dict], garments: list[dict], vocab: dict[str, list[str]]) -> str:
    if not kept:
        return "No outfits exist yet."
    per_garment = Counter(g for o in kept for g in o["garments"])
    occ = Counter(v for o in kept for v in o["facets"].get("occasion", []))
    temp = Counter(v for o in kept for v in o["facets"].get("temperature", []))
    sets = "\n".join(f"- {o['name']}: {', '.join(o['garments'])}" for o in kept)
    thin_occ = [f"{k} ({occ[k]})" for k in vocab["occasion"] if occ[k] < 3]
    thin_temp = [f"{k} ({temp[k]})" for k in vocab["temperature"] if temp[k] < 3]
    low = sorted((per_garment[g["id"]], g["id"]) for g in garments if g.get("category") not in EXTRAS)[:10]
    return (
        f"Outfits already in the library ({len(kept)}); do not repeat these garment sets or names:\n{sets}\n\n"
        f"Thin occasion coverage: {', '.join(thin_occ) or 'none'}\n"
        f"Thin temperature coverage: {', '.join(thin_temp) or 'none'}\n"
        f"Least-used garments: {', '.join(f'{g} ({n})' for n, g in low)}"
    )


def batch_instruction(anchors: list[str], per_batch: int) -> str:
    return (
        f"Compose {per_batch} new outfits. Each of these anchor garments must appear in at least two of them: "
        f"{', '.join(anchors)}. Other garments may be used freely. Favor occasions and temperatures with thin "
        f"coverage where the garments suit them, and keep every outfit complete and wearable."
    )


def anchor_batches(garments: list[dict], anchors: int = 8,
                   only: set[str] | None = None) -> list[list[str]]:
    """Anchor garments per batch. `only` restricts anchors to those ids (new or changed pieces);
    accessories are never anchors but may still be used."""
    order = [g for g in anchor_order(garments) if only is None or g in only]
    return [order[i:i + anchors] for i in range(0, len(order), anchors)]


def generate(garments: list[dict], batches: list[list[str]], per_batch: int = 8, existing: list[dict] | None = None,
             choice: llm.LLMChoice | None = None, effort: str = "high", force: bool = False,
             on_batch=None, rules: str | None = None,
             persona: str | None = None, strict: bool = False, salt: str = "") -> tuple[list[dict], list[dict]]:
    """Compose outfits batch by batch. `existing` (already valid) looks are shown to the model as
    progress and count for duplicate detection. Returns (raw outfits, newly kept valid outfits).
    Raises llm.LLMError only if every batch failed, or at the first failure when `strict`.
    Umbrellas are left out: the weather decides on those, not the outfit.
    `salt` asks again instead of using saved answers to the same questions."""
    facets_cfg, occasions_cfg = load_facets(), load_occasions()
    vocab = vocabulary(facets_cfg, occasions_cfg)
    bands = temperature_bands(facets_cfg)
    system = with_user_rules(render_system(vocab, facets_cfg, occasions_cfg, persona), rules)
    garments = [g for g in garments if g.get("category") != "umbrella"]
    wardrobe = wardrobe_text(garments)
    schema = outfits_batch_schema([g["id"] for g in garments], vocab)
    cache = JsonCache("outfits", force=force)
    raw_all: list[dict] = []
    before = list(existing or [])
    kept: list[dict] = []
    last_error: llm.LLMError | None = None
    for i, anchors in enumerate(batches, 1):
        progress = progress_text(before + kept, garments, vocab)
        instruction = batch_instruction(anchors, per_batch)
        content = [llm.text_block(wardrobe, cache=True), llm.text_block(progress + "\n\n" + instruction)]
        try:
            data, hit = llm.call_json(
                system=system, content=content, schema=schema, cache=cache,
                cache_parts=["outfits", wardrobe, progress, instruction, *([salt] if salt else [])],
                effort=effort, max_tokens=64000, label=f"batch {i}/{len(batches)}", choice=choice,
            )
        except llm.LLMError as e:
            if strict:
                raise
            log.error("%s; skipping batch", e)
            last_error = e
            if on_batch:
                on_batch(i, len(batches))
            continue
        batch = data.get("outfits", []) if isinstance(data, dict) else []
        raw_all.extend(batch)
        new_kept, _ = validate_all(batch, garments, vocab, bands, existing=before + kept, layering=True)
        kept.extend(new_kept)
        log.info("[%d/%d] %d outfits (%d valid)%s; anchors: %s", i, len(batches), len(batch), len(new_kept),
                 " cached" if hit else "", ", ".join(anchors))
        if on_batch:
            on_batch(i, len(batches))
    if batches and not raw_all and last_error:
        raise last_error
    return raw_all, kept
