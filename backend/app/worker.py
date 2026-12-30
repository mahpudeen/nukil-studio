from __future__ import annotations

import asyncio
import threading
from collections import defaultdict
from typing import Any

from . import db, pipeline


class EventBroker:
    """Pub/sub ringan untuk streaming log SSE real-time ke browser."""

    def __init__(self) -> None:
        self._loop: asyncio.AbstractEventLoop | None = None
        self._subs: dict[str, set[asyncio.Queue[dict[str, Any]]]] = defaultdict(set)
        self._lock = threading.Lock()

    def set_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    def subscribe(self, job_id: str) -> asyncio.Queue[dict[str, Any]]:
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=256)
        with self._lock:
            self._subs[job_id].add(q)
        return q

    def unsubscribe(self, job_id: str, q: asyncio.Queue[dict[str, Any]]) -> None:
        with self._lock:
            subs = self._subs.get(job_id)
            if subs:
                subs.discard(q)
                if not subs:
                    self._subs.pop(job_id, None)

    def publish(self, job_id: str, event_type: str, payload: Any) -> None:
        loop = self._loop
        if not loop or loop.is_closed():
            return
        msg = {"type": event_type, "data": payload}
        with self._lock:
            targets = list(self._subs.get(job_id, ()))
        for q in targets:
            def _put(queue: asyncio.Queue[dict[str, Any]] = q) -> None:
                try:
                    queue.put_nowait(msg)
                except asyncio.QueueFull:
                    pass
            loop.call_soon_threadsafe(_put)


class PipelineWorker:
    """Single-thread FIFO worker (concurrency=1) agar VPS 2 vCPU / 4 GB RAM anti OOM."""

    def __init__(self, broker: EventBroker) -> None:
        self.broker = broker
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self.active_job_id: str | None = None

    def start(self) -> None:
        stale = db.reset_stale_running_jobs()
        if stale:
            print(f"[worker] Reset {stale} stale running job(s) to failed.")
        self._stop.clear()
        self._thread = threading.Thread(target=self._run_loop, name="nukil-worker", daemon=True)
        self._thread.start()
        self.notify()

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=3.0)

    def notify(self) -> None:
        self._wake.set()

    def _run_loop(self) -> None:
        while not self._stop.is_set():
            job = db.pop_next_queued_job()
            if not job:
                self._wake.wait(timeout=3.0)
                self._wake.clear()
                continue
            self._execute(job)

    def _execute(self, job: dict[str, Any]) -> None:
        job_id = job["id"]
        self.active_job_id = job_id

        def log_cb(message: str, level: str = "info") -> None:
            entry = db.append_log(job_id, message, level)
            self.broker.publish(job_id, "log", entry)

        def progress_cb(step: str, progress: int) -> None:
            updated = db.update_job(job_id, status="running", step=step, progress=progress)
            if updated:
                self.broker.publish(job_id, "status", updated)

        try:
            pipeline.clear_cancel(job_id)
            progress_cb("starting", 2)
            log_cb(f"Mulai memproses job {job_id} ({job['niche']})")
            res = pipeline.run_job_pipeline(job, log_cb, progress_cb)
            res_status = str(res["status"])
            res_step = str(res.get("step") or ("awaiting_plan" if res_status == "awaiting_plan" else "complete"))
            res_progress = int(
                res.get("progress")
                if res.get("progress") is not None
                else (35 if res_status == "awaiting_plan" else 100)
            )
            update_fields: dict[str, Any] = {
                "status": res_status,
                "step": res_step,
                "progress": res_progress,
                "clips": res["clips"],
                "tokens_used": res["tokens_used"],
                "error": "",
            }
            if "photos" in res:
                update_fields["photos"] = res["photos"]
            if "photo_analysis" in res:
                update_fields["photo_analysis"] = res["photo_analysis"]
            updated = db.update_job(job_id, **update_fields)
            log_cb(f"Job selesai dengan status={res_status} ({res['tokens_used']} token).")
            if (
                res_status in ("review", "done")
                and updated
                and bool((updated.get("options") or {}).get("auto_save_content"))
            ):
                saved_cnt = 0
                for clip in res.get("clips") or []:
                    try:
                        db.upsert_content_from_clip(updated, clip)
                        saved_cnt += 1
                    except Exception:
                        pass
                photo_saved_cnt = 0
                for photo in res.get("photos") or []:
                    try:
                        db.upsert_content_from_clip(updated, photo)
                        photo_saved_cnt += 1
                    except Exception:
                        pass
                if saved_cnt or photo_saved_cnt:
                    log_cb(
                        f"{saved_cnt} klip video & {photo_saved_cnt} konten foto otomatis disimpan ke tab Content.",
                        "info",
                    )
                    if bool((updated.get("options") or {}).get("auto_cleanup_raw")):
                        try:
                            freed_bytes = pipeline.cleanup_job_raw(updated)
                            if freed_bytes > 0:
                                log_cb(
                                    f"Autopilot auto-cleanup raw selesai (hemat {round(freed_bytes / (1024 * 1024), 1)} MB; MP4 & thumb tetap tersimpan).",
                                    "info",
                                )
                        except Exception as clean_exc:
                            log_cb(f"Warn auto-cleanup raw gagal: {clean_exc}", "warn")
            if updated:
                self.broker.publish(job_id, "status", updated)
                if res_status == "awaiting_plan":
                    pipeline._notify_telegram(
                        f"🧠 Transkrip siap ({job['niche']}): {updated.get('video_title') or job_id}\n"
                        "Ketik /nukil di Mac untuk kurasi Neon & auto-render."
                    )
        except pipeline.JobCancelled:
            log_cb("Job dihentikan oleh pengguna.", "warn")
            updated = db.update_job(job_id, status="stopped", step="stopped", error="Dihentikan oleh pengguna.")
            if updated:
                self.broker.publish(job_id, "status", updated)
        except Exception as exc:
            err = str(exc)
            log_cb(f"ERROR: {err}", "error")
            updated = db.update_job(job_id, status="failed", step="failed", error=err)
            if updated:
                self.broker.publish(job_id, "status", updated)
                pipeline._notify_telegram(
                    f"❌ Job gagal ({job['niche']}): {updated.get('video_title') or job_id}\n{err[:200]}"
                )
        finally:
            pipeline.clear_cancel(job_id)
            self.active_job_id = None


broker = EventBroker()
worker = PipelineWorker(broker)
