'use strict';
// Pacing pass: keep only the spoken parts with the preset's gap target. Silences longer than maxGap are
// cut down to a natural breath (keepGap), filler words are dropped, and cuts only fall between words
// (Whisper word timestamps), never mid-word. Returns the kept source ranges and a time map.

const FILLERS = new Set(['um', 'uh', 'erm', 'uhm', 'hmm', 'mm', 'ah']);
const SOFT_FILLERS = new Set(['like', 'basically', 'literally']); // only when isolated by pauses

const clean = (w) => String(w || '').toLowerCase().replace(/[^a-z']/g, '');
const r3 = (x) => Math.round(x * 1000) / 1000;

function isFiller(words, i, softGap = 0.25) {
  const w = clean(words[i].w);
  if (FILLERS.has(w)) return true;
  if (!SOFT_FILLERS.has(w)) return false;
  const before = i > 0 ? words[i].s - words[i - 1].e : 1;
  const after = i < words.length - 1 ? words[i + 1].s - words[i].e : 1;
  return before >= softGap && after >= softGap;
}

/**
 * words: [{w, s, e}] in source seconds. Options: start/end (clip range), maxGap (longest pause kept),
 * keepGap (pause left in place of a cut one), pad (head/tail room around speech), fillers (drop fillers),
 * minSegment, maxSegments.
 */
function keepSegments(words, { start = 0, end = Infinity, maxGap = 0.35, keepGap = 0.12, pad = 0.06, fillers = true, minSegment = 0.3, maxSegments = 60 } = {}) {
  const ws = (words || []).filter(w => Number.isFinite(w.s) && Number.isFinite(w.e) && w.e > w.s && w.s >= start - 0.01 && w.e <= end + 0.01);
  const kept = ws.filter((w, i) => !(fillers && isFiller(ws, i)));
  if (!kept.length) return Number.isFinite(end) ? [{ start, end }] : [];
  const segs = [];
  let cur = { start: Math.max(start, kept[0].s - pad), end: kept[0].e };
  for (let i = 1; i < kept.length; i++) {
    const w = kept[i], prev = kept[i - 1];
    const gap = w.s - prev.e;
    // a dropped filler between them also ends the segment so its audio is removed
    const dropped = ws.indexOf(w) - ws.indexOf(prev) > 1;
    if (gap > maxGap || dropped) {
      const half = Math.min(keepGap, gap) / 2;
      cur.end = prev.e + Math.min(half, pad + half);
      segs.push(cur);
      cur = { start: w.s - half, end: w.e };
    } else cur.end = w.e;
  }
  cur.end = Math.min(end, cur.end + pad);
  segs.push(cur);
  // merge tiny segments into their neighbours, then enforce the segment budget by merging the closest pair
  let out = segs.map(s => ({ start: r3(s.start), end: r3(s.end) }));
  for (let i = 0; i < out.length; i++) {
    if (out[i].end - out[i].start < minSegment && out.length > 1) {
      const j = i > 0 ? i - 1 : i + 1;
      const a = Math.min(i, j);
      out.splice(a, 2, { start: out[a].start, end: out[a + 1].end }); i = Math.max(-1, a - 1);
    }
  }
  while (out.length > maxSegments) {
    let best = 1, bg = Infinity;
    for (let i = 1; i < out.length; i++) { const g = out[i].start - out[i - 1].end; if (g < bg) { bg = g; best = i; } }
    out.splice(best - 1, 2, { start: out[best - 1].start, end: out[best].end });
  }
  return out;
}

/** Map a source time to the output timeline of concatenated segments (null when it was cut). */
function mapTime(t, segs) {
  let acc = 0;
  for (const s of segs) {
    if (t >= s.start - 1e-6 && t <= s.end + 1e-6) return r3(acc + Math.min(Math.max(t, s.start), s.end) - s.start);
    acc += s.end - s.start;
  }
  return null;
}

/** Words re-timed onto the output timeline (cut words removed). */
function remapWords(words, segs) {
  // walk the segments in output order so a cold-open segment (a repeat of a later range) gets its own words
  const out = [];
  let acc = 0;
  for (const g of segs) {
    for (const w of words || []) {
      const mid = (w.s + w.e) / 2;
      if (mid < g.start || mid > g.end) continue;
      const s = r3(acc + Math.max(w.s, g.start) - g.start), e = r3(acc + Math.min(w.e, g.end) - g.start);
      if (e > s) out.push({ ...w, s, e, src: w.s });
    }
    acc += g.end - g.start;
  }
  return out;
}

/** Source times (e.g. a beat grid) mapped onto the output timeline, cold-open repeats included. */
function remapTimes(times, segs) {
  const out = []; let acc = 0;
  for (const g of segs) { for (const t of times || []) if (t >= g.start && t <= g.end) out.push(r3(acc + t - g.start)); acc += g.end - g.start; }
  return out.sort((a, b) => a - b);
}

const totalLength = (segs) => r3(segs.reduce((a, s) => a + s.end - s.start, 0));
/** Output times where one segment joins the next (jump cuts). */
function cutTimes(segs) { const t = []; let acc = 0; for (let i = 0; i < segs.length - 1; i++) { acc += segs[i].end - segs[i].start; t.push(r3(acc)); } return t; }

module.exports = { keepSegments, mapTime, remapWords, remapTimes, totalLength, cutTimes, isFiller, FILLERS };
