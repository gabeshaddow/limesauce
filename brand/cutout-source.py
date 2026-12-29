# Cuts the raster lime off its black background (reference asset, not used by the app).
# Run: py -I brand/cutout-source.py   (needs Pillow and numpy; renders nothing itself)
# Alpha comes from the traced vector silhouette (brand/final/limesauce-mark-512.png is drawn on the source pixel
# grid, offset 157, 303), so the edge is clean. Edge pixels in the source are mixed with black, so their colour is
# replaced by the nearest solid pixel inside the lime: no dark halo on a light background.
import os
from PIL import Image, ImageFilter
import numpy as np
here = os.path.dirname(os.path.abspath(__file__))
root = os.path.dirname(here)
src = Image.open(os.path.join(root, 'assets', 'brand', 'limesauce-logo-source.webp')).convert('RGB').crop((157, 303, 669, 815))
mark = Image.open(os.path.join(here, 'final', 'limesauce-mark-512.png')).convert('RGBA')
alpha = np.asarray(mark)[:, :, 3].astype(np.float32)
solid = np.asarray(Image.fromarray((alpha > 250).astype(np.uint8) * 255).filter(ImageFilter.MinFilter(7))) > 0
rgb = np.asarray(src).astype(np.float32)
filled = rgb.copy(); known = solid.copy()
for _ in range(12):  # grow known colours outwards one pixel at a time
    acc = np.zeros_like(rgb); cnt = np.zeros(known.shape, np.float32)
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            k = np.roll(np.roll(known, dy, 0), dx, 1); c = np.roll(np.roll(filled, dy, 0), dx, 1)
            acc += c * k[:, :, None]; cnt += k
    grow = (~known) & (cnt > 0)
    filled[grow] = acc[grow] / cnt[grow][:, None]; known |= grow
out = np.dstack([filled, alpha]).clip(0, 255).astype(np.uint8)
img = Image.fromarray(out, 'RGBA')
bbox = img.getbbox(); img = img.crop(bbox)
img.save(os.path.join(root, 'assets', 'brand', 'limesauce-lime-cutout.png'))
print('wrote assets/brand/limesauce-lime-cutout.png', img.size)
