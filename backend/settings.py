"""Where the backend keeps its data, read once from the environment.

WEARABOUTS_DATA_DIR   data folder (default: <repo>/data); DB, originals, images, cache
WEARABOUTS_WEB_DIST   built web app to serve at / (default: <repo>/web/dist, skipped if missing)
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    web_dist: Path

    @property
    def db_path(self) -> Path:
        return self.data_dir / "wearabouts.db"

    @property
    def db_url(self) -> str:
        return f"sqlite:///{self.db_path}"

    @property
    def originals_dir(self) -> Path:
        return self.data_dir / "originals"

    @property
    def images_dir(self) -> Path:
        return self.data_dir / "images"

    @property
    def cache_dir(self) -> Path:
        return self.data_dir / "cache"


def load_settings() -> Settings:
    data_dir = Path(os.environ.get("WEARABOUTS_DATA_DIR") or ROOT / "data").resolve()
    web_dist = Path(os.environ.get("WEARABOUTS_WEB_DIST") or ROOT / "web" / "dist").resolve()
    return Settings(data_dir=data_dir, web_dist=web_dist)
