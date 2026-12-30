from __future__ import annotations

import asyncio
import datetime as dt
import hashlib
import hmac
import io
import json
import re
import shutil
import subprocess
import threading
import time
import uuid
import zipfile
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Optional

from urllib.parse import urlencode

from fastapi import FastAPI, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import analytics, creators, db, llm, media_sign, pipeline, scheduler, tiktok
from .config import settings
from .worker import broker, worker


def _system_stats() -> dict[str, Any]:
    disk = shutil.disk_usage(settings.data_path)
    ram_total_mb = 0
    ram_used_mb = 0
    meminfo = Path("/proc/meminfo")
    if meminfo.exists():
        kv: dict[str, int] = {}
        for line in meminfo.read_text(encoding="utf-8", errors="ignore").splitlines():
            parts = line.split()
            if len(parts) >= 2 and parts[1].isdigit():
                kv[parts[0].rstrip(":")] = int(parts[1])
        total_kb = kv.get("MemTotal", 0)
        avail_kb = kv.get("MemAvailable", kv.get("MemFree", 0))
        ram_total_mb = total_kb // 1024
        ram_used_mb = max(0, total_kb - avail_kb) // 1024
    return {
        "disk_free_gb": round(disk.free / (1024 ** 3), 1),
        "disk_total_gb": round(disk.total / (1024 ** 3), 1),
        "ram_used_mb": ram_used_mb,
        "ram_total_mb": ram_total_mb,
    }


@asynccontextmanager
async def lifespan(_: FastAPI):
    settings.ensure_dirs()
    db.init_db()
    db.reset_stale_publishing_contents()
    pipeline.prune_all_published_jobs()
    broker.set_loop(asyncio.get_running_loop())
    worker.start()
    scheduler.start()
    try:
        yield
    finally:
        scheduler.stop()
        worker.stop()


app = FastAPI(title="Nukil Studio API", version="1.0.0", lifespan=lifespan)

SESSION_COOKIE = "nukil_session"
_LOGIN_FAILS: dict[str, list[float]] = {}
_LOGIN_MAX_FAILS = 10
_LOGIN_WINDOW_SEC = 300
_PUBLIC_API_PATHS = {
    "/api/auth/status",
    "/api/auth/login",
    "/api/auth/logout",
    "/api/tiktok/callback",
}


def _client_ip(request: Request) -> str:
    cf_ip = (request.headers.get("cf-connecting-ip") or "").strip()
    if cf_ip:
        return cf_ip
    xff = (request.headers.get("x-forwarded-for") or "").strip()
    if xff:
        return xff.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def _signing_key() -> bytes:
    return hashlib.sha256(f"nukil-studio-v1:{settings.studio_password.strip()}".encode("utf-8")).digest()


def _make_session_token(role: str = "admin") -> str:
    days = 7 if role == "reviewer" else max(1, settings.studio_session_days)
    exp = int(time.time()) + days * 86400
    payload = f"{role}:{exp}".encode("utf-8")
    sig = hmac.new(_signing_key(), payload, hashlib.sha256).hexdigest()
    return f"{role}.{exp}.{sig}"


def _verify_session_role(token: str) -> str | None:
    if not token or "." not in token:
        return None
    parts = token.split(".")
    now = int(time.time())
    if len(parts) == 3:
        role, exp_str, sig = parts
        if role not in ("admin", "reviewer") or not exp_str.isdigit():
            return None
        if int(exp_str) <= now:
            return None
        if role == "reviewer" and not settings.studio_reviewer_password.strip():
            return None
        expected = hmac.new(_signing_key(), f"{role}:{exp_str}".encode("utf-8"), hashlib.sha256).hexdigest()
        return role if hmac.compare_digest(sig, expected) else None
    if len(parts) == 2:
        exp_str, sig = parts
        if not exp_str.isdigit() or int(exp_str) <= now:
            return None
        expected = hmac.new(_signing_key(), exp_str.encode("utf-8"), hashlib.sha256).hexdigest()
        return "admin" if hmac.compare_digest(sig, expected) else None
    return None


def _get_auth_role(request: Request) -> str | None:
    secret = settings.studio_password.strip()
    if not secret:
        return "admin"
    token = request.cookies.get(SESSION_COOKIE, "")
    role = _verify_session_role(token)
    if role:
        return role
    header_pw = request.headers.get("x-studio-password", "")
    if header_pw and hmac.compare_digest(header_pw, secret):
        return "admin"
    return None


def _is_authenticated(request: Request) -> bool:
    return _get_auth_role(request) is not None


@app.middleware("http")
async def auth_middleware(request: Request, call_next):
    path = request.url.path
    if path.startswith("/api/") and path not in _PUBLIC_API_PATHS and not path.startswith("/api/public/media/"):
        if settings.studio_password.strip():
            role = _get_auth_role(request)
            if role is None:
                return JSONResponse({"detail": "Unauthorized"}, status_code=401)
            if (
                role == "reviewer"
                and request.method not in ("GET", "HEAD")
                and not path.startswith("/api/tiktok/")
            ):
                return JSONResponse(
                    {"detail": "Mode demo reviewer (read-only): aksi ini dibatasi pada akun review."},
                    status_code=403,
                )
    return await call_next(request)


class LoginBody(BaseModel):
    password: str = Field(min_length=1)


@app.get("/api/auth/status")
def api_auth_status(request: Request):
    role = _get_auth_role(request)
    return {
        "auth_enabled": bool(settings.studio_password.strip()),
        "authenticated": role is not None,
        "role": role or "",
    }


@app.post("/api/auth/login")
def api_auth_login(body: LoginBody, request: Request):
    secret = settings.studio_password.strip()
    if not secret:
        return {"ok": True, "authenticated": True, "role": "admin"}

    ip = _client_ip(request)
    now = time.time()
    recent = [t for t in _LOGIN_FAILS.get(ip, []) if now - t < _LOGIN_WINDOW_SEC]
    if len(recent) >= _LOGIN_MAX_FAILS:
        _LOGIN_FAILS[ip] = recent
        raise HTTPException(status_code=429, detail="Terlalu banyak percobaan gagal. Coba lagi 5 menit.")

    reviewer_secret = settings.studio_reviewer_password.strip()
    role: str | None = None
    if hmac.compare_digest(body.password, secret):
        role = "admin"
    elif reviewer_secret and hmac.compare_digest(body.password, reviewer_secret):
        role = "reviewer"

    if role is None:
        recent.append(now)
        _LOGIN_FAILS[ip] = recent
        raise HTTPException(status_code=401, detail="Password salah.")

    _LOGIN_FAILS.pop(ip, None)
    is_secure = request.url.scheme == "https" or request.headers.get("x-forwarded-proto") == "https"
    days = 7 if role == "reviewer" else max(1, settings.studio_session_days)
    max_age = days * 86400
    resp = JSONResponse({"ok": True, "authenticated": True, "role": role})
    resp.set_cookie(
        key=SESSION_COOKIE,
        value=_make_session_token(role),
        httponly=True,
        samesite="lax",
        path="/",
        max_age=max_age,
        secure=is_secure,
    )
    return resp


@app.post("/api/auth/logout")
def api_auth_logout():
    resp = JSONResponse({"ok": True})
    resp.delete_cookie(key=SESSION_COOKIE, path="/")
    return resp


class CreateJobBody(BaseModel):
    niche: str = Field(pattern="^(podcast|gaming)$")
    source_url: str = Field(min_length=8)
    video_title: str = ""
    creator_slug: str = ""
    auto_upload: bool = False
    max_clips: int = Field(default=2, ge=1, le=3)
    cold_open: bool = True
    planner: str = Field(default="auto", pattern="^(auto|agy)$")
    analyze_photo: bool = False


class GeneratePhotoBody(BaseModel):
    mode: str = Field(default="auto", pattern="^(auto|single|carousel)$")
    style: str = "auto"
    instruction: str = Field(default="", max_length=1000)


class RerenderPhotoBody(BaseModel):
    photo: dict[str, Any]


class AddClipBody(BaseModel):
    planner: str = Field(default="auto", pattern="^(auto|agy)$")
    instruction: str = Field(default="", max_length=1000)


class UpdateMetaBody(BaseModel):
    clips: list[dict[str, Any]]


class ImproveClipBody(BaseModel):
    instruction: str = Field(min_length=2, max_length=1000)


class RerenderClipBody(BaseModel):
    clip: dict[str, Any]


class UpdateScheduleBody(BaseModel):
    enabled: bool
    days: str = "sat,sun"
    hour: int = Field(ge=0, le=23)
    minute: int = Field(ge=0, le=59)
    auto_upload: bool = False
    max_clips: int = Field(default=2, ge=1, le=3)
    planner: str = Field(default="auto", pattern="^(auto|agy)$")
    videos_per_run: int = Field(default=3, ge=1, le=10)
    friday_videos_per_run: int = Field(default=6, ge=0, le=12)
    auto_cleanup_raw: bool = True


class RunAutopilotBody(BaseModel):
    count: Optional[int] = Field(default=None, ge=1, le=10)


class ExtractCookiesBody(BaseModel):
    browser: str = Field(default="brave", pattern="^(brave|chrome|firefox|edge|safari)$")


class CreatorSocialsBody(BaseModel):
    youtube: Optional[str] = None
    instagram: Optional[str] = None
    tiktok: Optional[str] = None
    facebook: Optional[str] = None


class CreatorBody(BaseModel):
    name: str = Field(min_length=1)
    slug: str = ""
    handle: str = Field(min_length=1)
    channel_id: str = ""
    socials: CreatorSocialsBody = CreatorSocialsBody()
    tags: list[str] = []
    default_layout: str = "face"
    tabs: list[str] = ["videos"]
    blocked_platforms: list[str] = []
    active: bool = True


class CreatorActiveBody(BaseModel):
    active: bool


class ResolveChannelBody(BaseModel):
    handle: str = Field(min_length=2)


class SaveContentFromJobBody(BaseModel):
    clip_id: Optional[str] = None
    photo_id: Optional[str] = None


class UpdateContentBody(BaseModel):
    title_hook: Optional[str] = None
    alt_title_hook: Optional[str] = None
    pinned_comment: Optional[str] = None
    headline: Optional[str] = None
    caption: Optional[str] = None
    hashtags: Optional[list[str]] = None
    platforms: Optional[list[str]] = None


class ScheduleContentBody(BaseModel):
    scheduled_at: str = Field(min_length=10)
    platforms: list[str] = Field(default_factory=lambda: ["youtube", "facebook"])
    force: bool = False
    schedule_note: Optional[str] = None


class SwapScheduleBody(BaseModel):
    replacement_id: str = Field(min_length=1)
    schedule_note: Optional[str] = None


class CleanupStaleBody(BaseModel):
    older_than_days: int = Field(default=7, ge=1, le=90)
    niche: str = Field(default="", pattern="^(podcast|gaming|)$")
    dry_run: bool = False


class PublishContentBody(BaseModel):
    platforms: Optional[list[str]] = None
    force: bool = False


API_UPLOAD_DISABLED_MSG = (
    "Upload via API (YouTube/Facebook/Instagram) dinonaktifkan (menurunkan views). "
    "Jadwalkan ke tab Schedule untuk upload via AGY Browser (Native Schedule) atau upload manual."
)


class MarkPublishedBody(BaseModel):
    platforms: list[str] = Field(min_length=1)
    urls: dict[str, str] = Field(default_factory=dict)
    note: str = ""
    cleanup_raw: bool = True
    partial: bool = False


class SubmitPlanBody(BaseModel):
    clips: list[dict[str, Any]] = Field(min_length=1, max_length=5)
    auto_save_content: bool = True
    auto_upload: Optional[bool] = None
    photo_analysis: Optional[dict[str, Any]] = None
    append: bool = False


class SaveInsightBody(BaseModel):
    niche: str = Field(pattern="^(podcast|gaming)$")
    insight: dict[str, Any]
    model: str = "AGY (Neon)"
    tokens_used: int = 0


class TikTokPublishBody(BaseModel):
    niche: str = Field(pattern="^(podcast|gaming)$")
    job_id: str = ""
    clip_id: str = ""
    content_id: str = ""
    title: str = Field(default="", max_length=2200)
    privacy_level: str = Field(min_length=1)
    allow_comment: bool = False
    allow_duet: bool = False
    allow_stitch: bool = False
    brand_organic_toggle: bool = False
    brand_content_toggle: bool = False
    video_cover_timestamp_ms: int = Field(default=500, ge=0)


@app.get("/api/health")
def api_health():
    cookies_exists = settings.cookies_path.exists()
    cookies_size = settings.cookies_path.stat().st_size if cookies_exists else 0
    return {
        "ok": True,
        "active_job_id": worker.active_job_id,
        "llm_configured": bool(settings.llm_api_key),
        "llm_base_url": settings.llm_base_url,
        "llm_model": settings.llm_model,
        "llm_fallback_model": settings.llm_fallback_model,
        "llm_backup_configured": bool(settings.llm_backup_api_key),
        "llm_backup_base_url": settings.llm_backup_base_url,
        "llm_backup_model": settings.llm_backup_model,
        "telegram_configured": bool(settings.telegram_bot_token and settings.telegram_chat_id),
        "cookies_present": cookies_exists,
        "cookies_size_bytes": cookies_size,
        **_system_stats(),
    }


def _enrich_scan_items(niche: str, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    active_vids = {
        pipeline.extract_video_id(u)
        for u in db.list_active_job_urls(niche)
        if u
    }
    active_vids.discard("")
    for it in items:
        vid = str(
            it.get("video_id")
            or it.get("id")
            or pipeline.extract_video_id(str(it.get("url") or ""))
        )
        it["video_id"] = vid
        it["already_processed"] = db.is_video_processed(vid) if vid else False
        it["in_queue"] = bool(vid and vid in active_vids)
    return items


@app.get("/api/scan")
def api_scan(
    niche: str = Query("podcast", pattern="^(podcast|gaming)$"),
    days: int = Query(2, ge=1, le=14),
    creator: str = Query(""),
    tag: str = Query(""),
    limit: int = Query(20, ge=1, le=40),
):
    try:
        items = pipeline.scan_creators(niche=niche, days=days, creator=creator, tag=tag, limit=limit)
        items = _enrich_scan_items(niche, items)
        if not creator.strip() and not tag.strip():
            cached = db.save_scan_cache(niche, days, items)
            return {"niche": niche, "days": days, "items": items, "scanned_at": cached["scanned_at"]}
        return {"niche": niche, "days": days, "items": items, "scanned_at": db.now_iso()}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.get("/api/scan/latest")
def api_scan_latest(niche: str = Query("podcast", pattern="^(podcast|gaming)$")):
    cached = db.get_scan_cache(niche)
    if not cached:
        return {"niche": niche, "days": 2, "items": [], "scanned_at": ""}
    items = _enrich_scan_items(niche, list(cached["items"]))
    return {
        "niche": niche,
        "days": cached["days"],
        "items": items,
        "scanned_at": cached["scanned_at"],
    }


@app.get("/api/jobs")
def api_list_jobs(limit: int = Query(50, ge=1, le=200)):
    return {"items": db.list_jobs(limit=limit)}


@app.post("/api/jobs", status_code=201)
def api_create_job(body: CreateJobBody):
    job_id = uuid.uuid4().hex[:10]
    job = db.create_job(
        job_id=job_id,
        niche=body.niche,
        source_url=body.source_url.strip(),
        auto_upload=False,
        options={
            "max_clips": body.max_clips,
            "cold_open": body.cold_open,
            "trigger": "manual",
            "planner": body.planner,
            "analyze_photo": body.analyze_photo,
        },
        video_title=body.video_title.strip(),
        creator_slug=body.creator_slug.strip(),
    )
    db.append_log(job_id, f"Job ditambahkan ke antrean ({body.niche}).")
    worker.notify()
    return job


@app.get("/api/jobs/{job_id}")
def api_get_job(job_id: str):
    job = db.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job tidak ditemukan.")
    out_dir = Path(job["workdir"]) / "out" if job.get("workdir") else None
    meta_clips = job["clips"]
    if out_dir and (out_dir / "meta.json").exists():
        try:
            meta_clips = json.loads((out_dir / "meta.json").read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            pass
    has_raw = bool(job.get("workdir")) and (
        (Path(job["workdir"]) / "source").exists() or (Path(job["workdir"]) / "clips").exists()
    )
    enriched_clips = [
        {
            **c,
            "platform_credits": pipeline.build_platform_credits(
                job["niche"],
                {
                    **c,
                    "creator_slug": c.get("creator_slug") or job.get("creator_slug") or "",
                    "workdir": job.get("workdir") or "",
                },
            ),
        }
        for c in meta_clips
    ]
    return {
        **job,
        "clips": enriched_clips,
        "logs": db.get_logs(job_id, limit=500),
        "has_raw": has_raw,
        "has_caption_txt": bool(out_dir and (out_dir / "caption.txt").exists()),
    }


@app.post("/api/jobs/{job_id}/stop")
def api_stop_job(job_id: str):
    job = db.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job tidak ditemukan.")
    if job["status"] == "queued":
        updated = db.update_job(job_id, status="stopped", step="stopped", error="Dihentikan oleh pengguna.")
        entry = db.append_log(job_id, "Job dibatalkan dari antrean.", "warn")
        broker.publish(job_id, "log", entry)
        if updated:
            broker.publish(job_id, "status", updated)
        return updated
    if job["status"] in ("running", "uploading"):
        pipeline.cancel_job(job_id)
        entry = db.append_log(job_id, "Permintaan stop diterima, menghentikan proses...", "warn")
        updated = db.update_job(job_id, step="stopping")
        broker.publish(job_id, "log", entry)
        if updated:
            broker.publish(job_id, "status", updated)
        return updated
    raise HTTPException(status_code=409, detail="Job tidak sedang berjalan atau mengantre.")


@app.post("/api/jobs/{job_id}/retry")
def api_retry_job(job_id: str):
    job = db.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job tidak ditemukan.")
    if job["status"] in ("running", "uploading"):
        raise HTTPException(status_code=409, detail="Job sedang berjalan.")
    updated = db.update_job(job_id, status="queued", step="queued", progress=0, error="")
    entry = db.append_log(job_id, "Job dimasukkan ulang ke antrean (retry).")
    broker.publish(job_id, "log", entry)
    if updated:
        broker.publish(job_id, "status", updated)
    worker.notify()
    return updated


@app.delete("/api/jobs/{job_id}")
def api_delete_job(job_id: str):
    job = db.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job tidak ditemukan.")
    if job["status"] in ("running", "uploading"):
        raise HTTPException(status_code=409, detail="Tidak dapat menghapus job yang sedang berjalan.")
    if job.get("workdir"):
        shutil.rmtree(Path(job["workdir"]), ignore_errors=True)
    db.delete_job(job_id)
    return {"deleted": True}


@app.get("/api/jobs/{job_id}/events")
async def api_job_events(job_id: str):
    job = db.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job tidak ditemukan.")

    queue = broker.subscribe(job_id)

    async def gen():
        try:
            # Kirim state awal & log lama terlebih dahulu
            yield f"event: status\ndata: {json.dumps(job, ensure_ascii=False)}\n\n"
            for entry in db.get_logs(job_id, limit=500):
                yield f"event: log\ndata: {json.dumps(entry, ensure_ascii=False)}\n\n"
            while True:
                try:
                    msg = await asyncio.wait_for(queue.get(), timeout=15.0)
                    yield f"event: {msg['type']}\ndata: {json.dumps(msg['data'], ensure_ascii=False)}\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            broker.unsubscribe(job_id, queue)

    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})


@app.patch("/api/jobs/{job_id}/meta")
def api_update_meta(job_id: str, body: UpdateMetaBody):
    job = db.get_job(job_id)
    if not job or not job.get("workdir"):
        raise HTTPException(status_code=404, detail="Job atau folder output tidak ditemukan.")
    out_dir = Path(job["workdir"]) / "out"
    if not out_dir.exists():
        raise HTTPException(status_code=404, detail="Folder out/ tidak ditemukan.")
    (out_dir / "meta.json").write_text(
        json.dumps(body.clips, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    pipeline.regenerate_captions(job["niche"], out_dir)
    for clip in body.clips:
        db.sync_content_from_clip(job_id, clip)
    updated = db.update_job(job_id, clips=body.clips)
    return {"ok": True, "job": updated}


@app.post("/api/jobs/{job_id}/clips/{clip_id}/improve")
def api_improve_clip(job_id: str, clip_id: str, body: ImproveClipBody):
    job = db.get_job(job_id)
    if not job or not job.get("workdir"):
        raise HTTPException(status_code=404, detail="Job tidak ditemukan.")
    if job["status"] in ("running", "uploading"):
        raise HTTPException(status_code=409, detail="Job sedang berjalan.")

    def _run():
        def log_cb(msg: str, level: str = "info") -> None:
            entry = db.append_log(job_id, msg, level)
            broker.publish(job_id, "log", entry)

        def progress_cb(step: str, progress: int) -> None:
            updated = db.update_job(job_id, status="running", step=step, progress=progress)
            if updated:
                broker.publish(job_id, "status", updated)

        try:
            pipeline.clear_cancel(job_id)
            progress_cb("ai_improve", 15)
            res = pipeline.improve_clip_with_ai(job, clip_id, body.instruction.strip(), log_cb, progress_cb)
            fresh = db.get_job(job_id) or job
            new_tokens = int(fresh.get("tokens_used") or 0) + int(res["tokens_used"])
            done = db.update_job(
                job_id,
                status="review",
                step="improved",
                progress=100,
                clips=res["clips"],
                tokens_used=new_tokens,
                error="",
            )
            if done:
                broker.publish(job_id, "status", done)
        except pipeline.JobCancelled:
            log_cb(f"Improve {clip_id} dihentikan oleh pengguna.", "warn")
            stopped = db.update_job(job_id, status="review", step="stopped", error="Improve dihentikan oleh pengguna.")
            if stopped:
                broker.publish(job_id, "status", stopped)
        except Exception as exc:
            log_cb(f"ERROR improve {clip_id}: {exc}", "error")
            failed = db.update_job(job_id, status="review", step="improve_failed", error=str(exc))
            if failed:
                broker.publish(job_id, "status", failed)
        finally:
            pipeline.clear_cancel(job_id)

    threading.Thread(target=_run, daemon=True).start()
    return {"started": True, "job_id": job_id, "clip_id": clip_id}


@app.post("/api/jobs/{job_id}/clips/{clip_id}/rerender")
def api_rerender_clip(job_id: str, clip_id: str, body: RerenderClipBody):
    job = db.get_job(job_id)
    if not job or not job.get("workdir"):
        raise HTTPException(status_code=404, detail="Job tidak ditemukan.")
    if job["status"] in ("running", "uploading"):
        raise HTTPException(status_code=409, detail="Job sedang berjalan.")

    def _run():
        def log_cb(msg: str, level: str = "info") -> None:
            entry = db.append_log(job_id, msg, level)
            broker.publish(job_id, "log", entry)

        def progress_cb(step: str, progress: int) -> None:
            updated = db.update_job(job_id, status="running", step=step, progress=progress)
            if updated:
                broker.publish(job_id, "status", updated)

        try:
            pipeline.clear_cancel(job_id)
            progress_cb("rerender", 20)
            clips = pipeline.rerender_single_clip(job, clip_id, body.clip, None, log_cb, progress_cb)
            done = db.update_job(
                job_id,
                status="review",
                step="rerendered",
                progress=100,
                clips=clips,
                error="",
            )
            if done:
                broker.publish(job_id, "status", done)
        except pipeline.JobCancelled:
            log_cb(f"Re-render {clip_id} dihentikan oleh pengguna.", "warn")
            stopped = db.update_job(job_id, status="review", step="stopped", error="Re-render dihentikan oleh pengguna.")
            if stopped:
                broker.publish(job_id, "status", stopped)
        except Exception as exc:
            log_cb(f"ERROR re-render {clip_id}: {exc}", "error")
            failed = db.update_job(job_id, status="review", step="rerender_failed", error=str(exc))
            if failed:
                broker.publish(job_id, "status", failed)
        finally:
            pipeline.clear_cancel(job_id)

    threading.Thread(target=_run, daemon=True).start()
    return {"started": True, "job_id": job_id, "clip_id": clip_id}


@app.post("/api/jobs/{job_id}/upload/{platform}")
def api_upload_job(job_id: str, platform: str):
    raise HTTPException(status_code=403, detail=API_UPLOAD_DISABLED_MSG)


@app.post("/api/jobs/{job_id}/cleanup")
def api_cleanup_job(job_id: str):
    job = db.get_job(job_id)
    if not job or not job.get("workdir"):
        raise HTTPException(status_code=404, detail="Job tidak ditemukan.")
    if job["status"] in ("running", "uploading"):
        raise HTTPException(status_code=409, detail="Job sedang berjalan.")
    freed = pipeline.cleanup_job_raw(job)
    return {"ok": True, "freed_mb": round(freed / (1024 * 1024), 1)}


def _build_photo_zip_response(
    niche: str,
    workdir: Path,
    photo: dict[str, Any],
    base_name: str,
) -> StreamingResponse:
    out_dir = (workdir / "out").resolve()
    files = [str(f) for f in (photo.get("files") or ([photo["file"]] if photo.get("file") else [])) if f]
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for fn in files:
            fp = (out_dir / Path(fn).name).resolve()
            if out_dir in fp.parents and fp.is_file():
                zf.write(fp, arcname=fp.name)
        cap_lines: list[str] = []
        title_hook = str(photo.get("title_hook") or "").strip()
        if title_hook:
            cap_lines.append(f"JUDUL: {title_hook}")
        for plat in ("facebook", "instagram", "tiktok"):
            _, desc, _ = pipeline._build_platform_caption(niche, {**photo, "media_type": photo.get("media_type") or "photo"}, plat)
            cap_lines.append(f"\n=== {plat.upper()} ===\n{desc}")
        if cap_lines:
            zf.writestr("caption.txt", "\n".join(cap_lines).strip() + "\n")
    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{base_name}.zip"'},
    )


@app.get("/api/public/media/{token}/{filename}")
def api_public_media(token: str, filename: str):
    content_id = media_sign.verify_media_token(token, filename)
    if not content_id:
        raise HTTPException(status_code=403, detail="Token media tidak valid atau kedaluwarsa.")
    content = db.get_content(content_id)
    if not content or not content.get("workdir"):
        raise HTTPException(status_code=404, detail="Media tidak ditemukan.")
    out_dir = (Path(content["workdir"]) / "out").resolve()
    target = (out_dir / Path(filename).name).resolve()
    if out_dir not in target.parents or not target.is_file():
        raise HTTPException(status_code=404, detail="File gambar tidak ditemukan.")
    mime = "image/png" if target.suffix.lower() == ".png" else "image/jpeg"
    return FileResponse(target, media_type=mime)


@app.post("/api/jobs/{job_id}/photos/generate")
def api_generate_job_photo(job_id: str, body: GeneratePhotoBody):
    job = db.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job tidak ditemukan.")
    if job["status"] in ("running", "uploading"):
        raise HTTPException(status_code=409, detail="Job sedang berjalan, tunggu atau Stop dulu.")
    if not job.get("workdir"):
        raise HTTPException(status_code=400, detail="Workdir job belum tersedia.")

    def _run() -> None:
        def log_cb(msg: str, level: str = "info") -> None:
            entry = db.append_log(job_id, msg, level)
            broker.publish(job_id, "log", entry)

        try:
            pipeline.clear_cancel(job_id)
            upd = db.update_job(job_id, status="running", step="photo_generate", progress=70)
            if upd:
                broker.publish(job_id, "status", upd)
            res = pipeline.generate_job_photo(
                job=job,
                mode_pref=body.mode,
                style_pref=body.style,
                instruction=body.instruction,
                log_cb=log_cb,
            )
            done = db.update_job(
                job_id,
                status="review",
                step="photo_ready" if res.get("rendered") else "photo_skipped",
                progress=100,
                tokens_used=res.get("tokens_used", job.get("tokens_used") or 0),
                error="",
            )
            if done:
                broker.publish(job_id, "status", done)
        except Exception as exc:
            log_cb(f"ERROR generate foto: {exc}", "error")
            failed = db.update_job(job_id, status="review", step="photo_failed", error=str(exc))
            if failed:
                broker.publish(job_id, "status", failed)
        finally:
            pipeline.clear_cancel(job_id)

    threading.Thread(target=_run, daemon=True).start()
    return {"started": True, "job_id": job_id}


@app.post("/api/jobs/{job_id}/photos/{photo_id}/rerender")
def api_rerender_job_photo(job_id: str, photo_id: str, body: RerenderPhotoBody):
    job = db.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job tidak ditemukan.")
    if job["status"] in ("running", "uploading"):
        raise HTTPException(status_code=409, detail="Job sedang berjalan.")
    if not job.get("workdir"):
        raise HTTPException(status_code=400, detail="Workdir job belum tersedia.")

    def log_cb(msg: str, level: str = "info") -> None:
        entry = db.append_log(job_id, msg, level)
        broker.publish(job_id, "log", entry)

    try:
        rendered = pipeline.rerender_photo_post(job, photo_id, body.photo, log_cb)
        latest = db.get_job(job_id)
        if latest:
            broker.publish(job_id, "status", latest)
        return {"ok": True, "photo": rendered, "job": latest}
    except Exception as exc:
        log_cb(f"ERROR re-render foto {photo_id}: {exc}", "error")
        raise HTTPException(status_code=500, detail=str(exc))


@app.get("/api/jobs/{job_id}/photos/{photo_id}/download-zip")
def api_download_job_photo_zip(job_id: str, photo_id: str):
    job = db.get_job(job_id)
    if not job or not job.get("workdir"):
        raise HTTPException(status_code=404, detail="Job tidak ditemukan.")
    photo = next((p for p in (job.get("photos") or []) if str(p.get("id")) == photo_id), None)
    if not photo:
        raise HTTPException(status_code=404, detail="Konten foto tidak ditemukan.")
    return _build_photo_zip_response(job["niche"], Path(job["workdir"]), photo, f"{job_id}_{photo_id}")


@app.post("/api/jobs/{job_id}/clips/add")
def api_add_job_clip(job_id: str, body: AddClipBody):
    job = db.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job tidak ditemukan.")
    if job["status"] in ("running", "uploading"):
        raise HTTPException(status_code=409, detail="Job sedang berjalan, tunggu atau Stop dulu.")
    if not job.get("workdir"):
        raise HTTPException(status_code=400, detail="Workdir job belum tersedia.")

    if body.planner == "agy":
        opts = dict(job.get("options") or {})
        opts["planner"] = "agy"
        opts["append_plan"] = True
        opts["extra_clip_instruction"] = body.instruction.strip()
        updated = db.update_job(job_id, options=opts, status="awaiting_plan", step="awaiting_plan", error="")
        db.append_log(job_id, "Menunggu 1 klip tambahan dari AGY (Neon) — jalankan /nukil.")
        pipeline._notify_telegram(
            f"🧠 Tambah klip ({job['niche']}): {job.get('video_title') or job_id}\n"
            f"Instruksi: {body.instruction.strip() or '-'}\nKetik /nukil di Mac."
        )
        if updated:
            broker.publish(job_id, "status", updated)
        return {"mode": "agy", "job": updated}

    def _run() -> None:
        def log_cb(msg: str, level: str = "info") -> None:
            entry = db.append_log(job_id, msg, level)
            broker.publish(job_id, "log", entry)

        def progress_cb(step: str, progress: int) -> None:
            upd = db.update_job(job_id, status="running", step=step, progress=progress)
            if upd:
                broker.publish(job_id, "status", upd)

        try:
            pipeline.clear_cancel(job_id)
            res = pipeline.add_extra_video_clip(job, body.instruction, log_cb, progress_cb)
            done = db.update_job(
                job_id,
                status="review",
                step="complete",
                progress=100,
                clips=res["clips"],
                tokens_used=res["tokens_used"],
                error="",
            )
            if done:
                broker.publish(job_id, "status", done)
        except pipeline.JobCancelled:
            log_cb("Tambah klip dihentikan oleh pengguna.", "warn")
            stopped = db.update_job(job_id, status="review", step="stopped", error="Tambah klip dihentikan.")
            if stopped:
                broker.publish(job_id, "status", stopped)
        except Exception as exc:
            log_cb(f"ERROR tambah klip: {exc}", "error")
            failed = db.update_job(job_id, status="review", step="add_clip_failed", error=str(exc))
            if failed:
                broker.publish(job_id, "status", failed)
        finally:
            pipeline.clear_cancel(job_id)

    threading.Thread(target=_run, daemon=True).start()
    return {"started": True, "mode": "auto", "job_id": job_id}


@app.get("/api/jobs/{job_id}/files/{filename}")
def api_get_file(job_id: str, filename: str):
    job = db.get_job(job_id)
    if not job or not job.get("workdir"):
        raise HTTPException(status_code=404, detail="Job tidak ditemukan.")
    if "/" in filename or "\\" in filename or ".." in filename:
        raise HTTPException(status_code=400, detail="Nama file tidak valid.")
    out_dir = (Path(job["workdir"]) / "out").resolve()
    target = (out_dir / filename).resolve()
    if out_dir not in target.parents or not target.exists():
        raise HTTPException(status_code=404, detail="File tidak ditemukan.")
    return FileResponse(target)


@app.get("/api/contents")
def api_list_contents(
    status: str = Query(""),
    niche: str = Query(""),
    limit: int = Query(200, ge=1, le=500),
):
    if status and status not in ("saved", "scheduled", "publishing", "published", "failed"):
        raise HTTPException(status_code=400, detail="Status tidak valid.")
    if niche and niche not in ("podcast", "gaming"):
        raise HTTPException(status_code=400, detail="Niche tidak valid.")
    items = db.list_contents(status=status, niche=niche, limit=limit)
    for it in items:
        it["platform_credits"] = pipeline.build_platform_credits(it["niche"], it)
        it["blocked_platforms"] = _content_blocked_platforms(it)
    return {"items": items}


@app.post("/api/contents/from-job/{job_id}", status_code=201)
def api_save_contents_from_job(job_id: str, body: SaveContentFromJobBody = SaveContentFromJobBody()):
    job = db.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job tidak ditemukan.")
    clips: list[dict[str, Any]] = job.get("clips") or []
    photos: list[dict[str, Any]] = job.get("photos") or []
    if job.get("workdir"):
        meta_path = Path(job["workdir"]) / "out" / "meta.json"
        if meta_path.exists():
            try:
                clips = json.loads(meta_path.read_text(encoding="utf-8"))
            except json.JSONDecodeError:
                pass
        pmeta_path = Path(job["workdir"]) / "out" / "photos_meta.json"
        if pmeta_path.exists():
            try:
                photos = json.loads(pmeta_path.read_text(encoding="utf-8"))
            except json.JSONDecodeError:
                pass

    if body.photo_id:
        selected = [p for p in photos if str(p.get("id")) == body.photo_id]
        if not selected:
            raise HTTPException(status_code=404, detail=f"Foto {body.photo_id} tidak ditemukan.")
    elif body.clip_id:
        selected = [c for c in clips if str(c.get("id")) == body.clip_id]
        if not selected:
            raise HTTPException(status_code=404, detail=f"Klip {body.clip_id} tidak ditemukan.")
    else:
        selected = [*clips, *photos]

    if not selected:
        raise HTTPException(status_code=400, detail="Job ini belum memiliki klip atau foto untuk disimpan.")

    saved = [db.upsert_content_from_clip(job, c) for c in selected]
    return {"saved": saved, "count": len(saved)}


@app.get("/api/contents/{content_id}")
def api_get_content(content_id: str):
    content = db.get_content(content_id)
    if not content:
        raise HTTPException(status_code=404, detail="Content tidak ditemukan.")
    logs = db.get_logs(content["job_id"], limit=200) if content.get("job_id") else []
    parent_job = db.get_job(content["job_id"]) if content.get("job_id") else None
    return {
        **content,
        "platform_credits": pipeline.build_platform_credits(content["niche"], content),
        "blocked_platforms": _content_blocked_platforms(content),
        "logs": logs,
        "job_status": parent_job["status"] if parent_job else "",
    }


def _sync_content_to_job_meta(content: dict[str, Any]) -> None:
    workdir_raw = str(content.get("workdir") or "")
    if not workdir_raw:
        return
    out_dir = Path(workdir_raw) / "out"
    meta_path = out_dir / "meta.json"
    if not meta_path.exists():
        return
    try:
        meta_items: list[dict[str, Any]] = json.loads(meta_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return
    updated_any = False
    for i, c in enumerate(meta_items):
        if str(c.get("id")) == str(content["clip_id"]):
            merged = dict(c)
            merged["title_hook"] = content["title_hook"]
            merged["headline"] = content["headline"]
            merged["caption"] = content["caption"]
            merged["hashtags"] = content["hashtags"]
            meta_items[i] = merged
            updated_any = True
            break
    if updated_any:
        meta_path.write_text(json.dumps(meta_items, indent=2, ensure_ascii=False), encoding="utf-8")
        pipeline.regenerate_captions(content["niche"], out_dir)
        if content.get("job_id") and db.get_job(content["job_id"]):
            db.update_job(content["job_id"], clips=meta_items)


def _content_parent_job(content: dict[str, Any]) -> dict[str, Any]:
    job = db.get_job(content["job_id"]) if content.get("job_id") else None
    if job and job.get("workdir"):
        return job
    return {
        "id": content["job_id"],
        "niche": content["niche"],
        "source_url": content.get("source_url") or "",
        "workdir": content["workdir"],
        "status": "review",
    }


def _next_safe_slot_wib(
    niche: str,
    target_platforms: list[str],
    after_dt: dt.datetime,
    exclude_id: str = "",
) -> str:
    target_set = set(target_platforms)
    busy: list[dt.datetime] = []
    for c in db.list_contents(niche=niche, limit=500):
        if c["id"] == exclude_id or c["status"] not in ("scheduled", "published"):
            continue
        cp = set(c.get("platforms") or [])
        if not (cp & target_set):
            continue
        raw_t = c.get("scheduled_at") if c["status"] == "scheduled" else c.get("published_at")
        if not raw_t:
            continue
        try:
            busy.append(scheduler.parse_scheduled_wib(str(raw_t)))
        except ValueError:
            continue

    base = after_dt.astimezone(scheduler.WIB)
    for d in range(14):
        day = (base + dt.timedelta(days=d)).date()
        for hh, mm in ((7, 30), (12, 0), (19, 30)):
            cand = dt.datetime(day.year, day.month, day.day, hh, mm, tzinfo=scheduler.WIB)
            if cand <= base + dt.timedelta(minutes=5):
                continue
            if all(abs((cand - bt).total_seconds()) >= 3 * 3600 for bt in busy):
                return cand.strftime("%Y-%m-%dT%H:%M")
    return (base + dt.timedelta(hours=4)).strftime("%Y-%m-%dT%H:%M")


def _content_blocked_platforms(content: dict[str, Any]) -> list[str]:
    return creators.get_blocked_platforms(
        str(content.get("niche") or ""),
        str(content.get("creator_slug") or ""),
        str(content.get("creator_name") or ""),
    )


def _check_publish_guards(
    content: dict[str, Any],
    target_platforms: list[str],
    target_dt: dt.datetime,
) -> dict[str, Any]:
    reasons: list[str] = []
    target_set = set(target_platforms)
    niche = str(content["niche"])
    pr = content.get("publish_results") or {}
    already_sent = [p.upper() for p in target_platforms if isinstance(pr.get(p), dict) and pr[p].get("ok")]
    if already_sent:
        reasons.append(f"Konten ini sudah pernah ter-upload ke {', '.join(already_sent)}.")

    my_title = re.sub(r"[^a-z0-9]+", " ", str(content.get("title_hook") or "").lower()).strip()
    for c in db.list_contents(niche=niche, limit=500):
        if c["id"] == content["id"] or c["status"] not in ("scheduled", "published"):
            continue
        overlap = sorted(target_set & set(c.get("platforms") or []))
        if not overlap:
            continue
        other_title = re.sub(r"[^a-z0-9]+", " ", str(c.get("title_hook") or "").lower()).strip()
        if my_title and my_title == other_title:
            reasons.append(
                f"Judul sama dengan konten '{c.get('title_hook')}' ({c['status']}) di {', '.join(p.upper() for p in overlap)}."
            )
        raw_t = c.get("scheduled_at") if c["status"] == "scheduled" else c.get("published_at")
        if not raw_t:
            continue
        try:
            other_dt = scheduler.parse_scheduled_wib(str(raw_t))
        except ValueError:
            continue
        diff_sec = abs((target_dt - other_dt).total_seconds())
        if diff_sec < 3 * 3600:
            diff_h = round(diff_sec / 3600, 1)
            reasons.append(
                f"Jarak hanya {diff_h} jam dari '{c.get('title_hook') or c['clip_id']}' "
                f"({other_dt.strftime('%d %b %H:%M WIB')}, {', '.join(p.upper() for p in overlap)}) — rekomendasi min 3 jam."
            )

    if reasons:
        return {
            "blocked": True,
            "reasons": reasons[:4],
            "suggested_slot": _next_safe_slot_wib(niche, target_platforms, max(target_dt, dt.datetime.now(scheduler.WIB)), content["id"]),
        }
    return {"blocked": False, "reasons": [], "suggested_slot": ""}


@app.patch("/api/contents/{content_id}")
def api_update_content(content_id: str, body: UpdateContentBody):
    content = db.get_content(content_id)
    if not content:
        raise HTTPException(status_code=404, detail="Content tidak ditemukan.")
    fields: dict[str, Any] = {}
    clip_copy = dict(content.get("clip") or {})
    if body.title_hook is not None:
        fields["title_hook"] = body.title_hook.strip()
        clip_copy["title_hook"] = fields["title_hook"]
    if body.alt_title_hook is not None:
        clip_copy["alt_title_hook"] = body.alt_title_hook.strip()[:92]
    if body.pinned_comment is not None:
        clip_copy["pinned_comment"] = body.pinned_comment.strip()
    if body.headline is not None:
        fields["headline"] = body.headline.strip()
        clip_copy["headline"] = fields["headline"]
    if body.caption is not None:
        fields["caption"] = body.caption
        clip_copy["caption"] = fields["caption"]
    if body.hashtags is not None:
        fields["hashtags"] = [h.strip() for h in body.hashtags if h.strip()]
        clip_copy["hashtags"] = fields["hashtags"]
    if body.platforms is not None:
        valid_p = [p for p in body.platforms if p in ("youtube", "facebook", "instagram", "tiktok")]
        if not valid_p:
            raise HTTPException(status_code=400, detail="Pilih minimal 1 platform (youtube/facebook/instagram/tiktok).")
        blocked = set(_content_blocked_platforms(content))
        blocked_hits = [p for p in valid_p if p in blocked]
        if blocked_hits:
            cname = content.get("creator_name") or content.get("creator_slug") or "Kreator ini"
            raise HTTPException(
                status_code=400,
                detail=f"{cname} diblokir untuk platform {', '.join(p.upper() for p in blocked_hits)} (aturan kreator/copyright).",
            )
        fields["platforms"] = valid_p
    fields["clip"] = clip_copy
    updated = db.update_content(content_id, **fields)
    if updated:
        _sync_content_to_job_meta(updated)
    return updated


def _restore_status_after_unschedule(content: dict[str, Any]) -> tuple[str, list[str]]:
    pr = content.get("publish_results") or {}
    done_plats = [
        p
        for p, r in pr.items()
        if p in ("youtube", "facebook", "instagram", "tiktok") and isinstance(r, dict) and r.get("ok")
    ]
    if done_plats:
        return "published", done_plats
    return "saved", list(content.get("platforms") or ["youtube", "facebook"])


@app.post("/api/contents/cleanup-stale")
def api_cleanup_stale_contents(body: CleanupStaleBody = CleanupStaleBody()):
    cutoff = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=body.older_than_days)).isoformat()
    all_items = db.list_contents(niche=body.niche, limit=500)
    targets = [
        c
        for c in all_items
        if c.get("status") in ("saved", "failed")
        and str(c.get("created_at") or c.get("updated_at") or "") < cutoff
    ]
    if body.dry_run:
        return {
            "ok": True,
            "dry_run": True,
            "older_than_days": body.older_than_days,
            "matched_count": len(targets),
            "items": [
                {
                    "id": c["id"],
                    "niche": c["niche"],
                    "status": c["status"],
                    "title_hook": c.get("title_hook") or c.get("headline") or c.get("clip_id"),
                    "created_at": c.get("created_at") or "",
                }
                for c in targets
            ],
        }

    deleted_count = 0
    freed_bytes = 0
    for c in targets:
        cid = str(c["id"])
        job_id = str(c.get("job_id") or "")
        if db.delete_content(cid):
            deleted_count += 1
        if job_id:
            pipeline.maybe_prune_published_job(job_id)

    remaining_workdirs = {
        str(c.get("workdir") or "").strip()
        for c in db.list_contents(limit=500)
        if str(c.get("workdir") or "").strip()
    }
    checked_dirs: set[str] = set()
    for c in targets:
        wdir_str = str(c.get("workdir") or "").strip()
        if not wdir_str or wdir_str in checked_dirs:
            continue
        checked_dirs.add(wdir_str)
        job_id = str(c.get("job_id") or "")
        if wdir_str in remaining_workdirs:
            continue
        if job_id and db.get_job(job_id):
            continue
        wpath = Path(wdir_str)
        if wpath.exists():
            try:
                for p in wpath.rglob("*"):
                    if p.is_file():
                        freed_bytes += p.stat().st_size
            except OSError:
                pass
            shutil.rmtree(wpath, ignore_errors=True)

    scheduler.sync_content_schedules()
    return {
        "ok": True,
        "dry_run": False,
        "older_than_days": body.older_than_days,
        "deleted_count": deleted_count,
        "freed_mb": round(freed_bytes / (1024 * 1024), 1),
    }


@app.post("/api/contents/{content_id}/schedule")
def api_schedule_content(content_id: str, body: ScheduleContentBody):
    content = db.get_content(content_id)
    if not content:
        raise HTTPException(status_code=404, detail="Content tidak ditemukan.")
    if content["status"] == "publishing":
        raise HTTPException(status_code=409, detail="Content sedang dipublish.")
    platforms = [p for p in body.platforms if p in ("youtube", "facebook", "instagram", "tiktok")]
    if not platforms:
        raise HTTPException(status_code=400, detail="Pilih minimal 1 platform (youtube/facebook/instagram/tiktok).")
    blocked = set(_content_blocked_platforms(content))
    blocked_hits = [p for p in platforms if p in blocked]
    if blocked_hits:
        cname = content.get("creator_name") or content.get("creator_slug") or "Kreator ini"
        raise HTTPException(
            status_code=409,
            detail=f"Kreator '{cname}' diblokir untuk platform {', '.join(p.upper() for p in blocked_hits)} (aturan kreator/copyright).",
        )
    try:
        run_dt = scheduler.parse_scheduled_wib(body.scheduled_at)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    now_wib = dt.datetime.now(scheduler.WIB)
    if run_dt <= now_wib + dt.timedelta(minutes=1):
        raise HTTPException(status_code=400, detail="Waktu jadwal minimal 1 menit dari sekarang (WIB).")

    if not body.force:
        guard = _check_publish_guards(content, platforms, run_dt)
        if guard["blocked"]:
            raise HTTPException(
                status_code=409,
                detail=json.dumps(
                    {
                        "code": "publish_guard",
                        "reasons": guard["reasons"],
                        "suggested_slot": guard["suggested_slot"],
                    }
                ),
            )

    note = body.schedule_note if body.schedule_note is not None else str(content.get("schedule_note") or "")
    updated = db.update_content(
        content_id,
        status="scheduled",
        scheduled_at=run_dt.isoformat(timespec="seconds"),
        platforms=platforms,
        schedule_note=note.strip(),
        error="",
    )
    scheduler.sync_content_schedules()
    return updated


@app.post("/api/contents/{content_id}/unschedule")
def api_unschedule_content(content_id: str):
    content = db.get_content(content_id)
    if not content:
        raise HTTPException(status_code=404, detail="Content tidak ditemukan.")
    if content["status"] == "publishing":
        raise HTTPException(status_code=409, detail="Content sedang dipublish.")
    restore_status, restore_platforms = _restore_status_after_unschedule(content)
    updated = db.update_content(
        content_id,
        status=restore_status,
        platforms=restore_platforms,
        scheduled_at="",
        schedule_note="",
        error="",
    )
    scheduler.sync_content_schedules()
    return updated


@app.post("/api/contents/{content_id}/swap-schedule")
def api_swap_schedule(content_id: str, body: SwapScheduleBody):
    old = db.get_content(content_id)
    if not old:
        raise HTTPException(status_code=404, detail="Slot jadwal tidak ditemukan.")
    if old["status"] != "scheduled":
        raise HTTPException(status_code=409, detail="Hanya slot berstatus scheduled yang bisa ditukar.")
    rep = db.get_content(body.replacement_id)
    if not rep:
        raise HTTPException(status_code=404, detail="Konten pengganti tidak ditemukan.")
    if rep["id"] == old["id"]:
        raise HTTPException(status_code=400, detail="Pilih konten pengganti yang berbeda.")
    if rep["niche"] != old["niche"]:
        raise HTTPException(status_code=400, detail="Konten pengganti harus dari niche yang sama.")
    if rep["status"] in ("publishing", "scheduled"):
        raise HTTPException(status_code=409, detail="Konten pengganti sedang terjadwal atau dipublish.")

    restore_status, restore_platforms = _restore_status_after_unschedule(old)
    slot_time = str(old.get("scheduled_at") or "")
    slot_platforms = list(old.get("platforms") or ["youtube", "facebook"])
    rep_blocked = set(_content_blocked_platforms(rep))
    blocked_hits = [p for p in slot_platforms if p in rep_blocked]
    if blocked_hits:
        cname = rep.get("creator_name") or rep.get("creator_slug") or "Kreator ini"
        raise HTTPException(
            status_code=409,
            detail=f"Kreator '{cname}' diblokir untuk platform {', '.join(p.upper() for p in blocked_hits)} (aturan kreator/copyright).",
        )
    note = (
        body.schedule_note.strip()
        if body.schedule_note is not None
        else str(old.get("schedule_note") or "")
    )

    updated_old = db.update_content(
        old["id"],
        status=restore_status,
        platforms=restore_platforms,
        scheduled_at="",
        schedule_note="",
        error="",
    )
    updated_rep = db.update_content(
        rep["id"],
        status="scheduled",
        scheduled_at=slot_time,
        platforms=slot_platforms,
        schedule_note=note,
        error="",
    )
    scheduler.sync_content_schedules()
    return {"ok": True, "old": updated_old, "replacement": updated_rep}


@app.post("/api/contents/{content_id}/publish")
def api_publish_content_now(content_id: str, body: PublishContentBody = PublishContentBody()):
    raise HTTPException(status_code=403, detail=API_UPLOAD_DISABLED_MSG)


@app.post("/api/contents/{content_id}/improve")
def api_improve_content(content_id: str, body: ImproveClipBody):
    content = db.get_content(content_id)
    if not content or not content.get("workdir"):
        raise HTTPException(status_code=404, detail="Content tidak ditemukan.")
    job = _content_parent_job(content)
    job_id = job["id"]
    clip_id = content["clip_id"]
    if job.get("status") in ("running", "uploading"):
        raise HTTPException(status_code=409, detail="Job asal sedang berjalan.")

    def _run():
        def log_cb(msg: str, level: str = "info") -> None:
            entry = db.append_log(job_id, msg, level)
            broker.publish(job_id, "log", entry)

        def progress_cb(step: str, progress: int) -> None:
            if db.get_job(job_id):
                updated = db.update_job(job_id, status="running", step=step, progress=progress)
                if updated:
                    broker.publish(job_id, "status", updated)

        try:
            pipeline.clear_cancel(job_id)
            progress_cb("ai_improve", 15)
            res = pipeline.improve_clip_with_ai(job, clip_id, body.instruction.strip(), log_cb, progress_cb)
            if db.get_job(job_id):
                fresh = db.get_job(job_id) or job
                new_tokens = int(fresh.get("tokens_used") or 0) + int(res["tokens_used"])
                done = db.update_job(
                    job_id, status="review", step="improved", progress=100,
                    clips=res["clips"], tokens_used=new_tokens, error="",
                )
                if done:
                    broker.publish(job_id, "status", done)
        except pipeline.JobCancelled:
            log_cb(f"Improve {clip_id} dihentikan oleh pengguna.", "warn")
            if db.get_job(job_id):
                stopped = db.update_job(job_id, status="review", step="stopped", error="Improve dihentikan.")
                if stopped:
                    broker.publish(job_id, "status", stopped)
        except Exception as exc:
            log_cb(f"ERROR improve {clip_id}: {exc}", "error")
            if db.get_job(job_id):
                failed = db.update_job(job_id, status="review", step="improve_failed", error=str(exc))
                if failed:
                    broker.publish(job_id, "status", failed)
        finally:
            pipeline.clear_cancel(job_id)

    threading.Thread(target=_run, daemon=True).start()
    return {"started": True, "content_id": content_id, "job_id": job_id, "clip_id": clip_id}


@app.post("/api/contents/{content_id}/rerender")
def api_rerender_content(content_id: str, body: RerenderClipBody):
    content = db.get_content(content_id)
    if not content or not content.get("workdir"):
        raise HTTPException(status_code=404, detail="Content tidak ditemukan.")
    job = _content_parent_job(content)
    job_id = job["id"]
    clip_id = content["clip_id"]
    if job.get("status") in ("running", "uploading"):
        raise HTTPException(status_code=409, detail="Job asal sedang berjalan.")

    def _run():
        def log_cb(msg: str, level: str = "info") -> None:
            entry = db.append_log(job_id, msg, level)
            broker.publish(job_id, "log", entry)

        def progress_cb(step: str, progress: int) -> None:
            if db.get_job(job_id):
                updated = db.update_job(job_id, status="running", step=step, progress=progress)
                if updated:
                    broker.publish(job_id, "status", updated)

        try:
            pipeline.clear_cancel(job_id)
            progress_cb("rerender", 20)
            clips = pipeline.rerender_single_clip(job, clip_id, body.clip, None, log_cb, progress_cb)
            if db.get_job(job_id):
                done = db.update_job(
                    job_id, status="review", step="rerendered", progress=100,
                    clips=clips, error="",
                )
                if done:
                    broker.publish(job_id, "status", done)
        except pipeline.JobCancelled:
            log_cb(f"Re-render {clip_id} dihentikan oleh pengguna.", "warn")
            if db.get_job(job_id):
                stopped = db.update_job(job_id, status="review", step="stopped", error="Re-render dihentikan.")
                if stopped:
                    broker.publish(job_id, "status", stopped)
        except Exception as exc:
            log_cb(f"ERROR re-render {clip_id}: {exc}", "error")
            if db.get_job(job_id):
                failed = db.update_job(job_id, status="review", step="rerender_failed", error=str(exc))
                if failed:
                    broker.publish(job_id, "status", failed)
        finally:
            pipeline.clear_cancel(job_id)

    threading.Thread(target=_run, daemon=True).start()
    return {"started": True, "content_id": content_id, "job_id": job_id, "clip_id": clip_id}


@app.get("/api/contents/{content_id}/download-zip")
def api_download_content_zip(content_id: str):
    content = db.get_content(content_id)
    if not content or not content.get("workdir"):
        raise HTTPException(status_code=404, detail="Content tidak ditemukan.")
    photo = dict(content.get("clip") or {})
    if not photo.get("file"):
        photo["file"] = content["file"]
    photo["title_hook"] = content.get("title_hook") or photo.get("title_hook") or ""
    photo["caption"] = content.get("caption") or photo.get("caption") or ""
    photo["hashtags"] = content.get("hashtags") or photo.get("hashtags") or []
    photo["media_type"] = content.get("media_type") or photo.get("media_type") or "photo"
    return _build_photo_zip_response(
        content["niche"], Path(content["workdir"]), photo, f"{content_id}_{content['clip_id']}"
    )


@app.post("/api/contents/{content_id}/rerender-photo")
def api_rerender_content_photo(content_id: str, body: RerenderPhotoBody):
    content = db.get_content(content_id)
    if not content:
        raise HTTPException(status_code=404, detail="Content tidak ditemukan.")
    job = db.get_job(content["job_id"])
    if not job:
        raise HTTPException(status_code=404, detail="Job induk tidak ditemukan.")
    if job["status"] in ("running", "uploading"):
        raise HTTPException(status_code=409, detail="Job sedang berjalan.")

    def log_cb(msg: str, level: str = "info") -> None:
        entry = db.append_log(job["id"], msg, level)
        broker.publish(job["id"], "log", entry)

    try:
        rendered = pipeline.rerender_photo_post(job, content["clip_id"], body.photo, log_cb)
        updated_content = db.get_content(content_id)
        if updated_content:
            updated_content["platform_credits"] = pipeline.build_platform_credits(
                updated_content["niche"], updated_content
            )
        return {"ok": True, "photo": rendered, "content": updated_content}
    except Exception as exc:
        log_cb(f"ERROR re-render foto content {content_id}: {exc}", "error")
        raise HTTPException(status_code=500, detail=str(exc))


@app.delete("/api/contents/{content_id}")
def api_delete_content(content_id: str):
    content = db.get_content(content_id)
    if not content:
        raise HTTPException(status_code=404, detail="Content tidak ditemukan.")
    if content["status"] == "publishing":
        raise HTTPException(status_code=409, detail="Tidak dapat menghapus content yang sedang dipublish.")
    db.delete_content(content_id)
    scheduler.sync_content_schedules()
    job_id = str(content.get("job_id") or "")
    if job_id:
        pipeline.maybe_prune_published_job(job_id)
    workdir_str = str(content.get("workdir") or "").strip()
    if workdir_str:
        has_sibling = any(
            str(c.get("workdir") or "").strip() == workdir_str
            for c in db.list_contents(limit=500)
        )
        has_job = bool(job_id and db.get_job(job_id))
        if not has_sibling and not has_job:
            shutil.rmtree(Path(workdir_str), ignore_errors=True)
    return {"deleted": True}


def _extract_post_id_from_url(platform: str, url: str) -> str:
    u = (url or "").strip()
    if not u:
        return ""
    if platform == "youtube":
        for pat in (r"/shorts/([A-Za-z0-9_-]{6,})", r"[?&]v=([A-Za-z0-9_-]{6,})", r"youtu\.be/([A-Za-z0-9_-]{6,})"):
            m = re.search(pat, u)
            if m:
                return m.group(1)
    elif platform == "facebook":
        for pat in (r"/reel/(\d+)", r"/videos/(\d+)", r"/posts/([A-Za-z0-9_.-]+)", r"[?&](?:v|fbid|story_fbid)=(\d+)"):
            m = re.search(pat, u)
            if m:
                return m.group(1)
    elif platform == "instagram":
        m = re.search(r"/(?:reel|reels|p)/([A-Za-z0-9_-]+)", u)
        if m:
            return m.group(1)
    elif platform == "tiktok":
        m = re.search(r"/video/(\d+)", u)
        if m:
            return m.group(1)
    return ""


@app.post("/api/contents/{content_id}/generate-hooks")
def api_generate_content_hooks(content_id: str):
    content = db.get_content(content_id)
    if not content:
        raise HTTPException(status_code=404, detail="Content tidak ditemukan.")
    try:
        hooks, tokens, model = llm.generate_ab_hooks(
            niche=content["niche"],
            title_hook=str(content.get("title_hook") or ""),
            headline=str(content.get("headline") or ""),
            caption=str(content.get("caption") or ""),
        )
        clip_copy = dict(content.get("clip") or {})
        clip_copy["alt_title_hook"] = hooks["alt_title_hook"]
        clip_copy["pinned_comment"] = hooks["pinned_comment"]
        updated = db.update_content(content_id, clip=clip_copy)
        if updated:
            _sync_content_to_job_meta(updated)
        return {"ok": True, "content": updated, "model": model, "tokens": tokens}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


def _format_platform_caption(
    caption: str,
    hashtags: list[str],
    credit_line: str,
    platform_tag: str,
) -> str:
    body = (caption or "").strip()
    has_sc = "sc:" in body.lower()
    drop = {"#fyp", "#shorts", "#reels", "#foryou", "#viral"}
    tags: list[str] = []
    seen: set[str] = set()
    for raw in hashtags or []:
        t = str(raw or "").strip()
        if not t:
            continue
        if not t.startswith("#"):
            t = f"#{t}"
        low = t.lower()
        if low in drop or low in seen:
            continue
        seen.add(low)
        tags.append(t)
    capped = tags[: (4 if platform_tag else 5)]
    if platform_tag and not any(x.lower() == platform_tag.lower() for x in capped):
        capped.append(platform_tag)
    parts = [p for p in (body, (credit_line if (not has_sc and credit_line) else ""), " ".join(capped)) if p]
    return "\n\n".join(parts)


@app.get("/api/schedule/queue")
def api_schedule_queue(
    niche: Optional[str] = Query(None, pattern="^(podcast|gaming)$"),
):
    items = db.list_contents(status="scheduled", niche=niche, limit=500)
    items.sort(key=lambda c: str(c.get("scheduled_at") or "9999"))
    out: list[dict[str, Any]] = []
    for c in items:
        cid = str(c["id"])
        credits = pipeline.build_platform_credits(c["niche"], c)
        targets = [p for p in (c.get("platforms") or ["youtube", "facebook"]) if p in ("youtube", "facebook", "instagram", "tiktok")]
        pr = c.get("publish_results") or {}
        done_platforms = [p for p in targets if isinstance(pr.get(p), dict) and pr[p].get("ok")]
        pending_platforms = [p for p in targets if p not in done_platforms]
        clip_obj = c.get("clip") or {}
        media_type = str(c.get("media_type") or clip_obj.get("media_type") or "video")
        if media_type in ("photo", "carousel"):
            raw_files = [str(fn) for fn in (clip_obj.get("files") or [c.get("file")]) if fn]
            media_files = [f"/api/contents/{cid}/files/{fn}" for fn in raw_files]
        else:
            media_files = [f"/api/contents/{cid}/files/{c['file']}"] if c.get("file") else []
        captions = {
            "youtube": _format_platform_caption(c.get("caption") or "", c.get("hashtags") or [], credits.get("youtube") or "", "#shorts"),
            "facebook": _format_platform_caption(c.get("caption") or "", c.get("hashtags") or [], credits.get("facebook") or credits.get("youtube") or "", "#reels"),
            "instagram": _format_platform_caption(c.get("caption") or "", c.get("hashtags") or [], credits.get("instagram") or credits.get("youtube") or "", "#reels"),
            "tiktok": _format_platform_caption(c.get("caption") or "", c.get("hashtags") or [], credits.get("tiktok") or credits.get("youtube") or "", "#fyp"),
        }
        out.append({
            **c,
            "platform_credits": credits,
            "blocked_platforms": _content_blocked_platforms(c),
            "done_platforms": done_platforms,
            "pending_platforms": pending_platforms,
            "media_files": media_files,
            "thumb_url": f"/api/contents/{cid}/files/{c['thumb']}" if c.get("thumb") else "",
            "captions": captions,
        })
    return {"items": out, "count": len(out)}


@app.post("/api/contents/{content_id}/mark-published")
def api_mark_content_published(content_id: str, body: MarkPublishedBody):
    content = db.get_content(content_id)
    if not content:
        raise HTTPException(status_code=404, detail="Content tidak ditemukan.")
    if content["status"] == "publishing":
        raise HTTPException(status_code=409, detail="Content sedang dipublish.")
    target_platforms = [p for p in body.platforms if p in ("youtube", "facebook", "instagram", "tiktok")]
    if not target_platforms:
        raise HTTPException(status_code=400, detail="Pilih minimal 1 platform (youtube/facebook/instagram/tiktok).")

    ts = db.now_iso()
    existing_results = dict(content.get("publish_results") or {})
    for plat in target_platforms:
        clean_url = str((body.urls or {}).get(plat) or "").strip()
        existing_results[plat] = {
            "ok": True,
            "method": "manual",
            "id": _extract_post_id_from_url(plat, clean_url),
            "url": clean_url,
            "note": body.note.strip(),
            "published_at": ts,
        }

    scheduled_targets = [
        p for p in (content.get("platforms") or target_platforms)
        if p in ("youtube", "facebook", "instagram", "tiktok")
    ]
    all_done = (not body.partial) or all(
        isinstance(existing_results.get(p), dict) and existing_results[p].get("ok")
        for p in scheduled_targets
    )

    if not all_done:
        updated = db.update_content(
            content_id,
            publish_results=existing_results,
            error="",
        )
        if content.get("job_id") and db.get_job(content["job_id"]):
            msg = f"[content:{content_id}] Progress upload manual ({', '.join(p.upper() for p in target_platforms)})"
            entry = db.append_log(content["job_id"], msg, "info")
            broker.publish(content["job_id"], "log", entry)
        return {"ok": True, "partial": True, "content": updated, "freed_mb": 0.0, "job_pruned": False}

    merged_platforms = list(dict.fromkeys([*scheduled_targets, *target_platforms]))
    updated = db.update_content(
        content_id,
        status="published",
        published_at=ts,
        scheduled_at="",
        platforms=merged_platforms,
        publish_results=existing_results,
        error="",
    )
    scheduler.sync_content_schedules()
    freed = 0
    if updated and body.cleanup_raw:
        freed = pipeline.cleanup_published_content_artifacts(updated)
    freed_mb = round(freed / (1024 * 1024), 1)
    if content.get("job_id") and db.get_job(content["job_id"]):
        msg = f"[content:{content_id}] Ditandai Publish Manual ({', '.join(p.upper() for p in target_platforms)})"
        if freed_mb > 0:
            msg += f" · cleanup {freed_mb} MB (MP4, thumbnail & caption tetap disimpan)."
        entry = db.append_log(content["job_id"], msg, "info")
        broker.publish(content["job_id"], "log", entry)
    job_pruned = pipeline.maybe_prune_published_job(str(updated.get("job_id") or "")) if updated else False
    return {"ok": True, "partial": False, "content": updated, "freed_mb": freed_mb, "job_pruned": job_pruned}


@app.get("/api/contents/{content_id}/files/{filename}")
def api_get_content_file(content_id: str, filename: str, download: bool = Query(False)):
    content = db.get_content(content_id)
    if not content or not content.get("workdir"):
        raise HTTPException(status_code=404, detail="Content tidak ditemukan.")
    if "/" in filename or "\\" in filename or ".." in filename:
        raise HTTPException(status_code=400, detail="Nama file tidak valid.")
    out_dir = (Path(content["workdir"]) / "out").resolve()
    target = (out_dir / filename).resolve()
    if out_dir not in target.parents or not target.exists():
        raise HTTPException(status_code=404, detail="File tidak ditemukan.")
    if download:
        return FileResponse(target, filename=target.name)
    return FileResponse(target)


@app.get("/api/schedules")
def api_list_schedules():
    return {"items": db.list_schedules()}


@app.put("/api/schedules/{niche}")
def api_update_schedule(niche: str, body: UpdateScheduleBody):
    if niche not in ("podcast", "gaming"):
        raise HTTPException(status_code=400, detail="Niche harus podcast atau gaming.")
    updated = db.update_schedule(
        niche=niche,
        enabled=body.enabled,
        days=body.days,
        hour=body.hour,
        minute=body.minute,
        auto_upload=False,
        max_clips=body.max_clips,
        planner=body.planner,
        videos_per_run=body.videos_per_run,
        friday_videos_per_run=body.friday_videos_per_run,
        auto_cleanup_raw=body.auto_cleanup_raw,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="Jadwal tidak ditemukan.")
    scheduler.sync_jobs()
    return updated


@app.post("/api/schedules/{niche}/run-now")
def api_run_schedule_now(niche: str, body: RunAutopilotBody = RunAutopilotBody()):
    if niche not in ("podcast", "gaming"):
        raise HTTPException(status_code=400, detail="Niche harus podcast atau gaming.")
    try:
        return scheduler.run_autopilot_niche(niche, count_override=body.count)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.post("/api/settings/cookies")
async def api_upload_cookies(file: UploadFile = File(...)):
    settings.ensure_dirs()
    content = await file.read()
    if not content or len(content) > 5 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="File cookies.txt kosong atau terlalu besar (maks 5 MB).")
    settings.cookies_path.write_bytes(content)
    return {"ok": True, "size_bytes": len(content)}


@app.post("/api/settings/cookies/from-browser")
def api_extract_browser_cookies(body: ExtractCookiesBody):
    settings.ensure_dirs()
    tmp_path = settings.data_path / f"cookies_{uuid.uuid4().hex[:8]}.tmp"
    cmd = [
        "yt-dlp",
        "--no-update",
        "--js-runtimes",
        "node",
        "--cookies-from-browser",
        body.browser,
        "--cookies",
        str(tmp_path),
        "--skip-download",
        "--no-warnings",
        "https://www.youtube.com/watch?v=jNQXAC9IVRw",
    ]
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=45)
    except subprocess.TimeoutExpired:
        tmp_path.unlink(missing_ok=True)
        raise HTTPException(
            status_code=400,
            detail="Timeout membaca cookies browser (cek popup izin Keychain macOS).",
        )
    except FileNotFoundError:
        tmp_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="yt-dlp tidak ditemukan di server.")

    if res.returncode != 0 or not tmp_path.exists() or tmp_path.stat().st_size <= 100:
        tmp_path.unlink(missing_ok=True)
        detail = (res.stderr or res.stdout or "").strip()
        raise HTTPException(
            status_code=400,
            detail=(
                f"Gagal mengambil cookies dari {body.browser}: {detail[:300]}"
                if detail
                else f"Cookies dari {body.browser} kosong atau browser tidak terpasang."
            ),
        )

    size_bytes = tmp_path.stat().st_size
    tmp_path.replace(settings.cookies_path)
    return {"ok": True, "browser": body.browser, "size_bytes": size_bytes}


@app.delete("/api/settings/cookies")
def api_delete_cookies():
    if settings.cookies_path.exists():
        settings.cookies_path.unlink()
    return {"ok": True}


@app.get("/api/creators")
def api_list_creators(niche: str = Query("podcast", pattern="^(podcast|gaming)$")):
    return {
        "niche": niche,
        "path": str(settings.niche_references_path(niche)),
        "items": creators.list_creators(niche),
    }


@app.post("/api/creators/resolve")
def api_resolve_creator(body: ResolveChannelBody):
    try:
        return creators.resolve_youtube_channel(body.handle)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/creators/{niche}", status_code=201)
def api_create_creator(niche: str, body: CreatorBody):
    if niche not in ("podcast", "gaming"):
        raise HTTPException(status_code=400, detail="Niche harus podcast atau gaming.")
    try:
        return creators.create_creator(niche, body.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


@app.put("/api/creators/{niche}/{slug}")
def api_update_creator(niche: str, slug: str, body: CreatorBody):
    if niche not in ("podcast", "gaming"):
        raise HTTPException(status_code=400, detail="Niche harus podcast atau gaming.")
    try:
        return creators.update_creator(niche, slug, body.model_dump())
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


@app.patch("/api/creators/{niche}/{slug}/active")
def api_toggle_creator(niche: str, slug: str, body: CreatorActiveBody):
    if niche not in ("podcast", "gaming"):
        raise HTTPException(status_code=400, detail="Niche harus podcast atau gaming.")
    try:
        return creators.set_creator_active(niche, slug, body.active)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.delete("/api/creators/{niche}/{slug}")
def api_delete_creator(niche: str, slug: str):
    if niche not in ("podcast", "gaming"):
        raise HTTPException(status_code=400, detail="Niche harus podcast atau gaming.")
    if not creators.delete_creator(niche, slug):
        raise HTTPException(status_code=404, detail="Kreator tidak ditemukan.")
    return {"deleted": True}


@app.post("/api/settings/test-llm")
def api_test_llm():
    return llm.test_connection()


@app.post("/api/settings/test-telegram")
def api_test_telegram():
    return pipeline.send_telegram_test()


@app.get("/api/settings/social-status")
def api_social_status():
    return tiktok.get_social_status()


@app.get("/api/analytics")
def api_get_analytics(
    niche: str = Query("podcast", pattern="^(podcast|gaming)$"),
    force: bool = Query(False),
):
    try:
        return analytics.get_niche_analytics(niche=niche, force=force)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.get("/api/jobs/{job_id}/transcript-pack")
def api_get_transcript_pack(job_id: str):
    job = db.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job tidak ditemukan.")
    try:
        return pipeline.get_transcript_pack(job)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.post("/api/jobs/{job_id}/plan")
def api_submit_job_plan(job_id: str, body: SubmitPlanBody):
    job = db.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job tidak ditemukan.")
    if job["status"] in ("running", "uploading"):
        raise HTTPException(status_code=409, detail="Job sedang berjalan, tunggu atau Stop dulu.")
    workdir_str = str(job.get("workdir") or "")
    if not workdir_str:
        raise HTTPException(status_code=400, detail="Workdir job belum siap. Jalankan transkrip terlebih dahulu.")

    workdir = Path(workdir_str)
    clips_dir = workdir / "clips"
    clips_dir.mkdir(parents=True, exist_ok=True)
    niche = job["niche"]
    default_layout = "face" if niche == "podcast" else "split"
    norm_clips: list[dict[str, Any]] = []
    for idx, raw in enumerate(body.clips, 1):
        try:
            start = float(raw["start"])
            end = float(raw["end"])
        except (KeyError, TypeError, ValueError):
            raise HTTPException(status_code=400, detail=f"Klip #{idx}: start dan end wajib angka valid.")
        if end <= start:
            raise HTTPException(status_code=400, detail=f"Klip #{idx}: end harus lebih besar dari start.")
        cid = str(raw.get("id") or f"clip{idx:02d}")
        hs = raw.get("hook_start")
        he = raw.get("hook_end")
        tags = raw.get("hashtags") or [f"#nukil{niche}"]
        if isinstance(tags, str):
            tags = [t.strip() for t in tags.split() if t.strip()]
        norm_clips.append(
            {
                "id": cid,
                "start": round(start, 2),
                "end": round(end, 2),
                "hook_start": float(hs) if hs is not None else None,
                "hook_end": float(he) if he is not None else None,
                "headline": str(raw.get("headline") or "").strip(),
                "title_hook": str(raw.get("title_hook") or raw.get("headline") or "").strip()[:92],
                "alt_title_hook": str(raw.get("alt_title_hook") or "").strip()[:92],
                "pinned_comment": str(raw.get("pinned_comment") or "").strip(),
                "caption": str(raw.get("caption") or "").strip(),
                "hashtags": list(tags),
                "layout": str(raw.get("layout") or default_layout),
                "platforms": list(raw.get("platforms") or ["tiktok", "youtube", "facebook", "instagram"]),
                "reason": str(raw.get("reason") or "").strip(),
                "schedule": str(raw.get("schedule") or "").strip(),
            }
        )

    opts = dict(job.get("options") or {})
    if body.append:
        existing_raw = list(job.get("clips") or [])
        existing_ids = {str(c.get("id")) for c in existing_raw}
        merged_clips = existing_raw + [c for c in norm_clips if str(c.get("id")) not in existing_ids]
        final_clips = merged_clips
        opts["append_plan"] = False
    else:
        final_clips = norm_clips
        for pat in ("clip*_words.json", "clip*_edits.json", "clip*_raw.mp4"):
            for fp in clips_dir.glob(pat):
                try:
                    fp.unlink()
                except OSError:
                    pass

    (clips_dir / "clips.json").write_text(
        json.dumps(final_clips, indent=2, ensure_ascii=False), encoding="utf-8"
    )

    if body.photo_analysis is not None:
        photos_dir = workdir / "photos"
        photos_dir.mkdir(parents=True, exist_ok=True)
        (photos_dir / "photo_plan.json").write_text(
            json.dumps(body.photo_analysis, indent=2, ensure_ascii=False), encoding="utf-8"
        )

    opts["planner"] = "agy"
    opts["plan_ready"] = True
    opts["auto_save_content"] = bool(body.auto_save_content)
    opts["max_clips"] = max(int(opts.get("max_clips") or 2), len(final_clips))
    updates: dict[str, Any] = {
        "options": opts,
        "status": "queued",
        "step": "plan_received",
        "progress": 40,
        "error": "",
    }
    if body.photo_analysis is not None:
        updates["photo_analysis"] = {
            "suitable": bool(body.photo_analysis.get("suitable")),
            "mode": str(body.photo_analysis.get("mode") or "none"),
            "style": str(body.photo_analysis.get("style") or ""),
            "reason": str(body.photo_analysis.get("reason") or ""),
        }
    if body.auto_upload is not None:
        updates["auto_upload"] = False
    updated = db.update_job(job_id, **updates)
    db.append_log(
        job_id,
        f"Plan dari AGY (Neon) diterima ({len(norm_clips)} klip"
        f"{' · append' if body.append else ''}"
        f"{' + analisa foto' if body.photo_analysis else ''}) — masuk antrean auto-render.",
    )
    worker.notify()
    return updated


@app.post("/api/analytics/ai-insight")
def api_analytics_ai_insight(
    niche: str = Query("podcast", pattern="^(podcast|gaming)$"),
):
    try:
        data = analytics.get_niche_analytics(niche=niche, force=False)
        insight, tokens, model = llm.analyze_account_performance(niche, data)
        saved = db.save_analytics_insight(niche=niche, insight=insight, model=model, tokens_used=tokens)
        return {
            "ok": True,
            **saved,
            "insight_history": db.list_analytics_insight_history(niche, limit=10),
        }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.get("/api/dashboard")
def api_dashboard():
    now_wib = dt.datetime.now(scheduler.WIB)
    today_wib = now_wib.strftime("%Y-%m-%d")
    cutoff_7d = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=7)).isoformat()
    contents = db.list_contents(limit=500)

    slots_today = {"podcast": 0, "gaming": 0}
    pub_7d = {"total": 0, "api": 0, "manual": 0, "video": 0, "photo": 0}

    for c in contents:
        niche = str(c.get("niche") or "")
        sched = str(c.get("scheduled_at") or "")
        pub_at = str(c.get("published_at") or "")
        status = str(c.get("status") or "")
        mt = str(c.get("media_type") or "video")

        if niche in slots_today:
            if (status in ("scheduled", "publishing") and sched.startswith(today_wib)) or (
                status == "published" and pub_at.startswith(today_wib)
            ):
                slots_today[niche] += 1

        if status == "published" and pub_at and pub_at >= cutoff_7d:
            pub_7d["total"] += 1
            if mt in ("photo", "carousel"):
                pub_7d["photo"] += 1
            else:
                pub_7d["video"] += 1
            pr = c.get("publish_results") or {}
            methods = {
                ("manual" if str(r.get("method") or "").lower() == "manual" else "api")
                for r in pr.values()
                if isinstance(r, dict) and r.get("ok")
            }
            if "api" in methods:
                pub_7d["api"] += 1
            if "manual" in methods:
                pub_7d["manual"] += 1

    scan_meta: dict[str, Any] = {}
    for n in ("podcast", "gaming"):
        cached = db.get_scan_cache(n)
        scan_meta[n] = (
            {
                "scanned_at": cached["scanned_at"],
                "count": len(cached["items"]),
                "days": cached["days"],
            }
            if cached
            else {"scanned_at": "", "count": 0, "days": 2}
        )

    return {
        "today_wib": today_wib,
        "slots_today": slots_today,
        "published_7d": pub_7d,
        "insights": {
            "podcast": db.get_analytics_insight("podcast"),
            "gaming": db.get_analytics_insight("gaming"),
        },
        "scan_meta": scan_meta,
    }


@app.post("/api/analytics/insight")
def api_save_analytics_insight(body: SaveInsightBody):
    try:
        saved = db.save_analytics_insight(
            niche=body.niche,
            insight=body.insight,
            model=body.model,
            tokens_used=body.tokens_used,
        )
        return {
            "ok": True,
            **saved,
            "insight_history": db.list_analytics_insight_history(body.niche, limit=10),
        }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.get("/api/tiktok/auth")
def api_tiktok_auth(
    request: Request,
    niche: str = Query("podcast", pattern="^(podcast|gaming)$"),
    return_to: str = Query("/settings"),
):
    scopes_override = "user.info.basic,video.publish" if _get_auth_role(request) == "reviewer" else ""
    try:
        url = tiktok.build_auth_url(niche=niche, return_to=return_to, scopes_override=scopes_override)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return RedirectResponse(url=url, status_code=302)


@app.get("/api/tiktok/callback")
def api_tiktok_callback(
    code: str = Query(""),
    state: str = Query(""),
    error: str = Query(""),
    error_description: str = Query(""),
):
    if error:
        msg = error_description or error
        return RedirectResponse(url=f"/settings?{urlencode({'tiktok_error': msg})}", status_code=302)
    if not code or not state:
        return RedirectResponse(
            url=f"/settings?{urlencode({'tiktok_error': 'Parameter code/state TikTok tidak lengkap.'})}",
            status_code=302,
        )
    try:
        res = tiktok.exchange_code(code=code, state=state)
        qs = urlencode({"tiktok": "connected", "niche": res["niche"]})
        return RedirectResponse(url=f"/settings?{qs}", status_code=302)
    except Exception as exc:
        qs = urlencode({"tiktok_error": str(exc)[:300]})
        return RedirectResponse(url=f"/settings?{qs}", status_code=302)


@app.delete("/api/tiktok/accounts/{niche}")
def api_tiktok_disconnect(niche: str):
    if niche not in ("podcast", "gaming"):
        raise HTTPException(status_code=400, detail="Niche harus podcast atau gaming.")
    deleted = tiktok.revoke_account(niche)
    return {"deleted": deleted}


@app.get("/api/tiktok/creator-info")
def api_tiktok_creator_info(niche: str = Query("podcast", pattern="^(podcast|gaming)$")):
    try:
        info = tiktok.query_creator_info(niche)
        return {"ok": True, "niche": niche, "creator_info": info}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/tiktok/publish")
def api_tiktok_publish(body: TikTokPublishBody):
    mp4_path: Path | None = None
    log_job_id = body.job_id

    if body.content_id:
        content = db.get_content(body.content_id)
        if not content or not content.get("workdir"):
            raise HTTPException(status_code=404, detail="Content tidak ditemukan.")
        mp4_path = Path(content["workdir"]) / "out" / str(content["file"])
        log_job_id = log_job_id or str(content.get("job_id") or "")
    elif body.job_id and body.clip_id:
        job = db.get_job(body.job_id)
        if not job or not job.get("workdir"):
            raise HTTPException(status_code=404, detail="Job tidak ditemukan.")
        clips = job.get("clips") or []
        meta_path = Path(job["workdir"]) / "out" / "meta.json"
        if meta_path.exists():
            try:
                clips = json.loads(meta_path.read_text(encoding="utf-8"))
            except json.JSONDecodeError:
                pass
        match = next((c for c in clips if str(c.get("id")) == body.clip_id), None)
        fname = str((match or {}).get("file") or f"{body.clip_id}.mp4")
        mp4_path = Path(job["workdir"]) / "out" / fname
    else:
        raise HTTPException(status_code=400, detail="content_id atau (job_id + clip_id) wajib diisi.")

    if not mp4_path or not mp4_path.exists():
        raise HTTPException(status_code=404, detail=f"File video tidak ditemukan: {mp4_path}")

    try:
        res = tiktok.publish_video_direct(
            niche=body.niche,
            video_path=mp4_path,
            title=body.title,
            privacy_level=body.privacy_level,
            allow_comment=body.allow_comment,
            allow_duet=body.allow_duet,
            allow_stitch=body.allow_stitch,
            brand_organic_toggle=body.brand_organic_toggle,
            brand_content_toggle=body.brand_content_toggle,
            video_cover_timestamp_ms=body.video_cover_timestamp_ms,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))

    if log_job_id and db.get_job(log_job_id):
        entry = db.append_log(log_job_id, f"TikTok Direct Post init sukses ({body.niche}): publish_id={res['publish_id']}")
        broker.publish(log_job_id, "log", entry)

    if body.content_id:
        content = db.get_content(body.content_id)
        if content:
            pr = dict(content.get("publish_results") or {})
            pr["tiktok"] = {
                "ok": True,
                "method": "api",
                "id": res["publish_id"],
                "url": "",
                "status": "PROCESSING_UPLOAD",
                "published_at": db.now_iso(),
            }
            db.update_content(body.content_id, publish_results=pr)

    return {"ok": True, **res}


@app.get("/api/tiktok/publish/status")
def api_tiktok_publish_status(
    niche: str = Query("podcast", pattern="^(podcast|gaming)$"),
    publish_id: str = Query(..., min_length=3),
    content_id: str = Query(""),
):
    try:
        st = tiktok.fetch_publish_status(niche=niche, publish_id=publish_id)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    if content_id:
        content = db.get_content(content_id)
        if content:
            pr = dict(content.get("publish_results") or {})
            cur = dict(pr.get("tiktok") or {})
            status_val = str(st.get("status") or "")
            acc = db.get_tiktok_account(niche) or {}
            post_ids = st.get("publicaly_available_post_id") or []
            url = cur.get("url") or ""
            if post_ids and acc.get("username"):
                url = f"https://www.tiktok.com/@{acc['username']}/video/{post_ids[0]}"
            cur.update(
                {
                    "ok": status_val != "FAILED",
                    "id": publish_id,
                    "url": url,
                    "status": status_val,
                    "error": str(st.get("fail_reason") or "") if status_val == "FAILED" else "",
                    "published_at": cur.get("published_at") or db.now_iso(),
                }
            )
            pr["tiktok"] = cur
            db.update_content(content_id, publish_results=pr)

    return {"ok": True, "niche": niche, "publish_id": publish_id, "data": st}


# Serve built React frontend in production (single server, 0 Node runtime on VPS)
_dist = settings.frontend_dist_dir
if _dist.exists():
    _assets = _dist / "assets"
    if _assets.exists():
        app.mount("/assets", StaticFiles(directory=str(_assets)), name="assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Endpoint tidak ditemukan.")
        candidate = (_dist / full_path).resolve()
        if full_path and _dist.resolve() in candidate.parents and candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(_dist / "index.html")
