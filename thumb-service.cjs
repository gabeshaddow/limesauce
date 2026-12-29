'use strict';
// The one thumbnail service. Owners before this module: the Fireplace pipeline (Pillow
// composite), and the AI Thumbnail Pro title card. All now build their thumbnails here. Scoring is local:
// readability at YouTube's 168x94 size (contrast of a grey downscale), word
// count (1 to 3), and honesty (no 4K unless the video is verified 3840x2160).
const { safeStem, dayName } = require('./safe-stem.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const THUMB_SCRIPT = path.join(__dirname, 'thumb-compose.py');

/** Arguments for the Pillow compositor (still + 1 to 3 calm words). 4K words are dropped unless verified. */
function compositeArgs({ out, lines = [], bg, color = '#F3E6C8', engineDir, verified4k = false, script = THUMB_SCRIPT }) {
  const a = [script, '--out', out, '--color', color];
  for (const l of lines) { const t = String(l || '').trim(); if (!t) continue; if (!verified4k && /\b(4k|uhd|ultra\s*hd)\b/i.test(t)) continue; a.push('--line', t); }
  if (bg) a.push('--bg', bg);
  if (engineDir) a.push('--engine-dir', engineDir);
  return a;
}

function run(exe, args, { cwd, timeoutMs = 120000 } = {}) {
  return new Promise((resolve) => execFile(exe, args, { cwd, windowsHide: true, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, encoding: 'buffer' }, (err, out, errOut) => resolve({ ok: !err, out, err: String(errOut || ''), error: err ? String(err.message) : '' })));
}

/** Contrast and brightness of a 168x94 grey version (YouTube's smallest list size). */
function lumaStats(buf) {
  const n = buf.length; if (!n) return { mean: 0, rms: 0 };
  let s = 0; for (let i = 0; i < n; i++) s += buf[i];
  const mean = s / n; let v = 0; for (let i = 0; i < n; i++) v += (buf[i] - mean) ** 2;
  return { mean: Math.round(mean), rms: Math.round(Math.sqrt(v / n)) };
}

const SCORE_FORMULA = 'Thumbnail score = readability (0 to 40: grey contrast at 168x94, RMS 60+ is full marks) + words (0 to 30: 1 to 3 words full, 4 to 5 half, more none) + honesty (0 to 30: no 4K/UHD claim unless the video is verified 3840x2160) - 15 if the words repeat one of the last 5 thumbnails.';

/** Pure score from measured contrast and the thumbnail words. */
function scoreFrom({ rms, words, verified4k = false, recent = [] }) {
  const w = String(words || '').trim().split(/\s+/).filter(Boolean);
  const readability = Math.round(Math.min(40, (rms || 0) / 60 * 40));
  const wordPts = w.length >= 1 && w.length <= 3 ? 30 : w.length <= 5 && w.length > 0 ? 15 : 0;
  const claims4k = /\b(4k|uhd|ultra\s*hd)\b/i.test(words || '');
  const honesty = claims4k && !verified4k ? 0 : 30;
  const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9+ ]/g, ' ').replace(/\s+/g, ' ').trim();
  const repeats = recent.slice(0, 5).some(r => norm(r) && norm(r) === norm(words));
  const flags = [];
  if (claims4k && !verified4k) flags.push('Says 4K but the video is not verified 3840x2160.');
  if (w.length > 3) flags.push('More than 3 words.');
  if (readability < 20) flags.push('Low contrast at small size.');
  if (repeats) flags.push('Same words as a recent thumbnail.');
  return { score: Math.max(0, readability + wordPts + honesty - (repeats ? 15 : 0)), parts: { readability, words: wordPts, honesty }, flags, formula: SCORE_FORMULA };
}

/**
 * The python that runs the thumbnail script: never a bare 'python' (in the app's PATH that is the
 * WindowsApps store stub: 'Python was not found'). ComfyUI's embedded python has Pillow; CC_PYTHON wins.
 */
function defaultPython(env = process.env) {
  return require('./paths.cjs').resolvePython('pillow', env) || 'python';
}

const PHOTO = /\.(png|jpe?g|webp|bmp)$/i;
/** Plain looks for a thumbnail with no photo. */
const LOOKS = {
  lime: { text: '#0A0F0A', grad: ['#B6FF3C', '#7ED321'] },
  night: { text: '#FFFFFF', grad: ['#1B2430', '#07090D'] },
  red: { text: '#FFFFFF', grad: ['#E5262B', '#8E0F14'] },
  paper: { text: '#141414', grad: ['#FFFFFF', '#E4E1D8'] },
};
/** A title as 1 to 4 lines of about the same width, so the words fill the picture. */
function titleLines(title) {
  const words = String(title || '').trim().split(/\s+/).filter(Boolean);
  if (words.length <= 1) return words;
  const total = words.join(' ').length;
  const want = Math.min(4, words.length, Math.max(2, Math.round(Math.sqrt(total / 5))));
  let best = null;
  const cut = (from, left, got) => {
    if (left === 1) { const all = [...got, words.slice(from).join(' ')]; const w = Math.max(...all.map((l) => l.length)); if (!best || w < best.w) best = { w, all }; return; }
    for (let i = from + 1; i <= words.length - left + 1; i++) cut(i, left - 1, [...got, words.slice(from, i).join(' ')]);
  };
  cut(0, want, []);
  return best.all;
}

function createThumbService({ python = defaultPython(), ffmpeg = 'ffmpeg', engineDir = '', outRoot = path.join(require('node:os').homedir(), 'Downloads', require('./app-folder.cjs').APP_FOLDER, 'Thumbnails') } = {}) {
  return {
    compositeArgs: (o) => compositeArgs({ engineDir, ...o }),
    async composite(o) {
      const r = await run(python, compositeArgs({ engineDir, ...o }));
      if (!r.ok || !fs.existsSync(o.out)) throw new Error('Thumbnail failed: ' + (r.err.trim().split(/\r?\n/).slice(-2).join(' ') || r.error));
      return { file: o.out };
    },
    /**
     * Big words on a photo or a plain colour, 1280x720. Drawn by the app's own compositor: the AI Thumbnail Pro
     * engine only knows Linux fonts, so on Windows its text came out too small to read.
     */
    async titleCard(input) {
      const o = input && typeof input === 'object' ? input : { title: input };
      const t = String(o.title || '').trim().slice(0, 120);
      if (!t) return { ok: false, error: 'Type the words for the thumbnail first.' };
      const photo = String(o.photo || '').trim();
      if (photo && !(PHOTO.test(photo) && fs.existsSync(photo))) return { ok: false, error: 'That photo could not be opened. Use a PNG, JPG or WebP picture.' };
      if (!fs.existsSync(python)) return { ok: false, error: 'Thumbnails need ComfyUI, the free app that does the drawing. It is not on this PC yet. Set it up in Settings.' };
      const look = LOOKS[o.look] || LOOKS.lime;
      const dir = path.join(outRoot, `${dayName()} ${safeStem(t, 'thumbnail', 50)}`);
      fs.mkdirSync(dir, { recursive: true });
      let file = path.join(dir, 'thumbnail.png');
      for (let i = 2; fs.existsSync(file); i++) file = path.join(dir, `thumbnail-${i}.png`);
      const args = [THUMB_SCRIPT, '--out', file, '--color', photo ? '#FFFFFF' : look.text, '--wide', '0.94', '--grad', look.grad.join(',')];
      for (const l of titleLines(t)) args.push('--line=' + l);
      if (photo) args.push('--bg', photo);
      const r = await run(python, args, { timeoutMs: 90000 });
      if (!r.ok || !fs.existsSync(file)) return { ok: false, error: 'The thumbnail could not be made. ' + String(r.err || '').trim().split(/\r?\n/).slice(-1).join('') };
      return { ok: true, file };
    },
    async score(file, { words = '', verified4k = false, recent = [] } = {}) {
      const r = await run(ffmpeg, ['-v', 'error', '-i', file, '-vf', 'scale=168:94,format=gray', '-f', 'rawvideo', '-frames:v', '1', 'pipe:1'], { timeoutMs: 30000 });
      if (!r.ok) throw new Error('Could not read the thumbnail.');
      const st = lumaStats(r.out);
      return { ...scoreFrom({ rms: st.rms, words, verified4k, recent }), luma: st, size: '168x94' };
    },
  };
}

module.exports = { createThumbService, titleLines, LOOKS, defaultPython, compositeArgs, scoreFrom, lumaStats, SCORE_FORMULA, THUMB_SCRIPT };
