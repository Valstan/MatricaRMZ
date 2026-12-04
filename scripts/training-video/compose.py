#!/usr/bin/env python3
"""Сборка обучающего ролика из записи CDP-сессии.

Вход : .verifier-electron/training-video/<episode>/{timeline.json,frames/*.jpg}
Выход: .verifier-electron/training-video/<episode>/<episode>.mp4  (H.264, 1920x1080, 30 fps)

Что делает монтаж:
  * камера наезжает на элемент интерфейса (события focus) и возвращается на общий план;
  * рисует курсор и «кольцо» клика в момент настоящего клика;
  * выводит субтитры (кириллица, Segoe UI) на полукадра;
  * показывает заставку серии, крючок-зачин и финальную карточку;
  * кладёт тикер «Матрица РМЗ · обучающий сериал».

Запуск:
  python scripts/training-video/compose.py --episode ep01
"""

from __future__ import annotations

import argparse
import json
import math
import os
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

REPO_ROOT = Path(__file__).resolve().parents[2]
OUT_ROOT = REPO_ROOT / ".verifier-electron" / "training-video"

FPS = 30
FONT_CANDIDATES = {
    "bold": ["segoeuib.ttf", "arialbd.ttf"],
    "semi": ["seguisb.ttf", "segoeuib.ttf", "arialbd.ttf"],
    "reg": ["segoeui.ttf", "arial.ttf"],
}
ACCENT = (255, 196, 61)          # сигнальный жёлтый программы
TEXT = (245, 248, 255)
MUTED = (168, 184, 210)
BG_DARK = (10, 18, 34)


def font(kind: str, size: int) -> ImageFont.FreeTypeFont:
    for name in FONT_CANDIDATES[kind]:
        path = Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts" / name
        if path.exists():
            return ImageFont.truetype(str(path), size)
    return ImageFont.load_default()


def ease(t: float) -> float:
    """Плавный старт-стоп для камеры и курсора."""
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def wrap_text(draw: ImageDraw.ImageDraw, text: str, fnt: ImageFont.FreeTypeFont, max_w: int) -> list[str]:
    words = text.split()
    lines: list[str] = []
    cur = ""
    for w in words:
        probe = f"{cur} {w}".strip()
        if draw.textlength(probe, font=fnt) <= max_w or not cur:
            cur = probe
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def draw_cursor(img: Image.Image, x: float, y: float, scale: float = 1.0) -> None:
    """Стрелка мыши рисуется поверх кадра: в записи CDP курсора нет."""
    d = ImageDraw.Draw(img, "RGBA")
    s = scale
    pts = [(0, 0), (0, 17 * s), (4.2 * s, 13.4 * s), (7.2 * s, 19.6 * s), (10.1 * s, 18.1 * s),
           (7.1 * s, 12.2 * s), (11.8 * s, 11.9 * s)]
    pts = [(x + px * s, y + py * s) for px, py in pts]
    d.polygon(pts, fill=(255, 255, 255, 255), outline=(6, 12, 24, 255), width=2)
    d.ellipse([x - 1.5, y - 1.5, x + 1.5, y + 1.5], fill=(255, 255, 255, 255))


def draw_ripple(img: Image.Image, x: float, y: float, age_ms: float) -> None:
    """Кольцо клика: расходится и гаснет."""
    if age_ms < 0 or age_ms > 620:
        return
    k = age_ms / 620.0
    r = 14 + 52 * ease(k)
    alpha = int(235 * (1 - k))
    d = ImageDraw.Draw(img, "RGBA")
    d.ellipse([x - r, y - r, x + r, y + r], outline=ACCENT + (alpha,), width=max(2, int(6 * (1 - k) + 1)))
    if k < 0.45:
        rr = 14 + 24 * ease(k / 0.45)
        d.ellipse([x - rr, y - rr, x + rr, y + rr], fill=ACCENT + (int(90 * (1 - k / 0.45)),))


def draw_subtitle(img: Image.Image, text: str) -> None:
    if not text:
        return
    d = ImageDraw.Draw(img, "RGBA")
    fnt = font("semi", 42)
    max_w = int(img.width * 0.82)
    lines = wrap_text(d, text, fnt, max_w)
    line_h = 56
    box_h = line_h * len(lines) + 44
    box_w = max(d.textlength(l, font=fnt) for l in lines) + 64
    box_w = min(box_w, max_w + 64)
    x0 = (img.width - box_w) / 2
    y0 = img.height - box_h - 58
    d.rounded_rectangle([x0, y0, x0 + box_w, y0 + box_h], radius=18, fill=(8, 14, 28, 214), outline=ACCENT + (150,), width=2)
    d.rectangle([x0 + 18, y0 + 20, x0 + 24, y0 + box_h - 20], fill=ACCENT + (255,))
    for i, line in enumerate(lines):
        d.text((x0 + 44, y0 + 20 + i * line_h), line, font=fnt, fill=TEXT)


def draw_ticker(img: Image.Image, text: str) -> None:
    if not text:
        return
    d = ImageDraw.Draw(img, "RGBA")
    fnt = font("reg", 24)
    tw = d.textlength(text, font=fnt)
    x = img.width - tw - 40
    d.rounded_rectangle([x - 18, img.height - 52, img.width - 26, img.height - 16], radius=10, fill=(8, 14, 28, 190))
    d.text((x, img.height - 48), text, font=fnt, fill=MUTED)


def draw_card(img: Image.Image, kind: str, title: str, subtitle: str, extra: str = "") -> None:
    """Заставка / крючок / финал: непрозрачная карточка поверх кадра."""
    d = ImageDraw.Draw(img, "RGBA")
    w, h = img.size
    if kind == "hook":
        d.rectangle([0, 0, w, h], fill=(6, 12, 26, 225))
        # мягкая подсветка слева
        for i in range(90):
            a = int(120 * (1 - i / 90) ** 2)
            d.rectangle([0, int(h * 0.18) + i * 3, w, int(h * 0.18) + i * 3 + 4], fill=(28, 70, 140, a // 4))
        d.text((120, int(h * 0.30)), title, font=font("bold", 62), fill=TEXT)
        y = int(h * 0.30) + 110
        fnt = font("reg", 44)
        for line in wrap_text(d, subtitle, fnt, int(w * 0.6)):
            d.text((124, y), line, font=fnt, fill=ACCENT)
            y += 62
        d.rectangle([120, int(h * 0.30) - 42, 120 + 96, int(h * 0.30) - 36], fill=ACCENT)
        d.text((120, h - 120), "МАТРИЦА РМЗ · обучающий сериал", font=font("semi", 28), fill=MUTED)
        return

    # title / endcard — плотная тёмная заставка
    d.rectangle([0, 0, w, h], fill=BG_DARK + (250,))
    for i in range(h):
        a = int(26 * (1 - i / h))
        d.rectangle([0, i, w, i + 1], fill=(46, 104, 190, a))
    d.text((120, int(h * 0.22)), "МАТРИЦА РМЗ", font=font("bold", 46), fill=ACCENT)
    d.rectangle([120, int(h * 0.22) + 70, 120 + 110, int(h * 0.22) + 76], fill=ACCENT)
    d.text((120, int(h * 0.32)), title, font=font("bold", 76), fill=TEXT)
    fnt = font("reg", 42)
    y = int(h * 0.32) + 120
    for line in wrap_text(d, subtitle, fnt, int(w * 0.62)):
        d.text((124, y), line, font=fnt, fill=MUTED)
        y += 60
    if extra:
        d.text((124, h - 190), extra, font=font("semi", 34), fill=ACCENT)
    d.text((124, h - 120), "Обучающий сериал для персонала РМЗ", font=font("reg", 28), fill=MUTED)


def normalize_rect(rect: tuple[float, float, float, float], W: int, H: int) -> tuple[int, int, int, int]:
    """Прямоугольник камеры → корректный бокс PIL (left, upper, right, lower).

    Слишком мелкие элементы (подпись в 17 пикселей) растягивались бы в кашу —
    поэтому зум расширяется до минимального кадра 16:9 вокруг элемента.
    """
    x, y, w, h = rect
    w = max(1.0, float(w))
    h = max(1.0, float(h))
    min_w, min_h = 620.0, 349.0
    tw = max(w, min_w)
    th = tw * 9 / 16
    if th < h:
        th = h
        tw = th * 16 / 9
    if tw > W:
        tw = float(W)
        th = tw * 9 / 16
    if th > H:
        th = float(H)
        tw = th * 16 / 9
    cx = x + w / 2
    cy = y + h / 2
    left = max(0.0, min(cx - tw / 2, W - tw))
    top = max(0.0, min(cy - th / 2, H - th))
    right = min(float(W), left + tw)
    bottom = min(float(H), top + th)
    return int(left), int(top), int(right), int(bottom)


def camera_at(cues: list[dict], t: float, full: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
    """Текущий кадр камеры: прямоугольник в координатах экрана + плавный переход."""
    # цепочка focus-событий: (прямоугольник, время начала)
    chain = [(full, -1e9)]
    for c in cues:
        if c["kind"] == "focus" and c["t"] <= t:
            chain.append((tuple(c["rect"]) if c.get("rect") else full, c["t"]))
    if len(chain) < 2:
        return full
    (r0, _t0), (r1, t1) = chain[-2], chain[-1]
    dur = 520.0
    if t > t1:
        k = ease((t - t1) / dur)
        return tuple(lerp(a, b, k) for a, b in zip(r0, r1))
    return r1


def pick_frame(frames: list[dict], t: float) -> dict:
    lo, hi = 0, len(frames) - 1
    best = frames[0]
    while lo <= hi:
        mid = (lo + hi) // 2
        if frames[mid]["t"] <= t:
            best = frames[mid]
            lo = mid + 1
        else:
            hi = mid - 1
    return best


def cursor_at(cues: list[dict], t: float) -> tuple[float, float]:
    pts = [(c["t"], c["x"], c["y"]) for c in cues if c["kind"] == "cursor" and c["t"] <= t]
    if not pts:
        return (None, None)
    last = pts[-1]
    prev = pts[-2] if len(pts) > 1 else last
    if t - last[0] < 260 and prev[0] != last[0]:
        k = ease((t - last[0]) / 260)
        return lerp(prev[1], last[1], k), lerp(prev[2], last[2], k)
    return last[1], last[2]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--episode", default="ep01")
    ap.add_argument("--fps", type=int, default=FPS)
    args = ap.parse_args()

    ep_dir = OUT_ROOT / args.episode
    tl_path = ep_dir / "timeline.json"
    if not tl_path.exists():
        print(f"нет таймлайна: {tl_path}", file=sys.stderr)
        return 1
    tl = json.loads(tl_path.read_text(encoding="utf-8"))
    W, H = tl.get("width", 1920), tl.get("height", 1080)
    frames = tl["frames"]
    cues = tl["cues"]
    if not frames:
        print("в таймлайне нет кадров", file=sys.stderr)
        return 1

    title_cue = next((c for c in cues if c["kind"] == "title"), None)
    end_cue = next((c for c in cues if c["kind"] == "endcard"), None)
    hook_cue = next((c for c in cues if c["kind"] == "hook"), None)
    ticker = tl.get("ticker") or f"Матрица РМЗ · обучающий сериал · {args.episode}"

    last_t = max([f["t"] for f in frames] + [c["t"] for c in cues])
    total_ms = last_t + 1200
    total_frames = int(total_ms / 1000 * args.fps) + 1
    print(f"[compose] {args.episode}: {len(frames)} кадров, {len(cues)} событий, {total_ms/1000:.1f} c, {total_frames} кадров")

    ffmpeg = None
    try:
        import imageio_ffmpeg
        ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    except Exception as e:  # noqa: BLE001
        print(f"не найден ffmpeg: {e}", file=sys.stderr)
        return 1

    out_mp4 = ep_dir / f"{args.episode}.mp4"
    log_path = ep_dir / "ffmpeg.log"
    cmd = [
        ffmpeg, "-y", "-f", "rawvideo", "-vcodec", "rawvideo", "-pix_fmt", "rgb24",
        "-s", f"{W}x{H}", "-r", str(args.fps), "-i", "-",
        "-an", "-vcodec", "libx264", "-preset", "medium", "-crf", "21",
        "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(out_mp4),
    ]
    # stderr уходит в файл, а не в PIPE: иначе буфер переполняется, ffmpeg
    # встаёт на записи, перестаёт читать stdin — и монтаж встаёт насмерть.
    log_file = open(log_path, "wb")
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=log_file)

    full = (0, 0, W, H)
    cursor_sprites: dict[float, Image.Image] = {}
    img: Image.Image | None = None
    prev_key = None

    for i in range(total_frames):
        t = i * 1000 / args.fps
        cam = camera_at(cues, t, full)
        box = normalize_rect(cam, W, H)
        cw = max(1, box[2] - box[0])
        ch = max(1, box[3] - box[1])
        frame = pick_frame(frames, t)
        key = (frame["file"], box)
        if key != prev_key:
            img = Image.open(ep_dir / "frames" / frame["file"]).convert("RGB")
            prev_key = key
        if box != (0, 0, W, H):
            crop = img.crop(box)
            canvas = crop.resize((W, H), Image.LANCZOS)
        else:
            canvas = img.copy()

        d = ImageDraw.Draw(canvas, "RGBA")
        # клики
        for c in cues:
            if c["kind"] == "click":
                age = t - c["t"]
                if 0 <= age <= 620:
                    sx = (c["x"] - box[0]) * (W / cw)
                    sy = (c["y"] - box[1]) * (H / ch)
                    draw_ripple(canvas, sx, sy, age)
        # курсор
        cx, cy = cursor_at(cues, t)
        if cx is not None:
            sx = (cx - box[0]) * (W / cw)
            sy = (cy - box[1]) * (H / ch)
            if -50 < sx < W + 50 and -50 < sy < H + 50:
                draw_cursor(canvas, sx, sy, 1.0)

        # карточки поверх
        if hook_cue and hook_cue["t"] <= t < hook_cue["t"] + hook_cue.get("hold", 4000):
            draw_card(canvas, "hook", hook_cue.get("title", ""), hook_cue.get("subtitle", ""))
        if title_cue and title_cue["t"] <= t < title_cue["t"] + title_cue.get("hold", 3000):
            draw_card(canvas, "title", title_cue.get("title", ""), title_cue.get("subtitle", ""), title_cue.get("extra", ""))
        if end_cue and end_cue["t"] <= t < end_cue["t"] + max(end_cue.get("hold", 3500), total_ms - end_cue["t"]):
            draw_card(canvas, "endcard", end_cue.get("title", ""), end_cue.get("subtitle", ""), end_cue.get("next", ""))

        # субтитры
        sub = None
        for c in cues:
            if c["kind"] == "subtitle" and c["t"] <= t < c["t"] + c.get("hold", 3200):
                sub = c["text"]
        if not (title_cue and title_cue["t"] <= t < title_cue["t"] + title_cue.get("hold", 3000)):
            draw_subtitle(canvas, sub or "")
            if not (end_cue and end_cue["t"] <= t < end_cue["t"] + max(end_cue.get("hold", 3500), total_ms - end_cue["t"])):
                draw_ticker(canvas, ticker)

        proc.stdin.write(canvas.tobytes())

        if i % 120 == 0:
            print(f"[compose] {i}/{total_frames}", flush=True)

    proc.stdin.close()
    proc.wait()
    log_file.close()
    err = ""
    try:
        err = log_path.read_text(encoding="utf-8", errors="replace")[-4000:]
    except Exception:  # noqa: BLE001
        pass
    if proc.returncode != 0:
        print(err, file=sys.stderr)
        return proc.returncode
    size_mb = out_mp4.stat().st_size / 1_000_000
    print(f"[compose] готово: {out_mp4} ({size_mb:.1f} МБ)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
