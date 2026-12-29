from __future__ import annotations

import datetime as dt
import json
import os
import re
import shutil
import signal
import subprocess
import threading
import time
from pathlib import Path
from typing import Any, Callable
from urllib.parse import parse_qs, urlparse

import httpx

from . import creators, db, instagram, llm, media_sign, tiktok
from .config import settings


def _ytdlp_cmd(*args: str) -> list[str]:
    return ["yt-dlp", "--no-update", "--js-runtimes", "node", *args]

LogFn = Callable[[str, str], None]
ProgressFn = Callable[[str, int], None]


class JobCancelled(Exception):
    """Raised when a job is stopped by user request."""


_proc_lock = threading.Lock()
_active_procs: dict[str, subprocess.Popen[str]] = {}
_cancelled_jobs: set[str] = set()


def clear_cancel(job_id: str) -> None:
    with _proc_lock:
        _cancelled_jobs.discard(job_id)
        _active_procs.pop(job_id, None)


def is_cancelled(job_id: str | None) -> bool:
    if not job_id:
        return False
    with _proc_lock:
        return job_id in _cancelled_jobs


def _kill_proc_group(proc: subprocess.Popen[str], sig: int) -> None:
    try:
        os.killpg(os.getpgid(proc.pid), sig)
    except Exception:
        try:
            if sig == signal.SIGKILL:
                proc.kill()
            else:
                proc.terminate()
        except Exception:
            pass


def cancel_job(job_id: str) -> bool:
    """Tandai job untuk dihentikan dan kirim SIGTERM (lalu SIGKILL 2s) ke seluruh process group."""
    with _proc_lock:
        _cancelled_jobs.add(job_id)
        proc = _active_procs.get(job_id)
    if proc is None:
        return False
    _kill_proc_group(proc, signal.SIGTERM)

    def _force_kill() -> None:
        if proc.poll() is None:
            _kill_proc_group(proc, signal.SIGKILL)

    t = threading.Timer(2.0, _force_kill)
    t.daemon = True
    t.start()
    return True


def extract_video_id(url: str) -> str:
    parsed = urlparse(url.strip())
    if "youtu.be" in parsed.netloc:
        return parsed.path.strip("/").split("/")[0]
    qs = parse_qs(parsed.query)
    if "v" in qs and qs["v"]:
        return qs["v"][0]
    m = re.search(r"/(?:shorts|live|embed)/([A-Za-z0-9_-]{6,})", parsed.path)
    return m.group(1) if m else re.sub(r"[^A-Za-z0-9_-]", "", url[-16:]) or "video"


def _slugify(value: str) -> str:
    s = re.sub(r"[^a-zA-Z0-9]+", "-", (value or "").lower()).strip("-")
    return s[:32] or "creator"


def _match_creator_slug(niche: str, uploader: str, channel_id: str) -> str:
    ref_path = settings.niche_references_path(niche)
    if not ref_path.exists():
        return _slugify(uploader)
    try:
        items = json.loads(ref_path.read_text(encoding="utf-8"))
        for c in items:
            if channel_id and c.get("channel_id") == channel_id:
                return str(c.get("slug") or _slugify(c.get("name", "")))
            if uploader and c.get("name", "").lower() in uploader.lower():
                return str(c.get("slug") or _slugify(c.get("name", "")))
    except Exception:
        pass
    return _slugify(uploader)


def _stream_cmd(
    cmd: list[str],
    log_cb: LogFn,
    cwd: str | None = None,
    env: dict[str, str] | None = None,
    job_id: str | None = None,
) -> int:
    if is_cancelled(job_id):
        raise JobCancelled("Job dihentikan oleh pengguna.")
    merged_env = os.environ.copy()
    merged_env["PYTHONUNBUFFERED"] = "1"
    if env:
        merged_env.update(env)
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
        cwd=cwd,
        env=merged_env,
        start_new_session=True,
    )
    if job_id:
        with _proc_lock:
            _active_procs[job_id] = proc
            already_cancelled = job_id in _cancelled_jobs
        if already_cancelled:
            _kill_proc_group(proc, signal.SIGTERM)
    try:
        assert proc.stdout is not None
        for line in proc.stdout:
            msg = line.rstrip()
            if msg:
                log_cb(msg, "info")
        rc = proc.wait()
    finally:
        if job_id:
            with _proc_lock:
                if _active_procs.get(job_id) is proc:
                    _active_procs.pop(job_id, None)
    if is_cancelled(job_id):
        raise JobCancelled("Job dihentikan oleh pengguna.")
    return rc


def scan_creators(niche: str, days: int = 2, creator: str = "", tag: str = "", limit: int = 20) -> list[dict[str, Any]]:
    scripts_dir = settings.niche_scripts_dir(niche)
    script = scripts_dir / "scan_creators.py"
    if not script.exists():
        raise FileNotFoundError(f"Script tidak ditemukan: {script}")

    cmd = [settings.video_python, str(script), "--days", str(days), "--limit", str(limit), "--json"]
    if creator.strip():
        cmd += ["--creator", creator.strip()]
    if tag.strip():
        cmd += ["--tag", tag.strip()]

    res = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
    if res.returncode != 0 and not res.stdout.strip():
        raise RuntimeError(res.stderr.strip() or f"scan_creators gagal (exit {res.returncode})")

    items = json.loads(res.stdout or "[]")
    for it in items:
        vid = it.get("id") or extract_video_id(it.get("url", ""))
        it["video_id"] = vid
        it["already_processed"] = db.is_video_processed(vid)
    return items


def _fetch_video_info(url: str) -> dict[str, Any]:
    cmd = _ytdlp_cmd("--skip-download", "--dump-single-json", "--no-warnings")
    if settings.cookies_path.exists():
        cmd += ["--cookies", str(settings.cookies_path)]
    cmd.append(url)
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
    if res.returncode != 0:
        return {}
    try:
        return json.loads(res.stdout)
    except json.JSONDecodeError:
        return {}


def _format_segments(transcript_path: Path) -> str:
    data = json.loads(transcript_path.read_text(encoding="utf-8"))
    lines: list[str] = []
    if data.get("candidates"):
        for c in data["candidates"]:
            lines.append(f"\n=== CANDIDATE #{c['idx']} ({c['start']}s - {c['end']}s, score={c.get('score')}) ===")
            for s in data.get("segments", []):
                if s.get("cand") == c["idx"]:
                    lines.append(f"  [{s['s']:7.2f}-{s['e']:7.2f}] {s['text']}")
    else:
        for s in data.get("segments", []):
            lines.append(f"  [{s['s']:7.2f}-{s['e']:7.2f}] {s['text']}")
    return "\n".join(lines)


def _download_slices(url: str, workdir: Path, clips: list[dict[str, Any]], log_cb: LogFn, job_id: str | None = None) -> list[dict[str, Any]]:
    clips_dir = workdir / "clips"
    clips_dir.mkdir(parents=True, exist_ok=True)
    audio_path = workdir / "source" / "vod_audio.m4a"
    if not audio_path.exists():
        raise FileNotFoundError(f"Audio sumber tidak ditemukan: {audio_path}")

    ranges: list[tuple[dict[str, Any], int, int]] = []
    for c in clips:
        s0 = max(0, int(float(c["start"])) - 3)
        e0 = int(float(c["end"])) + 3
        ranges.append((c, s0, e0))

    cached_sliced: list[dict[str, Any]] = []
    all_raw_cached = True
    for idx, (c, s0, e0) in enumerate(ranges, 1):
        cid = str(c.get("id") or f"clip{idx:02d}")
        raw_path = clips_dir / f"{cid}_raw.mp4"
        if raw_path.exists() and raw_path.stat().st_size > 0:
            cached_sliced.append(
                {
                    "clip": c,
                    "id": cid,
                    "s0": s0,
                    "rel_start": round(float(c["start"]) - s0, 2),
                    "rel_end": round(float(c["end"]) - s0, 2),
                    "raw_path": raw_path,
                }
            )
        else:
            all_raw_cached = False
            break
    if all_raw_cached and cached_sliced:
        log_cb(f"Reuse {len(clips)} potongan video cache (*_raw.mp4).", "info")
        return cached_sliced

    for fname in os.listdir(clips_dir):
        if fname.endswith("_vid.mp4") or fname.endswith("_vid.mp4.part"):
            try:
                (clips_dir / fname).unlink()
            except OSError:
                pass

    yt_cmd = _ytdlp_cmd("--force-overwrites")
    if settings.cookies_path.exists():
        yt_cmd += ["--cookies", str(settings.cookies_path)]

    for _c, s0, e0 in ranges:
        yt_cmd += ["--download-sections", f"*{s0}-{e0}"]

    yt_cmd += [
        "--force-keyframes-at-cuts",
        "--downloader-args", "ffmpeg_i:-reconnect 1 -reconnect_streamed 1 -reconnect_delay_max 5",
        "-f", "bestvideo[height<=1080][protocol^=m3u8][vcodec^=avc]/best[height<=1080][protocol^=m3u8][vcodec^=avc]/best[height<=1080][protocol^=m3u8]/bestvideo[height<=1080][vcodec^=avc]",
        "-o", str(clips_dir / "clip%(autonumber)02d_vid.%(ext)s"),
        url,
    ]
    code = _stream_cmd(yt_cmd, log_cb, job_id=job_id)
    if code != 0:
        raise RuntimeError(f"yt-dlp slice gagal (exit {code})")

    sliced_info: list[dict[str, Any]] = []
    for idx, (c, s0, e0) in enumerate(ranges, 1):
        if is_cancelled(job_id):
            raise JobCancelled("Job dihentikan oleh pengguna.")
        cid = str(c.get("id") or f"clip{idx:02d}")
        vid_auto = clips_dir / f"clip{idx:02d}_vid.mp4"
        vid_path = vid_auto if vid_auto.exists() else clips_dir / f"{cid}_vid.mp4"
        if not vid_path.exists():
            raise FileNotFoundError(f"Potongan video tidak ditemukan: {vid_auto}")
        raw_path = clips_dir / f"{cid}_raw.mp4"
        ff_cmd = [
            "ffmpeg", "-y", "-loglevel", "error",
            "-i", str(vid_path),
            "-ss", str(s0), "-t", str(e0 - s0), "-i", str(audio_path),
            "-map", "0:v:0", "-map", "1:a:0",
            "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-shortest",
            str(raw_path),
        ]
        code = _stream_cmd(ff_cmd, log_cb, job_id=job_id)
        if code != 0:
            raise RuntimeError(f"ffmpeg mux gagal untuk {cid} (exit {code})")
        sliced_info.append(
            {
                "clip": c,
                "id": cid,
                "s0": s0,
                "rel_start": round(float(c["start"]) - s0, 2),
                "rel_end": round(float(c["end"]) - s0, 2),
                "raw_path": raw_path,
            }
        )
    return sliced_info


def get_transcript_pack(job: dict[str, Any]) -> dict[str, Any]:
    workdir_str = str(job.get("workdir") or "")
    if not workdir_str:
        raise FileNotFoundError("Workdir job belum tersedia.")
    workdir = Path(workdir_str)
    cand_json = workdir / "transcript" / "candidates_transcript.json"
    full_json = workdir / "transcript" / "source.json"
    transcript_path = cand_json if cand_json.exists() else full_json
    if not transcript_path.exists():
        raise FileNotFoundError("Transkrip belum tersedia untuk job ini.")

    info_path = workdir / "video_info.json"
    video_info: dict[str, Any] = {}
    if info_path.exists():
        try:
            raw = json.loads(info_path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                video_info = {
                    "id": raw.get("id"),
                    "title": raw.get("title"),
                    "channel": raw.get("channel") or raw.get("uploader"),
                    "uploader_id": raw.get("uploader_id"),
                    "duration": raw.get("duration"),
                    "view_count": raw.get("view_count"),
                    "webpage_url": raw.get("webpage_url"),
                }
        except json.JSONDecodeError:
            pass

    opts = job.get("options") or {}
    return {
        "job_id": job["id"],
        "niche": job["niche"],
        "status": job["status"],
        "source_url": job["source_url"],
        "video_title": job.get("video_title") or video_info.get("title") or "",
        "creator_slug": job.get("creator_slug") or "",
        "max_clips": int(opts.get("max_clips") or 2),
        "cold_open": bool(opts.get("cold_open", True)),
        "analyze_photo": bool(opts.get("analyze_photo", False)),
        "append_plan": bool(opts.get("append_plan", False)),
        "extra_clip_instruction": str(opts.get("extra_clip_instruction") or ""),
        "existing_clips": [
            {"id": c.get("id"), "start": c.get("start"), "end": c.get("end"), "title_hook": c.get("title_hook")}
            for c in (job.get("clips") or [])
        ],
        "duration": video_info.get("duration") or 0,
        "video_info": video_info,
        "transcript_text": _format_segments(transcript_path),
    }


def _make_default_schedules(niche: str, count: int) -> list[str]:
    slots = ["12:00", "19:00"]
    wib = dt.timezone(dt.timedelta(hours=7))
    now = dt.datetime.now(wib)
    out: list[str] = []
    for i in range(count):
        day_offset = i // len(slots)
        hh, mm = map(int, slots[i % len(slots)].split(":"))
        target = (now + dt.timedelta(days=day_offset)).replace(hour=hh, minute=mm, second=0, microsecond=0)
        while target <= now + dt.timedelta(minutes=25):
            target += dt.timedelta(days=1)
        out.append(target.strftime("%Y-%m-%d %H:%M WIB"))
    return out


def _notify_telegram(text: str) -> None:
    if not (settings.telegram_bot_token and settings.telegram_chat_id):
        return
    try:
        url = f"https://api.telegram.org/bot{settings.telegram_bot_token}/sendMessage"
        with httpx.Client(timeout=15.0) as client:
            client.post(
                url,
                json={"chat_id": settings.telegram_chat_id, "text": text, "disable_web_page_preview": True},
            )
    except Exception:
        pass


def send_telegram_test() -> dict[str, Any]:
    if not (settings.telegram_bot_token and settings.telegram_chat_id):
        return {"ok": False, "error": "TELEGRAM_BOT_TOKEN dan TELEGRAM_CHAT_ID belum diisi di .env"}
    try:
        url = f"https://api.telegram.org/bot{settings.telegram_bot_token}/sendMessage"
        with httpx.Client(timeout=15.0) as client:
            resp = client.post(
                url,
                json={
                    "chat_id": settings.telegram_chat_id,
                    "text": "✅ Nukil Studio — Notifikasi Telegram aktif!",
                    "disable_web_page_preview": True,
                },
            )
        if resp.status_code != 200:
            return {"ok": False, "error": f"HTTP {resp.status_code}: {resp.text[:200]}"}
        return {"ok": True}
    except Exception as exc:
        return {"ok": False, "error": str(exc)[:200]}


def regenerate_captions(niche: str, out_dir: Path, log_cb: LogFn | None = None) -> None:
    scripts_dir = settings.niche_scripts_dir(niche)
    script = scripts_dir / "prepare_upload.py"
    if not script.exists():
        return
    cmd = [settings.video_python, str(script), "--write-captions", "--no-open", "--no-browser", "--no-copy", str(out_dir)]
    if log_cb:
        _stream_cmd(cmd, log_cb)
    else:
        subprocess.run(cmd, capture_output=True, text=True, check=False)


def upload_job_platform(job: dict[str, Any], platform: str, log_cb: LogFn) -> None:
    if platform not in ("youtube", "facebook", "instagram"):
        raise ValueError(f"Platform tidak didukung: {platform}")
    out_dir = Path(job["workdir"]) / "out"
    meta_path = out_dir / "meta.json"
    if not meta_path.exists():
        raise FileNotFoundError("out/meta.json tidak ditemukan.")
    if platform == "instagram":
        items = json.loads(meta_path.read_text(encoding="utf-8"))
        if not items:
            raise RuntimeError("Tidak ada klip di out/meta.json.")
        log_cb(f"Mulai upload batch {len(items)} klip ke INSTAGRAM REELS...", "info")
        for clip in items:
            if is_cancelled(job.get("id")):
                raise JobCancelled("Job dihentikan oleh pengguna.")
            mp4 = out_dir / str(clip.get("file") or f"{clip.get('id', 'clip01')}.mp4")
            content_like = {
                "title_hook": clip.get("title_hook") or clip.get("headline") or "",
                "headline": clip.get("headline") or "",
                "caption": clip.get("caption") or "",
                "hashtags": clip.get("hashtags") or [],
                "creator_slug": clip.get("creator_slug") or job.get("creator_slug") or "",
                "creator_name": clip.get("creator_name") or "",
            }
            _, description, _ = _build_platform_caption(job["niche"], content_like, "instagram")
            res = instagram.publish_reel(
                niche=job["niche"],
                video_path=mp4,
                caption=description,
                log_cb=log_cb,
            )
            log_cb(f"SUKSES IG Reels {clip.get('id')}: {res.get('url') or res.get('id')}", "info")
        log_cb("Upload ke INSTAGRAM REELS selesai.", "info")
        return
    scripts_dir = settings.niche_scripts_dir(job["niche"])
    script = scripts_dir / ("youtube_upload.mjs" if platform == "youtube" else "facebook_upload.mjs")
    if not script.exists():
        raise FileNotFoundError(f"Script upload tidak ditemukan: {script}")
    log_cb(f"Mulai upload batch ke {platform.upper()}...", "info")
    code = _stream_cmd(["node", str(script), "batch", str(out_dir)], log_cb, job_id=job.get("id"))
    if code != 0:
        raise RuntimeError(f"Upload {platform} gagal (exit {code})")
    log_cb(f"Upload ke {platform.upper()} selesai.", "info")


def cleanup_job_raw(job: dict[str, Any]) -> int:
    workdir = Path(job["workdir"])
    freed = 0
    for sub in ("source", "clips"):
        target = workdir / sub
        if target.exists():
            for p in target.rglob("*"):
                if p.is_file():
                    try:
                        freed += p.stat().st_size
                    except OSError:
                        pass
            shutil.rmtree(target, ignore_errors=True)
    return freed


def cleanup_published_content_artifacts(content: dict[str, Any]) -> int:
    """Hapus audio/raw/transcript bekas render setelah published; simpan folder out/ (MP4, thumb, caption)."""
    workdir_str = str(content.get("workdir") or "").strip()
    if not workdir_str:
        return 0
    workdir = Path(workdir_str)
    if not workdir.exists():
        return 0
    clip_id = str(content.get("clip_id") or "").strip()
    freed = 0

    def _rm_file(fp: Path) -> None:
        nonlocal freed
        if fp.is_file():
            try:
                freed += fp.stat().st_size
                fp.unlink()
            except OSError:
                pass

    def _rm_dir(dp: Path) -> None:
        nonlocal freed
        if dp.exists() and dp.is_dir():
            for p in dp.rglob("*"):
                if p.is_file():
                    try:
                        freed += p.stat().st_size
                    except OSError:
                        pass
            shutil.rmtree(dp, ignore_errors=True)

    # Selalu bersihkan file raw/subtitle milik klip ini
    clips_dir = workdir / "clips"
    if clip_id and clips_dir.exists():
        for suffix in ("_raw.mp4", "_vid.mp4", "_words.json", "_edits.json"):
            _rm_file(clips_dir / f"{clip_id}{suffix}")

    # Jika semua content di workdir yang sama sudah published, hapus source/, clips/, transcript/, video_info.json
    siblings = [
        c for c in db.list_contents(limit=500)
        if str(c.get("workdir") or "") == workdir_str
    ]
    all_published = bool(siblings) and all(
        c.get("status") == "published" or c.get("id") == content.get("id")
        for c in siblings
    )
    if all_published:
        for sub in ("source", "clips", "transcript"):
            _rm_dir(workdir / sub)
        _rm_dir(workdir / "photos")
        _rm_file(workdir / "video_info.json")

    return freed


def maybe_prune_published_job(job_id: str) -> bool:
    """Hapus row job dari DB (beserta log) jika semua content turunannya sudah published; workdir/out/ tetap aman."""
    if not job_id:
        return False
    job = db.get_job(job_id)
    if not job:
        return False
    if job.get("status") in ("queued", "running", "awaiting_plan", "uploading"):
        return False
    siblings = [
        c for c in db.list_contents(limit=500)
        if str(c.get("job_id") or "") == job_id
    ]
    if not siblings or not all(c.get("status") == "published" for c in siblings):
        return False
    cleanup_published_content_artifacts(siblings[0])
    db.delete_job(job_id)
    return True


def prune_all_published_jobs() -> int:
    """Bersihkan semua job lama yang seluruh content turunannya sudah published."""
    pruned = 0
    for j in db.list_jobs(limit=500):
        if maybe_prune_published_job(str(j.get("id") or "")):
            pruned += 1
    return pruned


def run_job_pipeline(job: dict[str, Any], log_cb: LogFn, progress_cb: ProgressFn) -> dict[str, Any]:
    job_id = job["id"]
    niche = job["niche"]
    url = job["source_url"]
    opts = job.get("options") or {}
    max_clips = max(1, min(int(opts.get("max_clips") or 2), 3))
    use_cold_open = bool(opts.get("cold_open", True))
    auto_upload = bool(job.get("auto_upload"))
    scripts_dir = settings.niche_scripts_dir(niche)
    video_py = settings.video_python

    total_tokens = 0

    progress_cb("metadata", 5)
    log_cb(f"Ambil metadata video: {url}", "info")
    info = _fetch_video_info(url)
    video_id = info.get("id") or extract_video_id(url)
    video_title = info.get("title") or job.get("video_title") or video_id
    uploader = info.get("uploader") or info.get("channel") or "Kreator"
    channel_id = info.get("channel_id") or ""
    creator_slug = _match_creator_slug(niche, uploader, channel_id)
    duration = float(info.get("duration") or 0)

    workdir = settings.projects_dir / niche / f"{creator_slug}-{video_id}"
    for sub in ("source", "transcript", "clips", "out"):
        (workdir / sub).mkdir(parents=True, exist_ok=True)

    db.update_job(
        job_id,
        video_title=video_title,
        creator_slug=creator_slug,
        workdir=str(workdir),
    )
    log_cb(f"Video: {video_title} ({uploader}, {int(duration)}s) -> {workdir.name}", "info")

    # Step 1: Transcribe candidates (or full if <= 180s)
    if is_cancelled(job_id):
        raise JobCancelled("Job dihentikan oleh pengguna.")
    progress_cb("candidates", 15)
    cand_json = workdir / "transcript" / "candidates_transcript.json"
    full_json = workdir / "transcript" / "source.json"
    is_short = 0 < duration <= 180

    if is_short:
        src_mp4 = workdir / "source" / "source.mp4"
        if src_mp4.exists() and src_mp4.stat().st_size > 0:
            log_cb("Reuse video pendek cache (source.mp4).", "info")
        else:
            dl_cmd = _ytdlp_cmd("-f", "bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/best[height<=1080][ext=mp4]/best", "--merge-output-format", "mp4", "-o", str(src_mp4))
            if settings.cookies_path.exists():
                dl_cmd += ["--cookies", str(settings.cookies_path)]
            dl_cmd.append(url)
            if _stream_cmd(dl_cmd, log_cb, job_id=job_id) != 0:
                raise RuntimeError("Gagal mengunduh video pendek.")
        if full_json.exists() and full_json.stat().st_size > 0:
            log_cb("Reuse transkrip cache (source.json).", "info")
        elif _stream_cmd([video_py, str(scripts_dir / "transcribe.py"), str(src_mp4), str(full_json), "small", "id"], log_cb, job_id=job_id) != 0:
            raise RuntimeError("Gagal mentranskrip video pendek.")
        transcript_path = full_json
    else:
        vod_audio = workdir / "source" / "vod_audio.m4a"
        if cand_json.exists() and cand_json.stat().st_size > 0 and vod_audio.exists():
            log_cb("Reuse transkrip cache (candidates_transcript.json).", "info")
            transcript_path = cand_json
        else:
            cand_cmd = [video_py, str(scripts_dir / "find_candidates.py"), "--url", url, "--workdir", str(workdir), "--top", "6"]
            if settings.cookies_path.exists():
                cand_cmd += ["--cookies", str(settings.cookies_path)]
                log_cb("Menggunakan cookies.txt untuk find_candidates.", "info")
            if _stream_cmd(cand_cmd, log_cb, job_id=job_id) != 0:
                raise RuntimeError("find_candidates.py gagal.")
            transcript_path = cand_json if cand_json.exists() else full_json

    if not transcript_path.exists():
        raise FileNotFoundError(f"Transkrip tidak ditemukan: {transcript_path}")

    planner = str(opts.get("planner") or "auto")
    plan_ready = bool(opts.get("plan_ready", False))
    clips_json_path = workdir / "clips" / "clips.json"
    if planner == "agy" and not plan_ready and not (clips_json_path.exists() and clips_json_path.stat().st_size > 0):
        log_cb("Transkrip selesai. Menunggu kurasi momen dari AGY (Neon) — jalankan /nukil.", "info")
        return {
            "status": "awaiting_plan",
            "step": "awaiting_plan",
            "progress": 35,
            "clips": [],
            "tokens_used": 0,
        }

    # Step 2: Pick best clips via SumoPod LLM (reuse cache if present)
    if is_cancelled(job_id):
        raise JobCancelled("Job dihentikan oleh pengguna.")
    progress_cb("select_clips", 38)
    clips: list[dict[str, Any]] | None = None
    if clips_json_path.exists() and clips_json_path.stat().st_size > 0:
        try:
            cached = json.loads(clips_json_path.read_text(encoding="utf-8"))
            if (
                isinstance(cached, list)
                and 0 < len(cached) <= max_clips
                and all(isinstance(x, dict) and "start" in x and "end" in x for x in cached)
            ):
                clips = cached
                log_cb(f"Reuse clips.json cache ({len(clips)} klip), lewati panggilan LLM.", "info")
        except json.JSONDecodeError:
            clips = None

    if clips is None:
        analyze_photo = bool(opts.get("analyze_photo", False))
        segments_text = _format_segments(transcript_path)
        if analyze_photo:
            log_cb(f"Memilih 1–{max_clips} klip + analisa konten foto via {settings.llm_model}...", "info")
            clips, p_analysis, toks, used_model = llm.pick_clips_and_photo(
                niche=niche,
                segments_text=segments_text,
                video_title=video_title,
                creator_name=uploader,
                max_clips=max_clips,
                use_cold_open=use_cold_open,
            )
            photo_plan_dir = workdir / "photos"
            photo_plan_dir.mkdir(parents=True, exist_ok=True)
            (photo_plan_dir / "photo_plan.json").write_text(
                json.dumps(p_analysis, indent=2, ensure_ascii=False), encoding="utf-8"
            )
            log_cb(
                f"Analisa foto ({used_model}): suitable={bool(p_analysis.get('suitable'))}, mode={p_analysis.get('mode') or 'none'}.",
                "info",
            )
        else:
            log_cb(f"Memilih 1–{max_clips} momen terbaik via {settings.llm_model}...", "info")
            clips, toks, used_model = llm.pick_clips(
                niche=niche,
                segments_text=segments_text,
                video_title=video_title,
                creator_name=uploader,
                max_clips=max_clips,
                use_cold_open=use_cold_open,
            )
        total_tokens += toks
        log_cb(f"LLM ({used_model}) memilih {len(clips)} klip ({toks} token).", "info")

        for i, c in enumerate(clips, 1):
            c["id"] = c.get("id") or f"clip{i:02d}"
            c["platforms"] = ["tiktok", "youtube", "facebook", "instagram"]
            c["layout"] = c.get("layout") or ("face" if niche == "podcast" else "split")

        clips_json_path.write_text(
            json.dumps(clips, indent=2, ensure_ascii=False), encoding="utf-8"
        )
    else:
        for i, c in enumerate(clips, 1):
            c["id"] = c.get("id") or f"clip{i:02d}"
            c["platforms"] = c.get("platforms") or ["tiktok", "youtube", "facebook", "instagram"]
            c["layout"] = c.get("layout") or ("face" if niche == "podcast" else "split")

    # Step 3: Proofread subtitle words per clip (reuse cache if present)
    progress_cb("proofread", 50)
    fix_script = scripts_dir / "fix_words.py"
    word_files: dict[str, Path] = {}
    for c in clips:
        if is_cancelled(job_id):
            raise JobCancelled("Job dihentikan oleh pengguna.")
        cid = c["id"]
        c_start = float(c["start"])
        c_end = float(c["end"])
        edits_path = workdir / "clips" / f"{cid}_edits.json"
        out_words = workdir / "clips" / f"{cid}_words.json"
        if out_words.exists() and out_words.stat().st_size > 0:
            log_cb(f"Reuse subtitle cache {cid}_words.json.", "info")
            word_files[cid] = out_words
            continue

        dump_res = subprocess.run(
            [settings.video_python, str(fix_script), "dump", "--transcript", str(transcript_path), "--start", str(c_start), "--end", str(c_end)],
            capture_output=True, text=True, check=False,
        )
        edits: dict[str, str] = {}
        if dump_res.returncode == 0 and dump_res.stdout.strip():
            try:
                edits, p_toks, p_model = llm.proofread_words(niche, dump_res.stdout)
                total_tokens += p_toks
                log_cb(f"Proofread {cid} ({p_model}): {len(edits)} koreksi ({p_toks} token).", "info")
            except Exception as exc:
                log_cb(f"Warn proofread {cid} dilewati: {exc}", "warn")

        edits_path.write_text(json.dumps(edits, indent=2, ensure_ascii=False), encoding="utf-8")
        subprocess.run(
            [settings.video_python, str(fix_script), "apply", "--transcript", str(transcript_path),
             "--start", str(c_start), "--end", str(c_end),
             "--edits", str(edits_path), "--out", str(out_words)],
            capture_output=True, text=True, check=True,
        )
        word_files[cid] = out_words

    # Step 4: Download slices (or reuse full mp4)
    if is_cancelled(job_id):
        raise JobCancelled("Job dihentikan oleh pengguna.")
    progress_cb("slice", 62)
    if is_short:
        src_mp4 = workdir / "source" / "source.mp4"
        sliced_list = [
            {
                "clip": c,
                "id": c["id"],
                "s0": 0,
                "rel_start": float(c["start"]),
                "rel_end": float(c["end"]),
                "raw_path": src_mp4,
            }
            for c in clips
        ]
    else:
        log_cb("Mengunduh potongan video terpilih...", "info")
        sliced_list = _download_slices(url, workdir, clips, log_cb, job_id=job_id)

    # Step 5: Render v2 clips + thumbnail
    if is_cancelled(job_id):
        raise JobCancelled("Job dihentikan oleh pengguna.")
    progress_cb("render", 74)
    render_script = scripts_dir / "render_clip.py"
    out_dir = workdir / "out"
    schedules = _make_default_schedules(niche, len(sliced_list))
    meta_items: list[dict[str, Any]] = []

    for idx, item in enumerate(sliced_list):
        c = item["clip"]
        cid = item["id"]
        out_mp4 = out_dir / f"{cid}.mp4"
        layout = c.get("layout") or ("face" if niche == "podcast" else "split")
        headline = str(c.get("headline") or "").strip()

        r_cmd = [
            video_py, str(render_script),
            "--src", str(item["raw_path"]),
            "--start", str(item["rel_start"]),
            "--end", str(item["rel_end"]),
            "--transcript", str(word_files[cid]),
            "--transcript-offset", str(item["s0"]),
            "--layout", layout,
            "--headline", headline,
            "--out", str(out_mp4),
        ]
        hs, he = c.get("hook_start"), c.get("hook_end")
        if use_cold_open and hs is not None and he is not None:
            try:
                rhs = float(hs) - float(item["s0"])
                rhe = float(he) - float(item["s0"])
                if rhe > rhs and rhs >= 0:
                    r_cmd += ["--hook-start", f"{rhs:.2f}", "--hook-end", f"{rhe:.2f}"]
            except (TypeError, ValueError):
                pass

        if is_cancelled(job_id):
            raise JobCancelled("Job dihentikan oleh pengguna.")
        log_cb(f"Render {cid} ({layout}) -> {out_mp4.name}", "info")
        if _stream_cmd(r_cmd, log_cb, job_id=job_id) != 0:
            raise RuntimeError(f"Render gagal untuk {cid}")

        thumb_jpg = out_dir / f"{cid}_thumb.jpg"
        subprocess.run(
            ["ffmpeg", "-y", "-loglevel", "error", "-ss", "0.5", "-i", str(out_mp4), "-frames:v", "1", "-q:v", "2", str(thumb_jpg)],
            check=False,
        )
        probe = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", str(out_mp4)],
            capture_output=True, text=True,
        )
        try:
            actual_dur = round(float(probe.stdout.strip()), 1)
        except ValueError:
            actual_dur = round(float(c["end"]) - float(c["start"]), 1)

        meta_items.append(
            {
                "id": cid,
                "file": f"{cid}.mp4",
                "thumb": f"{cid}_thumb.jpg" if thumb_jpg.exists() else "",
                "creator_slug": creator_slug,
                "creator_name": uploader,
                "platforms": ["tiktok", "youtube", "facebook", "instagram"],
                "title_hook": str(c.get("title_hook") or headline)[:92],
                "alt_title_hook": str(c.get("alt_title_hook") or "").strip()[:92],
                "pinned_comment": str(c.get("pinned_comment") or "").strip(),
                "caption": str(c.get("caption") or "").strip(),
                "hashtags": list(c.get("hashtags") or [f"#nukil{niche}"]),
                "headline": headline,
                "schedule": schedules[idx],
                "duration": actual_dur,
                "layout": layout,
                "source_url": url,
                "reason": str(c.get("reason") or ""),
                "start": float(c["start"]),
                "end": float(c["end"]),
                "s0": int(item["s0"]),
                "hook_start": float(hs) if (use_cold_open and hs is not None) else None,
                "hook_end": float(he) if (use_cold_open and he is not None) else None,
                "render_opts": {
                    "jump_cut": True,
                    "punch_zoom": True,
                    "audio_polish": True,
                    "progress_bar": True,
                },
                "rev": 1,
            }
        )

    # Step 6: Write meta.json + caption.txt
    progress_cb("meta", 90)
    (out_dir / "meta.json").write_text(
        json.dumps(meta_items, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    regenerate_captions(niche, out_dir, log_cb)

    # Step 6b: Render photo post if photo_plan.json exists and marked suitable
    rendered_photos: list[dict[str, Any]] = list(job.get("photos") or [])
    photo_analysis: dict[str, Any] = dict(job.get("photo_analysis") or {})
    photo_plan_path = workdir / "photos" / "photo_plan.json"
    if photo_plan_path.exists() and photo_plan_path.stat().st_size > 0:
        try:
            plan_obj = json.loads(photo_plan_path.read_text(encoding="utf-8"))
            if isinstance(plan_obj, dict):
                photo_analysis = {
                    "suitable": bool(plan_obj.get("suitable")),
                    "mode": str(plan_obj.get("mode") or "none"),
                    "style": str(plan_obj.get("style") or ""),
                    "reason": str(plan_obj.get("reason") or ""),
                }
                photo_post = plan_obj.get("photo_post")
                if photo_analysis["suitable"] and isinstance(photo_post, dict) and photo_post.get("slides"):
                    log_cb(
                        f"Render konten foto ({photo_analysis['mode']} · {photo_analysis['style']})...",
                        "info",
                    )
                    pid = f"photo{len(rendered_photos) + 1:02d}"
                    post_in = {
                        **photo_post,
                        "id": str(photo_post.get("id") or pid),
                        "mode": photo_analysis["mode"],
                        "style": str(photo_post.get("style") or photo_analysis["style"] or "hot_take"),
                        "speaker": str(photo_post.get("speaker") or uploader or ""),
                        "creator_slug": creator_slug,
                        "creator_name": uploader,
                        "source_url": url,
                        "reason": photo_analysis["reason"],
                    }
                    rendered_item = render_photo_post(
                        {**job, "workdir": str(workdir), "clips": meta_items, "photos": rendered_photos},
                        post_in,
                        log_cb,
                        job_id=job_id,
                    )
                    rendered_photos = [
                        p for p in rendered_photos if str(p.get("id")) != rendered_item["id"]
                    ] + [rendered_item]
                    log_cb(
                        f"SUKSES render foto {rendered_item['id']} ({len(rendered_item.get('files') or [])} slide).",
                        "info",
                    )
                else:
                    log_cb(
                        f"Konten foto di-skip: {photo_analysis.get('reason') or 'kurang cocok'}",
                        "info",
                    )
        except Exception as exc:
            log_cb(f"Warn render foto gagal: {exc}", "warn")

    db.mark_video_processed(video_id, niche, url, video_title)

    # Step 7: Optional auto-upload
    if auto_upload:
        if is_cancelled(job_id):
            raise JobCancelled("Job dihentikan oleh pengguna.")
        progress_cb("upload", 95)
        for plat in ("youtube", "facebook"):
            if is_cancelled(job_id):
                raise JobCancelled("Job dihentikan oleh pengguna.")
            try:
                upload_job_platform(
                    {**job, "workdir": str(workdir)},
                    plat,
                    log_cb,
                )
            except JobCancelled:
                raise
            except Exception as exc:
                log_cb(f"Warn upload {plat}: {exc}", "warn")

    final_status = "done" if auto_upload else "review"
    photo_note = f", {len(rendered_photos)} foto" if rendered_photos else ""
    _notify_telegram(
        f"✅ Nukil {niche.title()} siap ({len(meta_items)} klip{photo_note}, {total_tokens} token)\n"
        f"Judul: {video_title}\n"
        f"Status: {final_status}\n"
        f"Review: {settings.public_base_url}/jobs/{job_id}"
    )

    return {
        "clips": meta_items,
        "photos": rendered_photos,
        "photo_analysis": photo_analysis,
        "tokens_used": total_tokens,
        "status": final_status,
    }


DEFAULT_RENDER_OPTS = {
    "jump_cut": True,
    "punch_zoom": True,
    "audio_polish": True,
    "progress_bar": True,
}


def _find_transcript(workdir: Path) -> Path | None:
    cand = workdir / "transcript" / "candidates_transcript.json"
    full = workdir / "transcript" / "source.json"
    if cand.exists():
        return cand
    if full.exists():
        return full
    return None


def _probe_duration(path: Path) -> float:
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", str(path)],
        capture_output=True, text=True,
    )
    try:
        return float((probe.stdout or "").strip())
    except ValueError:
        return 0.0


def _hydrate_clip_timing(workdir: Path, clip: dict[str, Any]) -> dict[str, Any]:
    """Lengkapi start/end/s0/render_opts untuk klip lama yang belum menyimpannya di meta.json."""
    out = dict(clip)
    cid = str(out.get("id") or "clip01")
    if out.get("start") is None or out.get("end") is None:
        clips_json = workdir / "clips" / "clips.json"
        if clips_json.exists():
            try:
                items = json.loads(clips_json.read_text(encoding="utf-8"))
                matched = next((x for x in items if str(x.get("id")) == cid), None)
                if matched:
                    out.setdefault("start", matched.get("start"))
                    out.setdefault("end", matched.get("end"))
                    out.setdefault("hook_start", matched.get("hook_start"))
                    out.setdefault("hook_end", matched.get("hook_end"))
            except json.JSONDecodeError:
                pass
    is_short = (workdir / "source" / "source.mp4").exists()
    if out.get("s0") is None and out.get("start") is not None:
        out["s0"] = 0 if is_short else max(0, int(float(out["start"])) - 3)
    ro = dict(DEFAULT_RENDER_OPTS)
    if isinstance(out.get("render_opts"), dict):
        for k in DEFAULT_RENDER_OPTS:
            if k in out["render_opts"]:
                ro[k] = bool(out["render_opts"][k])
    out["render_opts"] = ro
    return out


def rerender_single_clip(
    job: dict[str, Any],
    clip_id: str,
    updated_clip: dict[str, Any],
    word_edits: dict[str, str] | None,
    log_cb: LogFn,
    progress_cb: ProgressFn,
) -> list[dict[str, Any]]:
    """Re-render 1 klip (otomatis re-slice jika rentang waktu keluar dari raw slice)."""
    job_id = job["id"]
    niche = job["niche"]
    workdir = Path(job["workdir"])
    out_dir = workdir / "out"
    meta_path = out_dir / "meta.json"
    if not meta_path.exists():
        raise FileNotFoundError("out/meta.json tidak ditemukan.")

    meta_items: list[dict[str, Any]] = json.loads(meta_path.read_text(encoding="utf-8"))
    target_idx = next((i for i, c in enumerate(meta_items) if str(c.get("id")) == clip_id), -1)
    if target_idx == -1:
        raise FileNotFoundError(f"Klip {clip_id} tidak ditemukan di meta.json.")

    current = _hydrate_clip_timing(workdir, meta_items[target_idx])
    merged = dict(current)
    for k in ("start", "end", "hook_start", "hook_end", "headline", "title_hook", "caption", "hashtags", "layout", "schedule", "reason"):
        if k in updated_clip:
            merged[k] = updated_clip[k]
    if isinstance(updated_clip.get("render_opts"), dict):
        ro = dict(current["render_opts"])
        for k in DEFAULT_RENDER_OPTS:
            if k in updated_clip["render_opts"]:
                ro[k] = bool(updated_clip["render_opts"][k])
        merged["render_opts"] = ro
    merged = _hydrate_clip_timing(workdir, merged)

    if merged.get("start") is None or merged.get("end") is None:
        raise RuntimeError(f"Koordinat start/end tidak tersedia untuk {clip_id}.")

    c_start = float(merged["start"])
    c_end = float(merged["end"])
    if c_end <= c_start:
        raise RuntimeError("Rentang waktu tidak valid (end harus > start).")

    hs = merged.get("hook_start")
    he = merged.get("hook_end")
    hs_f = float(hs) if hs not in (None, "") else None
    he_f = float(he) if he not in (None, "") else None
    if hs_f is None or he_f is None or he_f <= hs_f:
        hs_f = he_f = None
    merged["hook_start"] = hs_f
    merged["hook_end"] = he_f

    scripts_dir = settings.niche_scripts_dir(niche)
    fix_script = scripts_dir / "fix_words.py"
    transcript_path = _find_transcript(workdir)
    clips_dir = workdir / "clips"
    clips_dir.mkdir(parents=True, exist_ok=True)
    words_path = clips_dir / f"{clip_id}_words.json"

    if is_cancelled(job_id):
        raise JobCancelled("Job dihentikan oleh pengguna.")

    # Step A: Regenerate words JSON (apply word_edits bila ada)
    progress_cb("rerender_words", 35)
    timing_changed = (
        current.get("start") is None
        or current.get("end") is None
        or abs(c_start - float(current["start"])) > 0.05
        or abs(c_end - float(current["end"])) > 0.05
    )
    if transcript_path and (timing_changed or word_edits or not words_path.exists()):
        edits_path = clips_dir / f"{clip_id}_edits.json"
        existing_edits: dict[str, str] = {}
        if not timing_changed and edits_path.exists():
            try:
                existing_edits = json.loads(edits_path.read_text(encoding="utf-8"))
            except json.JSONDecodeError:
                existing_edits = {}
        if word_edits:
            existing_edits.update({str(k): str(v) for k, v in word_edits.items()})
        edits_path.write_text(json.dumps(existing_edits, indent=2, ensure_ascii=False), encoding="utf-8")
        subprocess.run(
            [settings.video_python, str(fix_script), "apply", "--transcript", str(transcript_path),
             "--start", str(c_start), "--end", str(c_end),
             "--edits", str(edits_path), "--out", str(words_path)],
            capture_output=True, text=True, check=True,
        )
        log_cb(f"Subtitle {clip_id} diperbarui ({len(existing_edits)} koreksi).", "info")

    if not words_path.exists():
        raise FileNotFoundError(f"File subtitle tidak ditemukan: {words_path}")

    if is_cancelled(job_id):
        raise JobCancelled("Job dihentikan oleh pengguna.")

    # Step B: Pastikan raw video mencakup start..end & cold open
    source_mp4 = workdir / "source" / "source.mp4"
    raw_mp4 = clips_dir / f"{clip_id}_raw.mp4"
    s0 = int(merged.get("s0") or 0)

    if source_mp4.exists():
        use_src = source_mp4
        s0 = 0
    else:
        need_slice = not raw_mp4.exists()
        if not need_slice:
            raw_dur = _probe_duration(raw_mp4)
            lo = min(c_start, hs_f) if hs_f is not None else c_start
            hi = max(c_end, he_f) if he_f is not None else c_end
            if raw_dur <= 0 or lo < s0 or hi > s0 + raw_dur - 0.1:
                need_slice = True
        if need_slice:
            progress_cb("rerender_slice", 50)
            log_cb(f"Re-slice {clip_id} ({c_start:.1f}s–{c_end:.1f}s)...", "info")
            slice_spec = {
                "id": clip_id,
                "start": min(c_start, hs_f) if hs_f is not None else c_start,
                "end": max(c_end, he_f) if he_f is not None else c_end,
            }
            sliced = _download_slices(job["source_url"], workdir, [slice_spec], log_cb, job_id=job_id)
            s0 = int(sliced[0]["s0"])
            use_src = Path(sliced[0]["raw_path"])
        else:
            use_src = raw_mp4

    merged["s0"] = s0
    rel_start = round(c_start - s0, 2)
    rel_end = round(c_end - s0, 2)

    if is_cancelled(job_id):
        raise JobCancelled("Job dihentikan oleh pengguna.")

    # Step C: Render ulang klip
    progress_cb("rerender_video", 72)
    out_mp4 = out_dir / str(merged.get("file") or f"{clip_id}.mp4")
    layout = str(merged.get("layout") or ("face" if niche == "podcast" else "split"))
    headline = str(merged.get("headline") or "").strip()
    ro = merged["render_opts"]

    r_cmd = [
        settings.video_python, str(scripts_dir / "render_clip.py"),
        "--src", str(use_src),
        "--start", str(rel_start),
        "--end", str(rel_end),
        "--transcript", str(words_path),
        "--transcript-offset", str(s0),
        "--layout", layout,
        "--headline", headline,
        "--out", str(out_mp4),
    ]
    if hs_f is not None and he_f is not None:
        rhs = hs_f - s0
        rhe = he_f - s0
        if rhe > rhs and rhs >= 0:
            r_cmd += ["--hook-start", f"{rhs:.2f}", "--hook-end", f"{rhe:.2f}"]
    if not ro.get("jump_cut", True):
        r_cmd.append("--no-jump-cut")
    if not ro.get("punch_zoom", True):
        r_cmd.append("--no-punch-zoom")
    if not ro.get("audio_polish", True):
        r_cmd.append("--no-audio-polish")
    if not ro.get("progress_bar", True):
        r_cmd.append("--no-progress-bar")

    log_cb(f"Re-render {clip_id} ({layout}, headline='{headline}')...", "info")
    if _stream_cmd(r_cmd, log_cb, job_id=job_id) != 0:
        raise RuntimeError(f"Re-render gagal untuk {clip_id}")

    thumb_jpg = out_dir / f"{clip_id}_thumb.jpg"
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-ss", "0.5", "-i", str(out_mp4), "-frames:v", "1", "-q:v", "2", str(thumb_jpg)],
        check=False,
    )
    actual_dur = round(_probe_duration(out_mp4) or (c_end - c_start), 1)
    merged["thumb"] = f"{clip_id}_thumb.jpg" if thumb_jpg.exists() else ""
    merged["duration"] = actual_dur
    merged["layout"] = layout
    merged["title_hook"] = str(merged.get("title_hook") or headline)[:92]
    merged["rev"] = int(current.get("rev") or 1) + 1

    meta_items[target_idx] = merged
    meta_path.write_text(json.dumps(meta_items, indent=2, ensure_ascii=False), encoding="utf-8")
    db.sync_content_from_clip(job_id, merged)
    regenerate_captions(niche, out_dir, log_cb)
    log_cb(f"Re-render {clip_id} selesai (rev {merged['rev']}, {actual_dur}s).", "info")
    return meta_items


def improve_clip_with_ai(
    job: dict[str, Any],
    clip_id: str,
    instruction: str,
    log_cb: LogFn,
    progress_cb: ProgressFn,
) -> dict[str, Any]:
    """Revisi metadata atau video 1 klip berdasarkan instruksi bahasa natural via LLM NBytes."""
    job_id = job["id"]
    niche = job["niche"]
    workdir = Path(job["workdir"])
    out_dir = workdir / "out"
    meta_path = out_dir / "meta.json"
    if not meta_path.exists():
        raise FileNotFoundError("out/meta.json tidak ditemukan.")

    meta_items: list[dict[str, Any]] = json.loads(meta_path.read_text(encoding="utf-8"))
    target_idx = next((i for i, c in enumerate(meta_items) if str(c.get("id")) == clip_id), -1)
    if target_idx == -1:
        raise FileNotFoundError(f"Klip {clip_id} tidak ditemukan di meta.json.")

    current = _hydrate_clip_timing(workdir, meta_items[target_idx])
    scripts_dir = settings.niche_scripts_dir(niche)
    transcript_path = _find_transcript(workdir)

    words_dump = ""
    segments_text = ""
    if transcript_path:
        if current.get("start") is not None and current.get("end") is not None:
            dump_res = subprocess.run(
                [settings.video_python, str(scripts_dir / "fix_words.py"), "dump",
                 "--transcript", str(transcript_path),
                 "--start", str(current["start"]), "--end", str(current["end"])],
                capture_output=True, text=True, check=False,
            )
            if dump_res.returncode == 0:
                words_dump = dump_res.stdout
        try:
            segments_text = _format_segments(transcript_path)
        except Exception:
            segments_text = ""

    if is_cancelled(job_id):
        raise JobCancelled("Job dihentikan oleh pengguna.")

    progress_cb("ai_improve", 25)
    log_cb(f"AI Improve {clip_id}: \"{instruction}\"", "info")
    ai_res, tokens, model = llm.improve_clip(
        niche=niche,
        clip_meta=current,
        instruction=instruction,
        words_dump_text=words_dump,
        segments_text=segments_text,
    )
    summary = str(ai_res.get("summary") or "Revisi diterapkan oleh AI.")
    suggested = ai_res.get("clip") or {}
    word_edits = ai_res.get("word_edits") if isinstance(ai_res.get("word_edits"), dict) else {}
    log_cb(f"AI ({model}, {tokens} tok): {summary}", "info")

    merged = dict(current)
    for k in ("start", "end", "hook_start", "hook_end", "headline", "title_hook", "caption", "hashtags", "layout", "render_opts", "schedule"):
        if k in suggested:
            merged[k] = suggested[k]
    merged["title_hook"] = str(merged.get("title_hook") or merged.get("headline") or "")[:92]

    # Tentukan apakah perlu re-render video
    visual_changed = any(
        [
            str(merged.get("headline") or "") != str(current.get("headline") or ""),
            str(merged.get("layout") or "") != str(current.get("layout") or ""),
            merged.get("start") != current.get("start"),
            merged.get("end") != current.get("end"),
            merged.get("hook_start") != current.get("hook_start"),
            merged.get("hook_end") != current.get("hook_end"),
            merged.get("render_opts") != current.get("render_opts"),
            bool(word_edits),
        ]
    )
    needs_rerender = bool(ai_res.get("needs_rerender")) or visual_changed

    if needs_rerender:
        updated_clips = rerender_single_clip(job, clip_id, merged, word_edits, log_cb, progress_cb)
        return {"clips": updated_clips, "tokens_used": tokens, "summary": summary, "rerendered": True}

    meta_items[target_idx] = merged
    meta_path.write_text(json.dumps(meta_items, indent=2, ensure_ascii=False), encoding="utf-8")
    db.sync_content_from_clip(job_id, merged)
    regenerate_captions(niche, out_dir, log_cb)
    log_cb(f"Metadata {clip_id} diperbarui tanpa re-render.", "info")
    return {"clips": meta_items, "tokens_used": tokens, "summary": summary, "rerendered": False}


def _parse_json_output(raw: str) -> dict[str, Any]:
    text = (raw or "").strip()
    if not text:
        return {}
    try:
        obj = json.loads(text)
        return obj if isinstance(obj, dict) else {}
    except json.JSONDecodeError:
        start = text.rfind("{")
        end = text.rfind("}")
        if start != -1 and end > start:
            try:
                obj = json.loads(text[start : end + 1])
                return obj if isinstance(obj, dict) else {}
            except json.JSONDecodeError:
                return {}
        return {}


def _resolve_creator_entry(niche: str, item: dict[str, Any]) -> tuple[str, dict[str, str]]:
    """Resolve creator name + socials dict from creator_slug, creator_name, or workdir folder."""
    slug = str(item.get("creator_slug") or "").strip().lower()
    name_hint = str(item.get("creator_name") or "").strip()
    workdir_raw = str(item.get("workdir") or "").strip()
    folder_low = Path(workdir_raw).name.lower() if workdir_raw else ""

    matched: dict[str, Any] | None = None
    try:
        items = creators.list_creators(niche)
        for c in items:
            c_slug = str(c.get("slug") or "").strip().lower()
            if slug and c_slug == slug:
                matched = c
                break
        if not matched and folder_low:
            for c in items:
                c_slug = str(c.get("slug") or "").strip().lower()
                if c_slug and (folder_low == c_slug or folder_low.startswith(f"{c_slug}-")):
                    matched = c
                    break
        if not matched and name_hint:
            for c in items:
                if str(c.get("name") or "").strip().lower() == name_hint.lower():
                    matched = c
                    break
    except Exception:
        matched = None

    socials: dict[str, str] = {}
    if matched:
        raw_soc = matched.get("socials") if isinstance(matched.get("socials"), dict) else {}
        for k in ("youtube", "instagram", "tiktok", "facebook"):
            if raw_soc.get(k):
                socials[k] = str(raw_soc[k]).strip()
        if not socials.get("youtube") and matched.get("handle"):
            socials["youtube"] = str(matched["handle"]).strip()
        name = name_hint or str(matched.get("name") or "").strip()
    else:
        name = name_hint
    return name, socials


def build_credit_line(niche: str, item: dict[str, Any], platform: str) -> str:
    """Format attribution credit matching prepare_upload.py."""
    name, socials = _resolve_creator_entry(niche, item)
    if not name:
        return ""
    raw_handle = socials.get(platform) or ""
    handle = raw_handle.strip()
    if handle and not handle.startswith("@") and not handle.startswith("http"):
        handle = f"@{handle}"
    if platform == "youtube":
        yt_h = socials.get("youtube") or ""
        if yt_h and not yt_h.startswith("@") and not yt_h.startswith("http"):
            yt_h = f"@{yt_h}"
        return f"Sc: YouTube {name} ({yt_h})" if yt_h else f"Sc: YouTube {name}"
    if platform == "instagram":
        return f"Sc: YouTube {name} | IG {handle}" if handle else f"Sc: YouTube {name}"
    if platform == "tiktok":
        return f"Sc: YouTube {name} | TikTok {handle}" if handle else f"Sc: YouTube {name}"
    if platform == "facebook":
        return f"Sc: YouTube {name} | FB {handle}" if handle else f"Sc: YouTube {name}"
    return f"Sc: YouTube {name}"


def build_platform_credits(niche: str, item: dict[str, Any]) -> dict[str, str]:
    return {
        plat: build_credit_line(niche, item, plat)
        for plat in ("youtube", "facebook", "instagram", "tiktok")
    }


def _build_platform_caption(niche: str, content: dict[str, Any], platform: str) -> tuple[str, str, list[str]]:
    brand_tag = "#nukilpodcast" if niche == "podcast" else "#nukilgaming"
    media_type = str(content.get("media_type") or (content.get("clip") or {}).get("media_type") or "video")
    is_photo = media_type in ("photo", "carousel")
    raw_title = str(content.get("title_hook") or content.get("headline") or f"Nukil {niche.title()}").strip()
    title = raw_title
    if platform == "youtube":
        if not is_photo and "#shorts" not in raw_title.lower() and len(raw_title) + 8 <= 100:
            title = f"{raw_title} #shorts"
        else:
            title = raw_title[:100]

    caption_body = str(content.get("caption") or "").strip()
    sc_line = "" if "sc:" in caption_body.lower() else build_credit_line(niche, content, platform)

    raw_tags = list(content.get("hashtags") or [brand_tag])
    platform_drop = {"#fyp", "#shorts", "#reels", "#foryou", "#viral"}
    max_hashtags = 5
    tags: list[str] = []
    seen: set[str] = set()
    for t in raw_tags:
        clean = str(t).strip()
        if not clean:
            continue
        if not clean.startswith("#"):
            clean = "#" + clean
        low = clean.lower()
        if low in platform_drop or low in seen:
            continue
        seen.add(low)
        tags.append(clean)
    if brand_tag not in seen:
        tags.insert(0, brand_tag)
    if is_photo:
        platform_tag = "#fyp" if platform == "tiktok" else ""
    else:
        platform_tag = (
            "#shorts"
            if platform == "youtube"
            else "#reels"
            if platform in ("facebook", "instagram")
            else "#fyp"
            if platform == "tiktok"
            else ""
        )
    tags = tags[: max_hashtags - (1 if platform_tag else 0)]
    if platform_tag:
        tags.append(platform_tag)

    parts = [p for p in (caption_body, sc_line, " ".join(tags)) if p]
    description = "\n\n".join(parts)
    return title, description, [t.lstrip("#") for t in tags]


def _resolve_photo_frame_source(
    workdir: Path,
    source_url: str,
    clips: list[dict[str, Any]],
    abs_ts: float,
    log_cb: LogFn,
    job_id: str | None = None,
) -> tuple[str, float]:
    """Locate a local video file covering abs_ts (full source, existing clip raw, or cached 4s snip)."""
    abs_ts = max(0.0, float(abs_ts))
    full_src = workdir / "source" / "source.mp4"
    if full_src.exists() and full_src.stat().st_size > 0:
        return str(full_src), abs_ts

    clips_dir = workdir / "clips"
    for c in clips:
        cid = str(c.get("id") or "")
        if not cid:
            continue
        raw_p = clips_dir / f"{cid}_raw.mp4"
        if not raw_p.exists() or raw_p.stat().st_size <= 0:
            continue
        try:
            s0 = int(c.get("s0") if c.get("s0") is not None else max(0, int(float(c["start"])) - 3))
            e0 = int(float(c["end"])) + 3
        except Exception:
            continue
        if s0 + 0.2 <= abs_ts <= e0 - 0.2:
            return str(raw_p), round(abs_ts - s0, 2)

    snips_dir = workdir / "photos" / "snips"
    snips_dir.mkdir(parents=True, exist_ok=True)
    # 4-second buckets so -0.5s/+0.5s nudges reuse the cached snip instantly
    bucket = max(0, (int(abs_ts) // 4) * 4)
    snip_s0 = max(0, bucket - 1)
    snip_e0 = bucket + 5
    snip_path = snips_dir / f"s_{snip_s0}_{snip_e0}.mp4"
    if snip_path.exists() and snip_path.stat().st_size > 0:
        return str(snip_path), round(max(0.0, abs_ts - snip_s0), 2)

    log_cb(f"Mengunduh frame video {snip_s0}s–{snip_e0}s untuk foto...", "info")
    yt_cmd = _ytdlp_cmd("--force-overwrites")
    if settings.cookies_path.exists():
        yt_cmd += ["--cookies", str(settings.cookies_path)]
    yt_cmd += [
        "--download-sections", f"*{snip_s0}-{snip_e0}",
        "--force-keyframes-at-cuts",
        "--downloader-args", "ffmpeg_i:-reconnect 1 -reconnect_streamed 1 -reconnect_delay_max 5",
        "-f", "bestvideo[height<=1080][protocol^=m3u8][vcodec^=avc]/best[height<=1080][protocol^=m3u8][vcodec^=avc]/best[height<=1080][protocol^=m3u8]/bestvideo[height<=1080][vcodec^=avc]",
        "-o", str(snip_path),
        source_url,
    ]
    code = _stream_cmd(yt_cmd, log_cb, job_id=job_id)
    if code != 0 or not snip_path.exists():
        raise RuntimeError(f"Gagal mengunduh potongan frame ({snip_s0}s-{snip_e0}s) untuk foto.")
    return str(snip_path), round(max(0.0, abs_ts - snip_s0), 2)


def _save_photos_meta(out_dir: Path, photos: list[dict[str, Any]]) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "photos_meta.json").write_text(
        json.dumps(photos, indent=2, ensure_ascii=False), encoding="utf-8"
    )


def render_photo_post(
    job: dict[str, Any],
    photo_post: dict[str, Any],
    log_cb: LogFn,
    job_id: str | None = None,
) -> dict[str, Any]:
    """Render single or carousel 1080x1350 JPG slides via photo_render.py (settings.video_python)."""
    niche = str(job["niche"])
    workdir = Path(str(job["workdir"]))
    out_dir = workdir / "out"
    out_dir.mkdir(parents=True, exist_ok=True)
    photos_dir = workdir / "photos"
    photos_dir.mkdir(parents=True, exist_ok=True)
    source_url = str(photo_post.get("source_url") or job.get("source_url") or "")
    existing_clips = list(job.get("clips") or [])

    photo_id = str(photo_post.get("id") or f"photo{len(job.get('photos') or []) + 1:02d}")
    style = str(photo_post.get("style") or "hot_take").lower()
    raw_slides = list(photo_post.get("slides") or [])
    if not raw_slides:
        raise ValueError("Daftar slide foto kosong.")

    spec_slides: list[dict[str, Any]] = []
    norm_slides: list[dict[str, Any]] = []
    for s in raw_slides[:10]:
        ts = float(s.get("ts") or 0.0)
        vpath, rel_ts = _resolve_photo_frame_source(workdir, source_url, existing_clips, ts, log_cb, job_id=job_id)
        slide_spec: dict[str, Any] = {
            "ts": round(ts, 2),
            "ts2": None,
            "video_path": vpath,
            "rel_ts": rel_ts,
            "badge": str(s.get("badge") or "").strip(),
            "headline": str(s.get("headline") or "").strip(),
            "highlight": str(s.get("highlight") or "").strip(),
            "body": str(s.get("body") or "").strip(),
            "speaker": str(s.get("speaker") or photo_post.get("speaker") or "").strip(),
        }
        ts2_raw = s.get("ts2")
        if style == "versus" and ts2_raw is not None and str(ts2_raw).strip() != "":
            ts2 = float(ts2_raw)
            vpath2, rel_ts2 = _resolve_photo_frame_source(workdir, source_url, existing_clips, ts2, log_cb, job_id=job_id)
            slide_spec["ts2"] = round(ts2, 2)
            slide_spec["video_path_2"] = vpath2
            slide_spec["rel_ts_2"] = rel_ts2

        spec_slides.append(slide_spec)
        norm_slides.append(
            {
                "ts": slide_spec["ts"],
                "ts2": slide_spec["ts2"],
                "badge": slide_spec["badge"],
                "headline": slide_spec["headline"],
                "highlight": slide_spec["highlight"],
                "body": slide_spec["body"],
                "speaker": slide_spec["speaker"],
            }
        )

    spec_path = photos_dir / f"{photo_id}_spec.json"
    spec_payload = {
        "id": photo_id,
        "niche": niche,
        "style": style,
        "skills_dir": settings.skills_dir,
        "speaker": str(photo_post.get("speaker") or ""),
        "slides": spec_slides,
    }
    spec_path.write_text(json.dumps(spec_payload, indent=2, ensure_ascii=False), encoding="utf-8")

    renderer = Path(__file__).resolve().parent / "photo_render.py"
    res = subprocess.run(
        [settings.video_python, str(renderer), "--spec", str(spec_path), "--out-dir", str(out_dir)],
        capture_output=True,
        text=True,
        timeout=120,
    )
    if res.returncode != 0:
        raise RuntimeError(f"photo_render gagal: {(res.stderr or res.stdout).strip()[:400]}")

    parsed = _parse_json_output(res.stdout)
    files = list(parsed.get("files") or [])
    if not files:
        raise RuntimeError("photo_render tidak menghasilkan file JPG.")

    media_type = "carousel" if len(files) > 1 else "photo"
    mode = "carousel" if len(files) > 1 else "single"
    brand_tag = "#nukilpodcast" if niche == "podcast" else "#nukilgaming"
    raw_tags = photo_post.get("hashtags") or [brand_tag]
    if isinstance(raw_tags, str):
        raw_tags = [t.strip() for t in raw_tags.split() if t.strip()]

    rev = int(photo_post.get("rev") or 1)
    first_headline = norm_slides[0].get("headline") or ""
    item: dict[str, Any] = {
        "id": photo_id,
        "media_type": media_type,
        "mode": mode,
        "style": style,
        "file": files[0],
        "thumb": files[0],
        "files": files,
        "slides": norm_slides,
        "headline": str(photo_post.get("headline") or first_headline).strip(),
        "title_hook": str(photo_post.get("title_hook") or first_headline or photo_id).strip()[:92],
        "pinned_comment": str(photo_post.get("pinned_comment") or "").strip(),
        "caption": str(photo_post.get("caption") or "").strip(),
        "hashtags": list(raw_tags),
        "speaker": str(photo_post.get("speaker") or "").strip(),
        "platforms": ["facebook", "instagram", "tiktok"],
        "source_url": source_url,
        "creator_slug": str(photo_post.get("creator_slug") or job.get("creator_slug") or ""),
        "creator_name": str(photo_post.get("creator_name") or ""),
        "reason": str(photo_post.get("reason") or ""),
        "duration": 0,
        "layout": style,
        "rev": rev,
    }
    item["platform_credits"] = build_platform_credits(niche, item)

    cur_photos = [p for p in list(job.get("photos") or []) if str(p.get("id")) != photo_id]
    cur_photos.append(item)
    _save_photos_meta(out_dir, cur_photos)
    db.update_job(str(job["id"]), photos=cur_photos)
    db.sync_content_from_clip(str(job["id"]), item)
    return item


def generate_job_photo(
    job: dict[str, Any],
    mode_pref: str = "auto",
    style_pref: str = "auto",
    instruction: str = "",
    log_cb: LogFn = lambda m, l="info": None,
) -> dict[str, Any]:
    """Ask LLM to plan (or skip) a photo post from an existing job transcript and render if suitable."""
    job_id = str(job["id"])
    niche = str(job["niche"])
    workdir_str = str(job.get("workdir") or "")
    if not workdir_str:
        raise FileNotFoundError("Workdir job belum tersedia.")
    workdir = Path(workdir_str)
    transcript_path = _find_transcript(workdir)
    if not transcript_path:
        raise FileNotFoundError("Transkrip belum tersedia untuk job ini.")

    segments_text = _format_segments(transcript_path)
    video_title = str(job.get("video_title") or "")
    creator_name = str(job.get("creator_slug") or "")
    if job.get("clips"):
        creator_name = str(job["clips"][0].get("creator_name") or creator_name)

    log_cb(f"Menganalisa konten foto (mode={mode_pref}, style={style_pref})...", "info")
    plan, tokens, model = llm.plan_photo_post(
        niche=niche,
        segments_text=segments_text,
        video_title=video_title,
        creator_name=creator_name,
        mode_pref=mode_pref,
        style_pref=style_pref,
        instruction=instruction,
    )
    new_tokens = int(job.get("tokens_used") or 0) + tokens
    analysis = {
        "suitable": bool(plan.get("suitable")),
        "mode": str(plan.get("mode") or "none"),
        "style": str(plan.get("style") or ""),
        "reason": str(plan.get("reason") or ""),
    }
    db.update_job(job_id, photo_analysis=analysis, tokens_used=new_tokens)

    photo_post = plan.get("photo_post")
    if not analysis["suitable"] or not isinstance(photo_post, dict) or not photo_post.get("slides"):
        log_cb(f"Skip foto ({model}): {analysis['reason'] or 'kurang cocok'}", "info")
        return {"rendered": False, "photo_analysis": analysis, "tokens_used": new_tokens}

    existing_photos = list(job.get("photos") or [])
    nums = [
        int(m.group(1))
        for p in existing_photos
        for m in [re.search(r"(\d+)$", str(p.get("id") or ""))]
        if m
    ]
    next_id = f"photo{(max(nums) if nums else 0) + 1:02d}"
    post_in = {
        **photo_post,
        "id": next_id,
        "mode": analysis["mode"],
        "style": str(photo_post.get("style") or analysis["style"] or "hot_take"),
        "speaker": str(photo_post.get("speaker") or creator_name),
        "creator_slug": str(job.get("creator_slug") or ""),
        "creator_name": creator_name,
        "source_url": str(job.get("source_url") or ""),
        "reason": analysis["reason"],
    }
    rendered = render_photo_post({**job, "photos": existing_photos}, post_in, log_cb, job_id=job_id)
    log_cb(f"SUKSES generate foto {rendered['id']} ({model}, {tokens} token).", "info")
    return {"rendered": True, "photo": rendered, "photo_analysis": analysis, "tokens_used": new_tokens}


def rerender_photo_post(
    job: dict[str, Any],
    photo_id: str,
    updated_photo: dict[str, Any],
    log_cb: LogFn,
) -> dict[str, Any]:
    existing_photos = list(job.get("photos") or [])
    old = next((p for p in existing_photos if str(p.get("id")) == photo_id), None)
    merged = {**(old or {}), **updated_photo, "id": photo_id, "rev": int((old or {}).get("rev") or 1) + 1}
    log_cb(f"Re-render foto {photo_id} (rev {merged['rev']})...", "info")
    rendered = render_photo_post({**job, "photos": existing_photos}, merged, log_cb, job_id=str(job["id"]))
    log_cb(f"SUKSES re-render foto {photo_id}.", "info")
    return rendered


def add_extra_video_clip(
    job: dict[str, Any],
    instruction: str,
    log_cb: LogFn,
    progress_cb: ProgressFn,
) -> dict[str, Any]:
    """Pick, slice, and render 1 NEW non-overlapping video clip on an existing job."""
    job_id = str(job["id"])
    niche = str(job["niche"])
    workdir_str = str(job.get("workdir") or "")
    if not workdir_str:
        raise FileNotFoundError("Workdir job belum tersedia.")
    workdir = Path(workdir_str)
    out_dir = workdir / "out"
    out_dir.mkdir(parents=True, exist_ok=True)
    clips_dir = workdir / "clips"
    clips_dir.mkdir(parents=True, exist_ok=True)
    transcript_path = _find_transcript(workdir)
    if not transcript_path:
        raise FileNotFoundError("Transkrip belum tersedia untuk job ini.")

    existing_clips = list(job.get("clips") or [])
    nums = [
        int(m.group(1))
        for c in existing_clips
        for m in [re.search(r"(\d+)$", str(c.get("id") or ""))]
        if m
    ]
    new_cid = f"clip{(max(nums) if nums else 0) + 1:02d}"
    opts = job.get("options") or {}
    use_cold_open = bool(opts.get("cold_open", True))
    video_title = str(job.get("video_title") or "")
    creator_name = str(existing_clips[0].get("creator_name") if existing_clips else job.get("creator_slug") or "")
    creator_slug = str(job.get("creator_slug") or "")
    url = str(job["source_url"])

    progress_cb("select_extra_clip", 25)
    log_cb(f"Memilih 1 klip baru ({new_cid}) via {settings.llm_model}...", "info")
    segments_text = _format_segments(transcript_path)
    new_clip, toks, used_model = llm.pick_extra_clip(
        niche=niche,
        segments_text=segments_text,
        video_title=video_title,
        creator_name=creator_name,
        existing_clips=existing_clips,
        use_cold_open=use_cold_open,
        instruction=instruction,
    )
    total_tokens = int(job.get("tokens_used") or 0) + toks
    new_clip["id"] = new_cid
    new_clip["platforms"] = ["tiktok", "youtube", "facebook", "instagram"]
    new_clip["layout"] = str(new_clip.get("layout") or ("face" if niche == "podcast" else "split"))
    log_cb(f"LLM ({used_model}) memilih {new_cid}: {new_clip['start']}s–{new_clip['end']}s ({toks} token).", "info")

    # Proofread
    progress_cb("proofread", 45)
    scripts_dir = settings.niche_scripts_dir(niche)
    fix_script = scripts_dir / "fix_words.py"
    c_start = float(new_clip["start"])
    c_end = float(new_clip["end"])
    edits_path = clips_dir / f"{new_cid}_edits.json"
    out_words = clips_dir / f"{new_cid}_words.json"
    dump_res = subprocess.run(
        [settings.video_python, str(fix_script), "dump", "--transcript", str(transcript_path), "--start", str(c_start), "--end", str(c_end)],
        capture_output=True, text=True, check=False,
    )
    edits: dict[str, str] = {}
    if dump_res.returncode == 0 and dump_res.stdout.strip():
        try:
            edits, p_toks, p_model = llm.proofread_words(niche, dump_res.stdout)
            total_tokens += p_toks
            log_cb(f"Proofread {new_cid} ({p_model}): {len(edits)} koreksi.", "info")
        except Exception as exc:
            log_cb(f"Warn proofread {new_cid}: {exc}", "warn")
    edits_path.write_text(json.dumps(edits, indent=2, ensure_ascii=False), encoding="utf-8")
    subprocess.run(
        [settings.video_python, str(fix_script), "apply", "--transcript", str(transcript_path),
         "--start", str(c_start), "--end", str(c_end),
         "--edits", str(edits_path), "--out", str(out_words)],
        capture_output=True, text=True, check=True,
    )

    # Slice (reuse full source if present)
    progress_cb("slice", 60)
    src_mp4 = workdir / "source" / "source.mp4"
    if src_mp4.exists() and src_mp4.stat().st_size > 0:
        sliced = {"clip": new_clip, "id": new_cid, "s0": 0, "rel_start": c_start, "rel_end": c_end, "raw_path": src_mp4}
    else:
        log_cb(f"Mengunduh potongan video {new_cid}...", "info")
        sliced = _download_slices(url, workdir, [new_clip], log_cb, job_id=job_id)[0]

    # Render
    progress_cb("render", 78)
    render_script = scripts_dir / "render_clip.py"
    out_mp4 = out_dir / f"{new_cid}.mp4"
    rcmd = [
        settings.video_python, str(render_script),
        "--video", str(sliced["raw_path"]),
        "--words", str(out_words),
        "--out", str(out_mp4),
        "--start", str(sliced["rel_start"]),
        "--end", str(sliced["rel_end"]),
        "--layout", new_clip["layout"],
        "--transcript-offset", str(sliced["s0"]),
    ]
    if new_clip.get("headline"):
        rcmd += ["--headline", str(new_clip["headline"])]
    hs = new_clip.get("hook_start")
    he = new_clip.get("hook_end")
    if use_cold_open and hs is not None and he is not None:
        rcmd += ["--hook-start", str(float(hs) - sliced["s0"]), "--hook-end", str(float(he) - sliced["s0"])]
    code = _stream_cmd(rcmd, log_cb, job_id=job_id)
    if code != 0 or not out_mp4.exists():
        raise RuntimeError(f"Render gagal untuk {new_cid} (exit {code}).")

    thumb_name = f"{new_cid}_thumb.jpg"
    thumb_path = out_dir / thumb_name
    if not thumb_path.exists():
        subprocess.run(
            ["ffmpeg", "-y", "-loglevel", "error", "-ss", "0.5", "-i", str(out_mp4), "-frames:v", "1", "-q:v", "2", str(thumb_path)],
            check=False,
        )

    sched = _make_default_schedules(niche, len(existing_clips) + 1)[-1]
    meta_item: dict[str, Any] = {
        "id": new_cid,
        "media_type": "video",
        "file": f"{new_cid}.mp4",
        "thumb": thumb_name if thumb_path.exists() else "",
        "duration": round(_probe_duration(out_mp4) or (c_end - c_start), 1),
        "layout": new_clip["layout"],
        "headline": str(new_clip.get("headline") or ""),
        "title_hook": str(new_clip.get("title_hook") or new_clip.get("headline") or new_cid),
        "alt_title_hook": str(new_clip.get("alt_title_hook") or "").strip()[:92],
        "pinned_comment": str(new_clip.get("pinned_comment") or "").strip(),
        "caption": str(new_clip.get("caption") or ""),
        "hashtags": list(new_clip.get("hashtags") or [f"#nukil{niche}"]),
        "platforms": ["tiktok", "youtube", "facebook", "instagram"],
        "creator_slug": creator_slug,
        "creator_name": creator_name,
        "schedule": sched,
        "source_url": url,
        "reason": str(new_clip.get("reason") or ""),
        "start": c_start,
        "end": c_end,
        "s0": int(sliced["s0"]),
        "hook_start": float(hs) if (use_cold_open and hs is not None) else None,
        "hook_end": float(he) if (use_cold_open and he is not None) else None,
        "render_opts": dict(DEFAULT_RENDER_OPTS),
        "rev": 1,
    }
    updated_clips = existing_clips + [meta_item]
    (clips_dir / "clips.json").write_text(json.dumps(updated_clips, indent=2, ensure_ascii=False), encoding="utf-8")
    (out_dir / "meta.json").write_text(json.dumps(updated_clips, indent=2, ensure_ascii=False), encoding="utf-8")
    regenerate_captions(niche, out_dir, log_cb)
    log_cb(f"SUKSES tambah klip video {new_cid}.", "info")
    return {"clips": updated_clips, "new_clip": meta_item, "tokens_used": total_tokens}


def publish_single_content(
    content: dict[str, Any],
    platforms: list[str],
    log_cb: LogFn,
) -> dict[str, Any]:
    """Publish 1 saved/scheduled content item sequentially to selected platforms."""
    niche = str(content["niche"])
    workdir = Path(content["workdir"])
    out_dir = workdir / "out"
    media_type = str(content.get("media_type") or (content.get("clip") or {}).get("media_type") or "video")
    is_photo = media_type in ("photo", "carousel")
    clip_obj = content.get("clip") or {}
    if is_photo:
        raw_files = list(clip_obj.get("files") or [content["file"]])
        image_paths = [out_dir / str(fn) for fn in raw_files if fn]
        if not any(p.exists() for p in image_paths):
            raise FileNotFoundError(f"File foto tidak ditemukan di {out_dir}")
        mp4_path = image_paths[0]
    else:
        image_paths = []
        mp4_path = out_dir / str(content["file"])
        if not mp4_path.exists():
            raise FileNotFoundError(f"File video tidak ditemukan: {mp4_path}")

    thumb_name = str(content.get("thumb") or "").strip()
    thumb_path = out_dir / thumb_name if thumb_name else None
    scripts_dir = settings.niche_scripts_dir(niche)
    category_id = "24" if niche == "podcast" else "20"

    existing_results = dict(content.get("publish_results") or {})
    errors: list[str] = []
    all_ok = True

    for plat in platforms:
        if plat not in ("youtube", "facebook", "instagram", "tiktok"):
            continue
        title, description, tags = _build_platform_caption(niche, content, plat)
        log_cb(f"Publish {content['id']} ({content['clip_id']}) [{media_type}] ke {plat.upper()}...", "info")

        if is_photo:
            if plat == "facebook":
                try:
                    res_fb = instagram.publish_fb_photo(
                        niche=niche,
                        image_paths=image_paths,
                        caption=description or title,
                        log_cb=log_cb,
                    )
                    url = str(res_fb.get("url") or "")
                    pid = str(res_fb.get("id") or "")
                    log_cb(f"SUKSES publish FB PHOTO: {url or pid or 'ok'}", "info")
                    existing_results["facebook"] = {
                        "ok": True,
                        "method": "api",
                        "id": pid,
                        "url": url,
                        "published_at": db.now_iso(),
                    }
                except Exception as exc:
                    msg = str(exc)
                    log_cb(f"GAGAL publish facebook foto: {msg}", "error")
                    existing_results["facebook"] = {"ok": False, "error": msg, "published_at": db.now_iso()}
                    errors.append(f"facebook: {msg}")
                    all_ok = False
                continue

            if plat == "instagram":
                try:
                    base_url = settings.public_base_url.rstrip("/")
                    image_urls = [
                        f"{base_url}/api/public/media/{media_sign.sign_media_token(str(content['id']), p.name)}/{p.name}"
                        for p in image_paths
                        if p.exists()
                    ]
                    res_ig = instagram.publish_ig_photo(
                        niche=niche,
                        image_urls=image_urls,
                        caption=description or title,
                        log_cb=log_cb,
                    )
                    url = str(res_ig.get("url") or "")
                    mid = str(res_ig.get("id") or "")
                    log_cb(f"SUKSES publish IG {media_type.upper()}: {url or mid or 'ok'}", "info")
                    existing_results["instagram"] = {
                        "ok": True,
                        "method": "api",
                        "id": mid,
                        "url": url,
                        "published_at": db.now_iso(),
                    }
                except Exception as exc:
                    msg = str(exc)
                    log_cb(f"GAGAL publish instagram foto: {msg}", "error")
                    existing_results["instagram"] = {"ok": False, "error": msg, "published_at": db.now_iso()}
                    errors.append(f"instagram: {msg}")
                    all_ok = False
                continue

            msg = f"Auto-publish API {plat.upper()} hanya mendukung video MP4. Gunakan Download ZIP + Publish Manual untuk foto."
            log_cb(f"GAGAL publish {plat}: {msg}", "error")
            existing_results[plat] = {"ok": False, "error": msg, "published_at": db.now_iso()}
            errors.append(f"{plat}: {msg}")
            all_ok = False
            continue

        if plat == "instagram":
            try:
                res_ig = instagram.publish_reel(
                    niche=niche,
                    video_path=mp4_path,
                    caption=description or title,
                    log_cb=log_cb,
                )
                url = str(res_ig.get("url") or "")
                vid_id = str(res_ig.get("id") or "")
                log_cb(f"SUKSES publish INSTAGRAM: {url or vid_id or 'ok'}", "info")
                existing_results["instagram"] = {
                    "ok": True,
                    "method": "api",
                    "id": vid_id,
                    "url": url,
                    "published_at": db.now_iso(),
                }
            except Exception as exc:
                msg = str(exc)
                log_cb(f"GAGAL publish instagram: {msg}", "error")
                existing_results["instagram"] = {"ok": False, "error": msg, "published_at": db.now_iso()}
                errors.append(f"instagram: {msg}")
                all_ok = False
            continue

        if plat == "tiktok":
            try:
                ci = tiktok.query_creator_info(niche)
                opts = list(ci.get("privacy_level_options") or [])
                privacy = "PUBLIC_TO_EVERYONE" if "PUBLIC_TO_EVERYONE" in opts else (opts[0] if opts else "SELF_ONLY")
                pub = tiktok.publish_video_direct(
                    niche=niche,
                    video_path=mp4_path,
                    title=description or title,
                    privacy_level=privacy,
                    allow_comment=not bool(ci.get("comment_disabled")),
                    allow_duet=False,
                    allow_stitch=False,
                )
                publish_id = str(pub.get("publish_id") or "")
                tt_status = "PROCESSING_UPLOAD"
                post_url = ""
                for _ in range(6):
                    time.sleep(3)
                    try:
                        st = tiktok.fetch_publish_status(niche, publish_id)
                        tt_status = str(st.get("status") or tt_status)
                        post_ids = st.get("publicaly_available_post_id") or []
                        if post_ids and ci.get("creator_username"):
                            post_url = f"https://www.tiktok.com/@{ci['creator_username']}/video/{post_ids[0]}"
                        if tt_status in ("PUBLISH_COMPLETE", "FAILED"):
                            break
                    except Exception:
                        break
                if tt_status == "FAILED":
                    raise RuntimeError("TikTok mengembalikan status FAILED saat memproses video.")
                log_cb(f"SUKSES publish TIKTOK ({tt_status}): {post_url or publish_id}", "info")
                existing_results["tiktok"] = {
                    "ok": True,
                    "method": "api",
                    "id": publish_id,
                    "url": post_url,
                    "status": tt_status,
                    "published_at": db.now_iso(),
                }
            except Exception as exc:
                msg = str(exc)
                log_cb(f"GAGAL publish tiktok: {msg}", "error")
                existing_results["tiktok"] = {"ok": False, "error": msg, "published_at": db.now_iso()}
                errors.append(f"tiktok: {msg}")
                all_ok = False
            continue

        if plat == "youtube":
            script = scripts_dir / "youtube_upload.mjs"
            cmd = [
                "node", str(script), "upload",
                "--file", str(mp4_path),
                "--title", title,
                "--description", description,
                "--tags", ",".join(tags),
                "--category", category_id,
                "--privacy", "public",
                "--made-for-kids", "false",
            ]
            if thumb_path and thumb_path.exists():
                cmd += ["--thumbnail", str(thumb_path)]
        else:
            script = scripts_dir / "facebook_upload.mjs"
            cmd = [
                "node", str(script), "upload",
                "--file", str(mp4_path),
                "--title", title,
                "--description", description,
                "--state", "PUBLISHED",
            ]

        if not script.exists():
            msg = f"Script upload tidak ditemukan: {script}"
            log_cb(msg, "error")
            existing_results[plat] = {"ok": False, "error": msg, "published_at": db.now_iso()}
            errors.append(f"{plat}: {msg}")
            all_ok = False
            continue

        try:
            res = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
        except Exception as exc:
            msg = str(exc)
            log_cb(f"ERROR publish {plat}: {msg}", "error")
            existing_results[plat] = {"ok": False, "error": msg, "published_at": db.now_iso()}
            errors.append(f"{plat}: {msg}")
            all_ok = False
            continue

        if res.returncode != 0:
            detail = (res.stderr or res.stdout or f"exit {res.returncode}").strip()
            err_obj = _parse_json_output(detail)
            err_msg = str(err_obj.get("error") or detail[:400])
            log_cb(f"GAGAL publish {plat}: {err_msg}", "error")
            existing_results[plat] = {"ok": False, "error": err_msg, "published_at": db.now_iso()}
            errors.append(f"{plat}: {err_msg}")
            all_ok = False
            continue

        parsed = _parse_json_output(res.stdout)
        vid_id = str(parsed.get("videoId") or parsed.get("id") or "")
        url = str(parsed.get("url") or parsed.get("permalink_url") or "")
        if not url and plat == "youtube" and vid_id:
            url = f"https://youtube.com/shorts/{vid_id}"
        log_cb(f"SUKSES publish {plat.upper()}: {url or vid_id or 'ok'}", "info")
        existing_results[plat] = {
            "ok": True,
            "method": "api",
            "id": vid_id,
            "url": url,
            "published_at": db.now_iso(),
        }

    icon = "✅" if all_ok else "⚠️"
    summary_lines = [
        f"{icon} Publish {content.get('title_hook') or content['clip_id']} ({niche})"
    ]
    for p in platforms:
        r = existing_results.get(p) or {}
        if r.get("ok"):
            summary_lines.append(f"- {p.upper()}: {r.get('url') or 'OK'}")
        else:
            summary_lines.append(f"- {p.upper()}: GAGAL ({r.get('error', '')[:120]})")
    _notify_telegram("\n".join(summary_lines))

    return {
        "results": existing_results,
        "all_ok": all_ok,
        "error": "; ".join(errors),
    }
