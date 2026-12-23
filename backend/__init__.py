"""Wearabouts backend.

Point the pipeline's AI cache and the rembg model download at the data folder. This runs
before `pipeline` is imported, since pipeline.common reads the cache location at import time.
"""

import os

from .settings import load_settings

_settings = load_settings()
os.environ.setdefault("WEARABOUTS_CACHE_DIR", str(_settings.cache_dir))
os.environ.setdefault("U2NET_HOME", str(_settings.data_dir / "models"))
