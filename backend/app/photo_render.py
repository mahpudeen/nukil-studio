#!/usr/bin/env python3
"""Render editorial 4:5 (1080x1350) single & carousel photo posts using real video frames.

Executed with settings.video_python (which provides Pillow, OpenCV, and NumPy on both Mac & VPS).
Usage:
  python photo_render.py --spec /path/to/spec.json --out-dir /path/to/out
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont

W, H = 1080, 1350

FONT_CANDIDATES = [
    ("/System/Library/Fonts/Avenir Next.ttc", 8, 0),
    ("/System/Library/Fonts/Supplemental/Arial Bold.ttf", None, None),
    ("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", None, None),
    ("/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf", None, None),
]

BRAND = {
    "podcast": {
        "handle": "@nukilpodcast",
        "accent": (255, 138, 0, 255),
        "accent_bright": (255, 174, 51, 255),
        "accent_text": (11, 17, 30, 255),
        "logos": [
            "/home/ubuntu/nukil/branding/nukil-podcast-profile-1080x1080.png",
            "/Users/mahpudeen/Documents/video/podcast/branding/nukil-podcast-profile-1080x1080.png",
        ],
    },
    "gaming": {
        "handle": "@nukilgaming",
        "accent": (8, 232, 248, 255),
        "accent_bright": (76, 242, 255, 255),
        "accent_text": (11, 17, 30, 255),
        "logos": [
            "/home/ubuntu/nukil/branding/nukil-gaming-profile-1080x1080.png",
            "/Users/mahpudeen/Documents/video/gaming/branding/nukil-gaming-profile-1080x1080.png",
        ],
    },
}

DEFAULT_BADGES = {
    "hot_take": "HOT TAKE",
    "news": "FAKTA",
    "quote": "QUOTE",
    "versus": "VS DEBAT",
    "reaction": "POV",
    "story": "STORY",
    "listicle": "POIN",
    "qa": "Q&A",
}

NAVY_DARK = (11, 17, 30)
OFF_WHITE = (248, 250, 252, 255)
MUTED_WHITE = (226, 232, 240, 255)


def load_font(size: int, heavy: bool = True) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for path, heavy_idx, bold_idx in FONT_CANDIDATES:
        if os.path.exists(path):
            try:
                idx = heavy_idx if heavy else bold_idx
                if idx is not None:
                    return ImageFont.truetype(path, size, index=idx)
                return ImageFont.truetype(path, size)
            except Exception:
                continue
    return ImageFont.load_default()


def load_logo(niche: str, size: int = 58) -> Image.Image | None:
    cfg = BRAND.get(niche, BRAND["podcast"])
    for p in cfg["logos"]:
        if os.path.exists(p):
            try:
                img = Image.open(p).convert("RGBA").resize((size, size), Image.Resampling.LANCZOS)
                mask = Image.new("L", (size, size), 0)
                ImageDraw.Draw(mask).ellipse((0, 0, size - 1, size - 1), fill=255)
                out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
                out.paste(img, (0, 0), mask)
                return out
            except Exception:
                continue
    return None


def find_yunet(skills_dir: str, niche: str) -> str | None:
    candidates = [
        Path(skills_dir) / niche / "scripts" / "yunet.onnx",
        Path("/home/ubuntu/nukil/skills") / niche / "scripts" / "yunet.onnx",
        Path("/Users/mahpudeen/.gemini/config/skills") / niche / "scripts" / "yunet.onnx",
    ]
    for c in candidates:
        if c.exists():
            return str(c)
    return None


def create_face_detector(model_path: str | None):
    if not model_path or not hasattr(cv2, "FaceDetectorYN"):
        return None
    try:
        return cv2.FaceDetectorYN.create(model_path, "", (480, 270), 0.6)
    except Exception:
        return None


def detect_face_center(det, bgr: np.ndarray) -> tuple[float, float, float] | None:
    """Return normalized (cx, cy, score) of largest/most prominent face."""
    if det is None or bgr is None or bgr.size == 0:
        return None
    h, w = bgr.shape[:2]
    try:
        small = cv2.resize(bgr, (480, 270))
        det.setInputSize((480, 270))
        _, faces = det.detect(small)
        if faces is None or len(faces) == 0:
            return None
        best = max(faces, key=lambda f: float(f[2] * f[3]) * float(f[-1]))
        fx, fy, fw, fh = best[:4]
        conf = float(best[-1])
        cx = max(0.1, min(0.9, (fx + fw * 0.5) / 480.0))
        cy = max(0.1, min(0.9, (fy + fh * 0.5) / 270.0))
        return (cx, cy, conf)
    except Exception:
        return None


def extract_best_frame(
    video_path: str,
    rel_ts: float,
    det=None,
) -> tuple[Image.Image, tuple[float, float] | None]:
    """Sample 5 frames around rel_ts and pick the sharpest frame with a visible face."""
    if not video_path or not os.path.exists(video_path):
        fallback = Image.new("RGB", (W, H), NAVY_DARK)
        return fallback, None

    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        return Image.new("RGB", (W, H), NAVY_DARK), None

    try:
        fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        duration = (total_frames / fps) if (fps > 0 and total_frames > 0) else 0.0

        offsets = (-0.30, -0.15, 0.0, 0.15, 0.30)
        best_score = -1.0
        best_bgr = None
        best_face = None

        for off in offsets:
            t = max(0.0, float(rel_ts) + off)
            if duration > 0.2:
                t = min(max(0.0, duration - 0.1), t)
            cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000.0)
            ok, frame = cap.read()
            if not ok or frame is None:
                continue
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            sharp = float(cv2.Laplacian(gray, cv2.CV_64F).var())
            face = detect_face_center(det, frame)
            score = min(sharp, 1200.0) + (450.0 * face[2] if face else 0.0)
            if score > best_score:
                best_score = score
                best_bgr = frame
                best_face = (face[0], face[1]) if face else None

        if best_bgr is None:
            cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
            ok, frame = cap.read()
            if ok and frame is not None:
                best_bgr = frame
            else:
                return Image.new("RGB", (W, H), NAVY_DARK), None

        rgb = cv2.cvtColor(best_bgr, cv2.COLOR_BGR2RGB)
        return Image.fromarray(rgb), best_face
    finally:
        cap.release()


def smart_crop_cover(
    img: Image.Image,
    target_w: int,
    target_h: int,
    face_center: tuple[float, float] | None = None,
    face_y_anchor: float = 0.34,
) -> Image.Image:
    """Cover-resize preserving aspect ratio and keeping face near face_y_anchor."""
    iw, ih = img.size
    if iw <= 0 or ih <= 0:
        return Image.new("RGB", (target_w, target_h), NAVY_DARK)

    scale = max(target_w / iw, target_h / ih)
    nw = max(target_w, int(round(iw * scale)))
    nh = max(target_h, int(round(ih * scale)))
    resized = img.resize((nw, nh), Image.Resampling.LANCZOS)

    fx, fy = face_center if face_center else (0.5, 0.38)
    cx = fx * nw
    cy = fy * nh

    x0 = int(round(cx - target_w * 0.5))
    y0 = int(round(cy - target_h * face_y_anchor))
    x0 = max(0, min(nw - target_w, x0))
    y0 = max(0, min(nh - target_h, y0))
    return resized.crop((x0, y0, x0 + target_w, y0 + target_h))


def enhance_photo(img: Image.Image) -> Image.Image:
    img = ImageEnhance.Contrast(img).enhance(1.10)
    img = ImageEnhance.Color(img).enhance(1.08)
    img = ImageEnhance.Sharpness(img).enhance(1.08)
    return img


def apply_editorial_gradient(canvas: Image.Image, top_alpha: int = 120, bottom_start: float = 0.40) -> Image.Image:
    w, h = canvas.size
    arr = np.zeros((h, w, 4), dtype=np.uint8)
    arr[:, :, 0] = NAVY_DARK[0]
    arr[:, :, 1] = NAVY_DARK[1]
    arr[:, :, 2] = NAVY_DARK[2]

    ys = np.linspace(0.0, 1.0, h, dtype=np.float32)
    alpha = np.zeros(h, dtype=np.float32)

    # Top vignette for crisp brand bar
    top_end = 0.20
    top_mask = ys <= top_end
    alpha[top_mask] = top_alpha * (1.0 - (ys[top_mask] / top_end)) ** 1.4

    # Bottom gradient for high-contrast editorial typography
    bot_mask = ys >= bottom_start
    t = (ys[bot_mask] - bottom_start) / max(1e-4, 1.0 - bottom_start)
    alpha[bot_mask] = np.maximum(alpha[bot_mask], 246.0 * (t ** 1.25))

    arr[:, :, 3] = np.clip(alpha, 0, 255).astype(np.uint8)[:, None]
    overlay = Image.fromarray(arr, mode="RGBA")
    return Image.alpha_composite(canvas.convert("RGBA"), overlay)


def draw_round_rect(
    draw: ImageDraw.ImageDraw,
    xy: tuple[int, int, int, int],
    radius: int,
    fill: tuple[int, int, int, int],
    outline: tuple[int, int, int, int] | None = None,
    width: int = 1,
) -> None:
    draw.rounded_rectangle(xy, radius=radius, fill=fill, outline=outline, width=width)


def wrap_lines(
    draw: ImageDraw.ImageDraw,
    text: str,
    font: ImageFont.ImageFont,
    max_width: int,
) -> list[str]:
    words = text.split()
    if not words:
        return []
    lines: list[str] = []
    cur = words[0]
    for w in words[1:]:
        cand = f"{cur} {w}"
        box = draw.textbbox((0, 0), cand, font=font)
        if box[2] - box[0] <= max_width:
            cur = cand
        else:
            lines.append(cur)
            cur = w
    lines.append(cur)
    return lines


def draw_highlighted_lines(
    draw: ImageDraw.ImageDraw,
    lines: list[str],
    x: int,
    y: int,
    font: ImageFont.ImageFont,
    line_height: int,
    highlight: str,
    accent: tuple[int, int, int, int],
    shadow: bool = True,
) -> int:
    hl_low = (highlight or "").strip().lower()
    hl_words = {w.strip(".,!?:;\"'()[]").lower() for w in hl_low.split() if len(w.strip(".,!?:;\"'()[]")) >= 2}
    full_hl_drawn = False

    cur_y = y
    for line in lines:
        if hl_low and not full_hl_drawn and hl_low in line.lower():
            idx = line.lower().find(hl_low)
            pre = line[:idx]
            mid = line[idx : idx + len(hl_low)]
            post = line[idx + len(hl_low) :]
            full_hl_drawn = True
            cur_x = x
            for seg, color in ((pre, OFF_WHITE), (mid, accent), (post, OFF_WHITE)):
                if not seg:
                    continue
                if shadow:
                    draw.text((cur_x + 3, cur_y + 4), seg, font=font, fill=(0, 0, 0, 175))
                draw.text((cur_x, cur_y), seg, font=font, fill=color)
                box = draw.textbbox((0, 0), seg, font=font)
                cur_x += box[2] - box[0]
        else:
            words = line.split(" ")
            cur_x = x
            for wi, word in enumerate(words):
                clean = word.strip(".,!?:;\"'()[]").lower()
                is_hl = bool(hl_words) and clean in hl_words and not full_hl_drawn
                color = accent if is_hl else OFF_WHITE
                piece = word if wi == len(words) - 1 else word + " "
                if shadow:
                    draw.text((cur_x + 3, cur_y + 4), piece, font=font, fill=(0, 0, 0, 175))
                draw.text((cur_x, cur_y), piece, font=font, fill=color)
                box = draw.textbbox((0, 0), piece, font=font)
                cur_x += box[2] - box[0]
        cur_y += line_height
    return cur_y


def fit_headline(
    draw: ImageDraw.ImageDraw,
    text: str,
    max_width: int,
    max_lines: int = 3,
    start_size: int = 76,
    min_size: int = 44,
):
    for sz in range(start_size, min_size - 1, -4):
        f = load_font(sz, heavy=True)
        lines = wrap_lines(draw, text, f, max_width)
        if len(lines) <= max_lines:
            return f, lines, int(round(sz * 1.16))
    f = load_font(min_size, heavy=True)
    lines = wrap_lines(draw, text, f, max_width)[:max_lines]
    return f, lines, int(round(min_size * 1.16))


def draw_chrome(
    canvas: Image.Image,
    niche: str,
    badge_text: str,
    slide_idx: int,
    total_slides: int,
    speaker: str,
) -> Image.Image:
    cfg = BRAND.get(niche, BRAND["podcast"])
    accent = cfg["accent"]
    draw = ImageDraw.Draw(canvas)

    # Top-left brand pill
    logo = load_logo(niche, size=54)
    bx, by = 48, 44
    handle_font = load_font(26, heavy=False)
    hbox = draw.textbbox((0, 0), cfg["handle"], font=handle_font)
    hw = hbox[2] - hbox[0]
    pill_w = (62 if logo else 18) + hw + 30
    draw_round_rect(
        draw,
        (bx, by, bx + pill_w, by + 66),
        radius=33,
        fill=(11, 17, 30, 195),
        outline=(255, 255, 255, 55),
        width=2,
    )
    tx = bx + 18
    if logo:
        canvas.alpha_composite(logo, (bx + 6, by + 6))
        tx = bx + 70
    draw.text((tx, by + 18), cfg["handle"], font=handle_font, fill=OFF_WHITE)

    # Top-right carousel counter pill
    if total_slides > 1:
        cnt_text = f"{slide_idx + 1} / {total_slides}"
        cnt_font = load_font(26, heavy=True)
        cbox = draw.textbbox((0, 0), cnt_text, font=cnt_font)
        cw = (cbox[2] - cbox[0]) + 36
        cx0 = W - 48 - cw
        draw_round_rect(
            draw,
            (cx0, by + 8, cx0 + cw, by + 58),
            radius=25,
            fill=(11, 17, 30, 200),
            outline=accent,
            width=2,
        )
        draw.text((cx0 + 18, by + 17), cnt_text, font=cnt_font, fill=accent)

    # Accent vertical bar + thin top edge accent
    draw.rectangle((0, 0, W, 8), fill=accent)

    # Footer bar (speaker + swipe indicator)
    fy = H - 84
    draw.line((56, fy - 18, W - 56, fy - 18), fill=(255, 255, 255, 45), width=2)
    foot_font = load_font(25, heavy=False)
    if speaker:
        draw.text((56, fy), f"— {speaker}", font=foot_font, fill=MUTED_WHITE)

    if total_slides > 1 and slide_idx < total_slides - 1:
        cta = "GESER →"
    elif badge_text == "QUOTE":
        cta = "SIMPAN & BAGIKAN"
    else:
        cta = "KOMEN DI BAWAH ↓"
    cta_font = load_font(24, heavy=True)
    cbox = draw.textbbox((0, 0), cta, font=cta_font)
    draw.text((W - 56 - (cbox[2] - cbox[0]), fy + 1), cta, font=cta_font, fill=accent)
    return canvas


def render_single_slide(
    spec: dict[str, Any],
    slide: dict[str, Any],
    slide_idx: int,
    total_slides: int,
    det,
) -> Image.Image:
    niche = str(spec.get("niche") or "podcast")
    style = str(spec.get("style") or "hot_take").lower()
    cfg = BRAND.get(niche, BRAND["podcast"])
    accent = cfg["accent"]

    video_path = str(slide.get("video_path") or "")
    rel_ts = float(slide.get("rel_ts") or 0.0)
    badge = str(slide.get("badge") or DEFAULT_BADGES.get(style, "HOT TAKE")).strip().upper()
    headline = str(slide.get("headline") or "").strip()
    highlight = str(slide.get("highlight") or "").strip()
    body = str(slide.get("body") or "").strip()
    speaker = str(slide.get("speaker") or spec.get("speaker") or "").strip()

    if style == "versus" and slide.get("video_path_2"):
        img1, f1 = extract_best_frame(video_path, rel_ts, det)
        img2, f2 = extract_best_frame(str(slide["video_path_2"]), float(slide.get("rel_ts_2") or 0.0), det)
        half_h = H // 2
        top_crop = enhance_photo(smart_crop_cover(img1, W, half_h, f1, face_y_anchor=0.40))
        bot_crop = enhance_photo(smart_crop_cover(img2, W, H - half_h, f2, face_y_anchor=0.32))
        base = Image.new("RGB", (W, H), NAVY_DARK)
        base.paste(top_crop, (0, 0))
        base.paste(bot_crop, (0, half_h))
        canvas = apply_editorial_gradient(base, top_alpha=130, bottom_start=0.48)
        draw = ImageDraw.Draw(canvas)
        # Center VS divider
        draw.line((0, half_h, W, half_h), fill=accent, width=6)
        vs_box = (W // 2 - 58, half_h - 46, W // 2 + 58, half_h + 46)
        draw.ellipse(vs_box, fill=accent, outline=(11, 17, 30, 255), width=6)
        vs_font = load_font(44, heavy=True)
        vb = draw.textbbox((0, 0), "VS", font=vs_font)
        draw.text(
            (W // 2 - (vb[2] - vb[0]) // 2, half_h - (vb[3] - vb[1]) // 2 - 6),
            "VS",
            font=vs_font,
            fill=(11, 17, 30, 255),
        )
    else:
        img, face = extract_best_frame(video_path, rel_ts, det)
        cropped = enhance_photo(smart_crop_cover(img, W, H, face, face_y_anchor=0.30))
        if style == "quote":
            # Slightly softer, moodier backdrop for quote typography
            cropped = ImageEnhance.Brightness(cropped).enhance(0.84)
            canvas = apply_editorial_gradient(cropped, top_alpha=145, bottom_start=0.32)
        elif style == "reaction":
            canvas = apply_editorial_gradient(cropped, top_alpha=140, bottom_start=0.46)
            # Subtle bright border frame around facecam vibe
            draw_tmp = ImageDraw.Draw(canvas)
            draw_tmp.rectangle((22, 22, W - 22, H - 22), outline=(accent[0], accent[1], accent[2], 120), width=4)
        else:
            canvas = apply_editorial_gradient(cropped, top_alpha=125, bottom_start=0.42)

    draw = ImageDraw.Draw(canvas)
    max_text_w = W - 112

    # Compute text block sizes from bottom up (above footer at H - 102)
    body_font = load_font(34, heavy=False)
    body_lines = wrap_lines(draw, body, body_font, max_text_w)[:3] if body else []
    body_lh = 46
    body_h = len(body_lines) * body_lh

    is_cover = slide_idx == 0 and total_slides > 1
    head_start = 78 if (total_slides == 1 or is_cover) else 66
    if style == "quote":
        head_start = 70
    head_text = headline.upper() if style in ("hot_take", "news", "reaction", "versus") else headline
    head_font, head_lines, head_lh = fit_headline(
        draw,
        head_text,
        max_width=max_text_w,
        max_lines=4 if style == "quote" else 3,
        start_size=head_start,
        min_size=42,
    )
    head_h = len(head_lines) * head_lh

    footer_top = H - 122
    gap_body = 24 if body_lines else 0
    block_bottom = footer_top - 22
    body_y = block_bottom - body_h
    head_y = body_y - gap_body - head_h
    badge_y = head_y - 68

    # Style-specific badge / giant number
    if style == "listicle" and slide_idx > 0:
        num_str = f"{slide_idx:02d}"
        num_font = load_font(92, heavy=True)
        draw.text((54, head_y - 114), num_str, font=num_font, fill=accent)
    else:
        badge_font = load_font(24, heavy=True)
        if style == "qa":
            badge = "PERTANYAAN" if slide_idx == 0 else badge
        bb = draw.textbbox((0, 0), badge, font=badge_font)
        bw = (bb[2] - bb[0]) + 34
        draw_round_rect(
            draw,
            (56, badge_y, 56 + bw, badge_y + 46),
            radius=12,
            fill=accent,
        )
        draw.text((56 + 17, badge_y + 9), badge, font=badge_font, fill=cfg["accent_text"])

    # Quote mark accent
    if style == "quote":
        q_font = load_font(120, heavy=True)
        draw.text((48, badge_y - 108), "“", font=q_font, fill=(accent[0], accent[1], accent[2], 220))

    # Accent vertical bar left of headline for news/hot_take
    if style in ("news", "hot_take", "story"):
        draw.rounded_rectangle((56, head_y + 4, 65, head_y + head_h - 6), radius=4, fill=accent)
        text_x = 84
        adj_font, adj_lines, adj_lh = fit_headline(
            draw,
            head_text,
            max_width=max_text_w - 28,
            max_lines=4 if style == "quote" else 3,
            start_size=head_start,
            min_size=42,
        )
        head_font, head_lines, head_lh = adj_font, adj_lines, adj_lh
        head_h = len(head_lines) * head_lh
        head_y = body_y - gap_body - head_h
    else:
        text_x = 56

    draw_highlighted_lines(
        draw,
        head_lines,
        x=text_x,
        y=head_y,
        font=head_font,
        line_height=head_lh,
        highlight=highlight,
        accent=accent,
    )

    if body_lines:
        cy = body_y
        for bl in body_lines:
            draw.text((text_x + 2, cy + 2), bl, font=body_font, fill=(0, 0, 0, 160))
            draw.text((text_x, cy), bl, font=body_font, fill=MUTED_WHITE)
            cy += body_lh

    # Carousel progress dots above footer
    if total_slides > 1:
        dot_y = H - 118
        total_w = total_slides * 14 + (total_slides - 1) * 10
        sx = (W - total_w) // 2
        for i in range(total_slides):
            active = i == slide_idx
            dx = sx + i * 24
            r = 7 if active else 5
            col = accent if active else (255, 255, 255, 95)
            draw.ellipse((dx, dot_y - r, dx + r * 2, dot_y + r), fill=col)

    canvas = draw_chrome(canvas, niche, badge, slide_idx, total_slides, speaker)
    return canvas.convert("RGB")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--spec", required=True)
    ap.add_argument("--out-dir", required=True)
    args = ap.parse_args()

    spec = json.loads(Path(args.spec).read_text(encoding="utf-8"))
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    niche = str(spec.get("niche") or "podcast")
    skills_dir = str(spec.get("skills_dir") or "")
    slides = list(spec.get("slides") or [])
    if not slides:
        raise ValueError("Daftar slide kosong.")

    photo_id = str(spec.get("id") or "photo01")
    det = create_face_detector(find_yunet(skills_dir, niche))

    files: list[str] = []
    for idx, slide in enumerate(slides):
        fname = f"{photo_id}_{idx + 1:02d}.jpg"
        out_path = out_dir / fname
        img = render_single_slide(spec, slide, idx, len(slides), det)
        img.save(str(out_path), format="JPEG", quality=93, subsampling=0, optimize=True)
        files.append(fname)

    print(json.dumps({"ok": True, "files": files, "width": W, "height": H}))


if __name__ == "__main__":
    main()
