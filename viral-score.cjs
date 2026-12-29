'use strict';
// Style score: measure the rendered clip with the same metrics as the research (viral-measure.cjs)
// and compare each to the preset's measured targets. Modelled on the Studio IQ Video Watch / Shorts
// Scorecard idea (hook + pacing predict drop-off): the hook and pacing checks carry the most weight.

const CHECKS = [
  { key: 'firstWordAt', label: 'Speech starts', unit: 's', weight: 3, group: 'hook' },
  { key: 'hookSeconds', label: 'Hook line length', unit: 's', weight: 2, group: 'hook' },
  { key: 'cutsPer10s', label: 'Cuts per 10 s', unit: '', weight: 2, group: 'pacing' },
  { key: 'maxPause', label: 'Longest pause', unit: 's', weight: 2, group: 'pacing' },
  { key: 'wpm', label: 'Words per minute', unit: '', weight: 1, group: 'pacing' },
  { key: 'punchInsPer10s', label: 'Zooms per 10 s', unit: '', weight: 2, group: 'motion' },
  { key: 'captions.wordsOnScreen', label: 'Caption words on screen', unit: '', weight: 2, group: 'captions' },
  { key: 'captions.positionPct', label: 'Caption height (% from top)', unit: '%', weight: 1, group: 'captions' },
  { key: 'captions.coverage', label: 'Share of frames with captions', unit: '', weight: 1, group: 'captions' },
  { key: 'sfxPer10s', label: 'Sound hits per 10 s', unit: '', weight: 1, group: 'sound' },
  { key: 'lufs', label: 'Loudness', unit: ' LUFS', weight: 2, group: 'sound' },
  { key: 'truePeak', label: 'True peak', unit: ' dBTP', weight: 1, group: 'sound' },
  { key: 'duration', label: 'Length', unit: 's', weight: 1, group: 'length' },
];

const get = (o, k) => k.split('.').reduce((a, p) => (a == null ? a : a[p]), o);

/** One check: full points inside [lo, hi], falling to 0 one range-width outside. */
function checkPoints(v, t) {
  if (v == null || !Number.isFinite(v) || !t) return null;
  const lo = t.lo != null ? t.lo : -Infinity, hi = t.hi != null ? t.hi : Infinity;
  if (v >= lo && v <= hi) return 1;
  const width = Number.isFinite(lo) && Number.isFinite(hi) ? Math.max(hi - lo, Math.abs(hi) * 0.25, 0.3) : Math.max(Math.abs(Number.isFinite(lo) ? lo : hi) * 0.5, 0.5);
  const d = v < lo ? lo - v : v - hi;
  return Math.max(0, 1 - d / width);
}

function fmt(x) { return Math.abs(x) >= 10 ? String(Math.round(x)) : String(Math.round(x * 100) / 100); }

/** Score metrics against preset targets: { score 0-100, parts, off: plain-language fixes }. */
function styleScore(metrics, targets) {
  const parts = []; let got = 0, max = 0;
  for (const c of CHECKS) {
    const t = targets && targets[c.key];
    if (!t || t.skip) continue;
    const v = get(metrics, c.key);
    const p = checkPoints(v, t);
    if (p == null) { parts.push({ ...c, value: v ?? null, target: t, points: null }); continue; }
    got += p * c.weight; max += c.weight;
    parts.push({ ...c, value: v, target: t, points: Math.round(p * 100) / 100, ok: p >= 0.999 });
  }
  const off = parts.filter(p => p.points != null && !p.ok).map(p => {
    const t = p.target; const range = t.lo != null && t.hi != null ? `${fmt(t.lo)} to ${fmt(t.hi)}` : t.lo != null ? `at least ${fmt(t.lo)}` : `at most ${fmt(t.hi)}`;
    return `${p.label} is ${fmt(p.value)}${p.unit}, the style aims for ${range}${p.unit}.`;
  });
  return { score: max ? Math.round(got / max * 100) : null, parts, off, measured: parts.filter(p => p.points != null).length };
}

/** Targets from a genre's aggregate (p10..p90 around the median), used to seed presets. */
function targetsFromAggregate(agg) {
  const t = {};
  for (const c of CHECKS) {
    const s = get(agg, c.key);
    if (s && s.n && s.p10 != null && s.p90 != null) t[c.key] = { lo: s.p10, hi: s.p90, median: s.median };
  }
  return t;
}

module.exports = { styleScore, checkPoints, targetsFromAggregate, CHECKS };
