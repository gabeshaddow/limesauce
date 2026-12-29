'use strict';
// Viral edit measurement: turns the raw signals from scripts/viral/measure.py (ffmpeg, OpenCV,
// librosa, faster-whisper, Windows OCR; all local) into the edit metrics the research, the style
// presets and the style score share. Pure functions + a small runner.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const med = (a) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const pct = (a, p) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); if (!s.length) return null; const i = (s.length - 1) * p; const lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); };
const r2 = (x, d = 2) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
const per10 = (n, dur) => (dur > 0 ? (n / dur) * 10 : null);

const CTA = /\b(follow|subscribe|comment|link in (the )?bio|like (and|&) share|share this|part 2|full (video|episode)|check out|save this|turn on)\b/i;
const FILLERS = new Set(['um', 'uh', 'erm', 'hmm', 'like', 'basically', 'literally', 'actually']);

/** Caption-ish OCR lines: drop text that sits on screen most of the clip (titles, logos, hook bars). */
function captionFrames(ocr) {
  if (!Array.isArray(ocr) || !ocr.length) return { frames: [], persistent: [] };
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9$%]+/g, ' ').trim();
  const count = new Map();
  for (const f of ocr) for (const t of new Set(f.lines.map(l => norm(l.text)).filter(Boolean))) count.set(t, (count.get(t) || 0) + 1);
  const persistent = [...count].filter(([, n]) => n >= Math.max(3, ocr.length * 0.3)).map(([t]) => t);
  const P = new Set(persistent);
  const frames = ocr.map(f => ({
    t: f.t, W: f.W, H: f.H,
    lines: f.lines.filter(l => { const t = norm(l.text); return t && !P.has(t) && /[a-z0-9]/i.test(t) && (l.words || []).length; }),
  }));
  return { frames, persistent };
}

/** Caption metrics from OCR frames. */
function captionMetrics(ocr) {
  const { frames, persistent } = captionFrames(ocr);
  if (!frames.length) return { coverage: null, persistentText: 0 };
  const withText = frames.filter(f => f.lines.length);
  const words = [], lines = [], perLine = [], ypos = [], size = [], upper = [], stroke = [], multi = [], cond = [], fills = new Map();
  for (const f of withText) {
    const ws = f.lines.flatMap(l => l.words);
    words.push(ws.length); lines.push(f.lines.length);
    for (const l of f.lines) perLine.push(l.words.length);
    const ys = ws.map(w => (w.y + w.h / 2) / f.H); ypos.push(med(ys) * 100);
    size.push(med(ws.map(w => w.h / f.H)) * 100);
    const letters = ws.map(w => w.t).join('').replace(/[^a-z]/gi, '');
    if (letters.length >= 3) upper.push(letters.replace(/[^A-Z]/g, '').length / letters.length);
    stroke.push(ws.filter(w => (w.stroke || 0) > 0.15).length / ws.length);
    const cols = new Set(ws.map(w => w.fill).filter(Boolean));
    multi.push(cols.size >= 2 ? 1 : 0);
    for (const w of ws) if (w.fill) fills.set(w.fill, (fills.get(w.fill) || 0) + 1);
    for (const w of ws) { const n = String(w.t).replace(/[^a-z0-9]/gi, '').length; if (n >= 3 && w.h > 0) cond.push(w.w / (n * w.h)); }
  }
  const sortedFills = [...fills].sort((a, b) => b[1] - a[1]).map(([c]) => c);
  const wordsOnScreen = med(words);
  // Animation class from the 2 fps samples: word-by-word pop (1-2 words), karaoke (a highlight colour moving
  // inside a stable line), or phrase captions (whole lines swapped).
  const hi = withText.length ? multi.reduce((a, b) => a + b, 0) / withText.length : 0;
  const animation = wordsOnScreen == null ? null : wordsOnScreen <= 2 ? 'pop' : hi >= 0.35 ? 'karaoke' : 'phrase';
  return {
    coverage: r2(withText.length / frames.length),
    wordsOnScreen: r2(wordsOnScreen, 1), linesOnScreen: r2(med(lines), 1), wordsPerLine: r2(med(perLine), 1),
    positionPct: r2(med(ypos), 0), sizePct: r2(med(size), 1), upperShare: r2(med(upper)),
    case: upper.length ? (med(upper) > 0.8 ? 'upper' : med(upper) < 0.3 ? 'sentence' : 'mixed') : null,
    strokeShare: r2(med(stroke)), highlightShare: r2(hi), fill: sortedFills[0] || null, accent: sortedFills[1] || null,
    fontClass: cond.length ? (med(cond) < 0.55 ? 'condensed' : med(cond) < 0.7 ? 'regular' : 'wide') : null,
    animation, persistentText: persistent.length,
  };
}

/** Speech and pacing metrics from Whisper words. */
function speechMetrics(words, dur) {
  const ws = (words || []).filter(w => Number.isFinite(w.s) && Number.isFinite(w.e) && w.e >= w.s);
  if (ws.length < 3) return { speech: false, words: ws.length };
  const gaps = [];
  for (let i = 1; i < ws.length; i++) gaps.push(Math.max(0, ws[i].s - ws[i - 1].e));
  const span = ws[ws.length - 1].e - ws[0].s;
  const text = ws.map(w => w.w).join(' ');
  // hook = the first sentence (ends at . ? !) or the first 12 words
  let hookEnd = null;
  for (let i = 0; i < Math.min(ws.length, 25); i++) if (/[.?!]$/.test(ws[i].w)) { hookEnd = ws[i].e; break; }
  if (hookEnd == null) hookEnd = ws[Math.min(ws.length, 12) - 1].e;
  const fillers = ws.filter(w => FILLERS.has(w.w.toLowerCase().replace(/[^a-z]/g, ''))).length;
  const tail = ws.slice(-14).map(w => w.w).join(' ');
  return {
    speech: true, words: ws.length,
    firstWordAt: r2(ws[0].s), hookSeconds: r2(hookEnd - ws[0].s, 1),
    wpm: r2(span > 0 ? ws.length / span * 60 : null, 0),
    pauseMedian: r2(med(gaps)), pauseP90: r2(pct(gaps, 0.9)), longPausesPer10s: r2(per10(gaps.filter(g => g > 0.5).length, dur)),
    maxPause: r2(Math.max(...gaps)), speechShare: r2(Math.min(1, ws.reduce((a, w) => a + (w.e - w.s), 0) / Math.max(dur, 0.1))),
    fillersPer100: r2(fillers / ws.length * 100, 1), cta: CTA.test(tail), lastWordGap: r2(dur - ws[ws.length - 1].e),
    endsMidSentence: !/[.?!]["']?$/.test(ws[ws.length - 1].w), text: text.slice(0, 400),
  };
}

/** Music bed: level in the word gaps vs level under speech, from the RMS grid. */
function bedMetrics(audio, words) {
  if (!audio || !audio.rmsDb || !audio.rmsDb.length) return { musicBed: null };
  const hop = audio.rmsHop || 0.093;
  const at = (t) => audio.rmsDb[Math.min(audio.rmsDb.length - 1, Math.max(0, Math.round(t / hop)))];
  const ws = words || [];
  const sp = [], gp = [];
  for (let i = 0; i < ws.length; i++) {
    sp.push(at((ws[i].s + ws[i].e) / 2));
    if (i && ws[i].s - ws[i - 1].e > 0.35) gp.push(at((ws[i].s + ws[i - 1].e) / 2));
  }
  if (!ws.length) {
    const all = audio.rmsDb.filter(Number.isFinite);
    return { musicBed: pct(all, 0.5) > -45, bedLevelDb: r2(pct(all, 0.5), 1), voiceBedGapDb: null };
  }
  const s = med(sp), g = gp.length >= 2 ? med(gp) : null;
  return { musicBed: g == null ? null : g > -42, bedLevelDb: r2(g, 1), voiceBedGapDb: g == null ? null : r2(s - g, 1) };
}

/** All metrics for one measured clip. */
function metricsFromRaw(raw) {
  const p = raw.probe || {};
  const dur = Number(p.duration) || 0;
  const cuts = [...(raw.cuts || []), ...(raw.jumpCuts || [])].sort((a, b) => a - b);
  const bounds = [0, ...cuts, dur];
  const shots = []; for (let i = 1; i < bounds.length; i++) if (bounds[i] > bounds[i - 1]) shots.push(bounds[i] - bounds[i - 1]);
  const punch = (raw.cutScale || []).filter(c => c.scale && Math.abs(Math.log(c.scale)) > Math.log(1.06));
  const moves = raw.zoomMoves || [];
  const drift = (raw.shotZoom || []).filter(s => Math.abs(s.scale - 1) > 0.03 && s.end - s.start > 1.5);
  const zoomScales = [...punch.map(c => Math.max(c.scale, 1 / c.scale)), ...moves.map(m => Math.max(m.scale, 1 / m.scale))];
  const a = raw.audio || {};
  const words = a.words || [];
  const sp = speechMetrics(words, dur);
  const faces = raw.faces || [];
  const faceShare = faces.length ? faces.filter(f => f.n > 0).length / faces.length : null;
  // B-roll proxy: runs >= 1 s without a face inside a clip that is mostly on-camera talking
  let broll = 0, run = 0;
  for (const f of faces) { if (f.n === 0) run++; else { if (run >= 2) broll++; run = 0; } }
  if (run >= 2) broll++;
  const sfx = (a.transients || []).filter(t => t.flat >= 0.2 && t.strength >= 4);
  const cap = captionMetrics(raw.ocr);
  const loop = Number(raw.loopSimilarity);
  const ending = loop >= 0.9 && dur > 0 ? 'loop' : sp.cta ? 'cta' : sp.speech && sp.endsMidSentence && sp.lastWordGap < 0.4 ? 'cliffhanger' : 'hard cut';
  return {
    duration: r2(dur, 1), w: p.w, h: p.h, fps: p.fps,
    cutsPer10s: r2(per10(cuts.length, dur)), medianShot: r2(med(shots)),
    punchInsPer10s: r2(per10(punch.length + moves.length, dur)), zoomScale: r2(med(zoomScales), 3), slowZoomShare: r2(shots.length ? drift.length / shots.length : null),
    faceShare: r2(faceShare), faceIn1_5s: faces.some(f => f.t <= 1.5 && f.n > 0), brollPer10s: faceShare != null && faceShare > 0.4 ? r2(per10(broll, dur)) : null,
    ...Object.fromEntries(Object.entries(sp).filter(([k]) => k !== 'text')),
    captions: cap,
    lufs: a.lufs ?? null, truePeak: a.truePeak ?? null, tempo: a.tempo ?? null, pulseClarity: a.pulseClarity ?? null,
    sfxPer10s: r2(per10(sfx.length, dur)), ...bedMetrics(a, words),
    loopSimilarity: Number.isFinite(loop) ? loop : null, ending,
  };
}

const NUMERIC = ['duration', 'cutsPer10s', 'medianShot', 'punchInsPer10s', 'zoomScale', 'slowZoomShare', 'faceShare', 'brollPer10s', 'firstWordAt', 'hookSeconds', 'wpm', 'pauseMedian', 'pauseP90', 'longPausesPer10s', 'maxPause', 'speechShare', 'fillersPer100', 'lufs', 'truePeak', 'tempo', 'sfxPer10s', 'bedLevelDb', 'voiceBedGapDb', 'loopSimilarity'];
const CAP_NUMERIC = ['coverage', 'wordsOnScreen', 'linesOnScreen', 'wordsPerLine', 'positionPct', 'sizePct', 'upperShare', 'strokeShare', 'highlightShare'];

function stat(vals) {
  const v = vals.filter(Number.isFinite);
  return v.length ? { n: v.length, median: r2(med(v), 3), p10: r2(pct(v, 0.1), 3), p90: r2(pct(v, 0.9), 3) } : { n: 0, median: null, p10: null, p90: null };
}
function share(vals) { const v = vals.filter(x => x != null); const c = {}; for (const x of v) c[x] = (c[x] || 0) + 1; return Object.fromEntries(Object.entries(c).sort((a, b) => b[1] - a[1]).map(([k, n]) => [k, r2(n / v.length)])); }

/** Per-genre medians and p10-p90 ranges from a list of { genre, metrics }. */
function aggregate(rows) {
  const by = {};
  for (const r of rows) (by[r.genre] = by[r.genre] || []).push(r.metrics);
  const out = {};
  for (const [g, ms] of Object.entries(by)) {
    const o = { clips: ms.length };
    for (const k of NUMERIC) o[k] = stat(ms.map(m => m[k]));
    o.captions = {};
    for (const k of CAP_NUMERIC) o.captions[k] = stat(ms.map(m => m.captions && m.captions[k]));
    for (const k of ['case', 'fill', 'accent', 'fontClass', 'animation']) o.captions[k] = share(ms.map(m => m.captions && m.captions[k]));
    o.ending = share(ms.map(m => m.ending));
    o.musicBed = share(ms.map(m => m.musicBed));
    o.speech = share(ms.map(m => !!m.speech));
    o.faceIn1_5s = share(ms.map(m => m.faceIn1_5s));
    out[g] = o;
  }
  return out;
}

/** Run measure.py on a file; resolves to the raw JSON. */
function runMeasure(file, { python, script, whisper = 'small', ocr = true, spawnImpl = spawn, timeoutMs = 30 * 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const args = [script, file, '--whisper', whisper]; if (ocr) args.push('--ocr');
    let out = '', err = '';
    const p = spawnImpl(python, args, { windowsHide: true });
    const t = setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, timeoutMs);
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; if (err.length > 1e5) err = err.slice(-5e4); });
    p.on('error', e => { clearTimeout(t); reject(e); });
    p.on('close', code => {
      clearTimeout(t);
      if (code !== 0) return reject(new Error('Measuring failed: ' + err.trim().split('\n').slice(-2).join(' ')));
      try { resolve(JSON.parse(out.trim().split('\n').pop())); } catch (e) { reject(new Error('Measuring returned no data.')); }
    });
  });
}

function defaultTools(root) {
  const home = require('node:os').homedir();
  return {
    python: path.join(require('./paths.cjs').AGENT_APPS, 'viral-edit', '.venv', 'Scripts', 'python.exe'),
    script: path.join(root || __dirname, 'scripts', 'viral', 'measure.py'),
  };
}

function loadRawDir(dir) {
  const rows = [];
  for (const n of fs.readdirSync(dir)) {
    if (!n.endsWith('.json')) continue;
    try { const j = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); rows.push({ id: n.slice(0, -5), genre: j.ref && j.ref.genre, ref: j.ref, metrics: metricsFromRaw(j) }); } catch { /* skip broken */ }
  }
  return rows;
}

module.exports = { metricsFromRaw, captionMetrics, captionFrames, speechMetrics, bedMetrics, aggregate, stat, runMeasure, defaultTools, loadRawDir, med, pct, NUMERIC, CAP_NUMERIC };
