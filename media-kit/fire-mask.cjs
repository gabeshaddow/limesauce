'use strict';
// media-kit: pixel analysis of a still (fire region mask, other flames, fire focus share, secondary light crops).

/** Third look: the brightest light sources away from the main fire (where a second stove or a lantern hides),
 * from the same warm-blob detection as the loop mask. Returns crop boxes in still pixels, largest first. */
function secondaryLightBoxes(rgb, W, H, { max = 2, minSide = 0.28, hideMargin = 0.15 } = {}) {
  const m = fireMask(rgb, W, H);
  if (!m) return [];
  const side = Math.round(Math.min(W, H) * minSide);
  // The main fireplace hidden in the crop: its grown fire box plus a wide margin, because the detected flame box can
  // be one corner of a wide firebox (fo-mvdyllad still-1-4: box on the left jamb glow, flames 76 px to its right at
  // 640 px). The margin is the larger of 15% of the frame and the box itself, sideways, and of 15% of the frame and
  // the box height up and down. Lights inside it are skipped and the whole zone is blacked out in every crop, so a
  // crop never shows the main fireplace. The lantern-stove of fo-mvdx9pxt sits 131 px from its fire box.
  const [mx1, my1, mx2, my2] = m.box, mw = mx2 - mx1, mh = my2 - my1;
  const gx = Math.max(W * hideMargin, mw), gy = Math.max(H * hideMargin, mh);
  const hide = [Math.max(0, Math.round(mx1 - gx)), Math.max(0, Math.round(my1 - gy)), Math.min(W, Math.round(mx2 + gx)), Math.min(H, Math.round(my2 + gy * 0.5))];
  const inHide = (e) => { const cx = (e.flame[0] + e.flame[2]) / 2, cy = (e.flame[1] + e.flame[3]) / 2; return cx >= hide[0] && cx <= hide[2] && cy >= hide[1] && cy <= hide[3]; };
  const over = (b) => b[2] > hide[0] && b[0] < hide[2] && b[3] > hide[1] && b[1] < hide[3];
  return m.extras.filter((e) => !inHide(e)).sort((a, b) => b.pixels - a.pixels).slice(0, max).map((e) => {
    const [x1, y1, x2, y2] = e.flame;
    const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2, pad = 3;
    const w = Math.min(W, Math.max(side, (x2 - x1) * 4)), h = Math.min(H, Math.max(side, (y2 - y1) * 4));
    let bx = Math.max(0, Math.min(W - w, cx - w / 2)), by = Math.max(0, Math.min(H - h, cy - h * 0.6));
    // Slide the crop off the hidden zone when the light stays inside it: a black strip on the edge of a tight crop
    // flips the 4B's answer (measured on the lantern-stove: wood logs without it, cannot tell with a 2 px strip).
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    if (over([bx, by, bx + w, by + h])) {
      // keep the flame inside: lo = its right/bottom edge, hi = its left/top edge
      if (cx < hide[0]) bx = clamp(Math.min(bx, hide[0] - w), x2 + pad - w, x1 - pad);
      else if (cx > hide[2]) bx = clamp(Math.max(bx, hide[2]), x2 + pad - w, x1 - pad);
      if (over([bx, by, bx + w, by + h]) && cy < hide[1]) by = clamp(Math.min(by, hide[1] - h), y2 + pad - h, y1 - pad);
      bx = clamp(bx, 0, W - w); by = clamp(by, 0, H - h);
    }
    const box = [Math.round(bx), Math.round(by), Math.round(bx + w), Math.round(by + h)];
    return { box, flame: e.flame, pixels: e.pixels, mainBox: hide, blackout: over(box) };
  });
}
/** Pixel half of the owner's 'clear focal point' rule: the main fire blob (same detector as the loop mask), grown over its
 * firebox, must cover at least minShare of the frame. Measured at 640x360 on the saved stills: good fireplaces
 * 0.0069 to 0.046, the recipe fire pit (mvfro98i) no fire found at all, and fo-mvdvsfdy still-1-3 0.0033 where the
 * biggest warm blob is a wall lamp because the real fire is tiny. */
const MIN_FIRE_SHARE = 0.005;
function fireFocus(rgb, W, H, { minShare = MIN_FIRE_SHARE } = {}) {
  const m = fireMask(rgb, W, H, { extra: false });
  if (!m) return { pass: false, share: 0, reason: 'no clear fire found in the picture (too small or not a fireplace fire)' };
  const [x1, y1, x2, y2] = m.box, share = Math.round(((x2 - x1) * (y2 - y1)) / (W * H) * 10000) / 10000;
  return share >= minShare ? { pass: true, share } : { pass: false, share, reason: `the fire is too small to be the focal point (${(share * 100).toFixed(2)}% of the frame, needs ${(minShare * 100).toFixed(1)}%)` };
}

/**
 * Fire region of a still (rgb24 buffer, W x H): the largest connected blob of bright, saturated warm pixels
 * (flames and embers), grown to cover the firebox and the flame tips, with a soft edge.
 * Returns { mask: Uint8Array (W*H, 255 = animate), box, fireBox, coverage } or null when no fire is found.
 * Every pixel outside the mask is copied from one frame, so the room is identical at the loop seam.
 */
// Flame colour levels, strictest first: saturated orange flames, then paler flames, then bright warm glow.
// Warm-lit stone joins the flames at the looser levels, so a level only counts when its box stays small.
const FIRE_LEVELS = [
  { r: 230, g: 90, bOverR: 0.42 },
  { r: 200, g: 70, bOverR: 0.5 },
  { r: 215, g: 90, bOverR: 0.62 },
];
/**
 * Secondary flames for the loop mask: blobs of the fire's colour level outside its grown box, largest first.
 * A candle flame at 1280x720 is about 30 to 600 px. Each is grown (wider and taller than the flame, a flame
 * tongue rises) into a soft box; a grown box over maxBoxFrac of the frame is lit wall, not a flame, and skipped.
 */
function extraFlames(blobs, W, H, main, mainBox, { max = 6, minFrac = 0.00003, growX = 1.0, growUp = 1.6, growDown = 0.6, maxBoxFrac = 0.02, minSide = 0.012 } = {}) {
  const n = W * H, out = [];
  const [mx1, my1, mx2, my2] = mainBox;
  const minPx = Math.max(4, Math.round(Math.min(W, H) * minSide));
  for (const b of blobs.filter((x) => x !== main && x.count >= Math.max(12, n * minFrac)).sort((a, c) => c.count - a.count)) {
    if (out.length >= max) break;
    if (b.x2 >= mx1 && b.x1 <= mx2 && b.y2 >= my1 && b.y1 <= my2) continue; // part of the main fire box
    const bw = b.x2 - b.x1 + 1, bh = b.y2 - b.y1 + 1;
    const gx = Math.max(minPx, Math.round(bw * growX)), gu = Math.max(minPx, Math.round(bh * growUp)), gd = Math.max(Math.round(minPx / 2), Math.round(bh * growDown));
    const box = [Math.max(0, b.x1 - gx), Math.max(0, b.y1 - gu), Math.min(W - 1, b.x2 + gx), Math.min(H - 1, b.y2 + gd)];
    if ((box[2] - box[0]) * (box[3] - box[1]) > n * maxBoxFrac) continue;
    if (out.some((e) => box[2] >= e.box[0] && box[0] <= e.box[2] && box[3] >= e.box[1] && box[1] <= e.box[3])) {
      // overlapping extras (two candles side by side) merge into one box
      const e = out.find((x) => box[2] >= x.box[0] && box[0] <= x.box[2] && box[3] >= x.box[1] && box[1] <= x.box[3]);
      e.box = [Math.min(e.box[0], box[0]), Math.min(e.box[1], box[1]), Math.max(e.box[2], box[2]), Math.max(e.box[3], box[3])];
      e.pixels += b.count; continue;
    }
    out.push({ box, flame: [b.x1, b.y1, b.x2, b.y2], pixels: b.count, feather: 0 });
  }
  for (const e of out) e.feather = Math.max(2, Math.round(0.25 * Math.min(e.box[2] - e.box[0], e.box[3] - e.box[1])));
  return out;
}
function fireMask(rgb, W, H, { growX = 0.6, growUp = 1.1, growDown = 0.4, minFrac = 0.0002, maxBoxFrac = 0.12, levels = FIRE_LEVELS, extra = {} } = {}) {
  const n = W * H;
  for (const [li, lv] of levels.entries()) {
    const hot = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
      if (r >= lv.r && g >= lv.g && b <= r * lv.bOverR) hot[i] = 1;
    }
    const label = new Uint8Array(n);
    let best = null;
    const blobs = [];
    const stack = [];
    for (let s0 = 0; s0 < n; s0++) {
      if (!hot[s0] || label[s0]) continue;
      label[s0] = 1; stack.push(s0);
      let count = 0, x1 = W, y1 = H, x2 = 0, y2 = 0;
      while (stack.length) {
        const p = stack.pop(); count += 1;
        const x = p % W, y = (p - x) / W;
        if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y;
        // 8-neighbour so thin flame tongues stay attached to the fire
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if ((dx || dy) && xx >= 0 && yy >= 0 && xx < W && yy < H) { const q = yy * W + xx; if (hot[q] && !label[q]) { label[q] = 1; stack.push(q); } }
        }
      }
      const blob = { count, x1, y1, x2, y2 };
      blobs.push(blob);
      if (!best || count > best.count) best = blob;
    }
    if (!best || best.count < n * minFrac) continue;
    const bw = best.x2 - best.x1 + 1, bh = best.y2 - best.y1 + 1;
    const bx1 = Math.max(0, Math.round(best.x1 - bw * growX)), bx2 = Math.min(W - 1, Math.round(best.x2 + bw * growX));
    const by1 = Math.max(0, Math.round(best.y1 - bh * growUp)), by2 = Math.min(H - 1, Math.round(best.y2 + bh * growDown));
    if ((bx2 - bx1) * (by2 - by1) > n * maxBoxFrac) continue; // the whole lit wall, not the flames
    const feather = Math.max(3, Math.round(0.18 * Math.min(bx2 - bx1, by2 - by1)));
    const mask = new Uint8Array(n);
    let sum = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const d = Math.min(x - bx1, bx2 - x, y - by1, by2 - y); // distance inside the box edge
      const v = d < 0 ? 0 : d >= feather ? 255 : Math.round(255 * (d / feather));
      mask[y * W + x] = v;
    }
    // Other small flames (candles, lanterns, a second stove): the next largest blobs of the same colour level
    // outside the fire box, each grown into a small soft box, so they flicker instead of freezing.
    const extras = extra === false ? [] : extraFlames(blobs, W, H, best, [bx1, by1, bx2, by2], extra || {});
    for (const e of extras) {
      const [ex1, ey1, ex2, ey2] = e.box;
      for (let y = ey1; y <= ey2; y++) for (let x = ex1; x <= ex2; x++) {
        const d = Math.min(x - ex1, ex2 - x, y - ey1, ey2 - y);
        const v = d >= e.feather ? 255 : Math.round(255 * (d / e.feather));
        if (v > mask[y * W + x]) mask[y * W + x] = v;
      }
    }
    for (let i = 0; i < n; i++) sum += mask[i];
    return { mask, box: [bx1, by1, bx2, by2], fireBox: [best.x1, best.y1, best.x2, best.y2], extras, feather, level: li, coverage: Math.round(sum / 255 / n * 10000) / 10000 };
  }
  return null;
}

module.exports = { FIRE_LEVELS, extraFlames, fireMask, secondaryLightBoxes, MIN_FIRE_SHARE, fireFocus };
