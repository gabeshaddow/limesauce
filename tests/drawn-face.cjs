'use strict';
// Simple drawn heads for the face finder's tests, so no photo of a person has to be in the project.
/** A picture of w x h with a soft pattern behind and one head for each [cx, cy, size, light]. Three bytes a pixel, blue first. */
function drawnFaces(w, h, heads) {
  const b = new Uint8Array(w * h * 3);
  const mix = (a, c, k) => a + (c - a) * Math.max(0, Math.min(1, k));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let p = [95 + 25 * Math.sin(x / 23), 105 + 20 * Math.sin(y / 31), 90 + 15 * Math.sin((x + y) / 41)];
    for (const [cx, cy, s, light = 1] of heads) {
      const u = (x - cx) / s, v = (y - cy) / s, blob = (ox, oy, rx, ry, soft, colour) => { const d = Math.hypot((u - ox) / rx, (v - oy) / ry); p = p.map((q, i) => mix(q, colour[i] * light, (1 - d) / soft)); };
      blob(0, -0.12, 0.47, 0.56, 0.05, [30, 38, 52]);                                         // hair
      if (v > 0.45) blob(0, 1.05, 0.85, 0.5, 0.05, [110, 60, 40]);                             // shoulders
      blob(0, 0.45, 0.17, 0.3, 0.1, [110, 140, 190]);                                          // neck
      blob(0, 0.02, 0.38, 0.5, 0.08, [135, 170, 222]);                                         // face
      blob(0, 0.3, 0.3, 0.26, 1.4, [118, 150, 205]);
      for (const k of [-1, 1]) {
        blob(k * 0.16, -0.17, 0.1, 0.022, 0.4, [35, 45, 62]);                                  // brow
        blob(k * 0.16, -0.05, 0.085, 0.045, 0.3, [235, 238, 240]); blob(k * 0.16, -0.05, 0.04, 0.043, 0.3, [30, 35, 45]);   // eye
        blob(k * 0.16, -0.05, 0.12, 0.09, 6, [60, 80, 120]);
        blob(k * 0.045, 0.145, 0.022, 0.016, 0.8, [60, 75, 120]);                              // nostril
      }
      blob(0.03, 0.06, 0.035, 0.12, 1.6, [105, 138, 190]);                                     // nose
      blob(0, 0.27, 0.13, 0.04, 0.5, [85, 85, 175]); blob(0, 0.268, 0.115, 0.009, 0.8, [40, 40, 95]);                       // mouth
    }
    const o = (y * w + x) * 3; for (let i = 0; i < 3; i++) b[o + i] = Math.max(0, Math.min(255, Math.round(p[i])));
  }
  return b;
}
module.exports = { drawnFaces };
