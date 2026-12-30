from __future__ import annotations

import datetime as dt
import json
import os
import re
import statistics
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import httpx

from . import creators, db, tiktok
from .config import settings

GRAPH_VERSION = "v21.0"
GRAPH_API = f"https://graph.facebook.com/{GRAPH_VERSION}"
YT_API = "https://www.googleapis.com/youtube/v3"
YT_TOKEN_URL = "https://oauth2.googleapis.com/token"
_CACHE_TTL_SEC = 600
_WIB = dt.timezone(dt.timedelta(hours=7))

_cache_lock = threading.Lock()
_analytics_cache: dict[str, tuple[float, dict[str, Any]]] = {}


def _now_wib_date() -> str:
    return dt.datetime.now(_WIB).strftime("%Y-%m-%d")


def _parse_iso_duration(dur: str) -> int:
    if not dur:
        return 0
    m = re.match(r"^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$", dur)
    if not m:
        return 0
    days, hours, mins, secs = (int(x or 0) for x in m.groups())
    return days * 86400 + hours * 3600 + mins * 60 + secs


def _safe_int(val: Any, default: int = 0) -> int:
    try:
        return int(val)
    except (TypeError, ValueError):
        return default


def _first_line_title(text: str, fallback: str, max_len: int = 100) -> str:
    for line in (text or "").splitlines():
        st = line.strip()
        if st:
            return st if len(st) <= max_len else f"{st[: max_len - 1].rstrip()}…"
    return fallback


def _read_json(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {}
    try:
        obj = json.loads(path.read_text(encoding="utf-8"))
        return obj if isinstance(obj, dict) else {}
    except Exception:
        return {}


def _write_secret_json(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"{json.dumps(data, indent=2)}\n", encoding="utf-8")
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def _empty_platform(platform: str, note: str = "", error: str = "") -> dict[str, Any]:
    return {
        "platform": platform,
        "connected": False,
        "account_name": "",
        "handle": "",
        "avatar_url": "",
        "profile_url": "",
        "followers": None,
        "followers_delta": None,
        "total_views": None,
        "views_delta": None,
        "video_count": None,
        "recent_views": 0,
        "recent_likes": 0,
        "recent_comments": 0,
        "avg_views": None,
        "videos": [],
        "note": note,
        "error": error,
    }


def _extract_meta_error(resp: httpx.Response) -> str:
    try:
        err = (resp.json() or {}).get("error") or {}
        if isinstance(err, dict) and err.get("message"):
            return f"Meta API ({err.get('code')}): {err.get('message')}"
    except Exception:
        pass
    return resp.text[:240] or f"HTTP {resp.status_code}"


def _refresh_youtube_token(cfg: dict[str, Any], tok: dict[str, Any], tok_path: Path) -> str:
    access_token = str(tok.get("access_token") or "")
    expires_raw = tok.get("expires_at")
    now_ms = int(time.time() * 1000)
    exp_ms = 0
    if expires_raw is not None:
        try:
            exp_val = float(expires_raw)
            exp_ms = int(exp_val if exp_val > 1e12 else exp_val * 1000)
        except (TypeError, ValueError):
            exp_ms = 0

    if access_token and exp_ms > now_ms + 60_000:
        return access_token

    client_id = str(cfg.get("clientId") or cfg.get("client_id") or "")
    client_secret = str(cfg.get("clientSecret") or cfg.get("client_secret") or "")
    refresh_token = str(tok.get("refresh_token") or tok.get("refreshToken") or "")
    if not (client_id and client_secret and refresh_token):
        if access_token:
            return access_token
        raise RuntimeError("Kredensial refresh YouTube tidak lengkap.")

    with httpx.Client(timeout=20.0) as client:
        resp = client.post(
            YT_TOKEN_URL,
            data={
                "client_id": client_id,
                "client_secret": client_secret,
                "refresh_token": refresh_token,
                "grant_type": "refresh_token",
            },
        )
    if resp.status_code != 200:
        raise RuntimeError(f"Refresh token YouTube gagal ({resp.status_code}): {resp.text[:200]}")
    body = resp.json()
    new_at = str(body.get("access_token") or "")
    if not new_at:
        raise RuntimeError("Token YouTube baru kosong.")
    expires_in = _safe_int(body.get("expires_in"), 3600)
    updated = dict(tok)
    updated["access_token"] = new_at
    updated["expires_at"] = now_ms + expires_in * 1000
    if body.get("scope"):
        updated["scope"] = body["scope"]
    _write_secret_json(tok_path, updated)
    return new_at


def _fetch_youtube(niche: str) -> dict[str, Any]:
    cfg_dir = settings.youtube_config_dir(niche)
    cfg_path = cfg_dir / "config.json"
    tok_path = cfg_dir / "token.json"
    cfg = _read_json(cfg_path)
    tok = _read_json(tok_path)
    if not cfg or not tok:
        return _empty_platform("youtube", note="Akun YouTube belum terhubung.")

    try:
        access_token = _refresh_youtube_token(cfg, tok, tok_path)
        headers = {"Authorization": f"Bearer {access_token}"}
        with httpx.Client(timeout=20.0, headers=headers) as client:
            ch_resp = client.get(
                f"{YT_API}/channels",
                params={"part": "snippet,statistics,contentDetails", "mine": "true"},
            )
            if ch_resp.status_code != 200:
                raise RuntimeError(f"YouTube channels error ({ch_resp.status_code}): {ch_resp.text[:200]}")
            items = ch_resp.json().get("items") or []
            if not items:
                return _empty_platform("youtube", error="Channel YouTube tidak ditemukan pada akun ini.")
            ch = items[0]
            sn = ch.get("snippet") or {}
            st = ch.get("statistics") or {}
            thumbs = sn.get("thumbnails") or {}
            avatar_url = (
                (thumbs.get("medium") or {}).get("url")
                or (thumbs.get("default") or {}).get("url")
                or ""
            )
            custom_url = str(sn.get("customUrl") or "")
            ch_id = str(ch.get("id") or "")
            profile_url = (
                f"https://www.youtube.com/{custom_url}"
                if custom_url
                else (f"https://www.youtube.com/channel/{ch_id}" if ch_id else "")
            )
            uploads_pl = (
                (ch.get("contentDetails") or {})
                .get("relatedPlaylists", {})
                .get("uploads", "")
            )

            videos: list[dict[str, Any]] = []
            if uploads_pl:
                pl_resp = client.get(
                    f"{YT_API}/playlistItems",
                    params={"part": "contentDetails", "playlistId": uploads_pl, "maxResults": 30},
                )
                if pl_resp.status_code == 200:
                    vid_ids = [
                        str((it.get("contentDetails") or {}).get("videoId") or "")
                        for it in (pl_resp.json().get("items") or [])
                    ]
                    vid_ids = [v for v in vid_ids if v]
                    if vid_ids:
                        vr = client.get(
                            f"{YT_API}/videos",
                            params={"part": "snippet,statistics,contentDetails", "id": ",".join(vid_ids[:30])},
                        )
                        if vr.status_code == 200:
                            for v in vr.json().get("items") or []:
                                vid = str(v.get("id") or "")
                                vsn = v.get("snippet") or {}
                                vst = v.get("statistics") or {}
                                vcd = v.get("contentDetails") or {}
                                dur_sec = _parse_iso_duration(str(vcd.get("duration") or ""))
                                views = _safe_int(vst.get("viewCount"))
                                likes = _safe_int(vst.get("likeCount"))
                                comments = _safe_int(vst.get("commentCount"))
                                eng = round((likes + comments) / views * 100, 2) if views > 0 else 0.0
                                vth = vsn.get("thumbnails") or {}
                                thumb_url = (
                                    (vth.get("medium") or {}).get("url")
                                    or (vth.get("high") or {}).get("url")
                                    or (vth.get("default") or {}).get("url")
                                    or ""
                                )
                                vurl = (
                                    f"https://www.youtube.com/shorts/{vid}"
                                    if 0 < dur_sec <= 65
                                    else f"https://www.youtube.com/watch?v={vid}"
                                )
                                videos.append(
                                    {
                                        "id": vid,
                                        "platform": "youtube",
                                        "title": str(vsn.get("title") or vid),
                                        "published_at": str(vsn.get("publishedAt") or ""),
                                        "duration_sec": dur_sec,
                                        "thumbnail_url": thumb_url,
                                        "url": vurl,
                                        "views": views,
                                        "reach": None,
                                        "shares": None,
                                        "saved": None,
                                        "likes": likes,
                                        "comments": comments,
                                        "engagement_rate": eng,
                                        "media_format": "video",
                                        "caption": str(vsn.get("description") or "")[:300],
                                    }
                                )

        recent_views = sum(_safe_int(v["views"]) for v in videos)
        recent_likes = sum(_safe_int(v["likes"]) for v in videos)
        recent_comments = sum(_safe_int(v["comments"]) for v in videos)
        avg_views = round(recent_views / len(videos)) if videos else 0
        return {
            "platform": "youtube",
            "connected": True,
            "account_name": str(sn.get("title") or ""),
            "handle": custom_url,
            "avatar_url": avatar_url,
            "profile_url": profile_url,
            "followers": _safe_int(st.get("subscriberCount")),
            "followers_delta": None,
            "total_views": _safe_int(st.get("viewCount")),
            "views_delta": None,
            "video_count": _safe_int(st.get("videoCount")),
            "recent_views": recent_views,
            "recent_likes": recent_likes,
            "recent_comments": recent_comments,
            "avg_views": avg_views,
            "videos": videos,
            "note": "",
            "error": "",
        }
    except Exception as exc:
        res = _empty_platform("youtube", error=str(exc))
        res["connected"] = True
        return res


def _fetch_facebook(niche: str) -> dict[str, Any]:
    tok = _read_json(settings.facebook_config_dir(niche) / "token.json")
    page_id = str(tok.get("pageId") or "")
    page_token = str(tok.get("pageAccessToken") or "")
    if not page_id or not page_token:
        return _empty_platform("facebook", note="Akun Facebook Page belum terhubung.")

    try:
        with httpx.Client(timeout=20.0) as client:
            pr = client.get(
                f"{GRAPH_API}/{page_id}",
                params={
                    "fields": "id,name,followers_count,fan_count,picture.type(large){url}",
                    "access_token": page_token,
                },
            )
            if pr.status_code != 200:
                raise RuntimeError(_extract_meta_error(pr))
            pdata = pr.json()

            rr = client.get(
                f"{GRAPH_API}/{page_id}/video_reels",
                params={
                    "fields": (
                        "id,description,created_time,length,permalink_url,views,"
                        "thumbnails{uri},likes.summary(true).limit(0),comments.summary(true).limit(0)"
                    ),
                    "limit": 25,
                    "access_token": page_token,
                },
            )
            if rr.status_code != 200:
                raise RuntimeError(_extract_meta_error(rr))
            raw_reels = rr.json().get("data") or []

        videos: list[dict[str, Any]] = []
        for d in raw_reels:
            rid = str(d.get("id") or "")
            desc = str(d.get("description") or "")
            perm = str(d.get("permalink_url") or "")
            url = f"https://www.facebook.com{perm}" if perm.startswith("/") else perm
            views = _safe_int(d.get("views"))
            likes = _safe_int(((d.get("likes") or {}).get("summary") or {}).get("total_count"))
            comments = _safe_int(((d.get("comments") or {}).get("summary") or {}).get("total_count"))
            eng = round((likes + comments) / views * 100, 2) if views > 0 else 0.0
            thumbs = ((d.get("thumbnails") or {}).get("data") or [])
            thumb_url = str((thumbs[0] or {}).get("uri") or "") if thumbs else ""
            try:
                dur_sec = int(round(float(d.get("length") or 0)))
            except (TypeError, ValueError):
                dur_sec = 0
            videos.append(
                {
                    "id": rid,
                    "platform": "facebook",
                    "title": _first_line_title(desc, "Facebook Reel"),
                    "published_at": str(d.get("created_time") or ""),
                    "duration_sec": dur_sec,
                    "thumbnail_url": thumb_url,
                    "url": url,
                    "views": views,
                    "reach": None,
                    "shares": None,
                    "saved": None,
                    "likes": likes,
                    "comments": comments,
                    "engagement_rate": eng,
                    "media_format": "video",
                    "caption": desc[:300],
                }
            )

        recent_views = sum(_safe_int(v["views"]) for v in videos)
        recent_likes = sum(_safe_int(v["likes"]) for v in videos)
        recent_comments = sum(_safe_int(v["comments"]) for v in videos)
        avg_views = round(recent_views / len(videos)) if videos else 0
        followers = pdata.get("followers_count")
        if followers is None:
            followers = pdata.get("fan_count")
        avatar_url = str(((pdata.get("picture") or {}).get("data") or {}).get("url") or "")
        return {
            "platform": "facebook",
            "connected": True,
            "account_name": str(pdata.get("name") or ""),
            "handle": f"@{str(pdata.get('name') or '').lower().replace(' ', '')}" if pdata.get("name") else "",
            "avatar_url": avatar_url,
            "profile_url": f"https://www.facebook.com/{page_id}",
            "followers": _safe_int(followers),
            "followers_delta": None,
            "total_views": recent_views,
            "views_delta": None,
            "video_count": len(videos),
            "recent_views": recent_views,
            "recent_likes": recent_likes,
            "recent_comments": recent_comments,
            "avg_views": avg_views,
            "videos": videos,
            "note": "Total views dihitung dari 25 Reels terbaru." if videos else "",
            "error": "",
        }
    except Exception as exc:
        res = _empty_platform("facebook", error=str(exc))
        res["connected"] = True
        return res


def _fetch_ig_media_insights(client: httpx.Client, media_id: str, page_token: str) -> dict[str, int]:
    for metric in ("views,reach,saved,shares,total_interactions", "views,reach", "reach"):
        try:
            ir = client.get(
                f"{GRAPH_API}/{media_id}/insights",
                params={"metric": metric, "access_token": page_token},
            )
            if ir.status_code != 200:
                continue
            out: dict[str, int] = {}
            for item in ir.json().get("data") or []:
                name = str(item.get("name") or "")
                if not name:
                    continue
                vals = item.get("values") or []
                raw_val = vals[0].get("value") if vals and isinstance(vals[0], dict) else item.get("value")
                out[name] = _safe_int(raw_val)
            if out:
                return out
        except Exception:
            continue
    return {}


def _fetch_instagram(niche: str) -> dict[str, Any]:
    tok = _read_json(settings.facebook_config_dir(niche) / "token.json")
    page_id = str(tok.get("pageId") or "")
    page_token = str(tok.get("pageAccessToken") or "")
    if not page_id or not page_token:
        return _empty_platform("instagram", note="Akun Instagram belum terhubung (via Meta/Facebook).")

    try:
        with httpx.Client(timeout=20.0) as client:
            pr = client.get(
                f"{GRAPH_API}/{page_id}",
                params={
                    "fields": (
                        "instagram_business_account{"
                        "id,username,name,profile_picture_url,followers_count,follows_count,media_count"
                        "}"
                    ),
                    "access_token": page_token,
                },
            )
            if pr.status_code != 200:
                raise RuntimeError(_extract_meta_error(pr))
            ig = pr.json().get("instagram_business_account")
            if not isinstance(ig, dict) or not ig.get("id"):
                return _empty_platform("instagram", note="Instagram Business Account belum terhubung ke Facebook Page.")

            ig_id = str(ig["id"])
            mr = client.get(
                f"{GRAPH_API}/{ig_id}/media",
                params={
                    "fields": "id,caption,media_type,media_product_type,permalink,thumbnail_url,media_url,timestamp,like_count,comments_count",
                    "limit": 25,
                    "access_token": page_token,
                },
            )
            if mr.status_code != 200:
                raise RuntimeError(_extract_meta_error(mr))
            raw_media = mr.json().get("data") or []

            media_ids = [str(d.get("id") or "") for d in raw_media if d.get("id")]
            ins_by_id: dict[str, dict[str, int]] = {}
            if media_ids:
                with ThreadPoolExecutor(max_workers=6) as pool:
                    futures = {
                        mid: pool.submit(_fetch_ig_media_insights, client, mid, page_token)
                        for mid in media_ids
                    }
                    for mid, fut in futures.items():
                        try:
                            ins_by_id[mid] = fut.result()
                        except Exception:
                            ins_by_id[mid] = {}

        videos: list[dict[str, Any]] = []
        for d in raw_media:
            mid = str(d.get("id") or "")
            cap = str(d.get("caption") or "")
            likes = _safe_int(d.get("like_count"))
            comments = _safe_int(d.get("comments_count"))
            ins = ins_by_id.get(mid) or {}
            views = ins.get("views")
            reach = ins.get("reach")
            shares = ins.get("shares")
            saved = ins.get("saved")
            if views is not None:
                eng: float | None = (
                    round(((likes + comments + (shares or 0) + (saved or 0)) / views) * 100, 2)
                    if views > 0
                    else 0.0
                )
            else:
                eng = None
            mt = str(d.get("media_type") or "").upper()
            media_format = "carousel" if mt == "CAROUSEL_ALBUM" else ("photo" if mt == "IMAGE" else "video")
            videos.append(
                {
                    "id": mid,
                    "platform": "instagram",
                    "title": _first_line_title(cap, "Instagram Reel"),
                    "published_at": str(d.get("timestamp") or ""),
                    "duration_sec": None,
                    "thumbnail_url": str(d.get("thumbnail_url") or d.get("media_url") or ""),
                    "url": str(d.get("permalink") or ""),
                    "views": views,
                    "reach": reach,
                    "shares": shares,
                    "saved": saved,
                    "likes": likes,
                    "comments": comments,
                    "engagement_rate": eng,
                    "media_format": media_format,
                    "caption": cap[:300],
                }
            )

        username = str(ig.get("username") or "")
        recent_likes = sum(_safe_int(v["likes"]) for v in videos)
        recent_comments = sum(_safe_int(v["comments"]) for v in videos)
        videos_with_views = [v for v in videos if v["views"] is not None]
        if videos_with_views:
            recent_views = sum(_safe_int(v["views"]) for v in videos_with_views)
            total_views: int | None = recent_views
            avg_views: int | None = round(recent_views / len(videos_with_views))
            note = f"Total views dihitung dari {len(videos_with_views)} konten IG terbaru."
        elif videos:
            recent_views = 0
            total_views = None
            avg_views = None
            note = "Views/reach IG butuh izin tambahan instagram_manage_insights; saat ini menampilkan followers, likes, dan comments."
        else:
            recent_views = 0
            total_views = 0
            avg_views = 0
            note = ""
        return {
            "platform": "instagram",
            "connected": True,
            "account_name": str(ig.get("name") or username),
            "handle": f"@{username}" if username else "",
            "avatar_url": str(ig.get("profile_picture_url") or ""),
            "profile_url": f"https://www.instagram.com/{username}/" if username else "",
            "followers": _safe_int(ig.get("followers_count")),
            "followers_delta": None,
            "total_views": total_views,
            "views_delta": None,
            "video_count": _safe_int(ig.get("media_count")),
            "recent_views": recent_views,
            "recent_likes": recent_likes,
            "recent_comments": recent_comments,
            "avg_views": avg_views,
            "videos": videos,
            "note": note,
            "error": "",
        }
    except Exception as exc:
        res = _empty_platform("instagram", error=str(exc))
        res["connected"] = True
        return res


def _fetch_tiktok(niche: str) -> dict[str, Any]:
    acc = db.get_tiktok_account(niche)
    if not acc:
        return _empty_platform("tiktok", note="Akun TikTok belum terhubung. Login lewat tab Settings.")

    username = str(acc.get("username") or "")
    account_name = str(acc.get("display_name") or username)
    avatar_url = str(acc.get("avatar_url") or "")
    profile_url = f"https://www.tiktok.com/@{username}" if username else ""

    try:
        access_token, acc = tiktok.ensure_access_token(niche)
        username = str(acc.get("username") or username)
        account_name = str(acc.get("display_name") or username or account_name)
        avatar_url = str(acc.get("avatar_url") or avatar_url)
        profile_url = f"https://www.tiktok.com/@{username}" if username else ""

        granted = {
            s.strip()
            for s in str(acc.get("scope") or "").replace(" ", ",").split(",")
            if s.strip()
        }
        has_stats = "user.info.stats" in granted
        has_videos = "video.list" in granted

        if not has_stats and not has_videos:
            return {
                "platform": "tiktok",
                "connected": True,
                "account_name": account_name,
                "handle": f"@{username}" if username else "",
                "avatar_url": avatar_url,
                "profile_url": profile_url,
                "followers": None,
                "followers_delta": None,
                "total_views": None,
                "views_delta": None,
                "video_count": None,
                "recent_views": 0,
                "recent_likes": 0,
                "recent_comments": 0,
                "avg_views": None,
                "videos": [],
                "note": (
                    "Scope user.info.stats & video.list belum aktif di token ini. "
                    "Klik Reconnect TikTok di Settings untuk menarik metrik."
                ),
                "error": "",
            }

        followers: int | None = None
        video_count: int | None = None
        videos: list[dict[str, Any]] = []
        notes: list[str] = []

        if has_stats:
            u = tiktok.fetch_user_stats(access_token, include_stats=True)
            followers = _safe_int(u.get("follower_count"))
            video_count = _safe_int(u.get("video_count"))
            account_name = str(u.get("display_name") or account_name)
            avatar_url = str(u.get("avatar_url") or avatar_url)
        else:
            notes.append("Scope user.info.stats belum aktif (klik Reconnect TikTok di Settings).")

        recent_views = 0
        recent_likes = 0
        recent_comments = 0
        total_views: int | None = None
        avg_views: int | None = None

        if has_videos:
            raw_vids = tiktok.fetch_video_list(access_token, max_videos=25)
            for item in raw_vids:
                vid = str(item.get("id") or "")
                desc = str(item.get("video_description") or "").strip()
                title = str(item.get("title") or "").strip() or (
                    desc.splitlines()[0][:120] if desc else f"TikTok {vid}"
                )
                ct = _safe_int(item.get("create_time"))
                published_at = (
                    dt.datetime.fromtimestamp(ct, tz=dt.timezone.utc).isoformat().replace("+00:00", "Z")
                    if ct > 0
                    else ""
                )
                views = _safe_int(item.get("view_count"))
                likes = _safe_int(item.get("like_count"))
                comments = _safe_int(item.get("comment_count"))
                shares = _safe_int(item.get("share_count"))
                eng = round(((likes + comments + shares) / views) * 100, 2) if views > 0 else 0.0
                url = str(item.get("share_url") or "") or (
                    f"https://www.tiktok.com/@{username}/video/{vid}" if username and vid else ""
                )
                duration_sec = _safe_int(item.get("duration")) or None
                videos.append(
                    {
                        "id": vid,
                        "platform": "tiktok",
                        "title": title,
                        "published_at": published_at,
                        "duration_sec": duration_sec,
                        "thumbnail_url": str(item.get("cover_image_url") or ""),
                        "url": url,
                        "views": views,
                        "reach": None,
                        "shares": shares,
                        "saved": None,
                        "likes": likes,
                        "comments": comments,
                        "engagement_rate": eng,
                        "media_format": "video",
                        "caption": desc[:300],
                    }
                )
            recent_views = sum(_safe_int(v["views"]) for v in videos)
            recent_likes = sum(_safe_int(v["likes"]) for v in videos)
            recent_comments = sum(_safe_int(v["comments"]) for v in videos)
            total_views = recent_views
            avg_views = round(recent_views / len(videos)) if videos else 0
            if video_count is None:
                video_count = len(videos)
            if videos:
                notes.append(f"Total views dihitung dari {len(videos)} video TikTok terbaru.")
        else:
            notes.append("Scope video.list belum aktif (klik Reconnect TikTok di Settings).")

        return {
            "platform": "tiktok",
            "connected": True,
            "account_name": account_name,
            "handle": f"@{username}" if username else "",
            "avatar_url": avatar_url,
            "profile_url": profile_url,
            "followers": followers,
            "followers_delta": None,
            "total_views": total_views,
            "views_delta": None,
            "video_count": video_count,
            "recent_views": recent_views,
            "recent_likes": recent_likes,
            "recent_comments": recent_comments,
            "avg_views": avg_views,
            "videos": videos,
            "note": " ".join(notes),
            "error": "",
        }
    except Exception as exc:
        res = _empty_platform("tiktok", error=str(exc))
        res["connected"] = True
        res["account_name"] = account_name
        res["handle"] = f"@{username}" if username else ""
        res["avatar_url"] = avatar_url
        res["profile_url"] = profile_url
        return res


def _norm_key_text(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (text or "").lower()).strip()[:36]


_REPURPOSE_STOPWORDS = {
    "yang", "dan", "ini", "itu", "bikin", "banget", "kalau", "kalo", "buat", "dari",
    "untuk", "pada", "dengan", "tapi", "cuma", "bisa", "lagi", "pas", "jadi", "sama",
    "ada", "gak", "nggak", "tidak", "udah", "sudah", "aja", "saja", "lebih", "paling",
    "malah", "tetap", "apa", "siapa", "kenapa", "gimana", "kata", "soal", "saat",
    "shorts", "reels", "youtube", "tiktok", "instagram", "facebook", "nukilpodcast",
    "nukilgaming", "viral", "fyp",
}

_PLAT_ORDER = ("youtube", "facebook", "instagram", "tiktok")
_DAY_LABELS = ("Sen", "Sel", "Rab", "Kam", "Jum", "Sab", "Min")
_TIME_SLOTS = (
    ("00-06", "00–06 Dini Hari", 0, 6),
    ("06-09", "06–09 Pagi", 6, 9),
    ("09-12", "09–12 Siang Awal", 9, 12),
    ("12-15", "12–15 Siang", 12, 15),
    ("15-18", "15–18 Sore", 15, 18),
    ("18-21", "18–21 Prime Time", 18, 21),
    ("21-24", "21–24 Malam", 21, 24),
)
_DURATION_BUCKETS = (
    ("<25s", "< 25s", 0, 25),
    ("25-40s", "25–40s", 25, 40),
    ("40-60s", "40–60s", 40, 60),
    (">60s", "> 60s", 60, 10**9),
)
_FORMAT_LABELS = (
    ("video", "Video / Reels"),
    ("photo", "Foto"),
    ("carousel", "Carousel"),
)


def _strip_meta_lines(text: str) -> str:
    kept: list[str] = []
    for line in (text or "").splitlines():
        st = line.strip()
        if not st:
            continue
        low = st.lower()
        if low.startswith(("sc:", "sumber:", "source:", "credit:")):
            continue
        # Remove hashtags so creator/brand tags don't create false matches
        st = re.sub(r"#[a-z0-9_]+", " ", st, flags=re.IGNORECASE)
        kept.append(st)
    return " ".join(kept)


def _sig_tokens(text: str) -> set[str]:
    cleaned = _strip_meta_lines(text)
    words = re.findall(r"[a-z0-9]{4,}", cleaned.lower())
    return {w for w in words if w not in _REPURPOSE_STOPWORDS}


def _has_cross_match(video: dict[str, Any], candidates: list[dict[str, Any]]) -> bool:
    v_toks = _sig_tokens(f"{video.get('title', '')}\n{video.get('caption', '')}")
    v_dur = _safe_int(video.get("duration_sec"))
    for c in candidates:
        c_toks = _sig_tokens(f"{c.get('title', '')}\n{c.get('caption', '')}")
        if not v_toks or not c_toks:
            continue
        inter = v_toks & c_toks
        union = v_toks | c_toks
        if len(inter) >= 4 or (union and len(inter) / len(union) >= 0.30 and len(inter) >= 2):
            return True
        c_dur = _safe_int(c.get("duration_sec"))
        if v_dur > 0 and c_dur > 0 and abs(v_dur - c_dur) <= 3 and len(inter) >= 2:
            return True
    return False


def _parse_wib_dt(iso_str: str) -> dt.datetime | None:
    raw = str(iso_str or "").strip()
    if not raw:
        return None
    norm = re.sub(r"\+0000$", "+00:00", raw)
    if norm.endswith("Z"):
        norm = norm[:-1] + "+00:00"
    try:
        parsed = dt.datetime.fromisoformat(norm)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=dt.timezone.utc)
    return parsed.astimezone(_WIB)


def _build_creator_lookup(niche: str) -> tuple[dict[str, str], dict[str, str]]:
    handle_map: dict[str, str] = {}
    slug_map: dict[str, str] = {}
    try:
        items = creators.list_creators(niche)
    except Exception:
        items = []
    for c in items:
        cname = str(c.get("name") or "").strip()
        if not cname:
            continue
        slug = str(c.get("slug") or "").strip().lower()
        if slug:
            slug_map[slug] = cname
        handle_map[cname.lower()] = cname
        h = str(c.get("handle") or "").strip().lower()
        if h:
            handle_map[h] = cname
            handle_map[h.lstrip("@")] = cname
        socials = c.get("socials") or {}
        if isinstance(socials, dict):
            for s_val in socials.values():
                if not s_val:
                    continue
                sv = str(s_val).strip().lower()
                if sv:
                    handle_map[sv] = cname
                    handle_map[sv.lstrip("@")] = cname
    return slug_map, handle_map


def _clean_source_credit(raw: str) -> str:
    txt = str(raw or "").strip()
    txt = re.sub(r"https?://\S+", "", txt).strip()
    txt = re.sub(
        r"^(?:youtube|yt|instagram|ig|tiktok|tt|facebook|fb|channel|ch|creator|kreator)\s*[:\-–—]?\s*",
        "",
        txt,
        flags=re.IGNORECASE,
    ).strip()
    txt = re.split(r"[|•·\n]", txt)[0].strip()
    txt = re.sub(r"\s+", " ", txt).strip(" -–—,:;")
    return txt[:40] if txt else ""


def _attach_creators_and_content(
    niche: str,
    videos: list[dict[str, Any]],
    contents: list[dict[str, Any]],
) -> None:
    slug_map, handle_map = _build_creator_lookup(niche)
    by_id: dict[tuple[str, str], dict[str, Any]] = {}
    by_url: dict[tuple[str, str], dict[str, Any]] = {}
    by_text: dict[tuple[str, str], dict[str, Any]] = {}
    token_entries: list[tuple[set[str], dict[str, Any]]] = []

    for c in contents:
        toks = _sig_tokens(f"{c.get('title_hook', '')}\n{c.get('caption', '')}")
        if len(toks) >= 3:
            token_entries.append((toks, c))
        tkey = _norm_key_text(str(c.get("title_hook") or ""))
        ckey = _norm_key_text(str(c.get("caption") or ""))
        pr = c.get("publish_results") or {}
        if not isinstance(pr, dict):
            continue
        for plat, res in pr.items():
            if not isinstance(res, dict) or not res.get("ok"):
                continue
            rid = str(res.get("id") or "").strip()
            rurl = str(res.get("url") or "").strip().rstrip("/").lower()
            if rid:
                by_id[(plat, rid)] = c
            if rurl:
                by_url[(plat, rurl)] = c
            if tkey:
                by_text[(plat, tkey)] = c
            if ckey:
                by_text[(plat, ckey)] = c

    credit_re = re.compile(r"(?im)^(?:sc|sumber|source|credit)\s*:\s*(.+)$")
    mention_re = re.compile(r"@[a-z0-9._]{2,}", re.IGNORECASE)

    for v in videos:
        plat = str(v.get("platform") or "")
        vid = str(v.get("id") or "").strip()
        vurl = str(v.get("url") or "").strip().rstrip("/").lower()
        tkey = _norm_key_text(str(v.get("title") or ""))
        ckey = _norm_key_text(str(v.get("caption") or ""))

        matched_content: dict[str, Any] | None = (
            by_id.get((plat, vid))
            or by_url.get((plat, vurl))
            or (by_text.get((plat, tkey)) if tkey else None)
            or (by_text.get((plat, ckey)) if ckey else None)
        )
        if not matched_content and plat == "instagram" and vurl:
            for (bp, bu), bc in by_url.items():
                if bp == "instagram" and (vurl in bu or bu in vurl):
                    matched_content = bc
                    break
        if not matched_content and token_entries:
            vtoks = _sig_tokens(f"{v.get('title', '')}\n{v.get('caption', '')}")
            if len(vtoks) >= 3:
                best_score = 0
                best_c: dict[str, Any] | None = None
                for ctoks, c in token_entries:
                    inter_len = len(vtoks & ctoks)
                    if inter_len >= 3 and inter_len > best_score:
                        best_score = inter_len
                        best_c = c
                matched_content = best_c

        v["content_id"] = str(matched_content.get("id") or "") if matched_content else ""

        creator_name = ""
        if matched_content:
            cslug = str(matched_content.get("creator_slug") or "").strip().lower()
            if cslug:
                creator_name = slug_map.get(cslug) or cslug.replace("-", " ").title()
            if not creator_name:
                cname_raw = str(matched_content.get("creator_name") or "").strip()
                if cname_raw:
                    creator_name = handle_map.get(cname_raw.lower()) or cname_raw

        caption = str(v.get("caption") or "")
        if not creator_name:
            m = credit_re.search(caption)
            if m:
                raw_credit = m.group(1).strip()
                for h in mention_re.findall(raw_credit):
                    found = handle_map.get(h.lower())
                    if found:
                        creator_name = found
                        break
                if not creator_name:
                    cleaned = _clean_source_credit(raw_credit)
                    if cleaned:
                        creator_name = handle_map.get(cleaned.lower()) or cleaned
        if not creator_name:
            for h in mention_re.findall(caption):
                hl = h.lower()
                if hl in ("@nukilpodcast", "@nukilgaming"):
                    continue
                found = handle_map.get(hl)
                if found:
                    creator_name = found
                    break
        v["creator"] = creator_name


def _build_clip_matrix(
    videos: list[dict[str, Any]],
    contents: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    content_by_id = {str(c.get("id") or ""): c for c in contents if c.get("id")}
    clusters: list[dict[str, Any]] = []
    by_content_key: dict[str, dict[str, Any]] = {}

    for v in videos:
        plat = str(v.get("platform") or "")
        cid = str(v.get("content_id") or "")
        target: dict[str, Any] | None = None

        if cid:
            existing = by_content_key.get(cid)
            if existing and plat not in existing["plats"]:
                target = existing
            elif not existing:
                target = {"key": f"content:{cid}", "content_id": cid, "plats": {}, "videos": []}
                by_content_key[cid] = target
                clusters.append(target)

        if target is None:
            for cl in clusters:
                if plat in cl["plats"]:
                    continue
                if _has_cross_match(v, cl["videos"]):
                    target = cl
                    break

        if target is None:
            target = {
                "key": f"{plat}:{v.get('id') or len(clusters)}",
                "content_id": cid,
                "plats": {},
                "videos": [],
            }
            clusters.append(target)

        target["plats"][plat] = v
        target["videos"].append(v)

    matrix: list[dict[str, Any]] = []
    for cl in clusters:
        vlist = cl["videos"]
        cid = str(cl.get("content_id") or "")
        cref = content_by_id.get(cid) if cid else None
        best_v = max(vlist, key=lambda x: (_safe_int(x.get("views")), _safe_int(x.get("likes"))))
        title = (
            str(cref.get("title_hook") or "").strip() if cref else ""
        ) or str(best_v.get("title") or "")
        thumb = next((str(x.get("thumbnail_url") or "") for x in vlist if x.get("thumbnail_url")), "")
        creator = next((str(x.get("creator") or "") for x in vlist if x.get("creator")), "")
        dur = next((_safe_int(x.get("duration_sec")) for x in vlist if _safe_int(x.get("duration_sec")) > 0), None)
        pub_latest = max((str(x.get("published_at") or "") for x in vlist), default="")
        media_format = str(vlist[0].get("media_format") or "video")

        plat_cells: dict[str, dict[str, Any]] = {}
        total_views = 0
        total_likes = 0
        total_comments = 0
        total_shares = 0
        total_saved = 0
        best_platform = ""
        best_views = -1
        for plat, pv in cl["plats"].items():
            vw = pv.get("views")
            vw_i = _safe_int(vw) if vw is not None else 0
            lk = _safe_int(pv.get("likes"))
            cm = _safe_int(pv.get("comments"))
            sh = _safe_int(pv.get("shares"))
            sv = _safe_int(pv.get("saved"))
            total_views += vw_i
            total_likes += lk
            total_comments += cm
            total_shares += sh
            total_saved += sv
            if vw is not None and vw_i > best_views:
                best_views = vw_i
                best_platform = plat
            plat_cells[plat] = {
                "id": str(pv.get("id") or ""),
                "views": vw,
                "likes": lk,
                "comments": cm,
                "shares": pv.get("shares"),
                "saved": pv.get("saved"),
                "reach": pv.get("reach"),
                "engagement_rate": pv.get("engagement_rate"),
                "url": str(pv.get("url") or ""),
                "published_at": str(pv.get("published_at") or ""),
            }

        matrix.append(
            {
                "clip_key": cl["key"],
                "title": title,
                "thumbnail_url": thumb,
                "creator": creator,
                "content_id": cid,
                "published_at": pub_latest,
                "duration_sec": dur,
                "media_format": media_format,
                "total_views": total_views,
                "total_likes": total_likes,
                "total_comments": total_comments,
                "total_shares": total_shares,
                "total_saved": total_saved,
                "platform_count": len(plat_cells),
                "best_platform": best_platform,
                "platforms": plat_cells,
            }
        )

    matrix.sort(key=lambda r: (r["total_views"], r["total_likes"]), reverse=True)
    return matrix


def _build_creator_leaderboard(
    videos: list[dict[str, Any]],
    clip_matrix: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    clip_counts: dict[str, int] = {}
    for row in clip_matrix:
        cname = str(row.get("creator") or "").strip()
        if cname:
            clip_counts[cname] = clip_counts.get(cname, 0) + 1

    groups: dict[str, list[dict[str, Any]]] = {}
    for v in videos:
        cname = str(v.get("creator") or "").strip()
        if not cname:
            continue
        groups.setdefault(cname, []).append(v)

    out: list[dict[str, Any]] = []
    for cname, vlist in groups.items():
        with_views = [_safe_int(v.get("views")) for v in vlist if v.get("views") is not None]
        engs = [float(v["engagement_rate"]) for v in vlist if v.get("engagement_rate") is not None]
        total_views = sum(with_views)
        avg_views = round(total_views / len(with_views)) if with_views else 0
        by_plat: dict[str, dict[str, Any]] = {}
        for p in _PLAT_ORDER:
            pvs = [v for v in vlist if v.get("platform") == p]
            if not pvs:
                continue
            pv_vals = [_safe_int(v.get("views")) for v in pvs if v.get("views") is not None]
            ptot = sum(pv_vals)
            by_plat[p] = {
                "count": len(pvs),
                "total_views": ptot,
                "avg_views": round(ptot / len(pv_vals)) if pv_vals else 0,
            }
        best_plat = ""
        if by_plat:
            best_plat = max(by_plat.items(), key=lambda kv: (kv[1]["avg_views"], kv[1]["total_views"]))[0]
        out.append(
            {
                "creator": cname,
                "video_count": len(vlist),
                "clip_count": clip_counts.get(cname, len(vlist)),
                "total_views": total_views,
                "avg_views": avg_views,
                "total_likes": sum(_safe_int(v.get("likes")) for v in vlist),
                "total_comments": sum(_safe_int(v.get("comments")) for v in vlist),
                "total_shares": sum(_safe_int(v.get("shares")) for v in vlist),
                "total_saved": sum(_safe_int(v.get("saved")) for v in vlist),
                "avg_engagement_rate": round(sum(engs) / len(engs), 2) if engs else 0.0,
                "best_platform": best_plat,
                "by_platform": by_plat,
            }
        )

    out.sort(key=lambda r: (r["avg_views"], r["total_views"]), reverse=True)
    return out


def _empty_time_stats() -> dict[str, Any]:
    return {"count": 0, "views_count": 0, "total_views": 0, "avg_views": 0}


def _build_time_performance(videos: list[dict[str, Any]]) -> dict[str, Any]:
    slots_raw: dict[str, dict[str, Any]] = {
        key: {
            "key": key,
            "label": label,
            "count": 0,
            "views_count": 0,
            "total_views": 0,
            "avg_views": 0,
            "by_platform": {p: _empty_time_stats() for p in _PLAT_ORDER},
        }
        for key, label, _, _ in _TIME_SLOTS
    }
    days_raw: list[dict[str, Any]] = [
        {
            "day_index": idx,
            "label": label,
            "count": 0,
            "views_count": 0,
            "total_views": 0,
            "avg_views": 0,
            "by_platform": {p: _empty_time_stats() for p in _PLAT_ORDER},
        }
        for idx, label in enumerate(_DAY_LABELS)
    ]

    for v in videos:
        wib = _parse_wib_dt(str(v.get("published_at") or ""))
        if not wib:
            continue
        plat = str(v.get("platform") or "")
        vw = v.get("views")
        has_v = vw is not None
        vw_i = _safe_int(vw) if has_v else 0

        slot_key = _TIME_SLOTS[-1][0]
        for key, _, h_start, h_end in _TIME_SLOTS:
            if h_start <= wib.hour < h_end:
                slot_key = key
                break
        sr = slots_raw[slot_key]
        sr["count"] += 1
        if has_v:
            sr["views_count"] += 1
            sr["total_views"] += vw_i
        if plat in sr["by_platform"]:
            ps = sr["by_platform"][plat]
            ps["count"] += 1
            if has_v:
                ps["views_count"] += 1
                ps["total_views"] += vw_i

        dr = days_raw[wib.weekday()]
        dr["count"] += 1
        if has_v:
            dr["views_count"] += 1
            dr["total_views"] += vw_i
        if plat in dr["by_platform"]:
            pd = dr["by_platform"][plat]
            pd["count"] += 1
            if has_v:
                pd["views_count"] += 1
                pd["total_views"] += vw_i

    slots_out = []
    for key, _, _, _ in _TIME_SLOTS:
        sr = slots_raw[key]
        sr["avg_views"] = round(sr["total_views"] / sr["views_count"]) if sr["views_count"] > 0 else 0
        for ps in sr["by_platform"].values():
            ps["avg_views"] = round(ps["total_views"] / ps["views_count"]) if ps["views_count"] > 0 else 0
        slots_out.append(sr)

    for dr in days_raw:
        dr["avg_views"] = round(dr["total_views"] / dr["views_count"]) if dr["views_count"] > 0 else 0
        for pd in dr["by_platform"].values():
            pd["avg_views"] = round(pd["total_views"] / pd["views_count"]) if pd["views_count"] > 0 else 0

    def _pick_best(rows: list[dict[str, Any]], id_field: str) -> str:
        cands = [r for r in rows if r["views_count"] >= 2] or [r for r in rows if r["views_count"] >= 1]
        if not cands:
            return ""
        return str(max(cands, key=lambda r: (r["avg_views"], r["total_views"]))[id_field])

    return {
        "slots": slots_out,
        "days": days_raw,
        "best_slot": _pick_best(slots_out, "key"),
        "best_day": _pick_best(days_raw, "label"),
    }


def _build_duration_and_format_stats(videos: list[dict[str, Any]]) -> dict[str, Any]:
    dur_buckets = [
        {
            "key": key,
            "label": label,
            "min": lo,
            "max": hi,
            "views": [],
            "engs": [],
            "count": 0,
            "by_platform": {p: {"count": 0, "views": []} for p in _PLAT_ORDER},
        }
        for key, label, lo, hi in _DURATION_BUCKETS
    ]
    fmt_map = {
        fmt: {
            "format": fmt,
            "label": label,
            "count": 0,
            "views": [],
            "likes": 0,
            "shares": 0,
            "saved": 0,
            "engs": [],
        }
        for fmt, label in _FORMAT_LABELS
    }

    for v in videos:
        plat = str(v.get("platform") or "")
        vw = v.get("views")
        dur = _safe_int(v.get("duration_sec"))
        if dur > 0:
            for b in dur_buckets:
                if b["min"] <= dur < b["max"]:
                    b["count"] += 1
                    if vw is not None:
                        b["views"].append(_safe_int(vw))
                    if v.get("engagement_rate") is not None:
                        b["engs"].append(float(v["engagement_rate"]))
                    if plat in b["by_platform"]:
                        b["by_platform"][plat]["count"] += 1
                        if vw is not None:
                            b["by_platform"][plat]["views"].append(_safe_int(vw))
                    break

        mfmt = str(v.get("media_format") or "video").lower()
        if mfmt not in fmt_map:
            mfmt = "video"
        fb = fmt_map[mfmt]
        fb["count"] += 1
        if vw is not None:
            fb["views"].append(_safe_int(vw))
        fb["likes"] += _safe_int(v.get("likes"))
        fb["shares"] += _safe_int(v.get("shares"))
        fb["saved"] += _safe_int(v.get("saved"))
        if v.get("engagement_rate") is not None:
            fb["engs"].append(float(v["engagement_rate"]))

    by_duration: list[dict[str, Any]] = []
    for b in dur_buckets:
        vs = b["views"]
        es = b["engs"]
        bp_out = {}
        for p, pv in b["by_platform"].items():
            pvs = pv["views"]
            bp_out[p] = {
                "count": pv["count"],
                "avg_views": round(sum(pvs) / len(pvs)) if pvs else 0,
            }
        by_duration.append(
            {
                "key": b["key"],
                "label": b["label"],
                "count": b["count"],
                "avg_views": round(sum(vs) / len(vs)) if vs else 0,
                "median_views": round(statistics.median(vs)) if vs else 0,
                "avg_engagement_rate": round(sum(es) / len(es), 2) if es else 0.0,
                "by_platform": bp_out,
            }
        )

    best_dur_cands = [b for b in by_duration if b["count"] >= 1 and b["avg_views"] > 0]
    best_duration = (
        max(best_dur_cands, key=lambda b: (b["avg_views"], b["median_views"]))["key"]
        if best_dur_cands
        else ""
    )

    by_format: list[dict[str, Any]] = []
    for fmt, _ in _FORMAT_LABELS:
        fb = fmt_map[fmt]
        vs = fb["views"]
        es = fb["engs"]
        cnt = fb["count"]
        by_format.append(
            {
                "format": fmt,
                "label": fb["label"],
                "count": cnt,
                "avg_views": round(sum(vs) / len(vs)) if vs else 0,
                "avg_likes": round(fb["likes"] / cnt, 1) if cnt > 0 else 0.0,
                "avg_shares": round(fb["shares"] / cnt, 1) if cnt > 0 else 0.0,
                "avg_saved": round(fb["saved"] / cnt, 1) if cnt > 0 else 0.0,
                "avg_engagement_rate": round(sum(es) / len(es), 2) if es else 0.0,
            }
        )

    return {
        "by_duration": by_duration,
        "by_format": by_format,
        "best_duration": best_duration,
    }


def _find_repurpose_opportunities(
    niche: str,
    platforms: dict[str, dict[str, Any]],
    contents: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    thresholds = {"youtube": 1000, "facebook": 300, "instagram": 300, "tiktok": 500}
    healthy = {
        p: (platforms.get(p) or {})
        for p in _PLAT_ORDER
        if bool((platforms.get(p) or {}).get("connected") and not (platforms.get(p) or {}).get("error"))
    }
    if contents is None:
        contents = db.list_contents(niche=niche, limit=500)

    def _match_content_id(video: dict[str, Any]) -> str:
        existing = str(video.get("content_id") or "")
        if existing:
            return existing
        vt = _sig_tokens(f"{video.get('title', '')} {video.get('caption', '')}")
        for c in contents:
            ct = _sig_tokens(f"{c.get('title_hook', '')} {c.get('caption', '')}")
            if vt and ct and len(vt & ct) >= 3:
                return str(c.get("id") or "")
        return ""

    raw_candidates: list[dict[str, Any]] = []
    for src_plat, pdata in healthy.items():
        min_views = thresholds[src_plat]
        src_vids = pdata.get("videos") or []
        for v in sorted(src_vids, key=lambda x: _safe_int(x.get("views")), reverse=True):
            views = _safe_int(v.get("views"))
            if views < min_views:
                break
            blocked_for_v = set(
                creators.get_blocked_platforms(niche, "", str(v.get("creator") or ""))
            )
            missing = [
                other
                for other in _PLAT_ORDER
                if other != src_plat
                and other in healthy
                and other not in blocked_for_v
                and not _has_cross_match(v, healthy[other].get("videos") or [])
            ]
            if missing:
                raw_candidates.append(
                    {
                        "source_platform": src_plat,
                        "missing_platforms": missing,
                        "title": v.get("title") or "",
                        "views": views,
                        "likes": _safe_int(v.get("likes")),
                        "duration_sec": v.get("duration_sec"),
                        "url": v.get("url") or "",
                        "thumbnail_url": v.get("thumbnail_url") or "",
                        "content_id": _match_content_id(v),
                    }
                )

    raw_candidates.sort(key=lambda x: _safe_int(x.get("views")), reverse=True)
    out: list[dict[str, Any]] = []
    seen_token_sets: list[set[str]] = []
    for cand in raw_candidates:
        toks = _sig_tokens(str(cand.get("title") or ""))
        if toks and any(len(toks & prev) >= 3 or (len(toks | prev) > 0 and len(toks & prev) / len(toks | prev) >= 0.5) for prev in seen_token_sets):
            continue
        if toks:
            seen_token_sets.append(toks)
        out.append(cand)
        if len(out) >= 8:
            break
    return out


def _apply_deltas(niche: str, today: str, platforms: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    snapshots = db.list_analytics_snapshots(niche, limit_days=30)
    prev_by_plat: dict[str, dict[str, Any]] = {}
    for row in snapshots:
        if str(row["snapshot_date"]) < today:
            prev_by_plat[str(row["platform"])] = row

    for pname, p in platforms.items():
        if not p.get("connected") or p.get("error"):
            continue
        prev = prev_by_plat.get(pname)
        if prev:
            if p.get("followers") is not None:
                p["followers_delta"] = _safe_int(p["followers"]) - _safe_int(prev.get("followers"))
            if p.get("total_views") is not None:
                p["views_delta"] = _safe_int(p["total_views"]) - _safe_int(prev.get("total_views"))
    return snapshots


def get_niche_analytics(niche: str, force: bool = False) -> dict[str, Any]:
    if niche not in ("podcast", "gaming"):
        raise ValueError(f"Niche tidak dikenal: {niche}")

    now = time.time()
    if not force:
        with _cache_lock:
            cached = _analytics_cache.get(niche)
            if cached and now - cached[0] < _CACHE_TTL_SEC:
                data = dict(cached[1])
                data["last_insight"] = db.get_analytics_insight(niche)
                data["insight_history"] = db.list_analytics_insight_history(niche, limit=10)
                return data

    with ThreadPoolExecutor(max_workers=4) as pool:
        f_yt = pool.submit(_fetch_youtube, niche)
        f_fb = pool.submit(_fetch_facebook, niche)
        f_ig = pool.submit(_fetch_instagram, niche)
        f_tt = pool.submit(_fetch_tiktok, niche)
        platforms = {
            "youtube": f_yt.result(),
            "facebook": f_fb.result(),
            "instagram": f_ig.result(),
            "tiktok": f_tt.result(),
        }

    today = _now_wib_date()
    for pname, p in platforms.items():
        if p.get("connected") and not p.get("error") and (
            p.get("followers") is not None or p.get("total_views") is not None
        ):
            db.upsert_analytics_snapshot(
                snapshot_date=today,
                niche=niche,
                platform=pname,
                followers=_safe_int(p.get("followers")),
                total_views=_safe_int(p.get("total_views")),
                total_likes=_safe_int(p.get("recent_likes")),
                video_count=_safe_int(p.get("video_count")),
            )

    snapshots = _apply_deltas(niche, today, platforms)

    all_videos: list[dict[str, Any]] = []
    for pname in _PLAT_ORDER:
        all_videos.extend(platforms[pname].get("videos") or [])
    all_videos.sort(key=lambda v: str(v.get("published_at") or ""), reverse=True)

    contents = db.list_contents(niche=niche, limit=500)
    _attach_creators_and_content(niche, all_videos, contents)
    clip_matrix = _build_clip_matrix(all_videos, contents)
    creator_leaderboard = _build_creator_leaderboard(all_videos, clip_matrix)
    time_performance = _build_time_performance(all_videos)
    duration_format_stats = _build_duration_and_format_stats(all_videos)
    repurpose_opportunities = _find_repurpose_opportunities(niche, platforms, contents)

    summary = {
        "total_followers": sum(
            _safe_int(p.get("followers")) for p in platforms.values() if p.get("followers") is not None
        ),
        "total_views": sum(
            _safe_int(p.get("total_views")) for p in platforms.values() if p.get("total_views") is not None
        ),
        "total_likes": sum(_safe_int(p.get("recent_likes")) for p in platforms.values()),
        "total_comments": sum(_safe_int(p.get("recent_comments")) for p in platforms.values()),
        "total_shares": sum(_safe_int(v.get("shares")) for v in all_videos),
        "total_saved": sum(_safe_int(v.get("saved")) for v in all_videos),
        "total_videos_fetched": len(all_videos),
    }

    result = {
        "niche": niche,
        "fetched_at": db.now_iso(),
        "summary": summary,
        "platforms": platforms,
        "videos": all_videos,
        "snapshots": snapshots,
        "clip_matrix": clip_matrix,
        "creator_leaderboard": creator_leaderboard,
        "time_performance": time_performance,
        "duration_format_stats": duration_format_stats,
        "repurpose_opportunities": repurpose_opportunities,
        "last_insight": db.get_analytics_insight(niche),
        "insight_history": db.list_analytics_insight_history(niche, limit=10),
    }
    with _cache_lock:
        _analytics_cache[niche] = (now, result)
    return result
