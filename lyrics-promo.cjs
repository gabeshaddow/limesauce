'use strict';
// Lyric promo (lyrics-* family; was lyric-video.cjs): a music file -> analysis (librosa beat grid + faster-whisper word timestamps, CPU,
// in the viral-edit venv) -> the best window (most sung words, else the loudest stretch, starting on a beat
// a little before the first word so the title card has room) -> Hyperframes 'lyric-video' renders in 9:16 and
// 16:9 through the shared queue. Analysis is cached next to the dataDir per file + mtime.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');

const { asSong } = require('./speech.cjs');
const { needReply } = require('./helpers.cjs');

const FORMATS = { '9:16': { width: 1080, height: 1920, tag: 'vertical' }, '16:9': { width: 1920, height: 1080, tag: 'landscape' } };
const r2 = (n) => Math.round(n * 100) / 100;

/** Group words into lyric lines: a new line after a pause, a comma/full stop, or maxWords. */
function groupLines(words, { maxWords = 6, pause = 0.6 } = {}) {
  const lines = []; let cur = null;
  for (const w of words || []) {
    if (!w || !(w.e > w.s) || !String(w.w).trim()) continue;
    if (!cur || w.s - cur.e > pause || cur.words.length >= maxWords || /[.,!?;:]$/.test(cur.words[cur.words.length - 1].w)) { cur = { s: w.s, e: w.e, words: [] }; lines.push(cur); }
    cur.words.push({ w: String(w.w).trim(), s: w.s, e: w.e }); cur.e = w.e;
  }
  return lines;
}

/** The window [start, start+seconds) with the most sung words (ties: louder), snapped to a beat 2.4-3.4 s before the first word. */
function pickWindow(a, seconds = 20) {
  const dur = Number(a.duration) || 0;
  if (dur <= seconds) return { start: 0, end: dur, why: 'whole track' };
  const words = (a.words || []).filter((w) => w.e > w.s);
  const hop = (a.rms && a.rms.hop) || 0.1, db = (a.rms && a.rms.db) || [];
  const loud = (s, e) => { const i0 = Math.floor(s / hop), i1 = Math.max(i0 + 1, Math.floor(e / hop)); const v = db.slice(i0, i1); return v.length ? v.reduce((x, y) => x + y, 0) / v.length : -80; };
  let best = null;
  for (let s = 0; s + seconds <= dur + 1e-6; s += 0.5) {
    const n = words.filter((w) => w.s >= s + 2.4 && w.e <= s + seconds - 0.3).length;
    const score = n * 10 + (loud(s, s + seconds) + 80) / 10;
    if (!best || score > best.score) best = { start: s, score, n };
  }
  let start = best.start;
  const first = words.find((w) => w.s >= start + 2.4);
  const beats = a.beats || [];
  if (first) { const want = first.s - 2.8; const b = beats.filter((t) => t <= first.s - 2.4 && t >= first.s - 3.6).sort((x, y) => Math.abs(x - want) - Math.abs(y - want))[0]; start = b != null ? b : Math.max(0, want); }
  else { const b = beats.find((t) => t >= start); if (b != null && b + seconds <= dur) start = b; }
  start = Math.max(0, Math.min(dur - seconds, start));
  return { start: r2(start), end: r2(start + seconds), why: best.n ? `${best.n} sung words` : 'loudest stretch (no words found)' };
}

/** Up to n windows that do not overlap, best first (recipes cut several clips from one song). */
function pickWindows(a, seconds = 20, n = 3) {
  const dur = Number(a.duration) || 0;
  if (dur <= seconds) return [pickWindow(a, seconds)];
  const out = [];
  const used = [];
  for (let k = 0; k < n; k++) {
    // Mask the words inside windows already picked, then pick again; stop when nothing new fits.
    const words = (a.words || []).filter((w) => !used.some((u) => w.s < u.end && w.e > u.start));
    const free = (s) => !used.some((u) => s < u.end && s + seconds > u.start);
    let best = null;
    for (let s = 0; s + seconds <= dur + 1e-6; s += 0.5) {
      if (!free(s)) continue;
      const cnt = words.filter((w) => w.s >= s + 2.4 && w.e <= s + seconds - 0.3).length;
      if (!best || cnt > best.n) best = { start: s, n: cnt };
    }
    if (!best) break;
    const w = { start: r2(best.start), end: r2(best.start + seconds), why: best.n ? `${best.n} sung words` : 'loudest stretch left' };
    if (k === 0) Object.assign(w, pickWindow(a, seconds));
    if (used.some((u) => w.start < u.end && w.end > u.start)) break;
    used.push(w); out.push(w);
  }
  return out;
}

/** Template data for one format from the analysis + window. */
function lyricData(a, win, { artist, title, audio, format = '9:16', accent, label }) {
  const f = FORMATS[format] || FORMATS['9:16'];
  const rel = (t) => r2(t - win.start);
  const inWin = (t) => t >= win.start && t < win.end;
  const words = (a.words || []).filter((w) => w.s >= win.start + 0.2 && w.e <= win.end - 0.1).map((w) => ({ ...w, s: rel(w.s), e: rel(w.e) }));
  return {
    width: f.width, height: f.height, duration: r2(win.end - win.start), audio, mediaStart: win.start, artist, title, label,
    accent, lines: groupLines(words, { maxWords: format === '16:9' ? 7 : 5 }), beats: (a.beats || []).filter(inWin).map(rel), downbeats: (a.downbeats || []).filter(inWin).map(rel), tempo: a.tempo,
  };
}

function runJson(exe, args, timeoutMs = 20 * 60000) {
  return new Promise((resolve, reject) => {
    execFile(exe, args, { windowsHide: true, maxBuffer: 1 << 26, timeout: timeoutMs }, (err, out, errOut) => {
      if (err) return reject(new Error(String(errOut || err.message).trim().split(/\r?\n/).slice(-2).join(' ').slice(0, 400)));
      try { resolve(JSON.parse(String(out).trim().split(/\r?\n/).pop())); } catch (e) { reject(new Error('The music analysis returned no JSON.')); }
    });
  });
}

function createLyricVideo({ renderer, dataDir, ffmpegDir, P = {}, python, script, outRoot, analyse: analyseImpl, speech = null } = {}) {
  const py = python || path.join(require('./paths.cjs').AGENT_APPS, 'viral-edit', '.venv', 'Scripts', 'python.exe');
  const sc = script || path.join(__dirname, 'scripts', 'lyric-analyze.py');
  const root = outRoot || path.join(os.homedir(), 'Videos', require('./app-folder.cjs').APP_FOLDER, 'Lyric videos');
  const cacheDir = path.join(dataDir || os.tmpdir(), 'lyric-cache');
  async function analyse(file, { whisper = process.env.CC_CAPTIONS_ENGINE || 'auto' } = {}) {
    if (analyseImpl) return analyseImpl(file);
    const st = fs.statSync(file);
    const key = crypto.createHash('sha1').update(path.resolve(file) + '|' + st.size + '|' + st.mtimeMs + '|' + whisper).digest('hex').slice(0, 16);
    const cf = path.join(cacheDir, key + '.json');
    try { return JSON.parse(fs.readFileSync(cf, 'utf8')); } catch {}
    if (!fs.existsSync(py)) {
      // No Python engine on this PC: the word listener fetched by Get helpers hears the words. It finds no beats.
      const h = speech && speech.ready() ? await speech.hear(file) : needReply('speech');
      if (!h.ok) throw Object.assign(new Error(h.error), { need: h.need });
      const a = asSong(h);
      fs.mkdirSync(cacheDir, { recursive: true }); fs.writeFileSync(cf, JSON.stringify(a));
      return a;
    }
    const prevFF = process.env.FFMPEG_DIR; if (ffmpegDir) process.env.FFMPEG_DIR = ffmpegDir;
    try {
      const a = await runJson(py, [sc, file, '--whisper', whisper]);
      fs.mkdirSync(cacheDir, { recursive: true }); fs.writeFileSync(cf, JSON.stringify(a));
      return a;
    } finally { if (ffmpegDir) { if (prevFF === undefined) delete process.env.FFMPEG_DIR; else process.env.FFMPEG_DIR = prevFF; } }
  }
  /** start({ audio, artist, title, seconds=20, formats=['9:16','16:9'], label?, accent?, outDir? }) -> { ok, ids, outputs, window, promise } */
  async function start(o = {}) {
    const audio = o.audio && path.resolve(String(o.audio));
    if (!audio || !fs.existsSync(audio)) return { ok: false, error: 'Pick a music file that exists.' };
    const artist = String(o.artist || '').trim().slice(0, 60), title = String(o.title || '').trim().slice(0, 80) || path.basename(audio).replace(/\.[^.]+$/, '');
    const seconds = Math.max(6, Math.min(60, Number(o.seconds) || 20));
    const formats = (Array.isArray(o.formats) && o.formats.length ? o.formats : ['9:16', '16:9']).filter((f) => FORMATS[f]);
    const a = await analyse(audio);
    // A recipe may pass the window it chose (pickWindows); else the best one.
    const win = o.window && Number(o.window.end) > Number(o.window.start) ? { start: r2(Number(o.window.start)), end: r2(Number(o.window.end)), why: String(o.window.why || 'chosen') } : pickWindow(a, seconds);
    const stamp = require('./safe-stem.cjs').timeName().replace(/^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)\d\d$/, '$1-$2-$3-$4-$5');
    const dir = o.outDir ? path.resolve(o.outDir) : path.join(root, `${stamp} ${(artist ? artist + ' - ' : '') + title}`.replace(/[<>:"/\\|?*]+/g, '_'));
    fs.mkdirSync(dir, { recursive: true });
    const jobs = [];
    for (const f of formats) {
      const data = lyricData(a, win, { artist, title, audio, format: f, accent: o.accent, label: o.label });
      const out = path.join(dir, `lyric-${FORMATS[f].tag}-${FORMATS[f].width}x${FORMATS[f].height}.mp4`);
      const r = renderer.start({ template: 'lyric-video', data, out, owner: 'lyric', label: `Lyric video ${f}: ${title}` });
      if (!r.ok) return { ok: false, error: r.error };
      jobs.push({ format: f, id: r.id, out, promise: r.promise, lines: data.lines.length, beats: data.beats.length });
    }
    fs.writeFileSync(path.join(dir, 'lyric-plan.json'), JSON.stringify({ audio, artist, title, window: win, tempo: a.tempo, whisper: a.whisper, words: (a.words || []).length, formats: jobs.map((j) => ({ format: j.format, out: j.out, lines: j.lines, beats: j.beats })) }, null, 2));
    return { ok: true, dir, window: win, ids: jobs.map((j) => j.id), outputs: jobs.map((j) => j.out), jobs: jobs.map(({ promise, ...j }) => j), promise: Promise.all(jobs.map((j) => j.promise)) };
  }
  return { start, analyse };
}

module.exports = { pickWindows, createLyricVideo, groupLines, pickWindow, lyricData, FORMATS };
