"""Encryption for stored API keys (Fernet).

The encryption key comes from APP_SECRET_KEY (any long random string) when it is set;
otherwise one is generated once into data/secret.key (readable only by you). Keep that file
with the database: without it, stored API keys can't be read and have to be entered again.
"""

from __future__ import annotations

import base64
import hashlib
import os
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken

from .settings import Settings


class KeyUnreadable(RuntimeError):
    pass


def _fernet(settings: Settings) -> Fernet:
    secret = os.environ.get("APP_SECRET_KEY", "").strip()
    if secret:
        return Fernet(base64.urlsafe_b64encode(hashlib.sha256(secret.encode()).digest()))
    path: Path = settings.data_dir / "secret.key"
    if not path.exists():
        settings.data_dir.mkdir(parents=True, exist_ok=True)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "wb") as f:
            f.write(Fernet.generate_key())
    return Fernet(path.read_bytes().strip())


def encrypt(settings: Settings, plain: str) -> str:
    return _fernet(settings).encrypt(plain.encode()).decode()


def decrypt(settings: Settings, token: str) -> str:
    try:
        return _fernet(settings).decrypt(token.encode()).decode()
    except InvalidToken as e:
        raise KeyUnreadable("a stored API key can't be decrypted (APP_SECRET_KEY or data/secret.key changed)") from e


def hint(plain: str) -> str:
    """What the browser may see of a key: its last four characters."""
    return plain[-4:] if len(plain) >= 8 else ""
