from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from typing import Any, Callable

import httpx

from .config import settings

GRAPH_VERSION = "v21.0"
GRAPH_API = f"https://graph.facebook.com/{GRAPH_VERSION}"
_STATUS_TTL_SEC = 300

_cache_lock = threading.Lock()
_status_cache: dict[str, tuple[float, dict[str, Any]]] = {}

LogFn = Callable[[str, str], None]


def _load_meta_token(niche: str) -> dict[str, Any]:
    path = settings.facebook_config_dir(niche) / "token.json"
    if not path.exists():
        return {}
    try:
        obj = json.loads(path.read_text(encoding="utf-8"))
        return obj if isinstance(obj, dict) else {}
    except Exception:
        return {}


def _extract_meta_error(resp: httpx.Response) -> str:
    try:
        body = resp.json()
        err = body.get("error") or {}
        if isinstance(err, dict):
            msg = err.get("message") or ""
            code = err.get("code")
            if msg:
                return f"Meta API ({code}): {msg}" if code is not None else str(msg)
    except Exception:
        pass
    return resp.text[:300] or f"HTTP {resp.status_code}"


def _resolve_ig_account(page_id: str, page_token: str) -> dict[str, Any]:
    with httpx.Client(timeout=15.0) as client:
        resp = client.get(
            f"{GRAPH_API}/{page_id}",
            params={
                "fields": "id,name,instagram_business_account{id,username,name,profile_picture_url}",
                "access_token": page_token,
            },
        )
    if resp.status_code != 200:
        return {}
    data = resp.json()
    ig = data.get("instagram_business_account")
    return ig if isinstance(ig, dict) else {}


def _has_publish_permission(user_token: str) -> bool:
    if not user_token:
        return False
    try:
        with httpx.Client(timeout=15.0) as client:
            resp = client.get(
                f"{GRAPH_API}/me/permissions",
                params={"access_token": user_token},
            )
        if resp.status_code != 200:
            return False
        perms = resp.json().get("data") or []
        return any(
            p.get("permission") == "instagram_content_publish" and p.get("status") == "granted"
            for p in perms
        )
    except Exception:
        return False


def get_instagram_status(niche: str, force: bool = False) -> dict[str, Any]:
    now = time.time()
    if not force:
        with _cache_lock:
            cached = _status_cache.get(niche)
            if cached and now - cached[0] < _STATUS_TTL_SEC:
                return dict(cached[1])

    tok = _load_meta_token(niche)
    page_id = str(tok.get("pageId") or "")
    page_token = str(tok.get("pageAccessToken") or "")
    user_token = str(tok.get("userAccessToken") or page_token)

    result: dict[str, Any] = {
        "connected": False,
        "ig_user_id": "",
        "username": "",
        "name": "",
        "avatar_url": "",
        "has_publish_perm": False,
    }

    if page_id and page_token:
        try:
            ig = _resolve_ig_account(page_id, page_token)
            if ig.get("id"):
                result = {
                    "connected": True,
                    "ig_user_id": str(ig["id"]),
                    "username": str(ig.get("username") or ""),
                    "name": str(ig.get("name") or ""),
                    "avatar_url": str(ig.get("profile_picture_url") or ""),
                    "has_publish_perm": _has_publish_permission(user_token),
                }
        except Exception:
            pass

    with _cache_lock:
        _status_cache[niche] = (now, result)
    return dict(result)


def publish_reel(
    niche: str,
    video_path: Path,
    caption: str,
    thumb_offset_ms: int = 500,
    log_cb: LogFn | None = None,
) -> dict[str, Any]:
    """Upload & publish Instagram Reels via Meta Graph API v21.0 resumable upload."""
    if not video_path.exists():
        raise FileNotFoundError(f"File video tidak ditemukan: {video_path}")

    tok = _load_meta_token(niche)
    page_id = str(tok.get("pageId") or "")
    page_token = str(tok.get("pageAccessToken") or "")
    if not (page_id and page_token):
        raise RuntimeError(
            f"Token Meta/Facebook untuk Nukil {niche.title()} belum tersedia di "
            f"{settings.facebook_config_dir(niche)}/token.json."
        )

    ig = _resolve_ig_account(page_id, page_token)
    ig_user_id = str(ig.get("id") or "")
    username = str(ig.get("username") or "")
    if not ig_user_id:
        raise RuntimeError(
            f"Instagram Business Account belum terhubung ke Facebook Page Nukil {niche.title()}."
        )

    # Prefer userAccessToken (has instagram_content_publish); fallback to pageAccessToken
    api_token = str(tok.get("userAccessToken") or page_token)
    video_size = video_path.stat().st_size
    if video_size <= 0:
        raise ValueError("File video kosong (0 bytes).")

    def _log(msg: str, level: str = "info") -> None:
        if log_cb:
            log_cb(msg, level)

    _log(f"Membuat container IG Reels untuk @{username or ig_user_id}...", "info")
    with httpx.Client(timeout=45.0) as client:
        init_resp = client.post(
            f"{GRAPH_API}/{ig_user_id}/media",
            data={
                "media_type": "REELS",
                "upload_type": "resumable",
                "caption": (caption or "").strip()[:2200],
                "share_to_feed": "true",
                "thumb_offset": str(max(0, int(thumb_offset_ms))),
                "access_token": api_token,
            },
        )
    if init_resp.status_code != 200:
        raise RuntimeError(f"IG init container gagal: {_extract_meta_error(init_resp)}")

    init_data = init_resp.json()
    container_id = str(init_data.get("id") or "")
    upload_uri = str(init_data.get("uri") or "")
    if not container_id or not upload_uri:
        raise RuntimeError(f"IG tidak mengembalikan container id/uri: {init_data}")

    _log(f"Mengunggah video ke Instagram ({video_size / (1024 * 1024):.1f} MB)...", "info")
    video_bytes = video_path.read_bytes()
    with httpx.Client(timeout=300.0) as client:
        up_resp = client.post(
            upload_uri,
            content=video_bytes,
            headers={
                "Authorization": f"OAuth {api_token}",
                "offset": "0",
                "file_size": str(video_size),
                "Content-Type": "application/octet-stream",
            },
        )
    if up_resp.status_code not in (200, 201):
        raise RuntimeError(f"IG upload binary gagal (HTTP {up_resp.status_code}): {up_resp.text[:240]}")

    _log(f"Menunggu Instagram memproses Reels (container {container_id})...", "info")
    status_code = "IN_PROGRESS"
    for _ in range(40):
        time.sleep(3)
        with httpx.Client(timeout=20.0) as client:
            st_resp = client.get(
                f"{GRAPH_API}/{container_id}",
                params={"fields": "status_code,status", "access_token": api_token},
            )
        if st_resp.status_code != 200:
            continue
        st_data = st_resp.json()
        status_code = str(st_data.get("status_code") or "")
        if status_code in ("FINISHED", "PUBLISHED"):
            break
        if status_code in ("ERROR", "EXPIRED"):
            raise RuntimeError(f"IG gagal memproses Reels ({status_code}): {st_data.get('status') or ''}")
    else:
        raise RuntimeError(f"Timeout menunggu proses Instagram Reels (status terakhir: {status_code}).")

    with httpx.Client(timeout=30.0) as client:
        pub_resp = client.post(
            f"{GRAPH_API}/{ig_user_id}/media_publish",
            data={"creation_id": container_id, "access_token": api_token},
        )
    if pub_resp.status_code != 200:
        raise RuntimeError(f"IG media_publish gagal: {_extract_meta_error(pub_resp)}")

    media_id = str(pub_resp.json().get("id") or "")
    permalink = ""
    if media_id:
        try:
            with httpx.Client(timeout=15.0) as client:
                pl_resp = client.get(
                    f"{GRAPH_API}/{media_id}",
                    params={"fields": "id,permalink", "access_token": api_token},
                )
            if pl_resp.status_code == 200:
                permalink = str(pl_resp.json().get("permalink") or "")
        except Exception:
            pass

    return {
        "id": media_id,
        "url": permalink,
        "username": username,
        "container_id": container_id,
    }


def _wait_ig_container(
    client: httpx.Client,
    container_id: str,
    api_token: str,
    label: str = "IG media",
    max_polls: int = 24,
) -> None:
    status_code = "IN_PROGRESS"
    for _ in range(max_polls):
        st_resp = client.get(
            f"{GRAPH_API}/{container_id}",
            params={"fields": "status_code,status", "access_token": api_token},
        )
        if st_resp.status_code == 200:
            st_data = st_resp.json()
            status_code = str(st_data.get("status_code") or "")
            if status_code in ("FINISHED", "PUBLISHED"):
                return
            if status_code in ("ERROR", "EXPIRED"):
                raise RuntimeError(
                    f"{label} gagal diproses ({status_code}): {st_data.get('status') or ''}"
                )
        time.sleep(2.5)
    raise RuntimeError(f"Timeout menunggu {label} (status terakhir: {status_code}).")


def publish_fb_photo(
    niche: str,
    image_paths: list[Path],
    caption: str,
    log_cb: LogFn | None = None,
) -> dict[str, Any]:
    """Publish single photo or multi-photo post to Facebook Page via Meta Graph API v21.0."""
    valid_paths = [Path(p) for p in image_paths if Path(p).exists()]
    if not valid_paths:
        raise FileNotFoundError("File gambar tidak ditemukan untuk Facebook Page.")

    tok = _load_meta_token(niche)
    page_id = str(tok.get("pageId") or "")
    page_token = str(tok.get("pageAccessToken") or "")
    if not (page_id and page_token):
        raise RuntimeError(
            f"Token Meta/Facebook untuk Nukil {niche.title()} belum tersedia di "
            f"{settings.facebook_config_dir(niche)}/token.json."
        )

    def _log(msg: str, level: str = "info") -> None:
        if log_cb:
            log_cb(msg, level)

    with httpx.Client(timeout=60.0) as client:
        if len(valid_paths) == 1:
            img_path = valid_paths[0]
            _log(f"Upload foto tunggal ke Facebook Page ({img_path.name})...", "info")
            with img_path.open("rb") as fh:
                resp = client.post(
                    f"{GRAPH_API}/{page_id}/photos",
                    data={
                        "caption": (caption or "").strip()[:2200],
                        "published": "true",
                        "access_token": page_token,
                    },
                    files={"source": (img_path.name, fh, "image/jpeg")},
                )
            if resp.status_code != 200:
                raise RuntimeError(f"FB upload foto gagal: {_extract_meta_error(resp)}")
            data = resp.json()
            post_id = str(data.get("post_id") or data.get("id") or "")
            return {
                "id": post_id,
                "url": f"https://www.facebook.com/{post_id}" if post_id else "",
            }

        media_ids: list[str] = []
        for idx, img_path in enumerate(valid_paths, 1):
            _log(f"Upload slide {idx}/{len(valid_paths)} ke Facebook ({img_path.name})...", "info")
            with img_path.open("rb") as fh:
                resp = client.post(
                    f"{GRAPH_API}/{page_id}/photos",
                    data={"published": "false", "access_token": page_token},
                    files={"source": (img_path.name, fh, "image/jpeg")},
                )
            if resp.status_code != 200:
                raise RuntimeError(f"FB upload slide {idx} gagal: {_extract_meta_error(resp)}")
            fid = str(resp.json().get("id") or "")
            if not fid:
                raise RuntimeError(f"FB tidak mengembalikan id untuk slide {idx}.")
            media_ids.append(fid)

        feed_data: dict[str, Any] = {
            "message": (caption or "").strip()[:2200],
            "access_token": page_token,
        }
        for i, fid in enumerate(media_ids):
            feed_data[f"attached_media[{i}]"] = json.dumps({"media_fbid": fid})

        _log(f"Publish post multi-foto Facebook ({len(media_ids)} slide)...", "info")
        feed_resp = client.post(f"{GRAPH_API}/{page_id}/feed", data=feed_data)
        if feed_resp.status_code != 200:
            raise RuntimeError(f"FB publish multi-foto gagal: {_extract_meta_error(feed_resp)}")
        post_id = str(feed_resp.json().get("id") or "")
        return {
            "id": post_id,
            "url": f"https://www.facebook.com/{post_id}" if post_id else "",
        }


def publish_ig_photo(
    niche: str,
    image_urls: list[str],
    caption: str,
    log_cb: LogFn | None = None,
) -> dict[str, Any]:
    """Publish single photo or carousel (2-10 slides) to Instagram Feed via Meta Graph API v21.0."""
    urls = [u.strip() for u in image_urls if u and u.strip()]
    if not urls:
        raise ValueError("URL gambar publik kosong untuk Instagram.")
    if len(urls) > 10:
        urls = urls[:10]

    tok = _load_meta_token(niche)
    page_id = str(tok.get("pageId") or "")
    page_token = str(tok.get("pageAccessToken") or "")
    if not (page_id and page_token):
        raise RuntimeError(
            f"Token Meta/Facebook untuk Nukil {niche.title()} belum tersedia di "
            f"{settings.facebook_config_dir(niche)}/token.json."
        )

    ig = _resolve_ig_account(page_id, page_token)
    ig_user_id = str(ig.get("id") or "")
    username = str(ig.get("username") or "")
    if not ig_user_id:
        raise RuntimeError(
            f"Instagram Business Account belum terhubung ke Facebook Page Nukil {niche.title()}."
        )
    api_token = str(tok.get("userAccessToken") or page_token)

    def _log(msg: str, level: str = "info") -> None:
        if log_cb:
            log_cb(msg, level)

    with httpx.Client(timeout=45.0) as client:
        if len(urls) == 1:
            _log(f"Membuat container IG Photo untuk @{username or ig_user_id}...", "info")
            init_resp = client.post(
                f"{GRAPH_API}/{ig_user_id}/media",
                data={
                    "image_url": urls[0],
                    "caption": (caption or "").strip()[:2200],
                    "access_token": api_token,
                },
            )
            if init_resp.status_code != 200:
                raise RuntimeError(f"IG init photo gagal: {_extract_meta_error(init_resp)}")
            container_id = str(init_resp.json().get("id") or "")
            if not container_id:
                raise RuntimeError("IG tidak mengembalikan container id untuk foto.")
            _wait_ig_container(client, container_id, api_token, label="IG Photo")
        else:
            child_ids: list[str] = []
            for idx, img_url in enumerate(urls, 1):
                _log(f"Membuat child container IG Carousel {idx}/{len(urls)}...", "info")
                cr = client.post(
                    f"{GRAPH_API}/{ig_user_id}/media",
                    data={
                        "image_url": img_url,
                        "is_carousel_item": "true",
                        "access_token": api_token,
                    },
                )
                if cr.status_code != 200:
                    raise RuntimeError(f"IG init carousel item {idx} gagal: {_extract_meta_error(cr)}")
                cid = str(cr.json().get("id") or "")
                if not cid:
                    raise RuntimeError(f"IG tidak mengembalikan id item carousel {idx}.")
                _wait_ig_container(client, cid, api_token, label=f"IG Carousel item {idx}")
                child_ids.append(cid)

            _log(f"Membuat parent container IG Carousel ({len(child_ids)} slide)...", "info")
            pr = client.post(
                f"{GRAPH_API}/{ig_user_id}/media",
                data={
                    "media_type": "CAROUSEL",
                    "children": ",".join(child_ids),
                    "caption": (caption or "").strip()[:2200],
                    "access_token": api_token,
                },
            )
            if pr.status_code != 200:
                raise RuntimeError(f"IG init carousel parent gagal: {_extract_meta_error(pr)}")
            container_id = str(pr.json().get("id") or "")
            if not container_id:
                raise RuntimeError("IG tidak mengembalikan parent container id.")
            _wait_ig_container(client, container_id, api_token, label="IG Carousel")

        pub_resp = client.post(
            f"{GRAPH_API}/{ig_user_id}/media_publish",
            data={"creation_id": container_id, "access_token": api_token},
        )
        if pub_resp.status_code != 200:
            raise RuntimeError(f"IG media_publish gagal: {_extract_meta_error(pub_resp)}")
        media_id = str(pub_resp.json().get("id") or "")
        permalink = ""
        if media_id:
            try:
                pl_resp = client.get(
                    f"{GRAPH_API}/{media_id}",
                    params={"fields": "id,permalink", "access_token": api_token},
                )
                if pl_resp.status_code == 200:
                    permalink = str(pl_resp.json().get("permalink") or "")
            except Exception:
                pass

    return {
        "id": media_id,
        "url": permalink,
        "username": username,
        "container_id": container_id,
    }
