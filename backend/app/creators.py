from __future__ import annotations

import json
import os
import re
import subprocess
import tempfile
import threading
from pathlib import Path
from typing import Any

from .config import settings

_lock = threading.RLock()
_VALID_PLATFORMS = ("youtube", "facebook", "instagram", "tiktok")


def slugify(text: str) -> str:
    s = re.sub(r"[^a-zA-Z0-9]+", "-", (text or "").lower()).strip("-")
    return s[:40] or "creator"


def _normalize_handle(val: str | None, require_at: bool = False) -> str | None:
    if val is None:
        return None
    s = str(val).strip()
    if not s:
        return None
    if require_at and not s.startswith("@") and not s.startswith("http"):
        s = "@" + s.lstrip("@")
    return s


def _normalize_entry(niche: str, raw: dict[str, Any]) -> dict[str, Any]:
    name = str(raw.get("name") or "").strip()
    if not name:
        raise ValueError("Nama kreator wajib diisi.")

    handle_raw = _normalize_handle(raw.get("handle"), require_at=True)
    if not handle_raw:
        raise ValueError("Handle YouTube wajib diisi (mis. @WindahBasudara).")

    slug = slugify(str(raw.get("slug") or name))
    channel_id = str(raw.get("channel_id") or "").strip()

    raw_socials = raw.get("socials") if isinstance(raw.get("socials"), dict) else {}
    socials = {
        "youtube": _normalize_handle(raw_socials.get("youtube"), require_at=True) or handle_raw,
        "instagram": _normalize_handle(raw_socials.get("instagram"), require_at=True),
        "tiktok": _normalize_handle(raw_socials.get("tiktok"), require_at=True),
        "facebook": _normalize_handle(raw_socials.get("facebook"), require_at=False),
    }

    raw_tags = raw.get("tags") or []
    if isinstance(raw_tags, str):
        raw_tags = [t.strip() for t in raw_tags.split(",")]
    tags: list[str] = []
    seen: set[str] = set()
    for t in raw_tags:
        clean = str(t).strip().lower()
        if clean and clean not in seen:
            seen.add(clean)
            tags.append(clean)

    default_tabs = ["videos"] if niche == "podcast" else ["videos", "streams"]
    raw_tabs = raw.get("tabs") or default_tabs
    tabs = [str(t).strip().lower() for t in raw_tabs if str(t).strip().lower() in ("videos", "streams")]
    if not tabs:
        tabs = default_tabs

    default_layout = str(raw.get("default_layout") or ("face" if niche == "podcast" else "split")).strip().lower()
    if default_layout not in ("face", "split", "blur", "center"):
        default_layout = "face" if niche == "podcast" else "split"

    raw_blocked = raw.get("blocked_platforms") or []
    if isinstance(raw_blocked, str):
        raw_blocked = [p.strip() for p in raw_blocked.split(",")]
    blocked_platforms: list[str] = []
    seen_bp: set[str] = set()
    for p in raw_blocked:
        clean_p = str(p).strip().lower()
        if clean_p in _VALID_PLATFORMS and clean_p not in seen_bp:
            seen_bp.add(clean_p)
            blocked_platforms.append(clean_p)

    return {
        "name": name,
        "slug": slug,
        "handle": handle_raw,
        "channel_id": channel_id,
        "socials": socials,
        "tags": tags,
        "default_layout": default_layout,
        "tabs": tabs,
        "blocked_platforms": blocked_platforms,
        "active": bool(raw.get("active", True)),
    }


def _read_raw(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    data = json.loads(path.read_text(encoding="utf-8"))
    return data if isinstance(data, list) else []


def _write_atomic(path: Path, items: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(items, f, indent=2, ensure_ascii=False)
            f.write("\n")
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def list_creators(niche: str) -> list[dict[str, Any]]:
    path = settings.niche_references_path(niche)
    with _lock:
        raw_items = _read_raw(path)
    out: list[dict[str, Any]] = []
    for raw in raw_items:
        try:
            out.append(_normalize_entry(niche, raw))
        except ValueError:
            continue
    return out


def get_blocked_platforms(niche: str, creator_slug: str = "", creator_name: str = "") -> list[str]:
    slug_q = str(creator_slug or "").strip().lower()
    name_q = str(creator_name or "").strip().lower()
    if not slug_q and not name_q:
        return []
    try:
        items = list_creators(niche)
    except Exception:
        return []
    for it in items:
        it_slug = str(it.get("slug") or "").strip().lower()
        it_name = str(it.get("name") or "").strip().lower()
        it_handle = str(it.get("handle") or "").strip().lower()
        socials = it.get("socials") or {}
        social_vals = {
            str(v).strip().lower()
            for v in (socials.values() if isinstance(socials, dict) else [])
            if v
        }
        social_vals_bare = {v.lstrip("@") for v in social_vals}
        if slug_q and slug_q == it_slug:
            return list(it.get("blocked_platforms") or [])
        if name_q and (
            name_q == it_name
            or name_q == it_slug
            or name_q == it_handle
            or name_q == it_handle.lstrip("@")
            or name_q in social_vals
            or name_q in social_vals_bare
        ):
            return list(it.get("blocked_platforms") or [])
    return []


def list_blocked_map(niche: str) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    try:
        items = list_creators(niche)
    except Exception:
        return out
    for it in items:
        bp = list(it.get("blocked_platforms") or [])
        if not bp:
            continue
        out[str(it.get("slug") or "").lower()] = bp
        out[str(it.get("name") or "").lower()] = bp
    return out


def create_creator(niche: str, data: dict[str, Any]) -> dict[str, Any]:
    path = settings.niche_references_path(niche)
    entry = _normalize_entry(niche, data)
    with _lock:
        items = _read_raw(path)
        if any(str(it.get("slug") or "") == entry["slug"] for it in items):
            raise ValueError(f"Slug '{entry['slug']}' sudah ada di daftar {niche}.")
        items.append(entry)
        _write_atomic(path, items)
    return entry


def update_creator(niche: str, slug: str, data: dict[str, Any]) -> dict[str, Any]:
    path = settings.niche_references_path(niche)
    entry = _normalize_entry(niche, {**data, "slug": data.get("slug") or slug})
    with _lock:
        items = _read_raw(path)
        idx = next((i for i, it in enumerate(items) if str(it.get("slug") or "") == slug), -1)
        if idx == -1:
            raise KeyError(f"Kreator '{slug}' tidak ditemukan.")
        if entry["slug"] != slug and any(str(it.get("slug") or "") == entry["slug"] for it in items):
            raise ValueError(f"Slug '{entry['slug']}' sudah dipakai kreator lain.")
        items[idx] = entry
        _write_atomic(path, items)
    return entry


def set_creator_active(niche: str, slug: str, active: bool) -> dict[str, Any]:
    path = settings.niche_references_path(niche)
    with _lock:
        items = _read_raw(path)
        idx = next((i for i, it in enumerate(items) if str(it.get("slug") or "") == slug), -1)
        if idx == -1:
            raise KeyError(f"Kreator '{slug}' tidak ditemukan.")
        items[idx]["active"] = bool(active)
        updated = _normalize_entry(niche, items[idx])
        items[idx] = updated
        _write_atomic(path, items)
    return updated


def delete_creator(niche: str, slug: str) -> bool:
    path = settings.niche_references_path(niche)
    with _lock:
        items = _read_raw(path)
        new_items = [it for it in items if str(it.get("slug") or "") != slug]
        if len(new_items) == len(items):
            return False
        _write_atomic(path, new_items)
    return True


def resolve_youtube_channel(handle_or_url: str) -> dict[str, Any]:
    raw = handle_or_url.strip()
    if not raw:
        raise ValueError("Masukkan @handle atau URL YouTube.")
    if raw.startswith("http://") or raw.startswith("https://"):
        url = raw.rstrip("/")
        if not any(url.endswith(suffix) for suffix in ("/videos", "/streams", "/shorts")):
            url += "/videos"
    else:
        handle = raw if raw.startswith("@") else f"@{raw.lstrip('@')}"
        url = f"https://www.youtube.com/{handle}/videos"

    cmd = [
        "yt-dlp",
        "--no-update",
        "--js-runtimes",
        "node",
        "--flat-playlist",
        "--playlist-items", "1",
        "--dump-single-json",
        "--no-warnings",
    ]
    if settings.cookies_path.exists():
        cmd += ["--cookies", str(settings.cookies_path)]
    cmd.append(url)

    res = subprocess.run(cmd, capture_output=True, text=True, timeout=25)
    if res.returncode != 0 or not res.stdout.strip():
        detail = (res.stderr or "").strip()
        raise RuntimeError(detail[:250] or "Gagal membaca informasi channel YouTube.")

    data = json.loads(res.stdout)
    entries = data.get("entries") or []
    first = entries[0] if entries and isinstance(entries[0], dict) else {}

    channel_id = str(
        data.get("channel_id")
        or first.get("playlist_channel_id")
        or first.get("channel_id")
        or ""
    ).strip()
    name = str(
        data.get("channel")
        or data.get("uploader")
        or first.get("playlist_uploader")
        or first.get("channel")
        or ""
    ).strip()
    uploader_id = str(
        data.get("uploader_id")
        or first.get("uploader_id")
        or ""
    ).strip()

    if not uploader_id.startswith("@"):
        if raw.startswith("@"):
            uploader_id = raw
        elif not raw.startswith("http"):
            uploader_id = f"@{raw.lstrip('@')}"
        else:
            m = re.search(r"youtube\.com/(@[^/?#]+)", raw)
            uploader_id = m.group(1) if m else ""

    if not channel_id:
        raise RuntimeError("Channel ID tidak ditemukan dari URL/handle tersebut.")

    return {
        "channel_id": channel_id,
        "name": name,
        "handle": uploader_id,
        "slug": slugify(name or uploader_id.lstrip("@")),
    }
