from __future__ import annotations

import datetime as dt
import uuid
from typing import Any
from zoneinfo import ZoneInfo

from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.date import DateTrigger

from . import db, pipeline
from .worker import broker, worker

WIB = ZoneInfo("Asia/Jakarta")
_scheduler = BackgroundScheduler(timezone="Asia/Jakarta")


def run_autopilot_niche(niche: str, count_override: int | None = None) -> dict[str, Any]:
    schedules = {s["niche"]: s for s in db.list_schedules()}
    sched = schedules.get(niche) or {
        "auto_upload": False,
        "max_clips": 2,
        "videos_per_run": 3,
        "friday_videos_per_run": 6,
        "auto_cleanup_raw": True,
        "planner": "auto",
    }
    db.touch_schedule_run(niche)

    if count_override is not None and int(count_override) >= 1:
        target_count = min(10, int(count_override))
    elif dt.datetime.now(WIB).weekday() == 4 and int(sched.get("friday_videos_per_run") or 0) > 0:
        target_count = min(12, int(sched["friday_videos_per_run"]))
    else:
        target_count = max(1, min(10, int(sched.get("videos_per_run") or 3)))

    items = pipeline.scan_creators(niche=niche, days=2, limit=40)

    active_urls: set[str] = set()
    active_vids: set[str] = set()
    for j in db.list_jobs(limit=100):
        if str(j.get("status") or "") in ("queued", "running", "awaiting_plan"):
            surl = str(j.get("source_url") or "").strip()
            if surl:
                active_urls.add(surl)
                vid = pipeline.extract_video_id(surl)
                if vid:
                    active_vids.add(vid)

    fresh: list[dict[str, Any]] = []
    for it in items:
        if it.get("already_processed"):
            continue
        url = str(it.get("url") or "").strip()
        vid = str(it.get("video_id") or pipeline.extract_video_id(url) or "")
        if url in active_urls or (vid and vid in active_vids):
            continue
        fresh.append(it)

    if not fresh:
        return {
            "enqueued": False,
            "count": 0,
            "jobs": [],
            "reason": "Tidak ada video baru yang belum diproses (2 hari terakhir).",
        }

    # Diversitas kreator: pass 1 max 1 video per kreator, pass 2 isi sisa kuota
    picked: list[dict[str, Any]] = []
    picked_urls: set[str] = set()
    seen_creators: set[str] = set()
    for it in fresh:
        if len(picked) >= target_count:
            break
        cslug = str(it.get("creator_slug") or it.get("creator") or it.get("slug") or "").strip().lower()
        if cslug and cslug in seen_creators:
            continue
        if cslug:
            seen_creators.add(cslug)
        picked.append(it)
        picked_urls.add(str(it.get("url") or ""))

    if len(picked) < target_count:
        for it in fresh:
            if len(picked) >= target_count:
                break
            u = str(it.get("url") or "")
            if u in picked_urls:
                continue
            picked.append(it)
            picked_urls.add(u)

    created_jobs: list[dict[str, Any]] = []
    is_friday = dt.datetime.now(WIB).weekday() == 4
    day_tag = "Jumat/Weekend" if (is_friday and count_override is None) else "Malam"
    for candidate in picked:
        job_id = uuid.uuid4().hex[:10]
        cslug = str(candidate.get("creator_slug") or candidate.get("slug") or "")
        job = db.create_job(
            job_id=job_id,
            niche=niche,
            source_url=candidate["url"],
            auto_upload=False,
            options={
                "max_clips": int(sched.get("max_clips") or 2),
                "cold_open": True,
                "trigger": "autopilot",
                "planner": str(sched.get("planner") or "auto"),
                "auto_save_content": True,
                "auto_cleanup_raw": bool(sched.get("auto_cleanup_raw", True)),
            },
            video_title=candidate.get("title", ""),
            creator_slug=cslug,
        )
        db.append_log(
            job_id,
            f"Autopilot ({day_tag}) memilih: {candidate.get('title')} ({candidate.get('url')})",
        )
        created_jobs.append(job)

    worker.notify()
    return {
        "enqueued": True,
        "count": len(created_jobs),
        "job": created_jobs[0],
        "jobs": created_jobs,
        "videos": picked,
    }


def _safe_run(niche: str) -> None:
    try:
        res = run_autopilot_niche(niche)
        print(f"[scheduler] {niche}: {res.get('enqueued')} {res.get('reason', '')}")
    except Exception as exc:
        print(f"[scheduler] error {niche}: {exc}")


def sync_jobs() -> None:
    for j in _scheduler.get_jobs():
        if j.id.startswith("autopilot_"):
            j.remove()
    for s in db.list_schedules():
        if not s["enabled"]:
            continue
        days = s["days"].strip() or "sat,sun"
        trigger = CronTrigger(
            day_of_week=days,
            hour=int(s["hour"]),
            minute=int(s["minute"]),
            timezone="Asia/Jakarta",
        )
        _scheduler.add_job(
            _safe_run,
            trigger=trigger,
            args=[s["niche"]],
            id=f"autopilot_{s['niche']}",
            replace_existing=True,
        )


def parse_scheduled_wib(raw: str) -> dt.datetime:
    """Parse datetime-local / ISO string into timezone-aware Asia/Jakarta datetime."""
    s = (raw or "").strip()
    if not s:
        raise ValueError("Waktu jadwal wajib diisi.")
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    if s.upper().endswith(" WIB"):
        s = s[:-4].strip()
    parsed = dt.datetime.fromisoformat(s.replace(" ", "T"))
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=WIB)
    return parsed.astimezone(WIB)


def execute_content_publish(content_id: str, platforms: list[str] | None = None) -> None:
    raise RuntimeError("Upload via API dinonaktifkan. Gunakan alur upload manual / AGY Browser.")


def _safe_publish_content(content_id: str) -> None:
    try:
        execute_content_publish(content_id)
    except Exception as exc:
        print(f"[scheduler] error publish content {content_id}: {exc}")


def sync_content_schedules() -> None:
    for j in _scheduler.get_jobs():
        if j.id.startswith("content_sched_"):
            j.remove()
    return


def start() -> None:
    if not _scheduler.running:
        _scheduler.start()
    sync_jobs()
    sync_content_schedules()


def stop() -> None:
    if _scheduler.running:
        _scheduler.shutdown(wait=False)
