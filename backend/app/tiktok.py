from __future__ import annotations

import base64
import hashlib
import json
import secrets
import threading
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

import httpx

from . import db, instagram
from .config import settings

AUTH_URL = "https://www.tiktok.com/v2/auth/authorize/"
TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/"
REVOKE_URL = "https://open.tiktokapis.com/v2/oauth/revoke/"
USER_INFO_URL = "https://open.tiktokapis.com/v2/user/info/"
VIDEO_LIST_URL = "https://open.tiktokapis.com/v2/video/list/"
CREATOR_INFO_URL = "https://open.tiktokapis.com/v2/post/publish/creator_info/query/"
VIDEO_INIT_URL = "https://open.tiktokapis.com/v2/post/publish/video/init/"
PUBLISH_STATUS_URL = "https://open.tiktokapis.com/v2/post/publish/status/fetch/"

STATE_TTL_SEC = 900  # 15 minutes
_SINGLE_CHUNK_LIMIT = 64 * 1024 * 1024  # 64 MB
_MULTI_CHUNK_SIZE = 10 * 1024 * 1024  # 10 MB

_state_lock = threading.Lock()
_oauth_states: dict[str, dict[str, Any]] = {}


def is_configured() -> bool:
    return bool(settings.tiktok_client_key.strip() and settings.tiktok_client_secret.strip())


def _prune_states() -> None:
    cutoff = time.time() - STATE_TTL_SEC
    expired = [k for k, v in _oauth_states.items() if float(v.get("created_at", 0)) < cutoff]
    for k in expired:
        _oauth_states.pop(k, None)


def _pkce_pair() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(48)
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return verifier, challenge


def _sanitize_account(acc: dict[str, Any] | None) -> dict[str, Any]:
    if not acc:
        return {"connected": False}
    now = int(time.time())
    return {
        "connected": True,
        "niche": acc.get("niche", ""),
        "open_id": acc.get("open_id", ""),
        "display_name": acc.get("display_name", ""),
        "username": acc.get("username", ""),
        "avatar_url": acc.get("avatar_url", ""),
        "scope": acc.get("scope", ""),
        "expires_at": int(acc.get("expires_at") or 0),
        "token_valid": int(acc.get("expires_at") or 0) > now,
        "has_refresh_token": bool(acc.get("refresh_token")),
        "updated_at": acc.get("updated_at", ""),
    }


def _extract_tt_error(resp: httpx.Response) -> str:
    try:
        body = resp.json()
    except Exception:
        return resp.text[:300] or f"HTTP {resp.status_code}"
    err = body.get("error")
    if isinstance(err, dict):
        code = err.get("code") or ""
        msg = err.get("message") or ""
        if code and code != "ok":
            return f"{code}: {msg}" if msg else str(code)
    if isinstance(err, str) and err:
        desc = body.get("error_description") or ""
        return f"{err}: {desc}" if desc else err
    return resp.text[:300] or f"HTTP {resp.status_code}"


def build_auth_url(niche: str, return_to: str = "/settings", scopes_override: str = "") -> str:
    if niche not in ("podcast", "gaming"):
        raise ValueError("Niche harus podcast atau gaming.")
    if not is_configured():
        raise RuntimeError("TIKTOK_CLIENT_KEY dan TIKTOK_CLIENT_SECRET belum diisi di .env.")

    verifier, challenge = _pkce_pair()
    state = secrets.token_urlsafe(24)
    with _state_lock:
        _prune_states()
        _oauth_states[state] = {
            "niche": niche,
            "code_verifier": verifier,
            "return_to": return_to or "/settings",
            "created_at": time.time(),
        }

    params = {
        "client_key": settings.tiktok_client_key.strip(),
        "response_type": "code",
        "scope": scopes_override.strip() or settings.tiktok_scopes.strip() or "user.info.basic,user.info.stats,video.list,video.publish",
        "redirect_uri": settings.resolved_tiktok_redirect_uri,
        "state": state,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "disable_auto_auth": "1",
    }
    return f"{AUTH_URL}?{urlencode(params)}"


def _query_creator_info_raw(access_token: str) -> dict[str, Any]:
    with httpx.Client(timeout=25.0) as client:
        resp = client.post(
            CREATOR_INFO_URL,
            headers={
                "Authorization": f"Bearer {access_token}",
                "Content-Type": "application/json; charset=UTF-8",
            },
            json={},
        )
    if resp.status_code != 200:
        raise RuntimeError(_extract_tt_error(resp))
    body = resp.json()
    err = body.get("error") or {}
    if err.get("code") and err.get("code") != "ok":
        raise RuntimeError(f"{err.get('code')}: {err.get('message', '')}".strip(": "))
    return body.get("data") or {}


def exchange_code(code: str, state: str) -> dict[str, Any]:
    with _state_lock:
        _prune_states()
        entry = _oauth_states.pop(state, None)
    if not entry:
        raise ValueError("State OAuth TikTok tidak valid atau kedaluwarsa. Coba login ulang.")

    niche = str(entry["niche"])
    code_verifier = str(entry["code_verifier"])
    return_to = str(entry.get("return_to") or "/settings")

    form = {
        "client_key": settings.tiktok_client_key.strip(),
        "client_secret": settings.tiktok_client_secret.strip(),
        "code": code,
        "grant_type": "authorization_code",
        "redirect_uri": settings.resolved_tiktok_redirect_uri,
        "code_verifier": code_verifier,
    }
    with httpx.Client(timeout=30.0) as client:
        resp = client.post(
            TOKEN_URL,
            data=form,
            headers={"Content-Type": "application/x-www-form-urlencoded"},
        )
    if resp.status_code != 200:
        raise RuntimeError(f"Token exchange TikTok gagal: {_extract_tt_error(resp)}")

    tok = resp.json()
    if tok.get("error"):
        raise RuntimeError(f"Token exchange TikTok gagal: {tok.get('error')} {tok.get('error_description', '')}".strip())

    access_token = str(tok.get("access_token") or "")
    if not access_token:
        raise RuntimeError("TikTok tidak mengembalikan access_token.")

    now = int(time.time())
    display_name = ""
    username = ""
    avatar_url = ""
    union_id = ""
    open_id = str(tok.get("open_id") or "")

    # Fetch basic user info (user.info.basic)
    try:
        with httpx.Client(timeout=20.0) as client:
            ui_resp = client.get(
                USER_INFO_URL,
                params={"fields": "open_id,union_id,avatar_url,display_name"},
                headers={"Authorization": f"Bearer {access_token}"},
            )
        if ui_resp.status_code == 200:
            user = ((ui_resp.json().get("data") or {}).get("user") or {})
            open_id = str(user.get("open_id") or open_id)
            union_id = str(user.get("union_id") or "")
            display_name = str(user.get("display_name") or "")
            avatar_url = str(user.get("avatar_url") or "")
    except Exception:
        pass

    # Best-effort creator_info for @username if video.publish scope was granted
    try:
        ci = _query_creator_info_raw(access_token)
        username = str(ci.get("creator_username") or "")
        display_name = str(ci.get("creator_nickname") or display_name)
        avatar_url = str(ci.get("creator_avatar_url") or avatar_url)
    except Exception:
        pass

    saved = db.upsert_tiktok_account(
        niche,
        {
            "open_id": open_id,
            "union_id": union_id,
            "display_name": display_name,
            "username": username,
            "avatar_url": avatar_url,
            "scope": str(tok.get("scope") or ""),
            "access_token": access_token,
            "refresh_token": str(tok.get("refresh_token") or ""),
            "expires_at": now + int(tok.get("expires_in") or 86400),
            "refresh_expires_at": now + int(tok.get("refresh_expires_in") or 0),
        },
    )
    return {
        "account": _sanitize_account(saved),
        "niche": niche,
        "return_to": return_to,
    }


def revoke_account(niche: str) -> bool:
    acc = db.get_tiktok_account(niche)
    if acc and acc.get("access_token") and is_configured():
        try:
            with httpx.Client(timeout=15.0) as client:
                client.post(
                    REVOKE_URL,
                    data={
                        "client_key": settings.tiktok_client_key.strip(),
                        "client_secret": settings.tiktok_client_secret.strip(),
                        "token": str(acc["access_token"]),
                    },
                    headers={"Content-Type": "application/x-www-form-urlencoded"},
                )
        except Exception:
            pass
    return db.delete_tiktok_account(niche)


def ensure_access_token(niche: str) -> tuple[str, dict[str, Any]]:
    acc = db.get_tiktok_account(niche)
    if not acc:
        raise RuntimeError(f"Akun TikTok untuk Nukil {niche.title()} belum terhubung. Login lewat tab Settings.")

    now = int(time.time())
    expires_at = int(acc.get("expires_at") or 0)
    if expires_at > now + 300:
        return str(acc["access_token"]), acc

    refresh_token = str(acc.get("refresh_token") or "")
    if not refresh_token or not is_configured():
        return str(acc["access_token"]), acc

    form = {
        "client_key": settings.tiktok_client_key.strip(),
        "client_secret": settings.tiktok_client_secret.strip(),
        "grant_type": "refresh_token",
        "refresh_token": refresh_token,
    }
    with httpx.Client(timeout=30.0) as client:
        resp = client.post(
            TOKEN_URL,
            data=form,
            headers={"Content-Type": "application/x-www-form-urlencoded"},
        )
    if resp.status_code != 200:
        raise RuntimeError(f"Refresh token TikTok gagal: {_extract_tt_error(resp)}. Silakan login ulang.")

    tok = resp.json()
    if tok.get("error"):
        raise RuntimeError(f"Refresh token TikTok gagal: {tok.get('error')}. Silakan login ulang.")

    new_access = str(tok.get("access_token") or "")
    if not new_access:
        raise RuntimeError("TikTok refresh tidak mengembalikan access_token.")

    updated = db.upsert_tiktok_account(
        niche,
        {
            "open_id": str(tok.get("open_id") or acc.get("open_id") or ""),
            "union_id": str(acc.get("union_id") or ""),
            "display_name": str(acc.get("display_name") or ""),
            "username": str(acc.get("username") or ""),
            "avatar_url": str(acc.get("avatar_url") or ""),
            "scope": str(tok.get("scope") or acc.get("scope") or ""),
            "access_token": new_access,
            "refresh_token": str(tok.get("refresh_token") or refresh_token),
            "expires_at": now + int(tok.get("expires_in") or 86400),
            "refresh_expires_at": now + int(tok.get("refresh_expires_in") or 0),
        },
    )
    return new_access, updated


def query_creator_info(niche: str) -> dict[str, Any]:
    access_token, acc = ensure_access_token(niche)
    data = _query_creator_info_raw(access_token)
    if data.get("creator_username") or data.get("creator_nickname") or data.get("creator_avatar_url"):
        db.upsert_tiktok_account(
            niche,
            {
                **acc,
                "username": str(data.get("creator_username") or acc.get("username") or ""),
                "display_name": str(data.get("creator_nickname") or acc.get("display_name") or ""),
                "avatar_url": str(data.get("creator_avatar_url") or acc.get("avatar_url") or ""),
            },
        )
    return data


def fetch_user_stats(access_token: str, include_stats: bool = True) -> dict[str, Any]:
    fields = "open_id,union_id,avatar_url,display_name"
    if include_stats:
        fields += ",follower_count,following_count,likes_count,video_count"
    with httpx.Client(timeout=20.0) as client:
        resp = client.get(
            USER_INFO_URL,
            params={"fields": fields},
            headers={"Authorization": f"Bearer {access_token}"},
        )
    if resp.status_code != 200:
        raise RuntimeError(_extract_tt_error(resp))
    body = resp.json()
    err = body.get("error") or {}
    if isinstance(err, dict) and err.get("code") not in ("", "ok", None):
        raise RuntimeError(_extract_tt_error(resp))
    return (body.get("data") or {}).get("user") or {}


def fetch_video_list(access_token: str, max_videos: int = 25) -> list[dict[str, Any]]:
    fields = (
        "id,title,video_description,duration,create_time,"
        "cover_image_url,share_url,view_count,like_count,comment_count,share_count"
    )
    out: list[dict[str, Any]] = []
    cursor: int | None = None
    with httpx.Client(timeout=25.0) as client:
        for _ in range(2):
            remaining = max_videos - len(out)
            if remaining <= 0:
                break
            payload: dict[str, Any] = {"max_count": min(20, remaining)}
            if cursor is not None:
                payload["cursor"] = cursor
            resp = client.post(
                VIDEO_LIST_URL,
                params={"fields": fields},
                headers={
                    "Authorization": f"Bearer {access_token}",
                    "Content-Type": "application/json; charset=UTF-8",
                },
                json=payload,
            )
            if resp.status_code != 200:
                raise RuntimeError(_extract_tt_error(resp))
            body = resp.json()
            err = body.get("error") or {}
            if isinstance(err, dict) and err.get("code") not in ("", "ok", None):
                raise RuntimeError(_extract_tt_error(resp))
            data = body.get("data") or {}
            videos = data.get("videos") or []
            if isinstance(videos, list):
                out.extend(videos)
            next_cursor = data.get("cursor")
            if not data.get("has_more") or not next_cursor or len(out) >= max_videos:
                break
            cursor = int(next_cursor)
    return out[:max_videos]


def _compute_chunks(video_size: int) -> tuple[int, int]:
    if video_size <= 0:
        raise ValueError("File video kosong (0 bytes).")
    if video_size <= _SINGLE_CHUNK_LIMIT:
        return video_size, 1
    chunk_size = _MULTI_CHUNK_SIZE
    total_chunk_count = max(1, video_size // chunk_size)
    return chunk_size, total_chunk_count


def publish_video_direct(
    niche: str,
    video_path: Path,
    title: str,
    privacy_level: str,
    allow_comment: bool = False,
    allow_duet: bool = False,
    allow_stitch: bool = False,
    brand_organic_toggle: bool = False,
    brand_content_toggle: bool = False,
    video_cover_timestamp_ms: int = 500,
) -> dict[str, Any]:
    if not video_path.exists():
        raise FileNotFoundError(f"File video tidak ditemukan: {video_path}")
    if not privacy_level:
        raise ValueError("Privacy level TikTok wajib dipilih.")
    if brand_content_toggle and privacy_level == "SELF_ONLY":
        raise ValueError("Branded content tidak dapat menggunakan privacy SELF_ONLY.")

    video_size = video_path.stat().st_size
    chunk_size, total_chunk_count = _compute_chunks(video_size)
    access_token, _ = ensure_access_token(niche)

    payload = {
        "post_info": {
            "title": (title or "").strip()[:2200],
            "privacy_level": privacy_level,
            "disable_comment": not bool(allow_comment),
            "disable_duet": not bool(allow_duet),
            "disable_stitch": not bool(allow_stitch),
            "video_cover_timestamp_ms": max(0, int(video_cover_timestamp_ms)),
            "brand_organic_toggle": bool(brand_organic_toggle),
            "brand_content_toggle": bool(brand_content_toggle),
        },
        "source_info": {
            "source": "FILE_UPLOAD",
            "video_size": video_size,
            "chunk_size": chunk_size,
            "total_chunk_count": total_chunk_count,
        },
    }

    with httpx.Client(timeout=45.0) as client:
        init_resp = client.post(
            VIDEO_INIT_URL,
            headers={
                "Authorization": f"Bearer {access_token}",
                "Content-Type": "application/json; charset=UTF-8",
            },
            json=payload,
        )
    if init_resp.status_code != 200:
        raise RuntimeError(f"TikTok init upload gagal: {_extract_tt_error(init_resp)}")
    init_body = init_resp.json()
    err = init_body.get("error") or {}
    if err.get("code") and err.get("code") != "ok":
        raise RuntimeError(f"TikTok init upload gagal: {err.get('code')} {err.get('message', '')}".strip())

    init_data = init_body.get("data") or {}
    publish_id = str(init_data.get("publish_id") or "")
    upload_url = str(init_data.get("upload_url") or "")
    if not publish_id or not upload_url:
        raise RuntimeError("TikTok tidak mengembalikan publish_id atau upload_url.")

    # Upload binary chunk(s) sequentially via PUT
    with open(video_path, "rb") as fh, httpx.Client(timeout=300.0) as client:
        for i in range(total_chunk_count):
            start = i * chunk_size
            read_len = video_size - start if i == total_chunk_count - 1 else chunk_size
            blob = fh.read(read_len)
            end = start + len(blob) - 1
            put_resp = client.put(
                upload_url,
                content=blob,
                headers={
                    "Content-Type": "video/mp4",
                    "Content-Length": str(len(blob)),
                    "Content-Range": f"bytes {start}-{end}/{video_size}",
                },
            )
            if put_resp.status_code not in (200, 201, 206):
                raise RuntimeError(
                    f"Upload chunk {i + 1}/{total_chunk_count} ke TikTok gagal (HTTP {put_resp.status_code}): {put_resp.text[:240]}"
                )

    return {
        "publish_id": publish_id,
        "video_size": video_size,
        "total_chunk_count": total_chunk_count,
    }


def fetch_publish_status(niche: str, publish_id: str) -> dict[str, Any]:
    access_token, _ = ensure_access_token(niche)
    with httpx.Client(timeout=25.0) as client:
        resp = client.post(
            PUBLISH_STATUS_URL,
            headers={
                "Authorization": f"Bearer {access_token}",
                "Content-Type": "application/json; charset=UTF-8",
            },
            json={"publish_id": publish_id},
        )
    if resp.status_code != 200:
        raise RuntimeError(f"Cek status publish TikTok gagal: {_extract_tt_error(resp)}")
    body = resp.json()
    err = body.get("error") or {}
    if err.get("code") and err.get("code") != "ok":
        raise RuntimeError(f"{err.get('code')}: {err.get('message', '')}".strip(": "))
    return body.get("data") or {}


def _read_json_safe(path: Path) -> dict[str, Any]:
    try:
        if path.exists():
            obj = json.loads(path.read_text(encoding="utf-8"))
            return obj if isinstance(obj, dict) else {}
    except Exception:
        pass
    return {}


def get_social_status() -> dict[str, Any]:
    tt_map = {a["niche"]: a for a in db.list_tiktok_accounts()}
    niches: dict[str, Any] = {}

    for niche in ("podcast", "gaming"):
        yt_dir = settings.youtube_config_dir(niche)
        yt_cfg = _read_json_safe(yt_dir / "config.json")
        yt_tok = _read_json_safe(yt_dir / "token.json")
        yt_connected = bool(yt_tok.get("refresh_token") or yt_tok.get("access_token"))

        fb_dir = settings.facebook_config_dir(niche)
        fb_tok = _read_json_safe(fb_dir / "token.json")
        fb_connected = bool(fb_tok.get("pageAccessToken"))

        niches[niche] = {
            "youtube": {
                "connected": yt_connected,
                "configured": bool(yt_cfg.get("clientId")),
                "scope": str(yt_tok.get("scope") or ""),
            },
            "facebook": {
                "connected": fb_connected,
                "page_id": str(fb_tok.get("pageId") or ""),
                "page_name": str(fb_tok.get("pageName") or ""),
                "updated_at": str(fb_tok.get("updatedAt") or ""),
            },
            "instagram": instagram.get_instagram_status(niche),
            "tiktok": _sanitize_account(tt_map.get(niche)),
        }

    return {
        "tiktok_configured": is_configured(),
        "tiktok_redirect_uri": settings.resolved_tiktok_redirect_uri,
        "niches": niches,
    }
