#!/usr/bin/env python3
"""Thumbnail layout: a painted scene, a person cut out of a real frame, and words from a real font.

Reads one JSON job on stdin, writes one 1280x720 picture per item:
  {"items": [{"out", "style", "lines", "accent", "bg", "photo", "masks", "face", "grad", "ink", "font", "own"}]}
own: bg is the owner's own picture, so it is not made lighter.
The person's own pixels are kept: only light, colour and edges change, so the face stays theirs.
The words are drawn here, never by an image model, so the spelling is always what was typed.
"""
import json
import os
import sys

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageEnhance, ImageFilter, ImageFont

W, H = 1280, 720
T = Image.Transpose
TURNS = {2: T.FLIP_LEFT_RIGHT, 3: T.ROTATE_180, 4: T.FLIP_TOP_BOTTOM, 5: T.TRANSPOSE, 6: T.ROTATE_270, 7: T.TRANSVERSE, 8: T.ROTATE_90}  # the orientation tag of a photo
# stroke: outline as a share of the letter size. shade: how dark the word side gets. sticker: outline round the person.
STYLES = {
    "loud": {"upper": True, "stroke": 0.085, "shade": 0.34, "sticker": 7, "boost": 1.22, "gap": 0.98},
    "clean": {"upper": False, "stroke": 0, "shade": 0.44, "sticker": 0, "boost": 1.08, "gap": 1.04},
    "cinema": {"upper": True, "stroke": 0, "shade": 0.48, "sticker": 0, "boost": 1.0, "gap": 1.06},
}


def rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def upright(path):
    """A phone photo is often stored on its side with a note to turn it. ImageOps.exif_transpose also writes the
    whole note again, which stops on photos whose camera or app wrote an odd one, so only the turn is read here."""
    img = Image.open(path)
    img.load()
    try:
        turn = TURNS.get(img.getexif().get(0x0112))
    except Exception:  # a damaged note: the photo as stored
        turn = None
    img = img.convert("RGB")
    return img if turn is None else img.transpose(turn)


def cover(img, w=W, h=H, fx=0.5, fy=0.5):
    s = max(w / img.width, h / img.height)
    img = img.resize((max(w, round(img.width * s)), max(h, round(img.height * s))), Image.Resampling.LANCZOS)
    x = round(min(max(img.width * fx - w / 2, 0), img.width - w))
    y = round(min(max(img.height * fy - h / 2, 0), img.height - h))
    return img.crop((x, y, x + w, y + h))


def gradient(top, bottom):
    a, b = np.array(rgb(top), float), np.array(rgb(bottom), float)
    t = np.linspace(0, 1, H)[:, None, None]
    return Image.fromarray(np.broadcast_to(a + (b - a) * t, (H, W, 3)).astype("uint8"))


def pick_mask(paths, face, size):
    """The mask of the person whose face was chosen; with no face, the biggest one."""
    best, best_score = None, -1
    for p in paths:
        m = Image.open(p).convert("L")
        if m.size != size:
            m = m.resize(size, Image.Resampling.LANCZOS)
        a = np.asarray(m) > 127
        score = a.mean()
        if face:
            x0, y0, x1, y1 = [int(max(0, v)) for v in face]
            box = a[y0:max(y1, y0 + 1), x0:max(x1, x0 + 1)]
            score += 10 * (box.mean() if box.size else 0)
        if a.any() and score > best_score:
            best, best_score = m, score
    return best


def cut_person(photo, masks, face):
    img = upright(photo)
    m = pick_mask(masks, face, img.size)
    if m is None:
        return None, None
    # Pull the edge in a little and soften it, so no rim of the old background shows.
    r = max(1, round(min(img.size) / 700))
    m = m.filter(ImageFilter.MinFilter(2 * r + 1)).filter(ImageFilter.GaussianBlur(r * 0.9))
    img.putalpha(m)
    box = m.point(lambda v: 255 if v > 20 else 0).getbbox()
    if not box:
        return None, None
    f = [face[0] - box[0], face[1] - box[1], face[2] - box[0], face[3] - box[1]] if face else None
    return img.crop(box), f


def lift(img, want=0.30):
    """Open up a scene that is nearly black: on a phone it would only be a dark box. Bright scenes stay as they are."""
    a = np.asarray(img).astype(float) / 255
    mean = float(a.mean())
    if mean >= want or mean < 0.004:
        return img
    g = max(0.55, float(np.log(want) / np.log(mean)))
    return Image.fromarray((np.clip(a ** g, 0, 1) * 255).astype("uint8"))


def scene_light(scene):
    """The colour of the lamps in the scene: its brightest tenth, made light enough to work as a rim of light."""
    s = np.asarray(scene.convert("RGB").resize((64, 36))).astype(float).reshape(-1, 3)
    top = s[np.argsort(s.sum(1))[-len(s) // 10:]].mean(0)
    top = top / max(1.0, top.max()) * 255
    return tuple(round(v * 0.75 + 255 * 0.25) for v in top)


def match_light(person, scene, amount=0.10):
    """Move the person's colours a little toward the scene, so they look lit by it."""
    a = np.asarray(person).astype(float)
    on = a[..., 3] > 128
    if not on.any():
        return person
    s = np.asarray(scene.convert("RGB").resize((64, 36))).astype(float).reshape(-1, 3)
    pm, sm = a[..., :3][on].mean(0), s.mean(0)
    tint = sm / max(1.0, sm.mean()) * pm.mean()  # the scene's colour at the person's own brightness
    a[..., :3] = np.clip(a[..., :3] + (tint - pm) * amount, 0, 255)
    return Image.fromarray(a.astype("uint8"), "RGBA")


def moved(mask, dx, dy):
    """The mask shifted, with nothing coming back in on the other side (ImageChops.offset wraps round)."""
    out = Image.new("L", mask.size, 0)
    out.paste(mask, (dx, dy))
    return out


def place_person(base, person, face, side, style, lamp):
    # A face about 40% of the height reads on a phone; without a face box, the person fills the height.
    if face:
        s = H * 0.40 / max(1, face[3] - face[1])
        s = min(max(s, H * 0.80 / person.height), H * 1.9 / person.height)
    else:
        s = H * 0.96 / person.height
    s = min(s, W * 0.62 / person.width * (1.35 if face else 1))
    p = person.resize((max(1, round(person.width * s)), max(1, round(person.height * s))), Image.Resampling.LANCZOS)
    if s > 1.2:
        p = p.filter(ImageFilter.UnsharpMask(2, 60, 2))
    p = match_light(p, base)
    p = Image.merge("RGBA", (*ImageEnhance.Contrast(p.convert("RGB")).enhance(1.08).split(), p.getchannel("A")))
    cx = W * (0.735 if side == "right" else 0.265)
    anchor = (face[0] + face[2]) / 2 * s if face else p.width / 2
    x = round(cx - anchor)
    # Never leave a straight cut edge floating in the frame: the body always runs off the bottom.
    y = H - p.height if p.height <= H * 0.98 else round(H * 0.03)
    if face:
        y = max(y, H - p.height)
        y = min(y, round(H * 0.42 - (face[1] + face[3]) / 2 * s)) if p.height > H else y
        y = max(y, H - p.height)
    layer = Image.new("L", (W, H), 0)
    layer.paste(p.getchannel("A"), (x, y))
    # A soft shadow behind, a light rim on the edge, and for Loud a sticker outline.
    shadow = moved(layer, 10 if side == "left" else -10, 12).filter(ImageFilter.GaussianBlur(26))
    base = Image.composite(Image.new("RGB", (W, H), (0, 0, 0)), base, shadow.point(lambda v: round(v * 0.62)))
    if style["sticker"]:
        k = style["sticker"]
        ring = layer.filter(ImageFilter.GaussianBlur(k)).point(lambda v: 255 if v > 26 else round(v * 9.8))
        base = Image.composite(Image.new("RGB", (W, H), (255, 255, 255)), base, ring)
    base.paste(p, (x, y), p)
    if not style["sticker"]:
        inner = ImageChops.subtract(layer, ImageChops.offset(layer, 5 if side == "right" else -5, 4)).filter(ImageFilter.GaussianBlur(2.5))
        glow = Image.new("RGB", (W, H), lamp)
        base = Image.composite(Image.blend(base, glow, 0.75), base, ImageChops.multiply(inner, layer).point(lambda v: round(v * 0.8)))
    return base, layer


def shade(base, side, amount):
    """Darken the side the words sit on, fading out toward the person."""
    if amount <= 0:
        return base
    t = np.linspace(1, 0, W) if side == "left" else np.linspace(0, 1, W)
    t = np.clip((t - 0.30) / 0.45, 0, 1)
    t = t * t * (3 - 2 * t)
    a = np.asarray(base).astype(float) * (1 - amount * t[None, :, None])
    return Image.fromarray(a.astype("uint8"))


def key_word(lines):
    """The line to colour: one with a number, else the one holding the longest word."""
    if len(lines) < 2:
        return -1
    return max(range(len(lines)), key=lambda i: (any(c.isdigit() for c in lines[i]), max((len(w) for w in lines[i].split()), default=0), i))


def splits(text, most=4):
    """Every way to break the words over 1 to 4 lines."""
    w = text.split()
    for cuts in range(1 << max(0, len(w) - 1)):
        if bin(cuts).count("1") >= most:
            continue
        out = [[w[0]]]
        for i, x in enumerate(w[1:]):
            if cuts >> i & 1:
                out.append([x])
            else:
                out[-1].append(x)
        yield [" ".join(l) for l in out]


def fit(lines, style, font_path, wide, high):
    """The biggest letters at which these lines fit: (size, font, outline, boxes, step, height)."""
    def at(size):
        f = ImageFont.truetype(font_path, size)
        st = round(size * style["stroke"])
        boxes = [f.getbbox(l, stroke_width=st) for l in lines]
        cap = f.getbbox("H")
        step = round((cap[3] - cap[1]) * 1.22 * style["gap"] + st)
        tall = step * (len(lines) - 1) + (cap[3] - cap[1])
        return (size, f, st, boxes, step, tall), max(b[2] - b[0] for b in boxes) <= wide and tall + 2 * st <= high
    lo, hi = 28, round(H * 0.46)
    while lo < hi:
        mid = (lo + hi + 1) // 2
        lo, hi = (mid, hi) if at(mid)[1] else (lo, mid - 1)
    return at(lo)[0]


# The time badge sits in the lower right corner: at the size of a phone it takes this much of the picture.
BADGE_X, BADGE_Y = 0.80, 0.84


def words(base, lines, style, font_path, accent, ink, x0, x1, align="left"):
    text = " ".join(" ".join(lines).split())
    if style["upper"]:
        text = text.upper()
    if not text:
        return base
    # The lines are broken where the letters come out biggest. More than 8 words keep the breaks they came with.
    ways = splits(text) if len(text.split()) <= 8 else [[l.upper() if style["upper"] else l for l in lines if l.strip()]]
    low = H * (BADGE_Y if x1 > W * BADGE_X else 0.93)
    lines, (size, f, st, boxes, step, total) = max(((w, fit(w, style, font_path, x1 - x0, low - H * 0.07)) for w in ways), key=lambda r: (r[1][0], -len(r[0])))
    y = round(min(max((H - total) / 2, H * 0.07 + st), low - st - total))
    cap = f.getbbox("H")
    if x1 > W * BADGE_X and align == "left":  # beside a person on the left: the block sits in the middle of its room
        x0 += round((x1 - x0 - max(b[2] - b[0] for b in boxes)) / 2)
        x1 = x0 + max(b[2] - b[0] for b in boxes)
    hot = key_word(lines)
    glyph = Image.new("L", (W, H), 0)
    d = ImageDraw.Draw(glyph)
    spots = []
    for i, l in enumerate(lines):
        b = boxes[i]
        x = x0 - b[0] if align == "left" else x0 + ((x1 - x0) - (b[2] - b[0])) // 2 - b[0]
        yy = y + i * step - cap[1]
        spots.append((x, yy))
        d.text((x, yy), l, font=f, fill=255, stroke_width=st)
    dark = sum(ink) < 300
    if not dark:
        drop = ImageChops.offset(glyph, round(size * 0.03), round(size * 0.05)).filter(ImageFilter.GaussianBlur(max(3, size * 0.05)))
        base = Image.composite(Image.new("RGB", (W, H), (0, 0, 0)), base, drop.point(lambda v: round(v * 0.72)))
    d = ImageDraw.Draw(base)
    for i, l in enumerate(lines):
        d.text(spots[i], l, font=f, fill=rgb(accent) if i == hot and accent else ink, stroke_width=st, stroke_fill=(8, 8, 8))
    return base


def make(job):
    style = STYLES.get(job.get("style"), STYLES["loud"])
    lines, accent = job.get("lines") or [], job.get("accent")
    face = job.get("face")
    grad = job.get("grad")
    base = gradient(*grad) if grad else cover(upright(job["bg"]))
    if not grad and not job.get("own"):
        base = lift(base)
    ink = rgb(job.get("ink") or "#FFFFFF")
    if grad and sum(ink) < 300:
        style = {**style, "stroke": 0}  # dark words on a light colour need no outline
    person, pf = cut_person(job["photo"], job["masks"], face) if job.get("photo") and job.get("masks") else (None, None)
    if grad:
        style = {**style, "shade": 0}
    else:
        base = ImageEnhance.Color(base).enhance(style["boost"])
    side = job.get("side") or "right"  # where the person stands
    if person is not None:
        base = base.filter(ImageFilter.GaussianBlur(2.6))  # the person is in focus, the scene falls back
        lamp = scene_light(base)
        base = shade(base, "left" if side == "right" else "right", style["shade"])
        base, layer = place_person(base, person, pf, side, style, lamp)
        # Letters stay off the head. White ones may touch a shoulder, in front of it; dark ones would vanish on dark clothes.
        # White ones without an outline would also vanish on light clothes, so they stay off those too.
        clothes = np.asarray(layer)[round(H * 0.5):round(H * 0.88)] > 60
        seen = np.asarray(base.convert("L"))[round(H * 0.5):round(H * 0.88)][clothes]
        pale = not style["stroke"] and seen.size > 0 and (seen > 145).mean() > 0.25
        a = np.asarray(layer)[round(H * 0.08):round(H * (0.64 if sum(ink) >= 300 and not pale else 0.88))] > 60
        cols = np.where(a.mean(0) > 0.10)[0]
        if side == "right":
            x0, x1 = 56, min(max((cols[0] if len(cols) else W * 0.55) + 26, W * 0.44), W * 0.62)
        else:
            x0, x1 = max(min((cols[-1] if len(cols) else W * 0.45) - 26, W * 0.56), W * 0.38), W - 56
    else:
        if side == "left" and style["shade"]:
            base = ImageEnhance.Brightness(base).enhance(1 - style["shade"] * 0.75)
        else:
            base = shade(base, "left", style["shade"])
        x0, x1 = 64, W - 64 if grad else W * 0.7
    centred = person is None and side == "left"  # with nobody in it, one of the four sits in the middle
    if centred:
        x0, x1 = 64, W - 64
    base = words(base, lines, style, job["font"], accent, ink, round(x0), round(x1), "center" if centred else "left")
    # YouTube takes up to 2 MB; a JPG at this size is far under it.
    if job["out"].lower().endswith(".jpg"):
        base.save(job["out"], "JPEG", quality=94, subsampling=0)
    else:
        base.save(job["out"], "PNG")
    return {"out": job["out"], "person": person is not None}


if __name__ == "__main__":
    spec = json.loads(sys.stdin.read())
    done = []
    for it in spec["items"]:
        os.makedirs(os.path.dirname(os.path.abspath(it["out"])), exist_ok=True)
        done.append(make(it))
    print("@@json " + json.dumps(done))
