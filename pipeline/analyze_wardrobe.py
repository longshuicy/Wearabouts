"""Wardrobe analysis (the last step of "Build new looks", or "Update analysis").

1. Deterministic statistics: composition by category, color distribution (weighted by
   share), outfits per garment, occasion × temperature coverage, facet counts, laundry
   pressure from wear_rules.yaml + preferences.yaml.
2. With a looks model: editorial sections written by the model.
3. Purchase ideas are tested: for each hypothetical garment the model composes the outfits
   it would enable with the real wardrobe; those are validated deterministically and
   counted. Ideas that unlock fewer than `min_unlock` new outfits are dropped.

Without a model, the sections are filled from the statistics with templated notes and
worth_adding stays empty. If the model fails, `failed` says why, so the caller can keep the
previous notes.
"""

from __future__ import annotations

import argparse
import json
from collections import Counter, defaultdict

from . import llm
from .common import (
    CATEGORIES,
    JsonCache,
    garment_summary,
    get_logger,
    load_facets,
    load_occasions,
    load_preferences,
    load_wear_rules,
    read_prompt,
    with_user_rules,
    slugify,
    temperature_bands,
    vocabulary,
)
from .generate_outfits import render_system as render_outfit_system
from .generate_outfits import wardrobe_text
from .schemas import _arr, _obj, _str_enum, normalize_hex, outfits_batch_schema
from .types import type_of
from .validate_outfits import validate_all

log = get_logger("analyze")
PROMPT_FILE = "wardrobe_analysis.md"
THIN_COVERAGE = 3  # facet values with fewer outfits than this are "missing links"

# Laundry slots: which categories can fill each daily slot. Dresses count for both body slots.
SLOTS = {"tops and dresses": ("top", "dress"), "bottoms and dresses": ("bottom", "dress"), "shoes": ("shoes",)}
MAX_MISSING_LINKS = 12
ASPECTS = ["colors", "shapes", "fabrics and patterns", "dressiness", "layering"]
PRICES = ["budget", "mid-range", "high-end"]


# --------------------------------------------------------------------------- statistics


def color_distribution(garments: list[dict], top: int = 12) -> list[dict]:
    """Each garment contributes weight 1 split across its colors by share."""
    weight: Counter = Counter()
    hexes: dict[str, Counter] = defaultdict(Counter)
    for g in garments:
        colors = g.get("colors") or []
        total = sum(float(c.get("share") or 0) for c in colors) or len(colors) or 1
        for c in colors:
            name = (c.get("name") or "unknown").lower()
            share = (float(c.get("share") or 0) or 1) / total
            weight[name] += share
            hx = normalize_hex(c.get("hex"))
            if hx:
                hexes[name][hx] += share
    grand = sum(weight.values()) or 1
    out = []
    for name, w in weight.most_common(top):
        hx = hexes[name].most_common(1)[0][0] if hexes[name] else None
        out.append({"name": name, "hex": hx, "share": round(w / grand, 3)})
    return out


def count_labels(garments: list[dict], label, top: int = 12) -> dict[str, int]:
    """How many pieces have each value of a label (one value or a list), most common first."""
    counts: Counter = Counter()
    for g in garments:
        v = label(g)
        counts.update(str(x).lower() for x in (v if isinstance(v, list) else [v]) if x not in (None, ""))
    return dict(counts.most_common(top))


def laundry_pressure(garments: list[dict], wear_cfg: dict, prefs: dict) -> list[dict]:
    """Weekly wear capacity per daily slot vs. 7 days of demand.

    A garment can be worn at most `weekly_limit` times a week and at most
    `wears_before_wash` times per laundry cycle (laundry_weekdays per week).
    """
    groups = wear_cfg.get("wear_groups", {})
    defaults = wear_cfg.get("default_group_by_category", {})
    # Laundry cycles per week; with no laundry day configured assume one wash every two weeks.
    cycles = len(prefs.get("laundry_weekdays") or []) or 0.5
    rows = []
    for slot, cats in SLOTS.items():
        owned = [g for g in garments if g.get("category") in cats]
        capacity = 0.0
        by_group: Counter = Counter()
        for g in owned:
            group = g.get("wear_group") or defaults.get(g.get("category"))
            rule = groups.get(group, {})
            limit = rule.get("weekly_limit") or 7
            wbw = rule.get("wears_before_wash")
            per_week = limit if wbw is None else min(limit, wbw * cycles)
            capacity += per_week
            by_group[group] += 1
        rows.append({
            "slot": slot,
            "owned": len(owned),
            "by_group": dict(by_group),
            "weekly_capacity": round(capacity, 1),
            "weekly_demand": 7,
            "ok": capacity >= 7,
        })
    return rows


def compute_stats(garments: list[dict], outfits: list[dict], vocab: dict, wear_cfg: dict, prefs: dict) -> dict:
    by_cat = Counter(g.get("category") for g in garments)
    per_garment = Counter(gid for o in outfits for gid in o["garments"])
    facet_counts = {f: {v: 0 for v in values} for f, values in vocab.items()}
    for o in outfits:
        for f, values in o.get("facets", {}).items():
            for v in values:
                if f in facet_counts and v in facet_counts[f]:
                    facet_counts[f][v] += 1
    coverage = {occ: {t: 0 for t in vocab.get("temperature", [])} for occ in vocab.get("occasion", [])}
    for o in outfits:
        for occ in o["facets"].get("occasion", []):
            for t in o["facets"].get("temperature", []):
                if occ in coverage and t in coverage[occ]:
                    coverage[occ][t] += 1
    return {
        "garments": len(garments),
        "outfits": len(outfits),
        "by_category": {c: by_cat.get(c, 0) for c in CATEGORIES},
        "colors": color_distribution(garments),
        "types": count_labels(garments, type_of),
        **{k: count_labels(garments, lambda g, k=k: g.get(k)) for k in ("styles", "pattern", "silhouette", "material", "formality")},
        "outfits_per_garment": {g["id"]: per_garment.get(g["id"], 0) for g in garments},
        "facet_counts": facet_counts,
        "coverage": coverage,
        "laundry": laundry_pressure(garments, wear_cfg, prefs),
    }


# --------------------------------------------------------------------------- templated sections


def _names(garments: list[dict]) -> dict[str, str]:
    return {g["id"]: g.get("name") or g["id"] for g in garments}


def _n(count: float, word: str) -> str:
    """'1 outfit', '2 outfits', '1.5 wears'."""
    return f"{count:g} {word}{'' if count == 1 else 's'}"


def templated_sections(stats: dict, garments: list[dict], outfits: list[dict]) -> dict:
    names = _names(garments)
    per = stats["outfits_per_garment"]
    occ_by_garment: dict[str, set] = defaultdict(set)
    for o in outfits:
        for gid in o["garments"]:
            occ_by_garment[gid].update(o["facets"].get("occasion", []))

    ranked = sorted(per.items(), key=lambda kv: (-kv[1], kv[0]))
    # Heavy lifters and forgotten pieces never overlap: a piece in 0-1 outfits is never a heavy lifter.
    heavy = [
        {"garment": gid, "outfits": n,
         "note": f"{names[gid]} shows up in {_n(n, 'outfit')} across {_n(len(occ_by_garment[gid]), 'occasion')}."}
        for gid, n in ranked[:5] if n > 1
    ]
    forgotten = [
        {"garment": gid, "outfits": n,
         "note": (f"{names[gid]} isn't in any outfit yet." if n == 0
                  else f"{names[gid]} appears in only one outfit.")}
        for gid, n in sorted(per.items(), key=lambda kv: (kv[1], kv[0])) if n <= 1
    ][:8]

    missing = []
    for facet in ("occasion", "temperature", "weather"):
        for value, n in stats["facet_counts"].get(facet, {}).items():
            if n < THIN_COVERAGE:
                note = (f"No outfits tagged {value} yet." if n == 0
                        else f"Only {n} outfit{'s' if n != 1 else ''} tagged {value}.")
                missing.append({"facet": facet, "value": value, "outfits": n, "note": note})
    missing.sort(key=lambda m: (m["outfits"], m["facet"], m["value"]))
    missing = missing[:MAX_MISSING_LINKS]

    groups: dict[tuple, list[str]] = defaultdict(list)
    for g in garments:
        color = (g.get("colors") or [{}])[0].get("name")
        if g.get("category") and g.get("subcategory") and color:
            groups[(g["category"], g["subcategory"], color)].append(g["id"])
    redundant = [
        {"garments": ids, "note": f"{len(ids)} {color} {sub}s that may do the same job."}
        for (cat, sub, color), ids in sorted(groups.items()) if len(ids) > 1
    ]

    laundry = []
    for row in stats["laundry"]:
        if not row["ok"]:
            laundry.append({
                "title": f"Not enough {row['slot']} for a week",
                "note": (f"{_n(row['owned'], 'piece')} {'covers' if row['owned'] == 1 else 'cover'} about "
                         f"{_n(row['weekly_capacity'], 'wear')} per week under your wear rules, "
                         f"short of {row['weekly_demand']}."),
            })

    styles = Counter(s for g in garments for s in g.get("styles") or [])
    sils = Counter(g.get("silhouette") for g in garments if g.get("silhouette"))
    outfit_styles = Counter(s for o in outfits for s in o["facets"].get("style", []))
    top_styles = [s for s, _ in (outfit_styles or styles).most_common(3)]
    article = "An" if top_styles and top_styles[0][0] in "aeiou" else "A"
    summary = (f"{article} {', '.join(top_styles)} wardrobe of {stats['garments']} pieces." if top_styles
               else f"A wardrobe of {stats['garments']} pieces.")
    return {
        "style_dna": {"summary": summary, "silhouettes": [s for s, _ in sils.most_common(4)],
                      "aesthetics": [s for s, _ in styles.most_common(4)]},
        "heavy_lifters": heavy,
        "forgotten": forgotten,
        "redundant": redundant,
        "laundry": laundry,
        "missing_links": missing,
        "worth_adding": [],
        "inspiration": None,
    }


# --------------------------------------------------------------------------- LLM interpretation


def analysis_schema(garment_ids: list[str], facet_names: list[str]) -> dict:
    gid = _str_enum(garment_ids)
    return _obj({
        "style_dna": _obj({
            "headline": {"type": "string"}, "summary": {"type": "string"},
            "silhouettes": _arr({"type": "string"}), "aesthetics": _arr({"type": "string"}),
            "traits": _arr(_obj({"aspect": _str_enum(ASPECTS), "note": {"type": "string"}})),
            "formulas": _arr(_obj({"name": {"type": "string"}, "garments": _arr(gid), "note": {"type": "string"}})),
        }),
        "inspiration": _obj({
            "styles": _arr(_obj({"name": {"type": "string"}, "why": {"type": "string"}, "try_it": {"type": "string"},
                                 "garments": _arr(gid)})),
            "brands": _arr(_obj({"name": {"type": "string"}, "price": _str_enum(PRICES), "known_for": {"type": "string"},
                                 "why": {"type": "string"}})),
            "searches": _arr({"type": "string"}),
        }),
        "heavy_lifters": _arr(_obj({"garment": gid, "note": {"type": "string"}})),
        "forgotten": _arr(_obj({"garment": gid, "note": {"type": "string"}})),
        "redundant": _arr(_obj({"garments": _arr(gid), "note": {"type": "string"}})),
        "laundry": _arr(_obj({"title": {"type": "string"}, "note": {"type": "string"}})),
        "missing_links": _arr(_obj({"facet": _str_enum(facet_names), "value": {"type": "string"},
                                    "note": {"type": "string"}})),
        "purchase_ideas": _arr(_obj({
            "name": {"type": "string"},
            "category": _str_enum(CATEGORIES),
            "subcategory": {"type": "string"},
            "color_name": {"type": "string"},
            "hex": {"type": "string"},
            "formality": {"type": "integer"},
            "warmth": {"type": "integer"},
            "why": {"type": "string"},
            "pairs_with": _arr(gid),
        })),
    })


def compact_outfits(outfits: list[dict]) -> str:
    return "\n".join(
        json.dumps({"id": o["id"], "garments": o["garments"], "occasion": o["facets"].get("occasion", []),
                    "temperature": o["facets"].get("temperature", [])}, ensure_ascii=False)
        for o in outfits
    )


def render_system(args: argparse.Namespace) -> str:
    return (read_prompt(PROMPT_FILE).replace("{{MAX_IDEAS}}", str(args.max_ideas))
            .replace("{{MIN_UNLOCK}}", str(args.min_unlock)))


def llm_sections(stats: dict, garments: list[dict], outfits: list[dict], vocab: dict, args,
                 cache: JsonCache) -> dict:
    system = with_user_rules(render_system(args), args.rules)
    stats_for_llm = {k: v for k, v in stats.items() if k != "coverage"}
    wardrobe = wardrobe_text(garments)
    body = (f"Statistics:\n{json.dumps(stats_for_llm, ensure_ascii=False)}\n\n"
            f"Occasion × temperature coverage (outfit counts):\n{json.dumps(stats['coverage'])}\n\n"
            f"Outfits:\n{compact_outfits(outfits)}")
    if (args.persona or "").strip():
        body += f"\n\nThe stylist the owner asked for, as a hint of their taste:\n{args.persona.strip()}"
    data, _ = llm.call_json(
        system=system, content=[llm.text_block(wardrobe, cache=True), llm.text_block(body)],
        schema=analysis_schema([g["id"] for g in garments], list(vocab)), cache=cache,
        cache_parts=["analysis", wardrobe, body], effort=args.effort, max_tokens=32000,
        label="analysis", choice=args.choice,
    )
    return data


def test_idea(idea: dict, garments: list[dict], outfits: list[dict], vocab: dict, bands: dict,
              system: str, wardrobe: str, args, cache: JsonCache) -> tuple[dict, list[dict]]:
    """Ask Claude for outfits the hypothetical garment enables; validate and return them."""
    new_id = "new-" + slugify(idea["name"])
    hyp = {
        "id": new_id, "name": idea["name"], "category": idea["category"],
        "subcategory": idea.get("subcategory"),
        "colors": [{"name": idea.get("color_name") or "", "hex": normalize_hex(idea.get("hex")) or "#808080",
                    "share": 1.0}],
        "formality": idea.get("formality"), "warmth": idea.get("warmth"),
    }
    ids = [g["id"] for g in garments] + [new_id]
    existing_sets = "\n".join(f"- {', '.join(o['garments'])}" for o in outfits)
    instruction = (
        f"Hypothetical new garment (not owned yet):\n{json.dumps(garment_summary(hyp), ensure_ascii=False)}\n\n"
        f"Existing outfit garment sets (do not repeat):\n{existing_sets or '(none)'}\n\n"
        f"Compose up to {args.max_test_outfits} new, distinct, complete outfits that each include `{new_id}` "
        f"together with owned garments. Only include outfits where it genuinely works; it is fine to return few."
    )
    data, _ = llm.call_json(
        system=system, content=[llm.text_block(wardrobe, cache=True), llm.text_block(instruction)],
        schema=outfits_batch_schema(ids, vocab), cache=cache,
        cache_parts=["idea", wardrobe, instruction], effort=args.effort,
        max_tokens=32000, label=f"idea {new_id}", choice=args.choice,
    )
    raw = data.get("outfits", []) if isinstance(data, dict) else []
    kept, _ = validate_all(raw, garments + [hyp], vocab, bands, existing=outfits, layering=True)
    return hyp, [o for o in kept if new_id in o["garments"]]


def merge_llm(base: dict, data: dict, stats: dict, garments: list[dict], vocab: dict) -> dict:
    """Use LLM prose but keep counts from the statistics and drop anything unknown."""
    ids = {g["id"] for g in garments}
    per = stats["outfits_per_garment"]
    out = dict(base)
    dna = data.get("style_dna") or {}
    if dna.get("summary"):
        out["style_dna"] = {
            "headline": dna.get("headline") or "", "summary": dna["summary"],
            "silhouettes": dna.get("silhouettes") or [], "aesthetics": dna.get("aesthetics") or [],
            "traits": dna.get("traits") or [],
            "formulas": [{**f, "garments": own} for f in dna.get("formulas") or []
                         if len(own := [g for g in f["garments"] if g in ids]) > 1],
        }
    if ideas := data.get("inspiration"):
        out["inspiration"] = {
            "styles": [{**s, "garments": [g for g in s["garments"] if g in ids]} for s in ideas.get("styles") or []],
            "brands": ideas.get("brands") or [], "searches": ideas.get("searches") or [],
        }
    out["heavy_lifters"] = [{"garment": x["garment"], "outfits": per.get(x["garment"], 0), "note": x["note"]}
                            for x in data.get("heavy_lifters") or [] if x.get("garment") in ids]
    out["forgotten"] = [{"garment": x["garment"], "outfits": per.get(x["garment"], 0), "note": x["note"]}
                        for x in data.get("forgotten") or [] if x.get("garment") in ids]
    out["redundant"] = [{"garments": [g for g in x["garments"] if g in ids], "note": x["note"]}
                        for x in data.get("redundant") or [] if len([g for g in x["garments"] if g in ids]) > 1]
    out["laundry"] = [{"title": x["title"], "note": x["note"]} for x in data.get("laundry") or []]
    links = []
    for x in data.get("missing_links") or []:
        f, v = x.get("facet"), str(x.get("value") or "").strip().lower()
        if f in vocab and v in vocab[f]:
            links.append({"facet": f, "value": v, "outfits": stats["facet_counts"][f].get(v, 0), "note": x["note"]})
    out["missing_links"] = links or base["missing_links"]
    return out


# --------------------------------------------------------------------------- main


def analysis_args(choice: llm.LLMChoice | None = None, use_llm: bool = True, **kw) -> argparse.Namespace:
    """The settings `analyze` reads, with the CLI's defaults (the backend's entry point)."""
    base = {"no_llm": not use_llm or choice is None, "effort": "high",
            "max_ideas": 6, "min_unlock": 3, "max_test_outfits": 10, "force": False, "choice": choice,
            "rules": None, "looks_rules": None, "persona": None, "check": None}
    return argparse.Namespace(**{**base, **kw})


def analyze(garments: list[dict], outfits: list[dict], args: argparse.Namespace) -> dict:
    """Statistics plus editorial sections (LLM unless args.no_llm). Returns the analysis dict."""
    facets_cfg, occasions_cfg = load_facets(), load_occasions()
    vocab = vocabulary(facets_cfg, occasions_cfg)
    bands = temperature_bands(facets_cfg)

    wear_cfg = load_wear_rules()
    for group, n in (getattr(args, "wears", None) or {}).items():  # the user's own laundry rules
        rule = wear_cfg.get("wear_groups", {}).get(group)
        if rule and rule.get("wears_before_wash"):
            wear_cfg = {**wear_cfg, "wear_groups": {**wear_cfg["wear_groups"], group: {**rule, "wears_before_wash": n}}}
    stats = compute_stats(garments, outfits, vocab, wear_cfg, load_preferences())
    sections = templated_sections(stats, garments, outfits)
    failed = None

    if not args.no_llm:
        cache = JsonCache("analysis", force=args.force)
        try:
            data = llm_sections(stats, garments, outfits, vocab, args, cache)
        except llm.LLMError as e:
            log.error("%s; falling back to templated sections", e)
            data, failed = None, str(e)
        if data:
            sections = merge_llm(sections, data, stats, garments, vocab)
            system = with_user_rules(render_outfit_system(vocab, facets_cfg, occasions_cfg, args.persona), args.looks_rules)
            wardrobe = wardrobe_text(garments)
            thin = {(m["facet"], m["value"]) for m in sections["missing_links"]}
            tested = []
            for idea in (data.get("purchase_ideas") or [])[: args.max_ideas]:
                if args.check:
                    args.check()  # raises when the build was paused or stopped
                try:
                    hyp, new = test_idea(idea, garments, outfits, vocab, bands, system, wardrobe, args, cache)
                except llm.LLMError as e:
                    log.error("idea %s: %s", idea.get("name"), e)
                    continue
                fills = sorted({(f, v) for o in new for f, vs in o["facets"].items() for v in vs if (f, v) in thin})
                pairs = Counter(g for o in new for g in o["garments"] if g != hyp["id"])
                verdict = "kept" if len(new) >= args.min_unlock else "dropped"
                log.info("idea '%s': %d new outfits (%s)", idea["name"], len(new), verdict)
                if len(new) < args.min_unlock:
                    continue
                tested.append({
                    "name": idea["name"],
                    "category": idea["category"],
                    "new_outfits": len(new),
                    "pairs_with": [g for g, _ in pairs.most_common(8)],
                    "fills": [{"facet": f, "value": v} for f, v in fills],
                    "why": idea.get("why", ""),
                })
            tested.sort(key=lambda t: (-t["new_outfits"], -len(t["fills"]), t["name"]))
            for i, t in enumerate(tested, 1):
                t["priority"] = i
            sections["worth_adding"] = [
                {k: t[k] for k in ("name", "category", "priority", "new_outfits", "pairs_with", "why", "fills")}
                for t in tested
            ]

    analysis = {
        "version": 1,
        "stats": stats,
        **{k: sections[k] for k in ("style_dna", "heavy_lifters", "forgotten", "redundant", "laundry",
                                    "missing_links", "worth_adding", "inspiration")},
        **({"failed": failed} if failed else {}),
    }
    return analysis
