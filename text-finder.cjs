'use strict';
// Where text is part of the picture itself: subtitles that were burned in, a name bar at the bottom, a title.
// Clips keeps its own words off those places. No model: letters are many sharp up and down strokes in a row, with calm
// above and below the line. Leaves, bricks and hair have the strokes but not the calm, or not the shape of a line.
//   findText(bgr, w, h) gives [{ x0, y0, x1, y1 }] in fractions of the picture.
const CW = 8, CH = 4;       // the picture is judged in cells this big
const EDGE = 48;            // how much brighter or darker the next spot must be to be the side of a letter (0 to 255)
const GAP = 3;             // cells between two words of one line

function findText(all, W, H) {
  // a tall or a very big picture has bigger letters: skip spots, so a letter always covers about as many
  const k = Math.max(1, Math.round(Math.min(W, H) / 540)), w = Math.floor(W / k), h = Math.floor(H / k);
  let px = all;
  if (k > 1) { px = new Uint8Array(w * h * 3); for (let y = 0, o = 0; y < h; y++) for (let x = 0, i = y * k * W * 3; x < w; x++, i += k * 3) { px[o++] = all[i]; px[o++] = all[i + 1]; px[o++] = all[i + 2]; } }
  const cols = Math.floor(w / CW), rows = Math.floor(h / CH); if (cols < 8 || rows < 8) return [];
  const count = new Uint8Array(cols * rows), line = new Int16Array(w);
  for (let y = 0; y < rows * CH; y++) {
    for (let x = 0, i = y * w * 3; x < w; x++, i += 3) line[x] = (px[i] * 29 + px[i + 1] * 150 + px[i + 2] * 77) >> 8;
    const r = (y / CH | 0) * cols;
    for (let x = 1, end = cols * CW; x < end; x++) { const d = line[x] - line[x - 1]; if (d > EDGE || d < -EDGE) count[r + (x / CW | 0)]++; }
  }
  // in every row of cells: the stretches full of strokes. The space between two letters and two words belongs to them.
  const lines = [], live = [];
  const strokes = (r, a, b) => { if (r < 0 || r >= rows) return 0; let n = 0; for (let c = a; c <= b; c++) n += Math.min(count[r * cols + c], 6); return n / (b - a + 1); };
  for (let r = 0; r <= rows; r++) {
    const runs = [];
    if (r < rows) for (let c = 0, a = -1, last = -9; c <= cols; c++) {
      if (c < cols && count[r * cols + c] < 2) continue;
      if (c === cols || c - last > GAP) { if (a >= 0 && (last - a + 1) * CW >= w * 0.06) runs.push({ a, b: last }); a = c; }
      last = c;
    }
    // rows with about the same stretch under each other are one line; a stretch that is much wider or narrower is something else
    for (let k = live.length - 1; k >= 0; k--) {
      const t = live[k], on = runs.map((q) => ({ q, same: (Math.min(q.b, t.b) - Math.max(q.a, t.a) + 1) / (Math.max(q.b, t.b) - Math.min(q.a, t.a) + 1) })).sort((x, y) => y.same - x.same)[0];
      if (on && on.same >= 0.6) { t.r1 = r; t.a = Math.min(t.a, on.q.a); t.b = Math.max(t.b, on.q.b); runs.splice(runs.indexOf(on.q), 1); } else { lines.push(t); live.splice(k, 1); }
    }
    for (const q of runs) live.push({ ...q, r0: r, r1: r });
  }
  const out = [];
  for (const t of lines) {
    const tall = ((t.r1 - t.r0 + 1) * CH) / h, wide = (t.b - t.a + 1) * CW; if (tall < 0.013 || tall > 0.13 || wide < (t.r1 - t.r0 + 1) * CH * 2) continue;
    let inside = 0, busy = 0; for (let r = t.r0; r <= t.r1; r++) { inside += strokes(r, t.a, t.b); for (let c = t.a; c <= t.b; c++) busy += count[r * cols + c] >= 1 ? 1 : 0; }
    inside /= t.r1 - t.r0 + 1; busy /= (t.r1 - t.r0 + 1) * (t.b - t.a + 1);
    const above = Math.min(strokes(t.r0 - 2, t.a, t.b), strokes(t.r0 - 3, t.a, t.b)), below = Math.min(strokes(t.r1 + 2, t.a, t.b), strokes(t.r1 + 3, t.a, t.b));
    if (inside < 3 || busy < 0.8 || above > inside * 0.6 || below > inside * 0.6) continue;
    // the tops and tails of the letters stick out a little
    out.push({ x0: (t.a * CW) / w, y0: Math.max(0, (t.r0 * CH) / h - 0.008), x1: Math.min(1, ((t.b + 1) * CW) / w), y1: Math.min(1, ((t.r1 + 1) * CH) / h + 0.008) });
  }
  return out.length > 14 ? [] : out; // a page full of text (a screen recording) has no line to stay away from
}

module.exports = { findText };
