"""The specific type of a piece (config/types.yaml), worked out from its labels without AI."""

from __future__ import annotations

import re
from functools import lru_cache

from .common import CONFIG_DIR, read_yaml


def _words(words: list[str]) -> re.Pattern[str]:
    """Any of the words, singular or plural, with hyphens and spaces alike."""
    parts = [re.escape(w.lower().replace("-", " ").removesuffix("s")) + "s?" for w in words]
    return re.compile(rf"\b({'|'.join(parts)})\b") if parts else re.compile(r"(?!)")


@lru_cache(maxsize=1)
def _table() -> dict[str, list[tuple[str, re.Pattern[str], re.Pattern[str]]]]:
    """category -> [(type, its words, its general words)]"""
    cfg = (read_yaml(CONFIG_DIR / "types.yaml") or {}).get("types") or {}

    def entry(name: str, w: list[str] | dict) -> tuple[str, re.Pattern[str], re.Pattern[str]]:
        w = w if isinstance(w, dict) else {"words": w}
        return name, _words(w.get("words") or []), _words(w.get("general") or [])

    return {cat: [entry(name, w) for name, w in (types or {}).items()] for cat, types in cfg.items()}


def type_names() -> dict[str, list[str]]:
    return {cat: [name for name, _, _ in types] for cat, types in _table().items()}


def type_of(g: dict) -> str | None:
    """The type the user set, else what the name says, else what the AI's label says: a name such as
    "Black leggings" is more often right than the label. None when nothing fits."""
    types = _table().get(g.get("category") or "", [])
    label, name = (str(g.get(k) or "").strip().lower() for k in ("subcategory", "name"))
    if "subcategory" in (g.get("user_set") or []):
        if any(label == t for t, _, _ in types):
            return label
        texts = [label, name]
    else:
        texts = [name, label]
    texts = [t.replace("-", " ") for t in texts]
    for which in (1, 2):
        for text in texts:
            for entry in types:
                if entry[which].search(text):
                    return entry[0]
    return None
