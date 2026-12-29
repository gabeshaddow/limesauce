'use strict';
// Two-speaker framing for raw 16:9 sources (podcasts, interviews) cut to 9:16.
// Input: scripts/viral/speakers.py output (YuNet faces with mouth motion per sample, shot cuts) plus the
// Whisper words and RMS envelope the engine already has. Per shot:
//   - faces are grouped into tracks by position; tracks seen in under 35% of the shot's samples, or under half
//     the size of the biggest face (posters, screens, people off the set), are dropped
//   - one track: frame it; two that fit one 9:16 crop together: frame both
//   - otherwise pick the active speaker: smoothed mouth motion, boosted by how well it rises and falls with
//     the audio energy (Pearson over +-1 s), only while someone is speaking (Whisper words)
//   - hysteresis: the other face must lead by `margin` for `minLead` seconds, and the current one must have
//     held for `minDwell` seconds, before the crop switches; a new shot always picks afresh
//   - with voices (scripts/viral/diarize.py: who speaks when, from speaker embeddings over the Whisper words)
//     the crop follows the VOICE instead: each voice is linked to the face whose mouth moves while that voice
//     talks (evidence pooled over every two-speaker shot of the clip, so one shot where a listener drinks or
//     laughs cannot flip it), and the crop switches at the start of each new turn (turns under `minTurn`
//     seconds such as 'yeah' are backchannel and ignored, a turn shorter than `minHold` (1.5 s) never takes
//     the crop, and every speaker holds the crop at least `minHold` seconds)
// Output: crop path segments [{t0, t1, cx}] in source seconds (cx = centre as a fraction of the content box).
// cropXExpr() turns a path (in output time) into an ffmpeg crop x expression with eased pans between speakers.

const r3 = (x) => Math.round(x * 1000) / 1000;
const mean = (a) => a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0;
const median = (a) => { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

function pearson(a, b) {
  const n = Math.min(a.length, b.length); if (n < 4) return 0;
  const ma = mean(a.slice(0, n)), mb = mean(b.slice(0, n));
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; num += x * y; da += x * x; db += y * y; }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

/** Group a shot's faces into tracks by horizontal position. */
function tracksFor(samples, { minScore = 0.6, minW = 0.015, keep = 0.35, minTrackScore = 0.72 } = {}) {
  const tracks = [];
  for (const [si, s] of samples.entries()) {
    const used = new Set();
    for (const f of (s.faces || []).filter(f => (f.s == null || f.s >= minScore) && (f.fw || 0) >= minW).sort((a, b) => b.fw - a.fw)) {
      let best = null, bd = Infinity;
      for (const [ti, t] of tracks.entries()) { if (used.has(ti)) continue; const d = Math.abs(t.cx - f.cx); if (d < Math.max(0.06, 1.5 * Math.max(t.fw, f.fw)) && d < bd) { best = ti; bd = d; } }
      if (best == null) { tracks.push({ cx: f.cx, cy: f.cy, fw: f.fw, n: 0, at: new Map(), sc: [] }); best = tracks.length - 1; }
      const t = tracks[best]; used.add(best);
      t.n++; t.cx += (f.cx - t.cx) / t.n; t.cy += ((f.cy ?? 0.4) - t.cy) / t.n; t.fw += (f.fw - t.fw) / t.n;
      t.at.set(si, f); if (f.s != null) t.sc.push(f.s);
    }
  }
  // a track whose detections are weak on average is a face-like object (a drum head, a lamp, a print on a
  // shirt): YuNet scores real faces in a wide two-shot about 0.85+, those objects about 0.6
  const kept = tracks.filter(t => t.n >= keep * samples.length && (!t.sc.length || median(t.sc) >= minTrackScore));
  // two people in one conversation sit at a similar distance from the camera; a face under half the size of
  // the biggest one is background (a poster, a screen, someone off the set) and never gets the crop
  const big = kept.reduce((m, t) => Math.max(m, t.fw), 0);
  return kept.filter(t => t.fw >= 0.5 * big).sort((a, b) => b.n * b.fw - a.n * a.fw);
}

function speechMask(times, words = [], pad = 0.12) {
  const w = (words || []).filter(x => x.e > x.s).sort((a, b) => a.s - b.s);
  let j = 0;
  return times.map(t => { while (j < w.length && w[j].e + pad < t) j++; return j < w.length && w[j].s - pad <= t; });
}

function smoothSeries(v, half) {
  const out = new Array(v.length).fill(0);
  let s = 0, lo = 0, hi = -1;
  for (let i = 0; i < v.length; i++) {
    while (hi < Math.min(v.length - 1, i + half)) s += v[++hi];
    while (lo < i - half) s -= v[lo++];
    out[i] = s / (hi - lo + 1);
  }
  return out;
}

/** Voice label per sample time from diarize.py frames (null = nobody speaking or the frame is undecided). */
function voiceLabels(times, voices, { minD = 0.04 } = {}) {
  const fr = (voices && voices.frames) || []; const hop = (voices && voices.hop) || 0.25;
  let j = 0;
  return times.map(t => {
    while (j < fr.length - 1 && Math.abs(fr[j + 1].t - t) <= Math.abs(fr[j].t - t)) j++;
    const f = fr[j];
    return f && Math.abs(f.t - t) <= hop * 0.75 && (f.d == null || f.d >= minD) ? f.k : null;
  });
}

/**
 * How strongly voice 0 belongs to the left face (positive) or the right one (negative) in one shot:
 * mean mouth motion of each face while each voice talks, (left - right | voice 0) - (left - right | voice 1),
 * weighted by the square root of how many samples back it. Returns { score, n }.
 */
function linkEvidence(ss, left, right, labels) {
  const acc = [[[0, 0], [0, 0]], [[0, 0], [0, 0]]]; // acc[voice][side] = [sum, n]
  for (let i = 0; i < ss.length; i++) {
    const k = labels[i]; if (k == null) continue;
    [left, right].forEach((tr, side) => { const f = tr.at.get(i); if (f) { acc[k][side][0] += f.m || 0; acc[k][side][1]++; } });
  }
  const m = (k, side) => acc[k][side][1] ? acc[k][side][0] / acc[k][side][1] : null;
  const d0 = m(0, 0) != null && m(0, 1) != null ? m(0, 0) - m(0, 1) : null;
  const d1 = m(1, 0) != null && m(1, 1) != null ? m(1, 0) - m(1, 1) : null;
  if (d0 == null && d1 == null) return { score: 0, n: 0 };
  const n = Math.min(acc[0][0][1] + acc[0][1][1], acc[1][0][1] + acc[1][1][1]) || Math.max(acc[0][0][1], acc[1][0][1]);
  return { score: ((d0 || 0) - (d1 || 0)) * Math.sqrt(n), n };
}

/** Speaking turns from per-sample voice labels: runs of one voice, silence inside a run allowed up to `gap` s. */
function voiceTurns(times, labels, { gap = 1.2, step = 0.1 } = {}) {
  const turns = [];
  for (let i = 0; i < times.length; i++) {
    const k = labels[i]; if (k == null) continue;
    const p = turns[turns.length - 1];
    if (p && p.k === k && times[i] - p.last <= gap) { p.last = times[i]; p.n++; }
    else turns.push({ k, start: times[i], last: times[i], n: 1 });
  }
  return turns.map(t => ({ k: t.k, start: r3(t.start), end: r3(t.last + step), n: t.n }));
}

/**
 * Plan the crop path. sp = speakers.py JSON; words = Whisper words (source s); rms = { hop, db } from analyze.py.
 * cropFrac = width of the 9:16 crop as a fraction of the content width (607/1920 = 0.316 for 1080p).
 */
function planSpeakers(sp, { words = [], rms = null, duration = null, cropFrac = 0.316, minDwell = 1.4, minLead = 0.6, margin = 1.3, smooth = 0.75, fallbackCx = 0.5, voices = null, minTurn = 0.7, minHold = 1.5, lead = 0.12 } = {}) {
  const samples = (sp && sp.samples) || [];
  const dur = duration || (samples.length ? samples[samples.length - 1].t + (sp.step || 0.1) : 0);
  const step = sp && sp.step || (samples.length > 1 ? samples[1].t - samples[0].t : 0.1);
  const cuts = [...new Set((sp && sp.cuts || []).filter(t => t > 0.2 && t < dur - 0.2))].sort((a, b) => a - b);
  const bounds = [0, ...cuts, dur];
  const segs = []; const shots = [];
  let lastCx = fallbackCx;
  const energyAt = rms && rms.db ? (t) => Math.pow(10, (rms.db[Math.min(rms.db.length - 1, Math.max(0, Math.round(t / rms.hop)))] || -80) / 20) : null;
  const cutSet = new Set(cuts.map(r3));
  const push = (t0, t1, cx, why, track = null) => {
    if (t1 - t0 <= 0.001) return;
    const p = segs[segs.length - 1];
    if (p && Math.abs(p.cx - cx) < 0.01 && Math.abs(p.t1 - t0) < 0.01) { p.t1 = r3(t1); return; }
    segs.push({ t0: r3(t0), t1: r3(t1), cx: r3(cx), why, track, ...(cutSet.has(r3(t0)) ? { cut: true } : {}) });
  };
  const useVoices = !!(voices && voices.speakers === 2 && (voices.frames || []).length);
  // pass 1: who is who. Voice-to-face evidence from every two-speaker shot, pooled by side (left/right)
  const shotData = [];
  let globalLink = 0;
  for (let b = 0; b < bounds.length - 1; b++) {
    const t0 = bounds[b], t1 = bounds[b + 1];
    const ss = samples.filter(s => s.t >= t0 && s.t < t1);
    const tr = tracksFor(ss).slice(0, 2);
    const d = { t0, t1, ss, tr };
    if (useVoices && tr.length === 2) {
      const [a, c] = tr[0].cx < tr[1].cx ? [tr[0], tr[1]] : [tr[1], tr[0]];
      if (!(c.cx - a.cx + Math.max(a.fw, c.fw) <= cropFrac * 0.9)) {
        d.labels = voiceLabels(ss.map(s => s.t), voices);
        d.link = linkEvidence(ss, a, c, d.labels);
        globalLink += d.link.score;
      }
    }
    shotData.push(d);
  }
  let voiceShots = 0;
  for (const { t0, t1, ss, tr, labels, link } of shotData) {
    const shot = { t0: r3(t0), t1: r3(t1), tracks: tr.map(t => ({ cx: r3(t.cx), fw: r3(t.fw), seen: Math.round(t.n / Math.max(1, ss.length) * 100) })), mode: null };
    shots.push(shot);
    if (!tr.length) { shot.mode = 'no face'; push(t0, t1, lastCx, 'no face: keep'); continue; }
    if (tr.length === 1) { shot.mode = 'one face'; lastCx = tr[0].cx; push(t0, t1, tr[0].cx, 'one face'); continue; }
    const [a, c] = tr[0].cx < tr[1].cx ? [tr[0], tr[1]] : [tr[1], tr[0]];
    if (c.cx - a.cx + Math.max(a.fw, c.fw) <= cropFrac * 0.9) { shot.mode = 'both fit'; lastCx = (a.cx + c.cx) / 2; push(t0, t1, lastCx, 'two faces fit one crop'); continue; }
    shot.mode = 'active speaker';
    const times = ss.map(s => s.t);
    if (labels && link) {
      // the shot's own evidence counts twice (it is also inside the pooled total): a re-seated pair still links
      const total = globalLink + link.score;
      if (Math.abs(total) > 1e-6) {
        const sideOf = total > 0 ? [0, 1] : [1, 0]; // voice k -> side index (0 = left face a, 1 = right face c)
        const cxV = [[a.cx, c.cx][sideOf[0]], [a.cx, c.cx][sideOf[1]]];
        const turns = voiceTurns(times, labels, { step }).filter(t => t.end - t.start >= minTurn);
        // merge neighbouring turns of the same voice left behind by dropped backchannels
        const tt = []; for (const t of turns) { const p = tt[tt.length - 1]; if (p && p.k === t.k) p.end = t.end; else tt.push({ ...t }); }
        shot.mode = 'voice'; shot.link = { voice0: sideOf[0] === 0 ? 'left' : 'right', shot: r3(link.score), pooled: r3(globalLink) };
        shot.switches = 0; voiceShots++;
        // open on whoever talks first in the shot (or the bigger face over silence)
        let cur = tt.length ? tt[0].k : (a.fw >= c.fw ? sideOf.indexOf(0) : sideOf.indexOf(1));
        let segStart = t0, last = t0;
        for (const t of tt.slice(1)) {
          if (t.k === cur) continue;
          // a turn shorter than the hold is not worth a cut: a quick switch there looks jumpy in a Short, and
          // a short turn is where the voice grouping is least sure (one 0.8 s line went to the wrong voice)
          if (t.end - t.start < minHold) continue;
          const at = Math.max(t.start - lead, last + minHold, segStart + 0.01);
          if (at >= Math.min(t1, t.end) - 0.2) continue; // the turn is over before a switch could land
          push(segStart, at, cxV[cur], 'voice', cur);
          segStart = at; last = at; cur = t.k; shot.switches++;
        }
        push(segStart, t1, cxV[cur], 'voice', cur);
        lastCx = cxV[cur];
        continue;
      }
    }
    const speak = speechMask(times, words);
    const half = Math.max(1, Math.round(smooth / 2 / step));
    const win = Math.max(3, Math.round(1.0 / step));
    const env = energyAt ? times.map(energyAt) : null;
    const series = [a, c].map(t => ss.map((_, i) => { const f = t.at.get(i); return f ? f.m || 0 : 0; }));
    const sm = series.map(v => smoothSeries(v, half));
    const score = sm.map((v, k) => v.map((x, i) => {
      if (!speak[i]) return 0;
      let corr = 0;
      if (env) { const lo = Math.max(0, i - win), hi = Math.min(v.length, i + win + 1); corr = pearson(series[k].slice(lo, hi), env.slice(lo, hi)); }
      return x * (1 + Math.max(0, corr));
    }));
    const cxOf = [a.cx, c.cx];
    // first pick: who leads over the first 2 s of speech, else the bigger face
    let cur = null;
    { const firstIdx = speak.findIndex(Boolean); if (firstIdx >= 0) { const hi = Math.min(ss.length, firstIdx + Math.round(2 / step)); const s0 = mean(score[0].slice(firstIdx, hi)), s1 = mean(score[1].slice(firstIdx, hi)); cur = s1 > s0 ? 1 : 0; } else cur = a.fw >= c.fw ? 0 : 1; }
    let since = t0, leadStart = null, segStart = t0;
    shot.switches = 0;
    for (let i = 0; i < ss.length; i++) {
      const t = times[i], o = 1 - cur;
      const leads = speak[i] && score[o][i] > margin * score[cur][i] + 0.3;
      if (leads) { if (leadStart == null) leadStart = t; } else leadStart = null;
      if (leadStart != null && t - leadStart >= minLead && leadStart - since >= minDwell) {
        const at = Math.max(segStart + 0.01, leadStart - 0.1);
        push(segStart, at, cxOf[cur], 'speaker', cur);
        segStart = at; since = at; cur = o; leadStart = null; shot.switches++;
      }
    }
    push(segStart, t1, cxOf[cur], 'speaker', cur);
    lastCx = cxOf[cur];
  }
  const led = (w) => w === 'speaker' || w === 'voice';
  const sw = segs.filter((s, i) => i > 0 && led(s.why) && led(segs[i - 1].why) && segs[i - 1].t1 === s.t0);
  return { path: segs, shots, cuts, switches: sw.length, minHeld: segs.length ? r3(Math.min(...segs.map(s => s.t1 - s.t0))) : null, twoSpeakerShots: shots.filter(s => s.mode === 'active speaker' || s.mode === 'voice').length, voiceShots, voices: useVoices ? 2 : (voices ? voices.speakers || 1 : 0) };
}

/** Re-time a source-time path through the kept segments (pacing cuts) into output time. */
function remapPath(path, keep) {
  const out = []; let acc = 0;
  for (const g of keep) {
    for (const p of path) {
      const s = Math.max(p.t0, g.start), e = Math.min(p.t1, g.end);
      if (e - s <= 0.001) continue;
      const t0 = r3(acc + s - g.start), t1 = r3(acc + e - g.start);
      const last = out[out.length - 1];
      const cut = (p.cut && s === p.t0) || (s === g.start && acc > 0); // shot cut, or a pacing jump cut
      if (last && Math.abs(last.cx - p.cx) < 0.01 && Math.abs(last.t1 - t0) < 0.01) last.t1 = t1; else out.push({ t0, t1, cx: p.cx, ...(cut ? { cut: true } : {}) });
    }
    acc += g.end - g.start;
  }
  return out;
}

/** Crop x in pixels for a centre fraction on a scaled width sw with output width W (clamped to the frame). */
const cropX = (cx, sw, W) => Math.round(Math.max(0, Math.min(sw - W, sw * cx - W / 2)));

/**
 * ffmpeg crop x expression (plain commas: wrap it in single quotes in the filtergraph) for a path in output
 * time: holds each speaker's x and eases (smoothstep) over `ease` seconds at each change; a change that
 * lands on a shot cut (p.cut) is instant, because panning across a cut looks like a glitch.
 */
function cropXExpr(path, sw, W, { ease = 0.3 } = {}) {
  if (!path || !path.length) return null;
  const xs = path.map(p => cropX(p.cx, sw, W));
  if (xs.every(x => x === xs[0])) return String(xs[0]);
  let expr = String(xs[xs.length - 1]);
  for (let i = path.length - 1; i >= 1; i--) {
    const b = r3(path[i].t0), x0 = xs[i - 1], x1 = xs[i];
    if (x0 === x1) continue;
    const d = path[i].cut ? 0 : ease;
    const ramp = d > 0 ? `if(lt(t,${r3(b + d)}),${x0}+(${x1 - x0})*(3*pow((t-${b})/${d},2)-2*pow((t-${b})/${d},3)),${expr})` : expr;
    expr = `if(lt(t,${b}),${x0},${ramp})`;
  }
  return expr;
}

module.exports = { planSpeakers, tracksFor, speechMask, smoothSeries, pearson, remapPath, cropX, cropXExpr, voiceLabels, linkEvidence, voiceTurns };
