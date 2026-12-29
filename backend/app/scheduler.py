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


def run_autopilot_niche(niche: str) -> dict[str, Any]:
    schedules = {s["niche"]: s for s in db.list_schedules()}
    sched = schedules.get(niche) or {"auto_upload": False, "max_clips": 2}
    db.touch_schedule_run(niche)

    items = pipeline.scan_creators(niche=niche, days=2, limit=25)
    candidate = next((it for it in items if not it.get("already_processed")), None)
    if not candidate:
        return {"enqueued": False, "reason": "Tidak ada video baru yang belum diproses (2 hari terakhir)."}

    job_id = uuid.uuid4().hex[:10]
    job = db.create_job(
        job_id=job_id,
        niche=niche,
        source_url=candidate["url"],
        auto_upload=bool(sched.get("auto_upload")),
        options={
            "max_clips": int(sched.get("max_clips") or 2),
            "cold_open": True,
            "trigger": "autopilot",
            "planner": str(sched.get("planner") or "auto"),
        },
        video_title=candidate.get("title", ""),
        creator_slug=candidate.get("creator_slug", ""),
    )
    db.append_log(job_id, f"Autopilot memilih: {candidate.get('title')} ({candidate.get('url')})")
    worker.notify()
    return {"enqueued": True, "job": job, "video": candidate}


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
    content = db.get_content(content_id)
    if not content:
        return
    if content["status"] == "publishing":
        # Allow thread triggered directly after API already marked status='publishing'
        pass
    else:
        db.update_content(content_id, status="publishing", error="")

    target_platforms = [p for p in (platforms or content.get("platforms") or ["youtube", "facebook"]) if p in ("youtube", "facebook", "instagram", "tiktok")]
    if not target_platforms:
        target_platforms = ["youtube", "facebook"]

    def log_cb(msg: str, level: str = "info") -> None:
        jid = str(content.get("job_id") or "")
        if jid and db.get_job(jid):
            entry = db.append_log(jid, f"[content:{content_id}] {msg}", level)
            broker.publish(jid, "log", entry)

    try:
        res = pipeline.publish_single_content(content, target_platforms, log_cb)
        if res["all_ok"]:
            updated = db.update_content(
                content_id,
                status="published",
                published_at=db.now_iso(),
                publish_results=res["results"],
                error="",
            )
            if updated:
                freed = pipeline.cleanup_published_content_artifacts(updated)
                if freed > 0:
                    log_cb(
                        f"Auto-cleanup raw selesai: {freed / (1024 * 1024):.1f} MB dibebaskan "
                        "(MP4, thumbnail & caption tetap disimpan).",
                        "info",
                    )
                pipeline.maybe_prune_published_job(str(updated.get("job_id") or ""))
        else:
            db.update_content(
                content_id,
                status="failed",
                publish_results=res["results"],
                error=res["error"] or "Sebagian atau semua platform gagal publish.",
            )
    except Exception as exc:
        log_cb(f"ERROR publish content {content_id}: {exc}", "error")
        db.update_content(content_id, status="failed", error=str(exc))


def _safe_publish_content(content_id: str) -> None:
    try:
        execute_content_publish(content_id)
    except Exception as exc:
        print(f"[scheduler] error publish content {content_id}: {exc}")


def sync_content_schedules() -> None:
    for j in _scheduler.get_jobs():
        if j.id.startswith("content_sched_"):
            j.remove()
    now_wib = dt.datetime.now(WIB)
    for c in db.list_contents(status="scheduled", limit=500):
        sched_raw = str(c.get("scheduled_at") or "").strip()
        if not sched_raw:
            continue
        try:
            run_dt = parse_scheduled_wib(sched_raw)
        except ValueError:
            continue
        if run_dt <= now_wib:
            continue
        _scheduler.add_job(
            _safe_publish_content,
            trigger=DateTrigger(run_date=run_dt, timezone="Asia/Jakarta"),
            args=[c["id"]],
            id=f"content_sched_{c['id']}",
            replace_existing=True,
        )


def start() -> None:
    if not _scheduler.running:
        _scheduler.start()
    sync_jobs()
    sync_content_schedules()


def stop() -> None:
    if _scheduler.running:
        _scheduler.shutdown(wait=False)
