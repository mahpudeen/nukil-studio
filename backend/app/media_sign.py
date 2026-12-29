from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import time
from pathlib import Path

from .config import settings

_EPHEMERAL_KEY = secrets.token_hex(32)
_ALLOWED_EXTS = {".jpg", ".jpeg", ".png"}


def _signing_key() -> bytes:
    seed = settings.studio_password.strip() or _EPHEMERAL_KEY
    return hashlib.sha256(f"nukil-public-media:{seed}".encode("utf-8")).digest()


def sign_media_token(content_id: str, filename: str, ttl_sec: int = 900) -> str:
    """Create a short-lived HMAC-signed token scoped to one content_id + image filename."""
    safe_name = Path(filename).name
    exp = int(time.time()) + max(60, int(ttl_sec))
    payload = f"{content_id}|{safe_name}|{exp}".encode("utf-8")
    sig = hmac.new(_signing_key(), payload, hashlib.sha256).digest()
    raw = payload + b"|" + sig
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def verify_media_token(token: str, filename: str) -> str | None:
    """Validate token signature, expiry, filename match, and image extension."""
    safe_name = Path(filename).name
    if safe_name != filename or Path(safe_name).suffix.lower() not in _ALLOWED_EXTS:
        return None
    if not token:
        return None
    try:
        padded = token + "=" * (-len(token) % 4)
        raw = base64.urlsafe_b64decode(padded.encode("ascii"))
        parts = raw.rsplit(b"|", 1)
        if len(parts) != 2:
            return None
        payload, sig = parts
        expected = hmac.new(_signing_key(), payload, hashlib.sha256).digest()
        if not hmac.compare_digest(sig, expected):
            return None
        content_id_b, name_b, exp_b = payload.decode("utf-8").split("|", 2)
        if name_b != safe_name:
            return None
        if int(exp_b) <= int(time.time()):
            return None
        return content_id_b or None
    except Exception:
        return None
