#!/usr/bin/env python3
"""Fireplace thumbnail: big bold cream text (one word per line) over the loop's
best frame. Uses the ai-thumbnail-pro engine's YouTube preset size when the
engine is importable, and composites with Pillow because the engine itself has
no background-image option.

Rule (jazz videos): ONLY the thumbnail text, large bold cream
text on two lines, same size, inset from the canvas edges. No borders, no
player controls, no lower-right duration overlay.
"""
import argparse
import os
import sys

from PIL import Image, ImageDraw, ImageFilter, ImageFont

FONT_CANDIDATES = [
    "C:/Windows/Fonts/arialbd.ttf",
    "C:/Windows/Fonts/segoeuib.ttf",
    "C:/Windows/Fonts/bahnschrift.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
]


def preset_size(engine_dir):
    if engine_dir and os.path.isdir(engine_dir):
        sys.path.insert(0, engine_dir)
        cwd = os.getcwd()
        try:
            os.chdir(engine_dir)  # engine.py creates ./output on import
            import engine  # type: ignore

            p = engine.PRESETS["youtube"]
            return int(p["w"]), int(p["h"]), "ai-thumbnail-pro"
        except Exception:
            pass
        finally:
            os.chdir(cwd)
    return 1280, 720, "builtin"


def find_font(size, path=None):
    for p in ([path] if path else []) + FONT_CANDIDATES:
        if p and os.path.exists(p):
            return ImageFont.truetype(p, size), p
    raise SystemExit("No bold TrueType font found (looked for Arial Bold / Segoe UI Bold).")


def hex_rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def cover(img, w, h, face=None):
    """Fill w x h. With a face box (source pixels) the crop keeps the whole head in; returns (image, face box after the crop)."""
    sw, sh = img.size
    scale = max(w / sw, h / sh)
    img = img.resize((max(w, round(sw * scale)), max(h, round(sh * scale))), Image.Resampling.LANCZOS)
    x = (img.width - w) // 2
    y = (img.height - h) // 2
    if face:
        fx0, fy0, fx1, fy1 = [v * scale for v in face]
        x = round(min(max((fx0 + fx1) / 2 - w / 2, 0), img.width - w))
        # Room for hair above the face, then the face in the upper half.
        y = round(min(max((fy0 + fy1) / 2 - h * 0.42, 0), img.height - h))
        face = [fx0 - x, fy0 - y, fx1 - x, fy1 - y]
    return img.crop((x, y, x + w, y + h)), face


def gradient(w, h, top, bottom):
    """Plain two-colour background for a thumbnail with no photo."""
    a, b = hex_rgb(top), hex_rgb(bottom)
    strip = Image.new("RGB", (1, h))
    for y in range(h):
        t = y / max(1, h - 1)
        strip.putpixel((0, y), tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3)))
    return strip.resize((w, h))


def make(lines, out, bg=None, color="#F3E6C8", engine_dir=None, font_path=None, inset=0.08, wide=0.62, grad=None, face=None):
    w, h, size_source = preset_size(engine_dir)
    if bg and os.path.exists(bg):
        base, face = cover(Image.open(bg).convert("RGB"), w, h, face)
    else:
        base = gradient(w, h, *grad) if grad else Image.new("RGB", (w, h), (24, 18, 14))
    face = face if bg else None
    margin_x, margin_y = round(w * inset), round(h * inset)
    # Same font size for every line: the largest that keeps the widest line
    # inside the inset box and the block within the vertical inset.
    max_w = w - 2 * margin_x
    max_h = h - 2 * margin_y
    left = margin_x
    if face:
        # The words go on the wider side of the face, never over it; with no room beside it, under it.
        pad = round(w * 0.03)
        spare_l, spare_r = face[0] - pad - margin_x, w - margin_x - face[2] - pad
        wide = 1
        if max(spare_l, spare_r) >= w * 0.3:
            max_w = round(min(max(spare_l, spare_r), w * 0.5))
            left = margin_x if spare_l >= spare_r else w - margin_x - max_w
            face = None
        else:
            max_h = max(round(h * 0.2), round(h - margin_y - face[3] - pad))
    size = round(h * 0.34)
    while size > 20:
        font, used_font = find_font(size, font_path)
        widths = [font.getbbox(l)[2] - font.getbbox(l)[0] for l in lines]
        line_h = round(size * 1.02)
        if max(widths) <= max_w * wide and line_h * len(lines) <= max_h:
            break
        size -= 4
    font, used_font = find_font(size, font_path)
    line_h = round(size * 1.02)
    block_h = line_h * len(lines)
    # Left-aligned, vertically centred inside the inset: keeps the lower-right
    # corner (YouTube's duration badge) clear.
    y0 = h - margin_y - block_h if face else (h - block_h) // 2
    x0 = left
    # Soft legibility shadow (blurred, no outline/border).
    shadow = Image.new("L", (w, h), 0)
    sd = ImageDraw.Draw(shadow)
    for i, l in enumerate(lines):
        bx = font.getbbox(l)
        sd.text((x0 - bx[0] + 4, y0 + i * line_h - bx[1] + 6), l, font=font, fill=170)
    shadow = shadow.filter(ImageFilter.GaussianBlur(radius=max(6, size // 14)))
    dark = Image.new("RGB", (w, h), (0, 0, 0))
    base = Image.composite(dark, base, shadow)
    d = ImageDraw.Draw(base)
    rgb = hex_rgb(color)
    for i, l in enumerate(lines):
        bx = font.getbbox(l)
        d.text((x0 - bx[0], y0 + i * line_h - bx[1]), l, font=font, fill=rgb)
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    base.save(out, "PNG")
    return {"out": out, "size": [w, h], "font_px": size, "font": used_font, "size_source": size_source, "bg": bool(bg)}


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description="Fireplace thumbnail (two-line cream text)")
    ap.add_argument("--out", required=True)
    ap.add_argument("--line", action="append", required=True, help="one per text line")
    ap.add_argument("--bg", default=None)
    ap.add_argument("--color", default="#F3E6C8")
    ap.add_argument("--engine-dir", default=None)
    ap.add_argument("--font", default=None)
    ap.add_argument("--wide", type=float, default=0.62, help="how much of the width the text may fill")
    ap.add_argument("--face", default=None, help="face box in the photo: x0,y0,x1,y1")
    ap.add_argument("--grad", default=None, help="two colours for the background when there is no photo: #111111,#333333")
    a = ap.parse_args()
    r = make(a.line, a.out, a.bg, a.color, a.engine_dir, a.font, wide=a.wide, grad=a.grad.split(",") if a.grad else None, face=[float(v) for v in a.face.split(",")] if a.face else None)
    print("Saved: " + r["out"])
    print("info: %dx%d font %dpx %s (size from %s, background %s)" % (r["size"][0], r["size"][1], r["font_px"], os.path.basename(r["font"]), r["size_source"], "frame" if r["bg"] else "plain"))
