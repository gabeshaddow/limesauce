'use strict';
// Camera motion: punch-ins and zoom-outs on emphasis marks at the preset's rate and scale, eased,
// centred on the face, never two in a row at the same scale. Optional slow Ken Burns push for static
// shots, and beat snapping for music (beat grid from librosa via measure.py).

const r3 = (x) => Math.round(x * 1000) / 1000;

function snapToBeat(t, beats, maxShift = 0.25) {
  if (!beats || !beats.length) return t;
  let best = null;
  for (const b of beats) if (best == null || Math.abs(b - t) < Math.abs(best - t)) best = b;
  return Math.abs(best - t) <= maxShift ? best : t;
}

/**
 * Zoom events from emphasis marks (output time). opts: scales (cycled, never repeating back to back),
 * hold (seconds at the zoom), ease (seconds in/out, 0 = hard punch), minGap, maxPer10s, beats, cuts
 * (output cut times: a zoom that would straddle a cut ends at the cut), duration.
 */
function planZooms(marks, { scales = [1.12, 1.2], hold = 1.2, ease = 0.12, minGap = 2, maxPer10s = 2, beats = null, beatSync = false, cuts = [], duration = 0 } = {}) {
  const out = [];
  const cap = maxPer10s <= 0 ? 0 : Math.max(1, Math.floor((duration || 1) / 10 * maxPer10s + 0.5));
  let k = 0;
  for (const m of marks || []) {
    if (out.length >= cap) break;
    let t0 = beatSync ? snapToBeat(m.t, beats) : m.t;
    t0 = Math.max(0, t0 - (ease > 0 ? ease * 0.5 : 0));
    const prev = out[out.length - 1];
    if (prev && t0 - prev.t1 < minGap - hold) continue;
    let t1 = t0 + hold + ease;
    const cut = (cuts || []).find(c => c > t0 + 0.2 && c < t1);
    if (cut) t1 = cut;
    if (duration) t1 = Math.min(t1, duration);
    if (t1 - t0 < 0.3) continue;
    let s = scales[k % scales.length];
    if (prev && Math.abs(prev.scale - s) < 1e-3) { k++; s = scales[k % scales.length]; }
    if (prev && Math.abs(prev.scale - s) < 1e-3) s = r3(s + 0.04); // single-scale presets still alternate
    out.push({ t0: r3(t0), t1: r3(t1), scale: s, ease, w: m.w });
    k++;
  }
  return out;
}

/** Beat-grid zooms for music: a pulse every `everyBeats` beats (no transcript needed). */
function beatZooms(beats, { everyBeats = 4, scale = 1.08, hold = 0.35, ease = 0.06, duration = 0 } = {}) {
  const out = [];
  for (let i = 0; i < (beats || []).length; i += everyBeats) {
    const t0 = beats[i]; const t1 = Math.min(duration || Infinity, t0 + hold);
    if (t1 - t0 >= 0.15) out.push({ t0: r3(t0), t1: r3(t1), scale: i / everyBeats % 2 ? r3(scale + 0.04) : scale, ease });
  }
  return out;
}

const ss = (x) => `(${x})*(${x})*(3-2*(${x}))`;
/** Envelope 0..1 of one event as an ffmpeg expression (smoothstep in and out, or a hard punch). */
function envExpr(e) {
  if (!(e.ease > 0)) return `between(t,${e.t0},${e.t1})`;
  const up = `clip((t-${e.t0})/${e.ease},0,1)`, down = `clip((t-${r3(e.t1 - e.ease)})/${e.ease},0,1)`;
  return `(${ss(up)}-${ss(down)})`;
}

/** ffmpeg expression for the zoom factor at time t. */
function zoomExpr(events, { kenBurns = 0, duration = 0 } = {}) {
  const parts = (events || []).map(e => `${(e.scale - 1).toFixed(4)}*${envExpr(e)}`);
  if (kenBurns && duration > 0) parts.push(`${kenBurns.toFixed(4)}*t/${duration.toFixed(3)}`);
  return parts.length ? `1+${parts.join('+')}` : '1';
}

/** Zoom centre (fraction of the frame) moving to each event's face position (cx, cy) while it is zoomed. */
function centreExpr(events, key, base) {
  const parts = (events || []).filter(e => Number.isFinite(e[key]) && Math.abs(e[key] - base) > 0.01).map(e => `${(e[key] - base).toFixed(4)}*${envExpr(e)}`);
  return parts.length ? `(${base}+${parts.join('+')})` : String(base);
}

/** Filter chain: input already W x H; zoom around the face with the frame always covered. */
function motionFilter(events, { W = 1080, H = 1920, cx = 0.5, cy = 0.42, kenBurns = 0, duration = 0 } = {}) {
  const z = zoomExpr(events, { kenBurns, duration });
  if (z === '1') return null;
  const X = centreExpr(events, 'cx', cx), Y = centreExpr(events, 'cy', cy);
  return `scale=w='trunc(${W}*(${z})/2)*2':h=-2:eval=frame:flags=bicubic,crop=${W}:${H}:'max(0,min(iw-${W},iw*${X}-${W / 2}))':'max(0,min(ih-${H},ih*${Y}-${H / 2}))'`;
}

/** Evaluate the zoom at t in JS (same curve as the expression; used by tests and the score). */
function zoomAt(events, t) {
  const ss = (x) => x * x * (3 - 2 * x);
  const cl = (x) => Math.max(0, Math.min(1, x));
  let z = 1;
  for (const e of events) z += e.ease > 0 ? (e.scale - 1) * (ss(cl((t - e.t0) / e.ease)) - ss(cl((t - (e.t1 - e.ease)) / e.ease))) : (t >= e.t0 && t <= e.t1 ? e.scale - 1 : 0);
  return z;
}

module.exports = { planZooms, beatZooms, zoomExpr, centreExpr, motionFilter, zoomAt, snapToBeat };
