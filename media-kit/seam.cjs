'use strict';
// media-kit: loop seam measurement (frame-step ratio, best loop window, masked seam, audit verdict).
const F = require('./video-helpers.cjs');

/** Seam: frame change at the join compared with the clip's average frame-to-frame motion. */
function seamScore(frames) {
  const n = frames.length;
  if (n < 3) return { ok: false, error: 'Too few frames to measure the seam.' };
  let sum = 0;
  for (let i = 1; i < n; i++) sum += F.frameDiff(frames[i - 1], frames[i]);
  const meanStep = sum / (n - 1);
  const seamDiff = F.frameDiff(frames[n - 1], frames[0]);
  const ratio = meanStep > 0 ? seamDiff / meanStep : (seamDiff > 0 ? Infinity : 1);
  const moves = meanStep >= 0.0008;
  const pass = moves && ratio <= 2;
  const score = Math.round(100 * Math.max(0, Math.min(1, 1 - (ratio - 1) / 3)));
  const r4 = (x) => Math.round(x * 10000) / 10000;
  return {
    ok: true, pass, score, ratio: Math.round(ratio * 100) / 100, seamDiff: r4(seamDiff), meanStep: r4(meanStep), frames: n, moves,
    detail: !moves ? 'The loop barely moves (frozen fire).' : pass ? `Seam change ${r4(seamDiff)} vs average frame step ${r4(meanStep)} (${Math.round(ratio * 100) / 100}x): looks like a normal frame step.` : `Seam change ${r4(seamDiff)} is ${Math.round(ratio * 100) / 100}x the average frame step ${r4(meanStep)}: the join is visible.`,
  };
}

/** Best loop window inside a clip: the [start, end) range of at least minLen frames whose jump from end-1 back
 * to start is the smallest compared with its own average frame step (same measure as seamScore). */
function bestLoopWindow(frames, { minLen = 48 } = {}) {
  const n = frames.length;
  if (n < minLen + 1) return { start: 0, end: n, ratio: null };
  const pre = [0];
  for (let i = 1; i < n; i++) pre.push(pre[i - 1] + F.frameDiff(frames[i - 1], frames[i]));
  let best = { start: 0, end: n, ratio: Infinity };
  for (let a = 0; a + minLen <= n; a++) for (let b = a + minLen; b <= n; b++) {
    const mean = (pre[b - 1] - pre[a]) / (b - 1 - a);
    if (!(mean > 0)) continue;
    const r = F.frameDiff(frames[b - 1], frames[a]) / mean;
    if (r < best.ratio) best = { start: a, end: b, ratio: Math.round(r * 100) / 100 };
  }
  return best;
}

/**
 * Seam of a loop file, measured on the whole frame (64x36 grey, as before) and, for a masked loop, also on the
 * fire box (the only region that moves; every other pixel is identical on both sides of the join).
 * grab(file, vf, w, h) returns grey frames. drop = ignore the last frame (it repeats frame 0).
 */
const EXTRA_SEAM_MAX = 2.5;
async function measureSeam(grab, file, drop, box = null, extras = []) {
  const g = await grab(file);
  const full = seamScore(drop ? g.slice(0, Math.max(3, g.length - 1)) : g);
  if (!box || !full.ok) return { ...full, full, fire: null };
  const crop = async ([x1, y1, x2, y2]) => {
    const cw = 48, ch = Math.max(8, Math.round(48 * (y2 - y1) / Math.max(1, x2 - x1)));
    const c = await grab(file, `crop=${x2 - x1}:${y2 - y1}:${x1}:${y1}`, cw, ch);
    return seamScore(drop ? c.slice(0, Math.max(3, c.length - 1)) : c);
  };
  const fire = await crop(box);
  // Candles and lanterns animate too (extra mask boxes): each one that moves must also join like a frame step.
  const ex = [];
  for (const b of extras || []) { const s = await crop(b); ex.push({ box: b, ok: s.ok, moves: !!s.moves, ratio: s.ratio, seamDiff: s.seamDiff, meanStep: s.meanStep }); }
  const exMoving = ex.filter((e) => e.ok && e.moves);
  const exWorst = exMoving.length ? Math.max(...exMoving.map((e) => e.ratio)) : null;
  const ratio = Math.max(full.ratio, fire.ratio);
  // A candle box is a few dozen pixels, so its step is noisier than the fire box: 2.5x (measured on 6 saved loops:
  // moving candles join at 0.6x to 2.5x after the 0.5 s blend; frozen ones read 1x or a divide-by-zero spike).
  const pass = fire.ok && fire.moves && fire.ratio <= 2 && full.ratio <= 2 && (exWorst == null || exWorst <= EXTRA_SEAM_MAX);
  const exText = ex.length ? ` Other flames: ${exMoving.length} of ${ex.length} move${exWorst != null ? `, worst seam ${exWorst}x` : ''}.` : '';
  const detail = `Room outside the fire is frozen (identical at the join). Fire region: seam ${fire.seamDiff} vs step ${fire.meanStep} (${fire.ratio}x); whole frame ${full.ratio}x.${exText} ${pass ? 'Looks like a normal frame step.' : 'The join is visible.'}`;
  return { ok: fire.ok, pass, moves: fire.moves, ratio, score: Math.round(100 * Math.max(0, Math.min(1, 1 - (ratio - 1) / 3))), seamDiff: fire.seamDiff, meanStep: fire.meanStep, frames: full.frames, detail, full, fire, extras: ex, extrasWorst: exWorst };
}

/** Audit seam: the loop-step measurement AND the delivered 1080p/4K loop must both pass. */
function seamForAudit(se, delivered, seal = null) {
  if (!delivered) return { pass: !!se.pass, detail: se.detail };
  // Phase 2: when the delivered loop was verified (SSIM + optical flow), that verdict decides; the label is shown.
  const verified = seal && seal.status && seal.verification;
  const pass = !!se.pass && (verified ? !!seal.verification.pass : !!delivered.pass);
  const p2 = verified ? ` ${seal.label} (${seal.verification.pass ? 'passes' : 'fails'}: SSIM ${seal.verification.ssim}, seam flow ${seal.verification.flowRatio}x the clip median).` : '';
  return { pass, detail: `Loop: ${se.ratio}x (${se.method || 'as rendered'}). Delivered loop: ${delivered.ratio != null ? delivered.ratio + 'x' : delivered.error}${delivered.fireRatio != null ? ` (fire ${delivered.fireRatio}x, whole frame ${delivered.fullRatio}x)` : ''}.${p2}` };
}

module.exports = { seamScore, bestLoopWindow, EXTRA_SEAM_MAX, measureSeam, seamForAudit };
