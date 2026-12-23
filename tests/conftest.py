import os
import tempfile

import pytest

# Before anything imports the pipeline: its cache directory is read once at import time.
os.environ["WEARABOUTS_CACHE_DIR"] = tempfile.mkdtemp(prefix="wearabouts-test-cache-")

# Tests never use the real .env keys: the backend would copy them into its test database.
ENV_KEYS = ["LUMEN_API_KEY", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "GEMINI_API_KEY",
            "GOOGLE_API_KEY", "LLM_PROVIDER", "RETOUCH_PROVIDER", "APP_SECRET_KEY"]


@pytest.fixture(autouse=True)
def no_real_keys(monkeypatch):
    for k in ENV_KEYS:
        monkeypatch.delenv(k, raising=False)


@pytest.fixture(autouse=True)
def fresh_cache(monkeypatch, tmp_path):
    """Every test starts with an empty AI/image cache of its own."""
    import pipeline.common as common
    import pipeline.retouch as retouch

    monkeypatch.setattr(common, "CACHE_DIR", tmp_path / "cache")
    monkeypatch.setattr(retouch, "CACHE_DIR", tmp_path / "cache")
