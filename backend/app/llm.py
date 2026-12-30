from __future__ import annotations

import json
import re
import time
from collections.abc import Callable
from typing import Any

import httpx

from .config import settings


def _extract_json(text: str) -> Any:
    """Ambil JSON valid dari balasan LLM (tahan terhadap markdown code fence)."""
    cleaned = text.strip()
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", cleaned)
    if fence:
        cleaned = fence.group(1).strip()
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        for opener, closer in (("[", "]"), ("{", "}")):
            s = cleaned.find(opener)
            e = cleaned.rfind(closer)
            if s != -1 and e > s:
                return json.loads(cleaned[s : e + 1])
        raise


def _build_candidates() -> list[tuple[str, str, str, str]]:
    """Urutan (provider_label, base_url, api_key, model) untuk failover otomatis."""
    out: list[tuple[str, str, str, str]] = []
    if settings.llm_api_key.strip() and settings.llm_base_url.strip():
        base = settings.llm_base_url.strip().rstrip("/")
        key = settings.llm_api_key.strip()
        if settings.llm_model.strip():
            out.append(("NBytes", base, key, settings.llm_model.strip()))
        fb = settings.llm_fallback_model.strip()
        if fb == "deepseek-v4.1-flash-fast-hemat":
            fb = "deepseek-v4.1-flash-1214-hemat"
        if fb and fb != settings.llm_model.strip():
            out.append(("NBytes", base, key, fb))
    if settings.llm_backup_api_key.strip() and settings.llm_backup_base_url.strip():
        base = settings.llm_backup_base_url.strip().rstrip("/")
        key = settings.llm_backup_api_key.strip()
        if settings.llm_backup_model.strip():
            out.append(("KoboiLLM", base, key, settings.llm_backup_model.strip()))
        fb = settings.llm_backup_fallback_model.strip()
        if fb and fb != settings.llm_backup_model.strip():
            out.append(("KoboiLLM", base, key, fb))
    return out


def _call_provider_json(
    provider: str,
    base_url: str,
    api_key: str,
    model: str,
    system_prompt: str,
    user_prompt: str,
    max_tokens: int = 4096,
    temperature: float = 0.35,
    timeout: float = 90.0,
) -> tuple[Any, int, str]:
    endpoint = f"{base_url.rstrip('/')}/chat/completions"
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    is_nbytes = "nbytes" in base_url.lower()
    effective_max_tokens = max(max_tokens, 8192) if (is_nbytes and max_tokens >= 2048) else max_tokens
    payload: dict[str, Any] = {
        "model": model,
        "temperature": temperature,
        "max_tokens": effective_max_tokens,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
    }
    if is_nbytes:
        payload["reasoning_effort"] = "low"

    with httpx.Client(timeout=timeout, follow_redirects=True) as client:
        for attempt in range(2):
            resp = client.post(endpoint, headers=headers, json=payload)
            for _ in range(2):
                if resp.status_code != 400:
                    break
                low = resp.text.lower()
                if "reasoning" in low and "reasoning_effort" in payload:
                    payload.pop("reasoning_effort", None)
                    resp = client.post(endpoint, headers=headers, json=payload)
                elif "temperature" in low and "temperature" in payload:
                    payload.pop("temperature", None)
                    resp = client.post(endpoint, headers=headers, json=payload)
                else:
                    break
            if resp.status_code in (429, 500, 502, 503, 504):
                raise RuntimeError(f"HTTP {resp.status_code} {resp.text[:160]}")
            resp.raise_for_status()
            data = resp.json()
            choice = data["choices"][0]
            finish_reason = choice.get("finish_reason") or ""
            msg = choice["message"]
            content = (msg.get("content") or "").strip()
            reasoning_len = len(msg.get("reasoning_content") or "")
            if content:
                break
            if attempt == 0:
                if finish_reason == "length":
                    payload["max_tokens"] = max(effective_max_tokens, 10240)
                continue
            raise RuntimeError(
                f"content kosong (finish_reason={finish_reason}, reasoning_len={reasoning_len})"
            )
    usage = data.get("usage") or {}
    tokens = int(usage.get("total_tokens") or (usage.get("prompt_tokens", 0) + usage.get("completion_tokens", 0)))
    return _extract_json(content), tokens, f"{provider}/{model}"


def _is_valid_clip_item(item: Any) -> bool:
    if not isinstance(item, dict):
        return False
    try:
        float(item["start"])
        float(item["end"])
        return True
    except (KeyError, TypeError, ValueError):
        return False


def _normalize_clip_list(parsed: Any) -> list[dict[str, Any]]:
    """Accept raw array, wrapped dict (clips/items/moments/data/results), or single clip dict."""
    if isinstance(parsed, list):
        return [it for it in parsed if _is_valid_clip_item(it)]
    if isinstance(parsed, dict):
        for key in ("clips", "items", "moments", "data", "results"):
            val = parsed.get(key)
            if isinstance(val, list):
                valid = [it for it in val if _is_valid_clip_item(it)]
                if valid:
                    return valid
        if _is_valid_clip_item(parsed):
            return [parsed]
    return []


def chat_json(
    system_prompt: str,
    user_prompt: str,
    max_tokens: int = 4096,
    temperature: float = 0.35,
    validator: Callable[[Any], bool] | None = None,
    warn_cb: Callable[[str], None] | None = None,
) -> tuple[Any, int, str]:
    """Panggil NBytes lalu failover otomatis ke KoboiLLM bila gagal atau format tidak valid."""
    candidates = _build_candidates()
    if not candidates:
        raise RuntimeError("LLM_API_KEY maupun LLM_BACKUP_API_KEY belum diisi di .env")

    errors: list[str] = []
    total = len(candidates)
    for idx, (provider, base_url, api_key, model) in enumerate(candidates):
        try:
            parsed, tokens, label = _call_provider_json(
                provider=provider,
                base_url=base_url,
                api_key=api_key,
                model=model,
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                max_tokens=max_tokens,
                temperature=temperature,
            )
            if validator is not None and not validator(parsed):
                snippet = json.dumps(parsed, ensure_ascii=False)[:140]
                err_msg = f"{provider}/{model}: format tidak valid ({type(parsed).__name__}: {snippet})"
                errors.append(err_msg)
                if warn_cb and idx < total - 1:
                    warn_cb(f"LLM failover: {err_msg}")
                continue
            return parsed, tokens, label
        except Exception as exc:
            err_msg = f"{provider}/{model}: {exc}"
            errors.append(err_msg)
            if warn_cb and idx < total - 1:
                warn_cb(f"LLM failover: {err_msg}")
            continue

    raise RuntimeError("Semua model LLM gagal: " + " | ".join(errors))


def _ping_single(provider: str, base_url: str, api_key: str, model: str) -> dict[str, Any]:
    t0 = time.monotonic()
    try:
        parsed, tokens, label = _call_provider_json(
            provider=provider,
            base_url=base_url,
            api_key=api_key,
            model=model,
            system_prompt='Reply strictly with JSON: {"ok": true}',
            user_prompt="ping",
            max_tokens=200,
            temperature=0.0,
            timeout=30.0,
        )
        ms = int((time.monotonic() - t0) * 1000)
        return {
            "provider": provider,
            "model": model,
            "label": label,
            "ok": bool(parsed),
            "latency_ms": ms,
            "tokens": tokens,
        }
    except Exception as exc:
        return {
            "provider": provider,
            "model": model,
            "label": f"{provider}/{model}",
            "ok": False,
            "error": str(exc)[:220],
        }


def test_connection() -> dict[str, Any]:
    candidates = _build_candidates()
    if not candidates:
        return {"ok": False, "error": "LLM_API_KEY maupun LLM_BACKUP_API_KEY belum diisi di .env", "providers": []}

    seen_providers: set[str] = set()
    targets: list[tuple[str, str, str, str]] = []
    for item in candidates:
        if item[0] not in seen_providers:
            seen_providers.add(item[0])
            targets.append(item)

    results = [_ping_single(*t) for t in targets]
    first_ok = next((r for r in results if r.get("ok")), None)
    if first_ok:
        return {
            "ok": True,
            "model": first_ok["label"],
            "latency_ms": first_ok["latency_ms"],
            "tokens": first_ok["tokens"],
            "providers": results,
        }
    err_summary = " | ".join(f"{r['provider']}: {r.get('error', 'gagal')}" for r in results)
    return {"ok": False, "error": err_summary, "providers": results}


def _clip_story_rules(niche: str) -> str:
    if niche == "gaming":
        return (
            "- **1 KLIP = 1 MOMEN / 1 KEJADIAN / 1 ROUND UTUH (WAJIB)**: Dilarang keras menggabungkan 2 momen/kejadian/round/jumpscare terpisah dalam 1 klip. "
            "Jika 1 kejadian/round selesai cepat (mis. 15–22 detik), potong di situ — JANGAN dipanjangkan sampai masuk round/kejadian berikutnya.\n"
            "- **WAJIB TUNTAS (ANTI POTONG TENGAH)**: Mulai tepat di awal kalimat/aksi pemicu (potong intro kosong, jangan mulai di tengah kalimat), "
            "akhiri HANYA setelah reaksi/kejadian tuntas dan potong tepat sebelum transisi ke round/topik lain. Jika momen masih menggantung di ujung window transkrip, SKIP kandidat itu.\n"
            "- **Durasi fleksibel**: ideal **15–45 detik** (maks ~55 detik hanya jika 1 kejadian/round yang sama terus menegang tanpa jeda kosong). Prioritas keutuhan 1 momen > angka durasi."
        )
    return (
        "- **1 KLIP = 1 TOPIK / 1 CERITA UTUH (WAJIB)**: Dilarang keras menggabungkan 2 topik obrolan berbeda dalam 1 klip. "
        "Fokus pada 1 argumen/cerita/punchline utuh.\n"
        "- **WAJIB TUNTAS (ANTI POTONG TENGAH OBROLAN)**: Mulai tepat di awal kalimat pembuka/pemicu topik (potong sapaan/basa-basi kosong, jangan mulai di tengah kalimat). "
        'Akhiri HANYA setelah kalimat, punchline, atau kesimpulan topik benar-benar selesai — potong tepat di jeda sebelum pindah ke topik lain (mis. sebelum *"nah sekarang..."*, *"lanjut..."*, *"oke..."*). '
        "Jika obrolan masih terpotong ujung window transkrip, SKIP kandidat itu.\n"
        "- **Durasi fleksibel**: ideal **25–65 detik** (boleh sampai ~75 detik jika 1 cerita/poin memang baru tuntas di situ tanpa jeda kosong; "
        "jika 1 topik <25 detik tapi sudah tuntas penuh, potong di situ). Prioritas keutuhan 1 topik > angka durasi."
    )


def _hook_copy_rules() -> str:
    return (
        '- "headline" (muncul 2.6s awal, HURUF BESAR, maks 38 karakter): WAJIB open-loop curiosity hook '
        "yang menahan jawaban, identitas, atau ending supaya penonton penasaran sampai akhir. "
        "DILARANG membocorkan punchline, hasil akhir, atau identitas kejutan.\n"
        '- "title_hook" & "alt_title_hook" (<= 88 karakter): WAJIB anti-spoiler dan open-loop pemicu retensi sampai akhir — '
        "bangun konteks/konflik lalu tahan klimaksnya agar penonton wajib tonton sampai habis (hindari judul yang sudah membocorkan ending)."
    )


def pick_clips(
    niche: str,
    segments_text: str,
    video_title: str,
    creator_name: str,
    max_clips: int = 2,
    use_cold_open: bool = True,
    warn_cb: Callable[[str], None] | None = None,
) -> tuple[list[dict[str, Any]], int, str]:
    brand_tag = "#nukilpodcast" if niche == "podcast" else "#nukilgaming"
    layout_default = "face" if niche == "podcast" else "split"
    story_rules = _clip_story_rules(niche)

    system_prompt = (
        "Kamu adalah editor senior video pendek viral Indonesia (TikTok, YouTube Shorts, IG/FB Reels). "
        "Tugasmu memilih momen A+ paling kuat dengan retensi tinggi dan membalas HANYA array JSON valid."
    )
    user_prompt = f"""
Niche: Nukil {niche.title()}
Judul Sumber: {video_title}
Kreator: {creator_name}
Target Jumlah Klip: WAJIB pilih TEPAT {max_clips} klip terbaik dari kandidat/segmen BERBEDA yang tidak tumpang tindih. Hanya boleh kurang dari {max_clips} jika jumlah kandidat transkrip yang tersedia memang kurang dari {max_clips}. DILARANG mengembalikan 1 klip saja bila tersedia >= {max_clips} kandidat berbeda, dan DILARANG balas array kosong [].

Aturan Keutuhan Cerita (WAJIB):
{story_rules}

Aturan Retention & Copy (WAJIB):
{_hook_copy_rules()}
1. "pinned_comment": 1 kalimat komentar pertama pemicu debat/pilihan A vs B untuk di-pin.
5. "caption" singkat relatable dan WAJIB diakhiri 1 pertanyaan pendek pemicu debat/komentar penonton. JANGAN tulis baris Sc: atau @handle (akan ditambahkan otomatis).
6. "hashtags": 3-4 tag relevan huruf kecil termasuk "{brand_tag}". JANGAN masukkan #fyp, #shorts, #reels (total akhir maksimal 5 hashtag setelah tag platform ditambahkan).
7. {"Opsional isi hook_start & hook_end (durasi 1.5-2.2 detik di DALAM rentang start..end, wajib dari momen/topik yang sama) untuk cold-open teaser bila puncak reaksi ada di tengah/akhir; jika tidak perlu isi null." if use_cold_open else "Set hook_start: null dan hook_end: null."}

Format output JSON array:
[
  {{
    "id": "clip01",
    "start": 125.0,
    "end": 156.0,
    "hook_start": null,
    "hook_end": null,
    "headline": "TERNYATA INI ALASANNYA?!",
    "title_hook": "Judul singkat memancing rasa penasaran",
    "alt_title_hook": "Judul alternatif B dengan sudut konflik berbeda",
    "pinned_comment": "Kalian tim A atau tim B? Tulis alasan singkat!",
    "caption": "Kalimat hook singkat. Menurut kalian gimana?",
    "hashtags": ["{brand_tag}", "#topik1", "#topik2", "#topik3"],
    "layout": "{layout_default}",
    "reason": "Alasan singkat kenapa momen ini A+"
  }}
]

Transkrip kandidat (dengan timestamp detik absolut):
{segments_text[:18000]}
""".strip()

    parsed, tokens, model = chat_json(
        system_prompt,
        user_prompt,
        max_tokens=4096,
        temperature=0.4,
        validator=lambda p: bool(_normalize_clip_list(p)),
        warn_cb=warn_cb,
    )
    clips = _normalize_clip_list(parsed)
    if not clips:
        raise RuntimeError("Output LLM bukan array klip valid.")
    return clips[:max_clips], tokens, model


def generate_ab_hooks(
    niche: str,
    title_hook: str,
    headline: str,
    caption: str,
) -> tuple[dict[str, str], int, str]:
    brand = "Nukil Podcast" if niche == "podcast" else "Nukil Gaming"
    system_prompt = (
        f"Kamu adalah editor retention short-form Indonesia untuk {brand}. "
        "Buat 1 alternatif judul B anti-spoiler dan 1 komentar pin A vs B pemicu debat. "
        "Balas HANYA JSON valid."
    )
    user_prompt = f"""
Niche: {brand}
Judul Utama (A): {title_hook}
Headline: {headline}
Caption: {caption}

Aturan:
- "alt_title_hook": <= 85 karakter, angle berbeda dari Judul A, wajib ANTI-SPOILER dan open-loop pemicu rasa penasaran sampai akhir (jangan bocorkan jawaban, identitas, atau ending).
- "pinned_comment": 1 kalimat santai pemicu komentar dengan pilihan A vs B atau pertanyaan opini yang gampang dijawab.

Balas HANYA JSON:
{{"alt_title_hook": "...", "pinned_comment": "..."}}
""".strip()
    parsed, tokens, model = chat_json(system_prompt, user_prompt, max_tokens=600, temperature=0.5)
    if not isinstance(parsed, dict):
        raise RuntimeError("Output generator A/B hook tidak valid.")
    return (
        {
            "alt_title_hook": str(parsed.get("alt_title_hook") or "").strip()[:92],
            "pinned_comment": str(parsed.get("pinned_comment") or "").strip(),
        },
        tokens,
        model,
    )


def proofread_words(niche: str, words_dump_text: str) -> tuple[dict[str, str], int, str]:
    domain_hint = (
        "istilah podcast/bisnis/sosmed seperti mindset, privilege, burnout, toxic, red flag, storytelling, cancel culture"
        if niche == "podcast"
        else "istilah gaming seperti clutch, savage, maniac, banned, nerf, buff, jumpscare, rage quit, troll, comeback, AFK, GG"
    )
    system_prompt = (
        "Kamu adalah proofreader subtitle Indonesia untuk Whisper. "
        "Balas HANYA object JSON berisi pasangan indeks kata -> kata perbaikan, misal {\"4\": \"mindset\", \"12\": \"Windah\"}. "
        "Jika tidak ada typo, balas {}."
    )
    user_prompt = f"""
Perbaiki HANYA typo jelas, salah eja nama orang/tokoh/tim, atau {domain_hint}.
JANGAN terjemahkan kata bahasa Inggris ke bahasa Indonesia.
JANGAN ubah kata yang sudah benar.

Daftar kata berindeks:
{words_dump_text[:12000]}
""".strip()

    parsed, tokens, model = chat_json(system_prompt, user_prompt, max_tokens=4096, temperature=0.1)
    if not isinstance(parsed, dict):
        return {}, tokens, model
    return {str(k): str(v) for k, v in parsed.items() if str(v).strip()}, tokens, model


def improve_clip(
    niche: str,
    clip_meta: dict[str, Any],
    instruction: str,
    words_dump_text: str = "",
    segments_text: str = "",
) -> tuple[dict[str, Any], int, str]:
    brand_tag = "#nukilpodcast" if niche == "podcast" else "#nukilgaming"
    layout_default = "face" if niche == "podcast" else "split"
    story_rules = _clip_story_rules(niche)

    system_prompt = (
        "Kamu adalah editor senior video pendek viral Indonesia (TikTok, YouTube Shorts, IG/FB Reels). "
        "Revisi klip yang sudah jadi sesuai instruksi user dan balas HANYA object JSON valid."
    )
    user_prompt = f"""
Niche: Nukil {niche.title()}
Instruksi revisi dari user: "{instruction}"

Metadata klip saat ini (JSON):
{json.dumps(clip_meta, indent=2, ensure_ascii=False)}

Aturan WAJIB:
1. Terapkan instruksi user secara presisi.
2. "needs_rerender": set false HANYA jika yang berubah murni metadata teks (title_hook, caption, hashtags, schedule).
   Set true jika mengubah headline, start, end, hook_start, hook_end, layout, render_opts, atau word_edits.
3. Jika user meminta momen berbeda / geser timing, PILIH timestamp absolut yang BENAR-BENAR ada di daftar segmen transkrip kandidat di bawah (JANGAN mengarang detik di luar transkrip). Pastikan tetap memenuhi aturan keutuhan cerita berikut:
{story_rules}
4. "headline": huruf besar, <= 38 karakter, open-loop curiosity hook yang menahan jawaban/identitas/ending supaya penonton penasaran sampai akhir (DILARANG bocorkan punchline/ending/identitas kejutan).
5. "title_hook": <= 88 karakter, punchy, anti-spoiler dan open-loop — bangun konteks/konflik lalu tahan klimaksnya agar penonton wajib tonton sampai habis.
6. "caption": singkat relatable, akhiri dengan 1 pertanyaan pemicu debat/komentar. JANGAN tulis baris Sc: atau @handle.
7. "hashtags": 3-4 tag relevan huruf kecil termasuk "{brand_tag}" (tanpa #fyp/#shorts/#reels; total akhir maksimal 5 hashtag setelah tag platform ditambahkan).
8. "layout": salah satu dari "face", "split", "blur", "center" (default {layout_default}).
9. "render_opts": object boolean dengan key "jump_cut", "punch_zoom", "audio_polish", "progress_bar".
10. "word_edits": object JSON pasangan indeks -> kata perbaikan dari daftar kata berindeks saat ini (kosongkan {{}} jika tidak perlu mengubah subtitle atau jika timing start/end berubah).

Balas HANYA format JSON berikut:
{{
  "summary": "Ringkasan singkat perubahan dalam Bahasa Indonesia",
  "needs_rerender": true,
  "clip": {{
    "start": 125.0,
    "end": 154.0,
    "hook_start": null,
    "hook_end": null,
    "headline": "TEKS BARU ANTI-SPOILER",
    "title_hook": "Judul baru <= 88 karakter",
    "caption": "Caption baru diakhiri pertanyaan komentar?",
    "hashtags": ["{brand_tag}", "#topik1", "#topik2"],
    "layout": "{layout_default}",
    "render_opts": {{"jump_cut": true, "punch_zoom": true, "audio_polish": true, "progress_bar": true}}
  }},
  "word_edits": {{}}
}}

Kata subtitle saat ini:
{words_dump_text[:6000] if words_dump_text else "(tidak tersedia)"}

Transkrip kandidat lengkap (timestamp detik absolut):
{segments_text[:14000] if segments_text else "(tidak tersedia)"}
""".strip()

    parsed, tokens, model = chat_json(system_prompt, user_prompt, max_tokens=4096, temperature=0.35)
    if not isinstance(parsed, dict) or not isinstance(parsed.get("clip"), dict):
        raise RuntimeError("Output AI improve tidak valid.")
    return parsed, tokens, model


def _fmt_wib_hour(iso_str: str) -> str:
    if not iso_str:
        return "-"
    try:
        import datetime as dt

        s = iso_str.replace("Z", "+00:00")
        if s.endswith("+0000"):
            s = s[:-5] + "+00:00"
        d = dt.datetime.fromisoformat(s)
        if d.tzinfo is None:
            d = d.replace(tzinfo=dt.timezone.utc)
        wib = d.astimezone(dt.timezone(dt.timedelta(hours=7)))
        return wib.strftime("%Y-%m-%d %H:%M WIB")
    except Exception:
        return iso_str[:16]


def _extract_source_credit(caption: str) -> str:
    for line in (caption or "").splitlines():
        st = line.strip()
        if st.lower().startswith("sc:"):
            return st[:90]
    return ""


def analyze_account_performance(niche: str, analytics_data: dict[str, Any]) -> tuple[dict[str, Any], int, str]:
    brand = "Nukil Podcast" if niche == "podcast" else "Nukil Gaming"
    platforms = analytics_data.get("platforms") or {}
    videos = list(analytics_data.get("videos") or [])

    # Pilih sampel kompak agar hemat token: top 12 (views/likes) + 8 terbaru + 5 terendah
    selected_ids: set[str] = set()
    sampled: list[dict[str, Any]] = []

    def add_items(items: list[dict[str, Any]], limit: int) -> None:
        count = 0
        for it in items:
            key = f"{it.get('platform')}:{it.get('id')}"
            if key in selected_ids:
                continue
            selected_ids.add(key)
            sampled.append(it)
            count += 1
            if count >= limit:
                break

    by_perf = sorted(
        videos,
        key=lambda v: (int(v.get("views") or 0), int(v.get("likes") or 0), int(v.get("comments") or 0)),
        reverse=True,
    )
    by_new = sorted(videos, key=lambda v: str(v.get("published_at") or ""), reverse=True)
    with_views = [v for v in videos if v.get("views") is not None]
    by_low = sorted(with_views, key=lambda v: (int(v.get("views") or 0), int(v.get("likes") or 0)))

    add_items(by_perf, 12)
    add_items(by_new, 8)
    add_items(by_low, 5)

    platform_lines = []
    for pname in ("youtube", "facebook", "instagram", "tiktok"):
        p = platforms.get(pname) or {}
        if not p.get("connected"):
            platform_lines.append(f"- {pname.upper()}: belum terhubung")
            continue
        if p.get("error"):
            platform_lines.append(f"- {pname.upper()}: error ({p.get('error')})")
            continue
        platform_lines.append(
            f"- {pname.upper()} ({p.get('handle') or p.get('account_name')}): "
            f"followers={p.get('followers')}, total_views={p.get('total_views')}, "
            f"video_count={p.get('video_count')}, recent_likes={p.get('recent_likes')}, "
            f"recent_comments={p.get('recent_comments')}, avg_views={p.get('avg_views')}"
        )

    video_lines = []
    for v in sampled:
        src = _extract_source_credit(str(v.get("caption") or ""))
        src_part = f" | {src}" if src else ""
        views_val = "N/A" if v.get("views") is None else str(v.get("views"))
        eng_val = "N/A" if v.get("engagement_rate") is None else f"{v.get('engagement_rate')}%"
        dur_val = f"{v.get('duration_sec')}s" if v.get("duration_sec") else "-"
        video_lines.append(
            f"[{v.get('platform')}] {str(v.get('title') or '')[:85]} | "
            f"views={views_val} likes={v.get('likes', 0)} comments={v.get('comments', 0)} "
            f"eng={eng_val} dur={dur_val} at={_fmt_wib_hour(str(v.get('published_at') or ''))}{src_part}"
        )

    system_prompt = (
        f"Kamu adalah konsultan growth short-form video Indonesia (YouTube Shorts, Facebook Reels, "
        f"Instagram Reels, TikTok) untuk brand {brand}. "
        f"Analisa harus jujur, tajam, spesifik berdasarkan angka nyata, bukan basa-basi. "
        f"Balas HANYA JSON valid."
    )
    user_prompt = f"""
Brand: {brand} ({niche})
Ringkasan Platform:
{chr(10).join(platform_lines)}

Sampel Performa Video ({len(sampled)} dari total {len(videos)} konten terbaru):
{chr(10).join(video_lines) if video_lines else "(belum ada data video)"}

Catatan: Gunakan hanya angka yang tersedia di data di atas (jika ada metrik bernilai "-", artinya belum tersedia dari API — jangan mengarang angka).

Balas HANYA JSON valid dengan struktur persis ini (Bahasa Indonesia):
{{
  "score": 75,
  "grade_label": "Tumbuh Cepat",
  "summary": "Ringkasan lugas 2-3 kalimat berbasis angka nyata.",
  "top_patterns": ["Pola pemenang 1 dengan bukti angka/kreator/judul", "Pola 2", "Pola 3"],
  "weak_points": ["Kelemahan 1 + langkah perbaikan konkret", "Kelemahan 2"],
  "best_posting_times": ["HH:MM-HH:MM WIB (alasan singkat berdasarkan data)", "Slot kedua"],
  "next_ideas": [
    {{"title": "Ide hook/judul konkret 1", "angle": "Alasan singkat kenapa berpotensi viral"}},
    {{"title": "Ide hook/judul konkret 2", "angle": "Alasan singkat kenapa berpotensi viral"}},
    {{"title": "Ide hook/judul konkret 3", "angle": "Alasan singkat kenapa berpotensi viral"}}
  ],
  "platform_tips": {{
    "youtube": "Saran spesifik YouTube Shorts",
    "facebook": "Saran spesifik Facebook Reels",
    "instagram": "Saran spesifik Instagram Reels",
    "tiktok": "Saran spesifik TikTok"
  }}
}}
""".strip()

    parsed, tokens, model = chat_json(system_prompt, user_prompt, max_tokens=4096, temperature=0.35)
    if not isinstance(parsed, dict):
        raise RuntimeError("Output analisa AI tidak valid.")
    return parsed, tokens, model


def pick_clips_and_photo(
    niche: str,
    segments_text: str,
    video_title: str,
    creator_name: str,
    max_clips: int = 2,
    use_cold_open: bool = True,
    warn_cb: Callable[[str], None] | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any], int, str]:
    """Select video clips AND evaluate whether this video suits a single/carousel photo post in 1 LLM call."""
    brand_tag = "#nukilpodcast" if niche == "podcast" else "#nukilgaming"
    layout_default = "face" if niche == "podcast" else "split"
    story_rules = _clip_story_rules(niche)

    system_prompt = (
        "Kamu adalah editor senior konten short-form & editorial feed Indonesia "
        "(YouTube Shorts, Reels, TikTok, FB/IG Feed Photo). "
        "Dalam 1 respons JSON valid, pilih klip video A+ SEKALIGUS nilai apakah video ini cocok "
        "dijadikan konten foto (Single atau Carousel)."
    )
    user_prompt = f"""
Niche: Nukil {niche.title()}
Judul Sumber: {video_title}
Kreator: {creator_name}
Target Jumlah Klip Video: WAJIB pilih TEPAT {max_clips} klip terbaik dari kandidat/segmen BERBEDA yang tidak tumpang tindih. Hanya boleh kurang dari {max_clips} jika jumlah kandidat transkrip memang kurang dari {max_clips}. DILARANG mengembalikan 1 klip saja bila tersedia >= {max_clips} kandidat berbeda.

ATURAN KLIP VIDEO (WAJIB):
{story_rules}
{_hook_copy_rules()}
1. "pinned_comment": 1 kalimat pemicu debat A vs B.
4. "caption": singkat relatable diakhiri pertanyaan komentar. JANGAN tulis Sc: atau @handle.
5. "hashtags": 3-4 tag relevan huruf kecil termasuk "{brand_tag}" (TANPA #fyp, #shorts, #reels).
6. {"Opsional isi hook_start & hook_end (1.5-2.2 detik di dalam start..end, wajib dari momen/topik yang sama); jika tidak perlu isi null." if use_cold_open else "Set hook_start: null dan hook_end: null."}

ATURAN ANALISA KONTEN FOTO (JANGAN MEMAKSA!):
- Nilai jujur apakah isi transkrip kuat dibaca sebagai foto 4:5 (FB/IG/TikTok Photo).
- Jika momen hanya kuat karena intonasi/aksi cepat video/audio tanpa poin/quote/kronologi tajam:
  set "suitable": false, "mode": "none", "photo_post": null, tulis alasan singkat di "reason".
- Jika cocok 1 gambar tajam ("mode": "single"): pilih style "hot_take", "news", "quote", "versus", atau "reaction" (1 slide; untuk "versus" boleh isi "ts2").
- Jika cocok 4-5 slide swipeable ("mode": "carousel"): pilih style "story", "listicle", atau "qa" (4-5 slide dengan timestamp "ts" BERBEDA sesuai kalimat aslinya).
- Setiap "ts" WAJIB angka detik absolut yang benar-benar ada di transkrip.
- "headline" tiap slide <= 52 char, "highlight" 1-3 kata PERSIS dari headline, "body" <= 110 char.
- "photo_post.hashtags": 3-4 tag base huruf kecil termasuk "{brand_tag}" (TANPA #fyp, #shorts, #reels).

Balas HANYA JSON object valid dengan struktur:
{{
  "clips": [
    {{
      "id": "clip01",
      "start": 125.0,
      "end": 156.0,
      "hook_start": null,
      "hook_end": null,
      "headline": "TERNYATA INI ALASANNYA?!",
      "title_hook": "Judul singkat anti-spoiler",
      "alt_title_hook": "Judul alternatif B",
      "pinned_comment": "Tim A atau tim B?",
      "caption": "Hook singkat. Menurut kalian gimana?",
      "hashtags": ["{brand_tag}", "#topik1", "#topik2"],
      "layout": "{layout_default}",
      "reason": "Alasan singkat"
    }}
  ],
  "photo_analysis": {{
    "suitable": true,
    "mode": "single",
    "style": "hot_take",
    "reason": "Alasan kenapa cocok jadi single/carousel (atau kenapa di-skip)",
    "photo_post": {{
      "title_hook": "Judul feed <= 85 karakter",
      "caption": "Caption singkat diakhiri pertanyaan debat?",
      "pinned_comment": "Setuju atau nggak?",
      "hashtags": ["{brand_tag}", "#topik1", "#topik2"],
      "speaker": "{creator_name}",
      "slides": [
        {{
          "ts": 130.0,
          "ts2": null,
          "badge": "HOT TAKE",
          "headline": "KUTIPAN ATAU FAKTA TAJAM?",
          "highlight": "TAJAM",
          "body": "Konteks singkat 1 kalimat.",
          "speaker": "{creator_name}"
        }}
      ]
    }}
  }}
}}

Transkrip kandidat (timestamp detik absolut):
{segments_text[:18000]}
""".strip()

    parsed, tokens, model = chat_json(
        system_prompt,
        user_prompt,
        max_tokens=4096,
        temperature=0.35,
        validator=lambda p: isinstance(p, dict) and bool(_normalize_clip_list(p.get("clips"))),
        warn_cb=warn_cb,
    )
    if not isinstance(parsed, dict):
        raise RuntimeError("Output LLM bukan object clips+photo valid.")
    raw_clips = _normalize_clip_list(parsed.get("clips"))
    if not raw_clips:
        raise RuntimeError("Output LLM tidak berisi array klip valid.")
    analysis = parsed.get("photo_analysis")
    if not isinstance(analysis, dict):
        analysis = {"suitable": False, "mode": "none", "style": "", "reason": "Analisa foto kosong.", "photo_post": None}
    return raw_clips[:max_clips], analysis, tokens, model


def plan_photo_post(
    niche: str,
    segments_text: str,
    video_title: str,
    creator_name: str,
    mode_pref: str = "auto",
    style_pref: str = "auto",
    instruction: str = "",
) -> tuple[dict[str, Any], int, str]:
    """Plan a standalone single or carousel editorial photo post from an existing transcript."""
    brand_tag = "#nukilpodcast" if niche == "podcast" else "#nukilgaming"
    mode_rule = (
        'Nilai jujur: pilih "single", "carousel", atau "none" (jika memang kurang cocok jadi foto).'
        if mode_pref == "auto"
        else f'User meminta mode "{mode_pref}". Set "suitable": true, "mode": "{mode_pref}".'
    )
    style_rule = (
        "Pilih style paling kuat: single (hot_take/news/quote/versus/reaction) atau carousel (story/listicle/qa)."
        if style_pref == "auto"
        else f'Gunakan style "{style_pref}".'
    )
    extra = f'\nInstruksi tambahan user: "{instruction.strip()}"' if instruction.strip() else ""

    system_prompt = (
        "Kamu adalah art director & editor konten foto viral Indonesia (Facebook Feed, IG Feed/Carousel, TikTok Photo). "
        "Balas HANYA object JSON valid."
    )
    user_prompt = f"""
Niche: Nukil {niche.title()}
Judul Sumber: {video_title}
Kreator: {creator_name}
{mode_rule}
{style_rule}{extra}

Aturan WAJIB:
1. "ts" tiap slide WAJIB angka detik absolut yang ada di transkrip (jangan mengarang timestamp).
2. Jika mode "single": buat tepat 1 slide (untuk style "versus", isi juga "ts2" dengan detik berbeda untuk panel ke-2).
3. Jika mode "carousel": buat 4-5 slide dengan "ts" BERBEDA sesuai kalimat tiap slide.
4. "headline" <= 52 karakter, punchy anti-spoiler; "highlight": 1-3 kata yang PERSIS ada di headline; "body" <= 110 karakter (boleh kosong untuk cover jika ingin bersih).
5. "caption": relatable, akhiri dengan pertanyaan debat A vs B. JANGAN tulis baris Sc: atau @handle.
6. "hashtags": 3-4 tag base huruf kecil termasuk "{brand_tag}" (TANPA #fyp, #shorts, #reels).

Format JSON:
{{
  "suitable": true,
  "mode": "single",
  "style": "hot_take",
  "reason": "Alasan singkat pemilihan format",
  "photo_post": {{
    "title_hook": "Judul feed <= 85 karakter",
    "caption": "Caption singkat diakhiri pertanyaan?",
    "pinned_comment": "Kalian setuju atau nggak?",
    "hashtags": ["{brand_tag}", "#topik1", "#topik2"],
    "speaker": "{creator_name}",
    "slides": [
      {{
        "ts": 130.0,
        "ts2": null,
        "badge": "HOT TAKE",
        "headline": "PERNYATAAN TAJAM YANG BIKIN KOMEN",
        "highlight": "TAJAM",
        "body": "Konteks singkat 1 kalimat.",
        "speaker": "{creator_name}"
      }}
    ]
  }}
}}

Transkrip kandidat (timestamp detik absolut):
{segments_text[:18000]}
""".strip()

    parsed, tokens, model = chat_json(system_prompt, user_prompt, max_tokens=3072, temperature=0.35)
    if not isinstance(parsed, dict):
        raise RuntimeError("Output analisa foto tidak valid.")
    return parsed, tokens, model


def pick_extra_clip(
    niche: str,
    segments_text: str,
    video_title: str,
    creator_name: str,
    existing_clips: list[dict[str, Any]],
    use_cold_open: bool = True,
    instruction: str = "",
) -> tuple[dict[str, Any], int, str]:
    """Pick 1 NEW non-overlapping video clip from an existing job transcript."""
    brand_tag = "#nukilpodcast" if niche == "podcast" else "#nukilgaming"
    layout_default = "face" if niche == "podcast" else "split"
    story_rules = _clip_story_rules(niche)
    existing_lines = [
        f"- {c.get('id')}: {c.get('start')}s - {c.get('end')}s ({c.get('title_hook') or c.get('headline') or ''})"
        for c in existing_clips
    ]
    existing_block = "\n".join(existing_lines) if existing_lines else "(belum ada)"
    extra = f'\nInstruksi tambahan user: "{instruction.strip()}"' if instruction.strip() else ""

    system_prompt = (
        "Kamu adalah editor senior video pendek viral Indonesia. "
        "Pilih tepat 1 momen BARU yang TIDAK tumpang tindih dengan klip yang sudah ada. "
        "Balas HANYA 1 object JSON valid."
    )
    user_prompt = f"""
Niche: Nukil {niche.title()}
Judul Sumber: {video_title}
Kreator: {creator_name}
Klip yang SUDAH ADA (WAJIB DIHINDARI agar tidak tumpang tindih):
{existing_block}{extra}

Aturan Keutuhan Cerita (WAJIB):
{story_rules}

Aturan Retention & Copy (WAJIB):
1. "start" dan "end" WAJIB di dalam rentang transkrip dan TIDAK overlap dengan klip existing di atas.
2. "headline" (huruf besar, <= 38 karakter) & "title_hook"/"alt_title_hook" (<= 88 karakter) WAJIB open-loop curiosity hook & ANTI-SPOILER: tahan jawaban/identitas/ending agar penonton wajib tonton sampai habis (jangan bocorkan klimaks/identitas kejutan).
3. "caption" singkat relatable diakhiri pertanyaan debat (TANPA Sc:/@handle).
4. "hashtags": 3-4 tag base huruf kecil termasuk "{brand_tag}" (TANPA #fyp, #shorts, #reels).
5. {"Opsional hook_start & hook_end (1.5-2.2s di dalam start..end, wajib dari momen/topik yang sama); null bila tidak perlu." if use_cold_open else "Set hook_start: null dan hook_end: null."}

Format JSON object:
{{
  "start": 210.0,
  "end": 242.0,
  "hook_start": null,
  "hook_end": null,
  "headline": "MOMEN BARU YANG BIKIN PENASARAN?",
  "title_hook": "Judul singkat anti-spoiler",
  "alt_title_hook": "Judul alternatif B",
  "pinned_comment": "Kalian tim A atau B?",
  "caption": "Hook singkat. Menurut kalian gimana?",
  "hashtags": ["{brand_tag}", "#topik1", "#topik2"],
  "layout": "{layout_default}",
  "reason": "Alasan singkat kenapa momen baru ini kuat"
}}

Transkrip kandidat (timestamp detik absolut):
{segments_text[:18000]}
""".strip()

    parsed, tokens, model = chat_json(system_prompt, user_prompt, max_tokens=2048, temperature=0.4)
    if not isinstance(parsed, dict) or "start" not in parsed or "end" not in parsed:
        raise RuntimeError("Output LLM untuk klip tambahan tidak valid.")
    return parsed, tokens, model
