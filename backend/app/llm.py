from __future__ import annotations

import json
import re
import time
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


def chat_json(
    system_prompt: str,
    user_prompt: str,
    max_tokens: int = 1800,
    temperature: float = 0.35,
) -> tuple[Any, int, str]:
    """Panggil NBytes OpenAI-compatible API dengan fallback model otomatis."""
    if not settings.llm_api_key:
        raise RuntimeError("LLM_API_KEY belum diisi di .env")

    endpoint = f"{settings.llm_base_url.rstrip('/')}/chat/completions"
    headers = {
        "Authorization": f"Bearer {settings.llm_api_key}",
        "Content-Type": "application/json",
    }

    models = [settings.llm_model]
    if settings.llm_fallback_model and settings.llm_fallback_model != settings.llm_model:
        models.append(settings.llm_fallback_model)

    last_err: Exception | None = None
    for model in models:
        payload = {
            "model": model,
            "temperature": temperature,
            "max_tokens": max_tokens,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
        }
        try:
            with httpx.Client(timeout=75.0, follow_redirects=True) as client:
                resp = client.post(endpoint, headers=headers, json=payload)
            if resp.status_code in (429, 500, 502, 503, 504):
                last_err = RuntimeError(f"Model {model} HTTP {resp.status_code}: {resp.text[:240]}")
                continue
            resp.raise_for_status()
            data = resp.json()
            content = data["choices"][0]["message"]["content"]
            usage = data.get("usage") or {}
            tokens = int(usage.get("total_tokens") or (usage.get("prompt_tokens", 0) + usage.get("completion_tokens", 0)))
            return _extract_json(content), tokens, model
        except Exception as exc:
            last_err = exc
            continue

    raise RuntimeError(f"Semua model LLM gagal: {last_err}")


def test_connection() -> dict[str, Any]:
    if not settings.llm_api_key:
        return {"ok": False, "error": "LLM_API_KEY belum diisi di .env"}
    t0 = time.monotonic()
    try:
        parsed, tokens, model = chat_json(
            "Reply strictly with JSON: {\"ok\": true}",
            "ping",
            max_tokens=30,
            temperature=0.0,
        )
        ms = int((time.monotonic() - t0) * 1000)
        return {"ok": bool(parsed), "model": model, "latency_ms": ms, "tokens": tokens}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


def pick_clips(
    niche: str,
    segments_text: str,
    video_title: str,
    creator_name: str,
    max_clips: int = 2,
    use_cold_open: bool = True,
) -> tuple[list[dict[str, Any]], int, str]:
    brand_tag = "#nukilpodcast" if niche == "podcast" else "#nukilgaming"
    layout_default = "face" if niche == "podcast" else "split"

    system_prompt = (
        "Kamu adalah editor senior video pendek viral Indonesia (TikTok, YouTube Shorts, IG/FB Reels). "
        "Tugasmu memilih momen A+ paling kuat dengan retensi tinggi dan membalas HANYA array JSON valid."
    )
    user_prompt = f"""
Niche: Nukil {niche.title()}
Judul Sumber: {video_title}
Kreator: {creator_name}
Target Jumlah Klip: 1 sampai {max_clips} klip terbaik yang tidak tumpang tindih. Jangan memaksa {max_clips} jika hanya 1 momen benar-benar kuat.

Aturan Retention v2 (WAJIB):
1. Durasi ideal 20-38 detik (maks 55 detik hanya jika tensi cerita terus naik tanpa jeda kosong).
2. Mulai tepat di kalimat pemicu konflik/emosi/punchline — potong sapaan & intro kosong.
3. "headline" (muncul 2.6s awal, huruf besar, maks 38 karakter) WAJIB ANTI-SPOILER (memicu penasaran/emosi, JANGAN bocorkan jawaban/ending).
4. "title_hook" (<= 88 karakter) punchy untuk judul YT Shorts.
5. "caption" singkat relatable dan WAJIB diakhiri 1 pertanyaan pendek pemicu debat/komentar penonton. JANGAN tulis baris Sc: atau @handle (akan ditambahkan otomatis).
6. "hashtags": 4-5 tag relevan huruf kecil termasuk "{brand_tag}". JANGAN masukkan #fyp, #shorts, #reels.
7. {"Opsional isi hook_start & hook_end (durasi 1.5-2.2 detik di DALAM rentang start..end) untuk cold-open teaser bila puncak reaksi ada di tengah/akhir; jika tidak perlu isi null." if use_cold_open else "Set hook_start: null dan hook_end: null."}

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
    "caption": "Kalimat hook singkat. Menurut kalian gimana?",
    "hashtags": ["{brand_tag}", "#topik1", "#topik2", "#topik3"],
    "layout": "{layout_default}",
    "reason": "Alasan singkat kenapa momen ini A+"
  }}
]

Transkrip kandidat (dengan timestamp detik absolut):
{segments_text[:18000]}
""".strip()

    parsed, tokens, model = chat_json(system_prompt, user_prompt, max_tokens=2000, temperature=0.4)
    if not isinstance(parsed, list) or not parsed:
        raise RuntimeError("Output LLM bukan array klip valid.")
    return parsed[:max_clips], tokens, model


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

    parsed, tokens, model = chat_json(system_prompt, user_prompt, max_tokens=900, temperature=0.1)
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
3. Jika user meminta momen berbeda / geser timing, PILIH timestamp absolut yang BENAR-BENAR ada di daftar segmen transkrip kandidat di bawah (JANGAN mengarang detik di luar transkrip). Durasi ideal 20-38 detik.
4. "headline": huruf besar, <= 38 karakter, ANTI-SPOILER (memancing penasaran/konflik).
5. "title_hook": <= 88 karakter, punchy.
6. "caption": singkat relatable, akhiri dengan 1 pertanyaan pemicu debat/komentar. JANGAN tulis baris Sc: atau @handle.
7. "hashtags": 4-5 tag relevan huruf kecil termasuk "{brand_tag}" (tanpa #fyp/#shorts/#reels).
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

    parsed, tokens, model = chat_json(system_prompt, user_prompt, max_tokens=2000, temperature=0.35)
    if not isinstance(parsed, dict) or not isinstance(parsed.get("clip"), dict):
        raise RuntimeError("Output AI improve tidak valid.")
    return parsed, tokens, model
