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

from . import db, tiktok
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
                                        "likes": likes,
                                        "comments": comments,
                                        "engagement_rate": eng,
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
                    "likes": likes,
                    "comments": comments,
                    "engagement_rate": eng,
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
                        "likes": likes,
                        "comments": comments,
                        "engagement_rate": eng,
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


def _new_method_bucket() -> dict[str, Any]:
    return {
        "count": 0,
        "views_count": 0,
        "total_views": 0,
        "avg_views": 0,
        "median_views": 0,
        "total_likes": 0,
        "avg_likes": 0.0,
        "total_comments": 0,
        "avg_comments": 0.0,
        "avg_engagement_rate": 0.0,
        "_views": [],
        "_engs": [],
    }


def _finalize_bucket(b: dict[str, Any]) -> dict[str, Any]:
    views_list = b.pop("_views", [])
    engs_list = b.pop("_engs", [])
    b["avg_views"] = round(b["total_views"] / b["views_count"]) if b["views_count"] > 0 else 0
    b["median_views"] = round(statistics.median(views_list)) if views_list else 0
    b["avg_likes"] = round(b["total_likes"] / b["count"], 1) if b["count"] > 0 else 0.0
    b["avg_comments"] = round(b["total_comments"] / b["count"], 1) if b["count"] > 0 else 0.0
    b["avg_engagement_rate"] = round(sum(engs_list) / len(engs_list), 2) if engs_list else 0.0
    return b


def _accumulate_bucket(b: dict[str, Any], v: dict[str, Any]) -> None:
    b["count"] += 1
    b["total_likes"] += _safe_int(v.get("likes"))
    b["total_comments"] += _safe_int(v.get("comments"))
    if v.get("views") is not None:
        vw = _safe_int(v.get("views"))
        b["views_count"] += 1
        b["total_views"] += vw
        b["_views"].append(vw)
    if v.get("engagement_rate") is not None:
        try:
            b["_engs"].append(float(v["engagement_rate"]))
        except (TypeError, ValueError):
            pass


def _attach_publish_methods(niche: str, videos: list[dict[str, Any]]) -> dict[str, Any]:
    overrides = db.list_video_publish_methods(niche)
    contents = db.list_contents(niche=niche, limit=500)
    by_id: dict[tuple[str, str], str] = {}
    by_url: dict[tuple[str, str], str] = {}
    by_text: dict[tuple[str, str], str] = {}
    token_entries: list[tuple[str, set[str], str]] = []

    for c in contents:
        pr = c.get("publish_results") or {}
        if not isinstance(pr, dict):
            continue
        title_key = _norm_key_text(str(c.get("title_hook") or ""))
        cap_key = _norm_key_text(str(c.get("caption") or ""))
        toks = _sig_tokens(f"{c.get('title_hook', '')}\n{c.get('caption', '')}")
        for plat, res in pr.items():
            if not isinstance(res, dict) or not res.get("ok"):
                continue
            method = "manual" if str(res.get("method") or "").lower() == "manual" else "api"
            rid = str(res.get("id") or "").strip()
            rurl = str(res.get("url") or "").strip().rstrip("/").lower()
            if rid:
                by_id[(plat, rid)] = method
            if rurl:
                by_url[(plat, rurl)] = method
            if title_key:
                by_text[(plat, title_key)] = method
            if cap_key:
                by_text[(plat, cap_key)] = method
            if len(toks) >= 4:
                token_entries.append((plat, toks, method))

    buckets: dict[str, dict[str, Any]] = {
        "api": _new_method_bucket(),
        "manual": _new_method_bucket(),
        "untagged": _new_method_bucket(),
    }
    by_platform: dict[str, dict[str, dict[str, Any]]] = {
        p: {"api": _new_method_bucket(), "manual": _new_method_bucket()}
        for p in ("youtube", "facebook", "instagram", "tiktok")
    }

    for v in videos:
        plat = str(v.get("platform") or "")
        vid = str(v.get("id") or "").strip()
        vurl = str(v.get("url") or "").strip().rstrip("/").lower()
        tkey = _norm_key_text(str(v.get("title") or ""))
        ckey = _norm_key_text(str(v.get("caption") or ""))

        method = overrides.get((plat, vid))
        source = "override" if method else ""
        if not method:
            method = by_id.get((plat, vid)) or by_url.get((plat, vurl))
            if not method and tkey:
                method = by_text.get((plat, tkey))
            if not method and ckey:
                method = by_text.get((plat, ckey))
            if not method and plat == "instagram" and vurl:
                for (bp, bu), bm in by_url.items():
                    if bp == "instagram" and (vurl in bu or bu in vurl):
                        method = bm
                        break
            if not method and token_entries:
                vtoks = _sig_tokens(f"{v.get('title', '')}\n{v.get('caption', '')}")
                if len(vtoks) >= 4:
                    for ep, etoks, em in token_entries:
                        if ep == plat and len(vtoks & etoks) >= 4:
                            method = em
                            break
            if method:
                source = "auto"

        v["publish_method"] = method or None
        v["publish_method_source"] = source or None
        if method in ("api", "manual"):
            _accumulate_bucket(buckets[method], v)
            if plat in by_platform:
                _accumulate_bucket(by_platform[plat][method], v)
        else:
            _accumulate_bucket(buckets["untagged"], v)

    return {
        "api": _finalize_bucket(buckets["api"]),
        "manual": _finalize_bucket(buckets["manual"]),
        "untagged": _finalize_bucket(buckets["untagged"]),
        "by_platform": {
            plat: {
                "api": _finalize_bucket(sub["api"]),
                "manual": _finalize_bucket(sub["manual"]),
            }
            for plat, sub in by_platform.items()
        },
    }


def recompute_cached_methods(niche: str) -> dict[str, Any] | None:
    """Recompute API vs Manual stats against the in-memory analytics cache (0 external API calls)."""
    with _cache_lock:
        entry = _analytics_cache.get(niche)
        if not entry:
            return None
        ts, data = entry
        videos = list(data.get("videos") or [])
        method_comparison = _attach_publish_methods(niche, videos)
        updated = {**data, "videos": videos, "method_comparison": method_comparison}
        _analytics_cache[niche] = (ts, updated)
        return {"method_comparison": method_comparison, "videos": videos}


_REPURPOSE_STOPWORDS = {
    "yang", "dan", "ini", "itu", "bikin", "banget", "kalau", "kalo", "buat", "dari",
    "untuk", "pada", "dengan", "tapi", "cuma", "bisa", "lagi", "pas", "jadi", "sama",
    "ada", "gak", "nggak", "tidak", "udah", "sudah", "aja", "saja", "lebih", "paling",
    "malah", "tetap", "apa", "siapa", "kenapa", "gimana", "kata", "soal", "saat",
    "shorts", "reels", "youtube", "tiktok", "instagram", "facebook", "nukilpodcast",
    "nukilgaming", "viral", "fyp",
}


def _strip_meta_lines(text: str) -> str:
    kept: list[str] = []
    for line in (text or "").splitlines():
        st = line.strip()
        if not st:
            continue
        low = st.lower()
        if low.startswith("sc:") or low.startswith("sumber:") or low.startswith("source:"):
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


def _find_repurpose_opportunities(niche: str, platforms: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    yt_p = platforms.get("youtube") or {}
    fb_p = platforms.get("facebook") or {}
    ig_p = platforms.get("instagram") or {}
    yt_ok = bool(yt_p.get("connected") and not yt_p.get("error"))
    fb_ok = bool(fb_p.get("connected") and not fb_p.get("error"))
    ig_ok = bool(ig_p.get("connected") and not ig_p.get("error"))
    yt_vids = yt_p.get("videos") or []
    fb_vids = fb_p.get("videos") or []
    ig_vids = ig_p.get("videos") or []
    contents = db.list_contents(niche=niche, limit=500)

    def _match_content_id(video: dict[str, Any]) -> str:
        vt = _sig_tokens(f"{video.get('title', '')} {video.get('caption', '')}")
        for c in contents:
            ct = _sig_tokens(f"{c.get('title_hook', '')} {c.get('caption', '')}")
            if vt and ct and len(vt & ct) >= 3:
                return str(c.get("id") or "")
        return ""

    out: list[dict[str, Any]] = []
    # FB winners missing on YT/IG
    if fb_ok:
        for v in sorted(fb_vids, key=lambda x: _safe_int(x.get("views")), reverse=True):
            views = _safe_int(v.get("views"))
            if views < 300:
                break
            missing: list[str] = []
            if yt_ok and not _has_cross_match(v, yt_vids):
                missing.append("youtube")
            if ig_ok and not _has_cross_match(v, ig_vids):
                missing.append("instagram")
            if missing:
                out.append({
                    "source_platform": "facebook",
                    "missing_platforms": missing,
                    "title": v.get("title") or "",
                    "views": views,
                    "likes": _safe_int(v.get("likes")),
                    "duration_sec": v.get("duration_sec"),
                    "url": v.get("url") or "",
                    "thumbnail_url": v.get("thumbnail_url") or "",
                    "content_id": _match_content_id(v),
                })

    # YT winners missing on FB/IG
    if yt_ok:
        for v in sorted(yt_vids, key=lambda x: _safe_int(x.get("views")), reverse=True):
            views = _safe_int(v.get("views"))
            if views < 1000:
                break
            missing = []
            if fb_ok and not _has_cross_match(v, fb_vids):
                missing.append("facebook")
            if ig_ok and not _has_cross_match(v, ig_vids):
                missing.append("instagram")
            if missing:
                out.append({
                    "source_platform": "youtube",
                    "missing_platforms": missing,
                    "title": v.get("title") or "",
                    "views": views,
                    "likes": _safe_int(v.get("likes")),
                    "duration_sec": v.get("duration_sec"),
                    "url": v.get("url") or "",
                    "thumbnail_url": v.get("thumbnail_url") or "",
                    "content_id": _match_content_id(v),
                })

    out.sort(key=lambda x: _safe_int(x.get("views")), reverse=True)
    return out[:6]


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
    for pname in ("youtube", "facebook", "instagram", "tiktok"):
        all_videos.extend(platforms[pname].get("videos") or [])
    all_videos.sort(key=lambda v: str(v.get("published_at") or ""), reverse=True)
    method_comparison = _attach_publish_methods(niche, all_videos)
    repurpose_opportunities = _find_repurpose_opportunities(niche, platforms)

    summary = {
        "total_followers": sum(
            _safe_int(p.get("followers")) for p in platforms.values() if p.get("followers") is not None
        ),
        "total_views": sum(
            _safe_int(p.get("total_views")) for p in platforms.values() if p.get("total_views") is not None
        ),
        "total_likes": sum(_safe_int(p.get("recent_likes")) for p in platforms.values()),
        "total_comments": sum(_safe_int(p.get("recent_comments")) for p in platforms.values()),
        "total_videos_fetched": len(all_videos),
    }

    result = {
        "niche": niche,
        "fetched_at": db.now_iso(),
        "summary": summary,
        "platforms": platforms,
        "videos": all_videos,
        "snapshots": snapshots,
        "method_comparison": method_comparison,
        "repurpose_opportunities": repurpose_opportunities,
        "last_insight": db.get_analytics_insight(niche),
    }
    with _cache_lock:
        _analytics_cache[niche] = (now, result)
    return result
