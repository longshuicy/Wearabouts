"""Shared helpers: paths, YAML/JSON IO, hashing, JSON cache, logging, config access."""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import sys
from pathlib import Path
from typing import Any

import yaml

ROOT = Path(__file__).resolve().parent.parent
CONFIG_DIR = ROOT / "config"
PROMPTS_DIR = ROOT / "prompts"
CACHE_DIR = Path(os.environ.get("WEARABOUTS_CACHE_DIR") or ROOT / "data" / "cache")  # the backend sets it


def _load_dotenv(path: Path) -> None:
    """Load KEY=value lines from the repo's .env (git-ignored) without overriding the shell."""
    if not path.is_file():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key = key.removeprefix("export ").strip()
        os.environ.setdefault(key, value.strip().strip("'\""))


_load_dotenv(ROOT / ".env")

DATA_VERSION = 1
EXTRAS = ["accessory", "jewelry", "bag", "umbrella"]  # finish a look; it is complete without them
CATEGORIES = ["top", "bottom", "dress", "outerwear", "shoes", *EXTRAS]
LAYERS = ["base", "mid", "outer"]
SLEEVES = ["sleeveless", "short", "long", "wide"]  # wide: too full to go under a cardigan
LENGTHS = ["cropped", "regular", "long"]  # of a top: ends at the waist, at the hips, below them
SEASONS = ["spring", "summer", "fall", "winter"]


# --------------------------------------------------------------------------- logging


def get_logger(name: str, verbose: bool = False) -> logging.Logger:
    level = logging.DEBUG if verbose else logging.INFO
    root = logging.getLogger()
    if not root.handlers:
        logging.basicConfig(level=level, format="%(levelname)-5s %(name)s: %(message)s", stream=sys.stderr)
    root.setLevel(level)
    for noisy in ("httpx", "httpx2", "httpcore", "urllib3", "anthropic"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    return logging.getLogger(name)


# --------------------------------------------------------------------------- IO


def read_yaml(path: Path) -> Any:
    with open(path, "r", encoding="utf-8") as f:
        return yaml.safe_load(f)


def read_json(path: Path) -> Any:
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def write_json(path: Path, data: Any) -> None:
    """Write JSON atomically (temp file + rename), pretty-printed, UTF-8."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(tmp, path)


def read_prompt(name: str) -> str:
    return (PROMPTS_DIR / name).read_text(encoding="utf-8")


def with_user_rules(prompt: str, rules: str | None) -> str:
    """A system prompt with the owner's own rules from Settings at the end."""
    rules = (rules or "").strip()
    if not rules:
        return prompt
    return (f"{prompt.rstrip()}\n\n## The owner's own rules\n\nFollow these as well. Where they conflict with the "
            f"advice above, these win. They never change the answer's format or which garments exist.\n\n{rules}\n")


def slugify(text: str) -> str:
    """Lowercase kebab-case id from a filename stem or name."""
    s = text.lower()
    s = re.sub(r"[^a-z0-9]+", "-", s)
    return s.strip("-") or "item"


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def stable_json(obj: Any) -> str:
    return json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def hash_inputs(*parts: Any) -> str:
    """SHA-256 over a sequence of JSON-serializable parts (bytes are hashed first)."""
    h = hashlib.sha256()
    for p in parts:
        if isinstance(p, (bytes, bytearray)):
            p = sha256_bytes(bytes(p))
        h.update(stable_json(p).encode("utf-8"))
        h.update(b"\x00")
    return h.hexdigest()


# --------------------------------------------------------------------------- cache


class JsonCache:
    """File-per-key JSON cache under data/cache/<namespace>/<key>.json."""

    def __init__(self, namespace: str, force: bool = False):
        self.dir = CACHE_DIR / namespace
        self.force = force
        self.dir.mkdir(parents=True, exist_ok=True)

    def path(self, key: str) -> Path:
        return self.dir / f"{key}.json"

    def get(self, key: str) -> Any | None:
        if self.force:
            return None
        p = self.path(key)
        if not p.exists():
            return None
        try:
            return read_json(p)["value"]
        except (json.JSONDecodeError, KeyError):
            return None

    def set(self, key: str, value: Any) -> None:
        write_json(self.path(key), {"key": key, "value": value})


# --------------------------------------------------------------------------- config


def load_facets() -> dict:
    return read_yaml(CONFIG_DIR / "facets.yaml") or {}


def load_occasions() -> dict:
    return read_yaml(CONFIG_DIR / "occasions.yaml") or {}


def load_wear_rules() -> dict:
    return read_yaml(CONFIG_DIR / "wear_rules.yaml") or {}


def load_preferences() -> dict:
    return read_yaml(CONFIG_DIR / "preferences.yaml") or {}


def occasion_ids(occasions_cfg: dict | None = None) -> list[str]:
    cfg = occasions_cfg if occasions_cfg is not None else load_occasions()
    return [o["id"] for o in cfg.get("occasions", [])]


def vocabulary(facets_cfg: dict | None = None, occasions_cfg: dict | None = None) -> dict[str, list[str]]:
    """Full outfit facet vocabulary, including occasion."""
    facets_cfg = facets_cfg if facets_cfg is not None else load_facets()
    vocab = {"occasion": occasion_ids(occasions_cfg)}
    vocab.update({k: list(v) for k, v in (facets_cfg.get("facets") or {}).items()})
    return vocab


def temperature_bands(facets_cfg: dict | None = None) -> dict[str, tuple[float, float]]:
    facets_cfg = facets_cfg if facets_cfg is not None else load_facets()
    return {k: (float(v[0]), float(v[1])) for k, v in (facets_cfg.get("temperature_bands_c") or {}).items()}


def garment_summary(g: dict) -> dict:
    """Compact garment description for LLM prompts (stable key order)."""
    keys = [
        "id", "name", "category", "subcategory", "colors", "pattern", "texture", "silhouette", "sleeves", "length",
        "styles", "formality", "warmth", "seasons", "layer", "occasions", "material", "comfort",
    ]
    out = {}
    for k in keys:
        v = g.get(k)
        if v in (None, [], ""):
            continue
        if k == "colors":
            v = [{"name": c.get("name"), "hex": c.get("hex")} for c in v]
        out[k] = v
    return out
