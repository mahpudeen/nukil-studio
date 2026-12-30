from __future__ import annotations

import datetime as dt
import json
import sqlite3
import threading
import uuid
from typing import Any

from .config import settings

_lock = threading.RLock()


def now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


def _connect() -> sqlite3.Connection:
    settings.ensure_dirs()
    conn = sqlite3.connect(str(settings.db_path), timeout=15.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


def init_db() -> None:
    with _lock, _connect() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS jobs (
                id TEXT PRIMARY KEY,
                niche TEXT NOT NULL,
                source_url TEXT NOT NULL,
                video_title TEXT DEFAULT '',
                creator_slug TEXT DEFAULT '',
                status TEXT NOT NULL DEFAULT 'queued',
                step TEXT DEFAULT 'queued',
                progress INTEGER NOT NULL DEFAULT 0,
                auto_upload INTEGER NOT NULL DEFAULT 0,
                options_json TEXT NOT NULL DEFAULT '{}',
                workdir TEXT NOT NULL DEFAULT '',
                result_json TEXT NOT NULL DEFAULT '[]',
                tokens_used INTEGER NOT NULL DEFAULT 0,
                error TEXT DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS job_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                job_id TEXT NOT NULL,
                ts TEXT NOT NULL,
                level TEXT NOT NULL DEFAULT 'info',
                message TEXT NOT NULL,
                FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_job_logs_job_id ON job_logs(job_id, id);

            CREATE TABLE IF NOT EXISTS schedules (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                niche TEXT UNIQUE NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 0,
                days TEXT NOT NULL DEFAULT 'sat,sun',
                hour INTEGER NOT NULL DEFAULT 6,
                minute INTEGER NOT NULL DEFAULT 0,
                auto_upload INTEGER NOT NULL DEFAULT 0,
                max_clips INTEGER NOT NULL DEFAULT 2,
                last_run_at TEXT DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS processed_videos (
                video_id TEXT PRIMARY KEY,
                niche TEXT NOT NULL,
                url TEXT NOT NULL,
                title TEXT DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS contents (
                id TEXT PRIMARY KEY,
                job_id TEXT NOT NULL,
                clip_id TEXT NOT NULL,
                niche TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'saved',
                title_hook TEXT NOT NULL DEFAULT '',
                headline TEXT NOT NULL DEFAULT '',
                caption TEXT NOT NULL DEFAULT '',
                hashtags_json TEXT NOT NULL DEFAULT '[]',
                file TEXT NOT NULL,
                thumb TEXT NOT NULL DEFAULT '',
                duration REAL NOT NULL DEFAULT 0,
                layout TEXT NOT NULL DEFAULT 'face',
                workdir TEXT NOT NULL,
                source_url TEXT NOT NULL DEFAULT '',
                creator_slug TEXT NOT NULL DEFAULT '',
                creator_name TEXT NOT NULL DEFAULT '',
                platforms_json TEXT NOT NULL DEFAULT '["youtube","facebook"]',
                scheduled_at TEXT NOT NULL DEFAULT '',
                published_at TEXT NOT NULL DEFAULT '',
                publish_results_json TEXT NOT NULL DEFAULT '{}',
                clip_json TEXT NOT NULL DEFAULT '{}',
                error TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE(job_id, clip_id)
            );
            CREATE INDEX IF NOT EXISTS idx_contents_status ON contents(status, scheduled_at);

            CREATE TABLE IF NOT EXISTS tiktok_accounts (
                niche TEXT PRIMARY KEY,
                open_id TEXT NOT NULL DEFAULT '',
                union_id TEXT NOT NULL DEFAULT '',
                display_name TEXT NOT NULL DEFAULT '',
                username TEXT NOT NULL DEFAULT '',
                avatar_url TEXT NOT NULL DEFAULT '',
                scope TEXT NOT NULL DEFAULT '',
                access_token TEXT NOT NULL,
                refresh_token TEXT NOT NULL DEFAULT '',
                expires_at INTEGER NOT NULL DEFAULT 0,
                refresh_expires_at INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS analytics_snapshots (
                snapshot_date TEXT NOT NULL,
                niche TEXT NOT NULL,
                platform TEXT NOT NULL,
                followers INTEGER NOT NULL DEFAULT 0,
                total_views INTEGER NOT NULL DEFAULT 0,
                total_likes INTEGER NOT NULL DEFAULT 0,
                video_count INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL,
                PRIMARY KEY (snapshot_date, niche, platform)
            );

            CREATE TABLE IF NOT EXISTS analytics_insights (
                niche TEXT PRIMARY KEY,
                payload_json TEXT NOT NULL DEFAULT '{}',
                model TEXT NOT NULL DEFAULT '',
                tokens_used INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS analytics_insight_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                niche TEXT NOT NULL,
                payload_json TEXT NOT NULL DEFAULT '{}',
                model TEXT NOT NULL DEFAULT '',
                tokens_used INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_insight_history_niche
                ON analytics_insight_history (niche, id DESC);

            CREATE TABLE IF NOT EXISTS scan_cache (
                niche TEXT PRIMARY KEY,
                days INTEGER NOT NULL DEFAULT 2,
                items_json TEXT NOT NULL DEFAULT '[]',
                scanned_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS video_publish_methods (
                niche TEXT NOT NULL,
                platform TEXT NOT NULL,
                video_id TEXT NOT NULL,
                method TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                PRIMARY KEY (niche, platform, video_id)
            );
            """
        )
        # Seed default disabled weekend schedules
        try:
            conn.execute("ALTER TABLE schedules ADD COLUMN planner TEXT NOT NULL DEFAULT 'auto'")
        except sqlite3.OperationalError:
            pass
        for ddl in (
            "ALTER TABLE jobs ADD COLUMN photos_json TEXT NOT NULL DEFAULT '[]'",
            "ALTER TABLE jobs ADD COLUMN photo_analysis_json TEXT NOT NULL DEFAULT '{}'",
            "ALTER TABLE contents ADD COLUMN media_type TEXT NOT NULL DEFAULT 'video'",
            "ALTER TABLE contents ADD COLUMN schedule_note TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE schedules ADD COLUMN videos_per_run INTEGER NOT NULL DEFAULT 3",
            "ALTER TABLE schedules ADD COLUMN friday_videos_per_run INTEGER NOT NULL DEFAULT 6",
            "ALTER TABLE schedules ADD COLUMN auto_cleanup_raw INTEGER NOT NULL DEFAULT 1",
        ):
            try:
                conn.execute(ddl)
            except sqlite3.OperationalError:
                pass
        conn.execute(
            """
            INSERT OR IGNORE INTO schedules (niche, enabled, days, hour, minute, auto_upload, max_clips)
            VALUES ('podcast', 0, 'sat,sun', 6, 0, 0, 2)
            """
        )
        conn.execute(
            """
            INSERT OR IGNORE INTO schedules (niche, enabled, days, hour, minute, auto_upload, max_clips)
            VALUES ('gaming', 0, 'sat,sun', 7, 30, 0, 2)
            """
        )


def _row_to_job(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["auto_upload"] = bool(d["auto_upload"])
    try:
        d["options"] = json.loads(d.pop("options_json") or "{}")
    except json.JSONDecodeError:
        d["options"] = {}
    try:
        d["clips"] = json.loads(d.pop("result_json") or "[]")
    except json.JSONDecodeError:
        d["clips"] = []
    try:
        d["photos"] = json.loads(d.pop("photos_json", "[]") or "[]")
    except json.JSONDecodeError:
        d["photos"] = []
    try:
        d["photo_analysis"] = json.loads(d.pop("photo_analysis_json", "{}") or "{}")
    except json.JSONDecodeError:
        d["photo_analysis"] = {}
    return d


def create_job(
    job_id: str,
    niche: str,
    source_url: str,
    auto_upload: bool = False,
    options: dict[str, Any] | None = None,
    video_title: str = "",
    creator_slug: str = "",
    workdir: str = "",
) -> dict[str, Any]:
    ts = now_iso()
    with _lock, _connect() as conn:
        conn.execute(
            """
            INSERT INTO jobs (id, niche, source_url, video_title, creator_slug, status, step,
                              progress, auto_upload, options_json, workdir, result_json,
                              tokens_used, error, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 'queued', 'queued', 0, ?, ?, ?, '[]', 0, '', ?, ?)
            """,
            (
                job_id,
                niche,
                source_url,
                video_title,
                creator_slug,
                1 if auto_upload else 0,
                json.dumps(options or {}),
                workdir,
                ts,
                ts,
            ),
        )
        row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
        return _row_to_job(row)


def get_job(job_id: str) -> dict[str, Any] | None:
    with _lock, _connect() as conn:
        row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
        return _row_to_job(row) if row else None


def list_jobs(limit: int = 50) -> list[dict[str, Any]]:
    with _lock, _connect() as conn:
        rows = conn.execute(
            "SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?", (limit,)
        ).fetchall()
        return [_row_to_job(r) for r in rows]


def update_job(job_id: str, **fields: Any) -> dict[str, Any] | None:
    if not fields:
        return get_job(job_id)
    mapped: dict[str, Any] = {}
    for k, v in fields.items():
        if k == "auto_upload":
            mapped[k] = 1 if v else 0
        elif k == "options":
            mapped["options_json"] = json.dumps(v)
        elif k == "clips":
            mapped["result_json"] = json.dumps(v, ensure_ascii=False)
        elif k == "photos":
            mapped["photos_json"] = json.dumps(v, ensure_ascii=False)
        elif k == "photo_analysis":
            mapped["photo_analysis_json"] = json.dumps(v, ensure_ascii=False)
        else:
            mapped[k] = v
    mapped["updated_at"] = now_iso()
    cols = ", ".join(f"{k} = ?" for k in mapped)
    vals = list(mapped.values()) + [job_id]
    with _lock, _connect() as conn:
        conn.execute(f"UPDATE jobs SET {cols} WHERE id = ?", vals)
        row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
        return _row_to_job(row) if row else None


def delete_job(job_id: str) -> bool:
    with _lock, _connect() as conn:
        cur = conn.execute("DELETE FROM jobs WHERE id = ?", (job_id,))
        return cur.rowcount > 0


def reset_stale_running_jobs() -> int:
    with _lock, _connect() as conn:
        cur = conn.execute(
            """
            UPDATE jobs
            SET status = 'failed', step = 'interrupted',
                error = 'Server di-restart saat job berjalan.',
                updated_at = ?
            WHERE status IN ('running', 'uploading')
            """,
            (now_iso(),),
        )
        return cur.rowcount


def pop_next_queued_job() -> dict[str, Any] | None:
    with _lock, _connect() as conn:
        row = conn.execute(
            "SELECT * FROM jobs WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1"
        ).fetchone()
        return _row_to_job(row) if row else None


def append_log(job_id: str, message: str, level: str = "info") -> dict[str, Any]:
    ts = now_iso()
    with _lock, _connect() as conn:
        cur = conn.execute(
            "INSERT INTO job_logs (job_id, ts, level, message) VALUES (?, ?, ?, ?)",
            (job_id, ts, level, message),
        )
        return {"id": cur.lastrowid, "job_id": job_id, "ts": ts, "level": level, "message": message}


def get_logs(job_id: str, after_id: int = 0, limit: int = 500) -> list[dict[str, Any]]:
    with _lock, _connect() as conn:
        rows = conn.execute(
            "SELECT id, job_id, ts, level, message FROM job_logs WHERE job_id = ? AND id > ? ORDER BY id ASC LIMIT ?",
            (job_id, after_id, limit),
        ).fetchall()
        return [dict(r) for r in rows]


def list_schedules() -> list[dict[str, Any]]:
    with _lock, _connect() as conn:
        rows = conn.execute("SELECT * FROM schedules ORDER BY id ASC").fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d["enabled"] = bool(d["enabled"])
            d["auto_upload"] = bool(d["auto_upload"])
            d["planner"] = d.get("planner") or "auto"
            d["videos_per_run"] = int(d.get("videos_per_run") or 3)
            d["friday_videos_per_run"] = (
                int(d["friday_videos_per_run"])
                if d.get("friday_videos_per_run") is not None
                else 6
            )
            d["auto_cleanup_raw"] = bool(
                d["auto_cleanup_raw"] if d.get("auto_cleanup_raw") is not None else 1
            )
            out.append(d)
        return out


def update_schedule(
    niche: str,
    enabled: bool,
    days: str,
    hour: int,
    minute: int,
    auto_upload: bool,
    max_clips: int,
    planner: str = "auto",
    videos_per_run: int = 3,
    friday_videos_per_run: int = 6,
    auto_cleanup_raw: bool = True,
) -> dict[str, Any] | None:
    clean_planner = planner if planner in ("auto", "agy") else "auto"
    with _lock, _connect() as conn:
        conn.execute(
            """
            UPDATE schedules
            SET enabled = ?, days = ?, hour = ?, minute = ?, auto_upload = ?, max_clips = ?,
                planner = ?, videos_per_run = ?, friday_videos_per_run = ?, auto_cleanup_raw = ?
            WHERE niche = ?
            """,
            (
                1 if enabled else 0,
                days.strip().lower(),
                int(hour),
                int(minute),
                1 if auto_upload else 0,
                int(max_clips),
                clean_planner,
                max(1, min(10, int(videos_per_run))),
                max(0, min(12, int(friday_videos_per_run))),
                1 if auto_cleanup_raw else 0,
                niche,
            ),
        )
        row = conn.execute("SELECT * FROM schedules WHERE niche = ?", (niche,)).fetchone()
        if not row:
            return None
        d = dict(row)
        d["enabled"] = bool(d["enabled"])
        d["auto_upload"] = bool(d["auto_upload"])
        d["planner"] = d.get("planner") or "auto"
        d["videos_per_run"] = int(d.get("videos_per_run") or 3)
        d["friday_videos_per_run"] = (
            int(d["friday_videos_per_run"])
            if d.get("friday_videos_per_run") is not None
            else 6
        )
        d["auto_cleanup_raw"] = bool(
            d["auto_cleanup_raw"] if d.get("auto_cleanup_raw") is not None else 1
        )
        return d


def touch_schedule_run(niche: str) -> None:
    with _lock, _connect() as conn:
        conn.execute("UPDATE schedules SET last_run_at = ? WHERE niche = ?", (now_iso(), niche))


def is_video_processed(video_id: str) -> bool:
    if not video_id:
        return False
    with _lock, _connect() as conn:
        row = conn.execute("SELECT 1 FROM processed_videos WHERE video_id = ?", (video_id,)).fetchone()
        return bool(row)


def mark_video_processed(video_id: str, niche: str, url: str, title: str = "") -> None:
    if not video_id:
        return
    with _lock, _connect() as conn:
        conn.execute(
            """
            INSERT OR IGNORE INTO processed_videos (video_id, niche, url, title, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (video_id, niche, url, title, now_iso()),
        )


def _row_to_content(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    for src, dst, default in (
        ("hashtags_json", "hashtags", []),
        ("platforms_json", "platforms", ["youtube", "facebook"]),
        ("publish_results_json", "publish_results", {}),
        ("clip_json", "clip", {}),
    ):
        raw = d.pop(src, None)
        try:
            d[dst] = json.loads(raw) if raw else default
        except json.JSONDecodeError:
            d[dst] = default
    d["media_type"] = str(d.get("media_type") or "video")
    d["schedule_note"] = str(d.get("schedule_note") or "")
    return d


def upsert_content_from_clip(job: dict[str, Any], clip: dict[str, Any]) -> dict[str, Any]:
    job_id = str(job["id"])
    clip_id = str(clip.get("id") or "clip01")
    niche = str(job["niche"])
    workdir = str(job.get("workdir") or "")
    ts = now_iso()
    hashtags = list(clip.get("hashtags") or [])
    media_type = str(clip.get("media_type") or "video")
    if media_type not in ("video", "photo", "carousel"):
        media_type = "video"
    creator_slug = str(clip.get("creator_slug") or job.get("creator_slug") or "")
    creator_name = str(clip.get("creator_name") or "")
    blocked: set[str] = set()
    try:
        from . import creators as _creators
        blocked = set(_creators.get_blocked_platforms(niche, creator_slug, creator_name))
    except Exception:
        blocked = set()
    base_platforms = (
        ["facebook", "instagram", "tiktok"]
        if media_type in ("photo", "carousel")
        else ["youtube", "facebook", "instagram", "tiktok"]
    )
    default_platforms = [p for p in base_platforms if p not in blocked] or ["facebook"]
    default_file = f"{clip_id}_01.jpg" if media_type in ("photo", "carousel") else f"{clip_id}.mp4"
    clip_fields = (
        str(clip.get("title_hook") or clip.get("headline") or clip_id).strip(),
        str(clip.get("headline") or "").strip(),
        str(clip.get("caption") or "").strip(),
        json.dumps(hashtags, ensure_ascii=False),
        str(clip.get("file") or default_file),
        str(clip.get("thumb") or ""),
        float(clip.get("duration") or 0),
        str(clip.get("layout") or clip.get("style") or ("face" if niche == "podcast" else "split")),
        workdir,
        str(clip.get("source_url") or job.get("source_url") or ""),
        str(clip.get("creator_slug") or job.get("creator_slug") or ""),
        str(clip.get("creator_name") or ""),
        media_type,
        json.dumps(clip, ensure_ascii=False),
        ts,
    )
    with _lock, _connect() as conn:
        existing = conn.execute(
            "SELECT * FROM contents WHERE job_id = ? AND clip_id = ?",
            (job_id, clip_id),
        ).fetchone()
        if existing:
            conn.execute(
                """
                UPDATE contents
                SET title_hook = ?, headline = ?, caption = ?, hashtags_json = ?,
                    file = ?, thumb = ?, duration = ?, layout = ?, workdir = ?,
                    source_url = ?, creator_slug = ?, creator_name = ?,
                    media_type = ?, clip_json = ?, updated_at = ?
                WHERE id = ?
                """,
                (*clip_fields, existing["id"]),
            )
            row = conn.execute("SELECT * FROM contents WHERE id = ?", (existing["id"],)).fetchone()
            return _row_to_content(row)
        cid = uuid.uuid4().hex[:10]
        conn.execute(
            """
            INSERT INTO contents (
                id, job_id, clip_id, niche, status,
                title_hook, headline, caption, hashtags_json,
                file, thumb, duration, layout, workdir,
                source_url, creator_slug, creator_name,
                platforms_json, scheduled_at, published_at, publish_results_json,
                media_type, clip_json, error, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, 'saved', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', '{}', ?, ?, '', ?, ?)
            """,
            (
                cid,
                job_id,
                clip_id,
                niche,
                *clip_fields[:12],
                json.dumps(default_platforms, ensure_ascii=False),
                media_type,
                clip_fields[13],
                ts,
                ts,
            ),
        )
        row = conn.execute("SELECT * FROM contents WHERE id = ?", (cid,)).fetchone()
        return _row_to_content(row)


def sync_content_from_clip(job_id: str, clip: dict[str, Any]) -> dict[str, Any] | None:
    clip_id = str(clip.get("id") or "")
    if not clip_id:
        return None
    with _lock, _connect() as conn:
        existing = conn.execute(
            "SELECT id, media_type FROM contents WHERE job_id = ? AND clip_id = ?",
            (job_id, clip_id),
        ).fetchone()
        if not existing:
            return None
        ts = now_iso()
        hashtags = list(clip.get("hashtags") or [])
        media_type = str(clip.get("media_type") or existing["media_type"] or "video")
        default_file = f"{clip_id}_01.jpg" if media_type in ("photo", "carousel") else f"{clip_id}.mp4"
        conn.execute(
            """
            UPDATE contents
            SET title_hook = ?, headline = ?, caption = ?, hashtags_json = ?,
                file = ?, thumb = ?, duration = ?, layout = ?,
                media_type = ?, clip_json = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                str(clip.get("title_hook") or clip.get("headline") or clip_id).strip(),
                str(clip.get("headline") or "").strip(),
                str(clip.get("caption") or "").strip(),
                json.dumps(hashtags, ensure_ascii=False),
                str(clip.get("file") or default_file),
                str(clip.get("thumb") or ""),
                float(clip.get("duration") or 0),
                str(clip.get("layout") or clip.get("style") or "face"),
                media_type,
                json.dumps(clip, ensure_ascii=False),
                ts,
                existing["id"],
            ),
        )
        row = conn.execute("SELECT * FROM contents WHERE id = ?", (existing["id"],)).fetchone()
        return _row_to_content(row)


def get_content(content_id: str) -> dict[str, Any] | None:
    with _lock, _connect() as conn:
        row = conn.execute("SELECT * FROM contents WHERE id = ?", (content_id,)).fetchone()
        return _row_to_content(row) if row else None


def list_contents(status: str = "", niche: str = "", limit: int = 200) -> list[dict[str, Any]]:
    clauses: list[str] = []
    params: list[Any] = []
    if status:
        clauses.append("status = ?")
        params.append(status)
    if niche:
        clauses.append("niche = ?")
        params.append(niche)
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    order = "scheduled_at ASC, updated_at DESC" if status == "scheduled" else "updated_at DESC"
    params.append(limit)
    with _lock, _connect() as conn:
        rows = conn.execute(
            f"SELECT * FROM contents {where} ORDER BY {order} LIMIT ?",
            params,
        ).fetchall()
        return [_row_to_content(r) for r in rows]


def update_content(content_id: str, **fields: Any) -> dict[str, Any] | None:
    if not fields:
        return get_content(content_id)
    mapped: dict[str, Any] = {}
    for k, v in fields.items():
        if k == "hashtags":
            mapped["hashtags_json"] = json.dumps(v, ensure_ascii=False)
        elif k == "platforms":
            mapped["platforms_json"] = json.dumps(v, ensure_ascii=False)
        elif k == "publish_results":
            mapped["publish_results_json"] = json.dumps(v, ensure_ascii=False)
        elif k == "clip":
            mapped["clip_json"] = json.dumps(v, ensure_ascii=False)
        else:
            mapped[k] = v
    mapped["updated_at"] = now_iso()
    cols = ", ".join(f"{k} = ?" for k in mapped)
    vals = list(mapped.values()) + [content_id]
    with _lock, _connect() as conn:
        conn.execute(f"UPDATE contents SET {cols} WHERE id = ?", vals)
        row = conn.execute("SELECT * FROM contents WHERE id = ?", (content_id,)).fetchone()
        return _row_to_content(row) if row else None


def delete_content(content_id: str) -> bool:
    with _lock, _connect() as conn:
        cur = conn.execute("DELETE FROM contents WHERE id = ?", (content_id,))
        return cur.rowcount > 0


def reset_stale_publishing_contents() -> int:
    with _lock, _connect() as conn:
        cur = conn.execute(
            """
            UPDATE contents
            SET status = 'failed',
                error = 'Server di-restart saat proses publish berjalan.',
                updated_at = ?
            WHERE status = 'publishing'
            """,
            (now_iso(),),
        )
        return cur.rowcount


def upsert_tiktok_account(niche: str, data: dict[str, Any]) -> dict[str, Any]:
    ts = now_iso()
    with _lock, _connect() as conn:
        conn.execute(
            """
            INSERT INTO tiktok_accounts (
                niche, open_id, union_id, display_name, username, avatar_url,
                scope, access_token, refresh_token, expires_at, refresh_expires_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(niche) DO UPDATE SET
                open_id = excluded.open_id,
                union_id = excluded.union_id,
                display_name = CASE WHEN excluded.display_name != '' THEN excluded.display_name ELSE tiktok_accounts.display_name END,
                username = CASE WHEN excluded.username != '' THEN excluded.username ELSE tiktok_accounts.username END,
                avatar_url = CASE WHEN excluded.avatar_url != '' THEN excluded.avatar_url ELSE tiktok_accounts.avatar_url END,
                scope = excluded.scope,
                access_token = excluded.access_token,
                refresh_token = CASE WHEN excluded.refresh_token != '' THEN excluded.refresh_token ELSE tiktok_accounts.refresh_token END,
                expires_at = excluded.expires_at,
                refresh_expires_at = excluded.refresh_expires_at,
                updated_at = excluded.updated_at
            """,
            (
                niche,
                str(data.get("open_id") or ""),
                str(data.get("union_id") or ""),
                str(data.get("display_name") or ""),
                str(data.get("username") or ""),
                str(data.get("avatar_url") or ""),
                str(data.get("scope") or ""),
                str(data.get("access_token") or ""),
                str(data.get("refresh_token") or ""),
                int(data.get("expires_at") or 0),
                int(data.get("refresh_expires_at") or 0),
                ts,
            ),
        )
        row = conn.execute("SELECT * FROM tiktok_accounts WHERE niche = ?", (niche,)).fetchone()
        return dict(row)


def get_tiktok_account(niche: str) -> dict[str, Any] | None:
    with _lock, _connect() as conn:
        row = conn.execute("SELECT * FROM tiktok_accounts WHERE niche = ?", (niche,)).fetchone()
        return dict(row) if row else None


def list_tiktok_accounts() -> list[dict[str, Any]]:
    with _lock, _connect() as conn:
        rows = conn.execute("SELECT * FROM tiktok_accounts ORDER BY niche ASC").fetchall()
        return [dict(r) for r in rows]


def delete_tiktok_account(niche: str) -> bool:
    with _lock, _connect() as conn:
        cur = conn.execute("DELETE FROM tiktok_accounts WHERE niche = ?", (niche,))
        return cur.rowcount > 0


def upsert_analytics_snapshot(
    snapshot_date: str,
    niche: str,
    platform: str,
    followers: int,
    total_views: int,
    total_likes: int,
    video_count: int,
) -> None:
    ts = now_iso()
    with _lock, _connect() as conn:
        conn.execute(
            """
            INSERT INTO analytics_snapshots (
                snapshot_date, niche, platform, followers, total_views, total_likes, video_count, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(snapshot_date, niche, platform) DO UPDATE SET
                followers = excluded.followers,
                total_views = excluded.total_views,
                total_likes = excluded.total_likes,
                video_count = excluded.video_count,
                updated_at = excluded.updated_at
            """,
            (
                snapshot_date,
                niche,
                platform,
                int(followers),
                int(total_views),
                int(total_likes),
                int(video_count),
                ts,
            ),
        )


def list_analytics_snapshots(niche: str, limit_days: int = 30) -> list[dict[str, Any]]:
    with _lock, _connect() as conn:
        rows = conn.execute(
            """
            SELECT * FROM analytics_snapshots
            WHERE niche = ?
            ORDER BY snapshot_date ASC, platform ASC
            """,
            (niche,),
        ).fetchall()
    items = [dict(r) for r in rows]
    dates = sorted({str(r["snapshot_date"]) for r in items})
    if len(dates) > limit_days:
        keep = set(dates[-limit_days:])
        items = [r for r in items if str(r["snapshot_date"]) in keep]
    return items


def get_analytics_insight(niche: str) -> dict[str, Any] | None:
    with _lock, _connect() as conn:
        row = conn.execute("SELECT * FROM analytics_insights WHERE niche = ?", (niche,)).fetchone()
    if not row:
        return None
    d = dict(row)
    try:
        insight = json.loads(d.pop("payload_json") or "{}")
    except json.JSONDecodeError:
        insight = {}
    return {
        "niche": d["niche"],
        "insight": insight,
        "model": d.get("model") or "",
        "tokens_used": int(d.get("tokens_used") or 0),
        "created_at": d.get("created_at") or "",
    }


def save_analytics_insight(niche: str, insight: dict[str, Any], model: str, tokens_used: int) -> dict[str, Any]:
    ts = now_iso()
    payload = json.dumps(insight, ensure_ascii=False)
    with _lock, _connect() as conn:
        conn.execute(
            """
            INSERT INTO analytics_insights (niche, payload_json, model, tokens_used, created_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(niche) DO UPDATE SET
                payload_json = excluded.payload_json,
                model = excluded.model,
                tokens_used = excluded.tokens_used,
                created_at = excluded.created_at
            """,
            (niche, payload, model, int(tokens_used), ts),
        )
        cur = conn.execute(
            """
            INSERT INTO analytics_insight_history (niche, payload_json, model, tokens_used, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (niche, payload, model, int(tokens_used), ts),
        )
        new_id = int(cur.lastrowid or 0)
        conn.execute(
            """
            DELETE FROM analytics_insight_history
            WHERE niche = ? AND id NOT IN (
                SELECT id FROM analytics_insight_history
                WHERE niche = ?
                ORDER BY id DESC
                LIMIT 20
            )
            """,
            (niche, niche),
        )
    return {
        "id": new_id,
        "niche": niche,
        "insight": insight,
        "model": model,
        "tokens_used": int(tokens_used),
        "created_at": ts,
    }


def list_analytics_insight_history(niche: str, limit: int = 10) -> list[dict[str, Any]]:
    with _lock, _connect() as conn:
        rows = conn.execute(
            """
            SELECT id, niche, payload_json, model, tokens_used, created_at
            FROM analytics_insight_history
            WHERE niche = ?
            ORDER BY id DESC
            LIMIT ?
            """,
            (niche, max(1, min(int(limit), 50))),
        ).fetchall()
    items: list[dict[str, Any]] = []
    for row in rows:
        d = dict(row)
        try:
            insight = json.loads(d.pop("payload_json") or "{}")
        except json.JSONDecodeError:
            insight = {}
        items.append(
            {
                "id": int(d["id"]),
                "niche": d["niche"],
                "insight": insight,
                "model": d.get("model") or "",
                "tokens_used": int(d.get("tokens_used") or 0),
                "created_at": d.get("created_at") or "",
            }
        )
    if not items:
        legacy = get_analytics_insight(niche)
        if legacy:
            items.append({"id": 0, **legacy})
    return items


def save_scan_cache(niche: str, days: int, items: list[dict[str, Any]]) -> dict[str, Any]:
    ts = now_iso()
    payload = json.dumps(items, ensure_ascii=False)
    with _lock, _connect() as conn:
        conn.execute(
            """
            INSERT INTO scan_cache (niche, days, items_json, scanned_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(niche) DO UPDATE SET
                days = excluded.days,
                items_json = excluded.items_json,
                scanned_at = excluded.scanned_at
            """,
            (niche, int(days), payload, ts),
        )
    return {"niche": niche, "days": int(days), "items": items, "scanned_at": ts}


def get_scan_cache(niche: str) -> dict[str, Any] | None:
    with _lock, _connect() as conn:
        row = conn.execute("SELECT * FROM scan_cache WHERE niche = ?", (niche,)).fetchone()
    if not row:
        return None
    try:
        items = json.loads(row["items_json"] or "[]")
        if not isinstance(items, list):
            items = []
    except json.JSONDecodeError:
        items = []
    return {
        "niche": str(row["niche"]),
        "days": int(row["days"] or 2),
        "items": items,
        "scanned_at": str(row["scanned_at"] or ""),
    }


def list_active_job_urls(niche: str) -> list[str]:
    with _lock, _connect() as conn:
        rows = conn.execute(
            """
            SELECT source_url FROM jobs
            WHERE niche = ? AND status IN ('queued', 'running', 'awaiting_plan', 'review', 'uploading')
            """,
            (niche,),
        ).fetchall()
    return [str(r["source_url"] or "") for r in rows if r["source_url"]]


def set_video_publish_method(niche: str, platform: str, video_id: str, method: str) -> None:
    vid = str(video_id).strip()
    plat = str(platform).strip().lower()
    m = str(method).strip().lower()
    with _lock, _connect() as conn:
        if m not in ("api", "manual"):
            conn.execute(
                "DELETE FROM video_publish_methods WHERE niche = ? AND platform = ? AND video_id = ?",
                (niche, plat, vid),
            )
            return
        conn.execute(
            """
            INSERT INTO video_publish_methods (niche, platform, video_id, method, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(niche, platform, video_id) DO UPDATE SET
                method = excluded.method,
                updated_at = excluded.updated_at
            """,
            (niche, plat, vid, m, now_iso()),
        )


def list_video_publish_methods(niche: str) -> dict[tuple[str, str], str]:
    with _lock, _connect() as conn:
        rows = conn.execute(
            "SELECT platform, video_id, method FROM video_publish_methods WHERE niche = ?",
            (niche,),
        ).fetchall()
    return {(str(r["platform"]), str(r["video_id"])): str(r["method"]) for r in rows}
