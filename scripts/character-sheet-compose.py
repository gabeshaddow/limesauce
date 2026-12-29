"""Character sheet layout (character-sheet.cjs): panels side by side at one height on a neutral grey
background, a plain label under each and a title on top. Pillow only.

python character-sheet-compose.py --out sheet.png --title "Name: character sheet" --panel a.png --label Front ...
"""
import argparse
from PIL import Image, ImageDraw, ImageFont

FONTS = ["C:/Windows/Fonts/segoeui.ttf", "C:/Windows/Fonts/arial.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"]


def font(size):
    for f in FONTS:
        try:
            return ImageFont.truetype(f, size)
        except OSError:
            continue
    return ImageFont.load_default()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--title", default="Character sheet")
    ap.add_argument("--panel", action="append", default=[])
    ap.add_argument("--label", action="append", default=[])
    ap.add_argument("--height", type=int, default=900)
    a = ap.parse_args()
    if not a.panel:
        raise SystemExit("no panels")
    h = a.height
    ims = []
    for p in a.panel:
        im = Image.open(p).convert("RGB")
        w = round(im.width * h / im.height)
        ims.append(im.resize((w, h), Image.LANCZOS))
    gap, pad, title_h, label_h = 24, 40, 90, 60
    width = pad * 2 + sum(i.width for i in ims) + gap * (len(ims) - 1)
    height = pad + title_h + h + label_h + pad
    sheet = Image.new("RGB", (width, height), (214, 214, 212))
    d = ImageDraw.Draw(sheet)
    d.text((pad, pad), a.title, fill=(30, 30, 30), font=font(48))
    x = pad
    for i, im in enumerate(ims):
        sheet.paste(im, (x, pad + title_h))
        lab = a.label[i] if i < len(a.label) else ""
        f = font(30)
        tw = d.textlength(lab, font=f)
        d.text((x + (im.width - tw) / 2, pad + title_h + h + 12), lab, fill=(40, 40, 40), font=f)
        x += im.width + gap
    sheet.save(a.out)
    print(a.out, sheet.width, sheet.height)


if __name__ == "__main__":
    main()
