'use strict';
// Media thumbnails: the one place in the main process that turns a real file into a small preview
// picture for a card. A video gives one of its own frames, a picture a smaller copy of itself, a
// sound file its own cover art or, when it has none, a picture of its sound wave. Nothing is ever
// made up: a file ffmpeg cannot read gets no thumbnail, and the page shows an honest empty tile.
//
// Each thumbnail is made once (ffmpeg as an outside program, at most three at a time, off the UI
// thread), kept on disk by file identity (path, size and time changed, so an edited file gets a new
// one), and the folder is held under a size limit: the ones looked at least recently go first.
// The frame grabber here started as the Editor's (editor-ipc.cjs), which now uses this one. A tool
// that needs a still made its own way (a frame at an exact moment, a set height, a tone-mapped or
// flattened picture, a sound wave in its own colour) asks still() with that option, so the Downloader,
// Clips, GIF maker, Lyric studio, File shrinker and Post share this one copy of the code too.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');

const VIDEO = new Set(['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'wmv', 'flv', 'mpg', 'mpeg', 'ts', 'mts', 'm2ts', '3gp', 'ogv']);
const IMAGE = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'avif', 'heic', 'jfif']);
const AUDIO = new Set(['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'oga', 'opus', 'wma', 'aiff', 'aif']);
// Pictures that may be see-through keep that in a PNG thumbnail; the rest are JPG.
const ALPHA = new Set(['png', 'webp', 'gif', 'avif']);

const SIZES = [160, 320, 480, 720];
const DEFAULT_MAX_BYTES = 400 * 1024 * 1024;

/** 'video' | 'image' | 'audio' | 'other', from the file name alone. */
function kindOf(file) {
  const ext = String(path.extname(String(file || '')) || '').slice(1).toLowerCase();
  if (VIDEO.has(ext)) return 'video';
  if (IMAGE.has(ext)) return 'image';
  if (AUDIO.has(ext)) return 'audio';
  return 'other';
}

/** The nearest allowed width at or above the one asked for, so a few sizes cover every card. */
function snapSize(w) {
  const n = Math.round(Number(w) || 320);
  return SIZES.find((s) => s >= n) || SIZES[SIZES.length - 1];
}

const r3 = (n) => Math.round(Number(n) * 1000) / 1000;

/** ffmpeg arguments for each kind of thumbnail. Pure, so the tests can check them. */
function frameArgs({ input, at = 0, width = 320, height = 0, output, pick = false }) {
  const scale = height ? `scale=-2:${height}` : `scale='min(${width},iw)':-2`;
  const vf = pick ? `thumbnail=24,${scale}` : scale;
  return ['-hide_banner', '-v', 'error', '-nostdin', '-y', ...(at > 0 ? ['-ss', String(r3(at))] : []), '-i', input, '-frames:v', '1', '-vf', vf, '-q:v', '5', output];
}
function imageArgs({ input, width = 320, output }) {
  return ['-hide_banner', '-v', 'error', '-nostdin', '-y', '-i', input, '-frames:v', '1', '-vf', `scale='min(${width},iw)':-2:flags=lanczos`, ...(/\.jpg$/i.test(output) ? ['-q:v', '4'] : []), '-update', '1', output];
}
function coverArgs({ input, width = 320, output }) {
  return ['-hide_banner', '-v', 'error', '-nostdin', '-y', '-i', input, '-an', '-map', '0:v:0', '-frames:v', '1', '-vf', `scale='min(${width},iw)':-2`, '-q:v', '4', output];
}
function waveArgs({ input, width = 320, output, color = '9be15d' }) {
  const w = snapSize(width) * 2, h = Math.round(w * 0.28);
  return ['-hide_banner', '-v', 'error', '-nostdin', '-y', '-i', input, '-filter_complex', `aformat=channel_layouts=mono,showwavespic=s=${w}x${h}:colors=0x${color}:scale=sqrt`, '-frames:v', '1', output];
}

const even = (n) => Math.max(2, Math.round(Number(n) / 2) * 2);

/**
 * ffmpeg arguments for one still that a tool asks for exactly. Pure, so the tests can check them.
 * - video: one frame at `at` seconds. `height` sets the height; else `width` (never made bigger
 *   unless `upscale`). `filter` is added after the size (a tone map for HDR, for example).
 * - image: the picture itself, never made bigger; `flatten` shows see-through parts on white.
 * - audio: a picture of the sound wave, `width` wide, in `waveColor`.
 * `png` writes a lossless PNG; otherwise a JPG at quality `q` (2 is best).
 */
function stillArgs({ input, kind = 'video', at = 0, width = 0, height = 0, upscale = false, filter = '', q = 4, png = false, flatten = false, waveColor = '9be15d', waveRatio = 0.28, output }) {
  const base = ['-hide_banner', '-v', 'error', '-nostdin', '-y'];
  const qa = png ? [] : ['-q:v', String(q)];
  if (kind === 'audio') {
    const w = Math.round(Number(width) || 640);
    return [...base, '-i', input, '-filter_complex', `aformat=channel_layouts=mono,showwavespic=s=${w}x${Math.round(w * waveRatio)}:colors=0x${waveColor}`, '-frames:v', '1', output];
  }
  if (kind === 'image') {
    const chain = [width ? `scale='min(${Math.round(width)},iw)':-1:flags=lanczos` : '', filter, flatten && !png ? 'split[a][b];[a]drawbox=c=white:replace=1:t=fill[bg];[bg][b]overlay=format=auto' : ''].filter(Boolean).join(',');
    return [...base, '-i', input, '-frames:v', '1', ...(chain ? ['-vf', chain] : []), ...qa, '-update', '1', output];
  }
  const scale = height ? `scale=-2:${even(height)}` : width ? (upscale ? `scale=${even(width)}:-2` : `scale='min(${Math.round(width)},iw)':-2`) : '';
  const chain = [scale, filter].filter(Boolean).join(',');
  return [...base, '-ss', Math.max(0, Number(at) || 0).toFixed(3), '-i', input, '-frames:v', '1', ...(chain ? ['-vf', chain] : []), ...qa, output];
}

function killTree(child) {
  if (!child || !child.pid) return;
  try { if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }); else child.kill('SIGKILL'); } catch { /* gone */ }
}

/** One ffmpeg run that writes a file: true when a non-empty file was made. Killed after `timeoutMs`. */
function defaultRun(ffmpeg, args, { timeoutMs = 60000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn(ffmpeg, args, { windowsHide: true }); } catch { resolve(false); return; }
    const timer = setTimeout(() => killTree(child), timeoutMs);
    child.on('error', () => { clearTimeout(timer); resolve(false); });
    child.on('close', (code) => { clearTimeout(timer); resolve(code === 0); });
  });
}

function createMediaThumbs({ ffmpeg, cacheDir, maxBytes = DEFAULT_MAX_BYTES, concurrency = 3, run = defaultRun, pruneEvery = 40 } = {}) {
  if (!cacheDir) throw new Error('media-thumbs needs a cache folder');
  let running = 0; const waiting = [];
  // An urgent ask (a frame someone is scrubbing to right now) goes to the front of the line.
  const slot = (urgent = false) => new Promise((res) => { const go = () => { running += 1; res(); }; if (running < concurrency) go(); else if (urgent) waiting.unshift(go); else waiting.push(go); });
  const done = () => { running -= 1; const n = waiting.shift(); if (n) n(); };
  const inflight = new Map();
  let made = 0;
  const ensureDir = (d) => { try { fs.mkdirSync(d, { recursive: true }); } catch { /* made by another call */ } };

  /** Runs ffmpeg into a temporary name and moves it into place only when it worked. */
  async function make(args, out, { timeoutMs = 60000, urgent = false } = {}) {
    ensureDir(path.dirname(out));
    const tmp = out.replace(/(\.[a-z]+)$/i, '.' + process.pid + '.' + Math.random().toString(36).slice(2, 7) + '.part$1');
    args = args.slice(); args[args.length - 1] = tmp;
    await slot(urgent);
    try {
      const worked = await run(ffmpeg, args, { timeoutMs });
      try { if (worked !== false && fs.statSync(tmp).size > 0) { fs.renameSync(tmp, out); made += 1; if (made % pruneEvery === 0) setImmediate(prune); } else fs.unlinkSync(tmp); } catch { try { fs.unlinkSync(tmp); } catch { /* none was made */ } }
      return fs.existsSync(out);
    } finally { done(); }
  }

  /** One exact frame of a video, at `at` seconds, `height` pixels tall, into `out`. Cached by `out`. */
  async function frameAt(src, at, height, out) {
    if (fs.existsSync(out)) return out;
    const ok = await make(frameArgs({ input: src, at, height, output: out }), out);
    return ok ? out : null;
  }

  /**
   * One still of a file made exactly as a tool asks (see stillArgs for the options), kept by the
   * file's identity (path, size, time changed) and those options. `dir` keeps it in the tool's own
   * folder, so that tool's own rules for what it keeps still apply; without it, it lives in this
   * cache under the size limit. `kind` overrides the kind read from the name ('video' asks for a
   * frame of anything ffmpeg can play, a GIF included). `name` keeps it by a name the tool gives
   * instead of the file's identity, for a file that lives only for a moment (the File shrinker's test
   * encode, whose after picture is kept by the settings). Gives { ok, file, at, kind } or
   * { ok: false, error } in plain words.
   */
  async function still(file, { kind = null, at = 0, width = 0, height = 0, upscale = false, filter = '', q = 4, png = false, flatten = false, waveColor = '9be15d', waveRatio = 0.28, dir = null, name = '', timeoutMs = 60000, urgent = false } = {}) {
    const f = String(file || '');
    if (!f || !path.isAbsolute(f)) return { ok: false, error: 'No file.' };
    let st; try { st = fs.statSync(f); } catch { return { ok: false, error: 'The file is not there any more.' }; }
    if (!st.isFile()) return { ok: false, error: 'Not a file.' };
    const named = kindOf(f);
    const k = kind || (named === 'other' ? 'video' : named);
    const opts = {
      kind: k, at: k === 'video' ? r3(Math.max(0, Number(at) || 0)) : 0, width: Math.round(Number(width) || 0), height: Math.round(Number(height) || 0),
      upscale: !!upscale, filter: String(filter || ''), q: Math.max(2, Math.min(31, Math.round(Number(q) || 4))), png: !!png || k === 'audio', flatten: !!flatten,
      waveColor: String(waveColor || '9be15d'), waveRatio: Number(waveRatio) || 0.28,
    };
    const ident = name ? 'name:' + String(name) : path.resolve(f).toLowerCase() + '|' + st.size + '|' + st.mtimeMs;
    const key = crypto.createHash('sha1').update(ident + '|' + JSON.stringify(opts)).digest('hex').slice(0, 24);
    const out = path.join(dir || path.join(cacheDir, key.slice(0, 2)), `${key}-still.${opts.png ? 'png' : 'jpg'}`);
    const answer = { ok: true, file: out, at: opts.at, kind: k };
    if (fs.existsSync(out)) { if (!dir) touch(out); return answer; }
    if (inflight.has(out)) return inflight.get(out);
    const job = make(stillArgs({ input: f, ...opts, output: out }), out, { timeoutMs, urgent })
      .then((ok) => (ok ? answer : { ok: false, error: k === 'audio' ? 'This sound file could not be read.' : k === 'image' ? 'This picture could not be read.' : 'No picture could be made from this file.' }))
      .finally(() => inflight.delete(out));
    inflight.set(out, job);
    return job;
  }

  const keyOf = (file, st, width) => crypto.createHash('sha1').update(path.resolve(file).toLowerCase() + '|' + st.size + '|' + st.mtimeMs + '|' + width).digest('hex').slice(0, 24);

  /**
   * The thumbnail of one file: { ok, kind, file, source } where source is 'frame', 'image',
   * 'cover' or 'wave'. `file` is null (with a plain `error`) when there is no real picture to show.
   */
  async function get(file, { width = 320 } = {}) {
    const f = String(file || '');
    if (!f || !path.isAbsolute(f)) return { ok: false, kind: 'other', file: null, error: 'No file.' };
    let st; try { st = fs.statSync(f); } catch { return { ok: false, kind: kindOf(f), file: null, error: 'The file is not there any more.' }; }
    if (!st.isFile()) return { ok: false, kind: 'other', file: null, error: 'Not a file.' };
    const kind = kindOf(f);
    if (kind === 'other') return { ok: true, kind, file: null, source: null };
    const w = snapSize(width);
    const key = keyOf(f, st, w);
    const sub = path.join(cacheDir, key.slice(0, 2));
    const ext = path.extname(f).slice(1).toLowerCase();
    const cands = kind === 'image' ? [[ALPHA.has(ext) ? 'png' : 'jpg', 'image']] : kind === 'video' ? [['jpg', 'frame']] : [['jpg', 'cover'], ['png', 'wave']];
    for (const [e, source] of cands) {
      const out = path.join(sub, `${key}-${source}.${e}`);
      if (fs.existsSync(out)) { touch(out); return { ok: true, kind, file: out, source }; }
    }
    // A miss on a sound file with no cover art is remembered, so it is not asked again on every view.
    const noCover = path.join(sub, `${key}-nocover`);
    if (inflight.has(key)) return inflight.get(key);
    const job = (async () => {
      if (kind === 'image') {
        const [e] = cands[0]; const out = path.join(sub, `${key}-image.${e}`);
        return (await make(imageArgs({ input: f, width: w, output: out }), out)) ? { ok: true, kind, file: out, source: 'image' } : { ok: false, kind, file: null, error: 'This picture could not be read.' };
      }
      if (kind === 'video') {
        const out = path.join(sub, `${key}-frame.jpg`);
        // A frame a moment in (past a black first frame), picked from a few as the most typical; a very
        // short clip falls back to its first frame.
        if (await make(frameArgs({ input: f, at: 1, width: w, output: out, pick: true }), out)) return { ok: true, kind, file: out, source: 'frame' };
        if (await make(frameArgs({ input: f, at: 0, width: w, output: out }), out)) return { ok: true, kind, file: out, source: 'frame' };
        return { ok: false, kind, file: null, error: 'No frame could be read from this video.' };
      }
      const cover = path.join(sub, `${key}-cover.jpg`);
      if (!fs.existsSync(noCover)) {
        if (await make(coverArgs({ input: f, width: w, output: cover }), cover)) return { ok: true, kind, file: cover, source: 'cover' };
        ensureDir(sub); try { fs.writeFileSync(noCover, ''); } catch { /* read-only cache */ }
      }
      const wave = path.join(sub, `${key}-wave.png`);
      if (await make(waveArgs({ input: f, width: w, output: wave }), wave)) return { ok: true, kind, file: wave, source: 'wave' };
      return { ok: false, kind, file: null, error: 'This sound file could not be read.' };
    })().finally(() => inflight.delete(key));
    inflight.set(key, job);
    return job;
  }

  // Looked at now: the newest time keeps it last in line when the folder is trimmed.
  const touched = new Map();
  function touch(f) {
    const now = Date.now();
    if ((touched.get(f) || 0) > now - 60000) return;
    touched.set(f, now); if (touched.size > 5000) touched.clear();
    try { const t = new Date(now); fs.utimesSync(f, t, t); } catch { /* read-only */ }
  }

  function walk() {
    const files = [];
    let dirs = []; try { dirs = fs.readdirSync(cacheDir, { withFileTypes: true }); } catch { return files; }
    for (const d of dirs) {
      const p = path.join(cacheDir, d.name);
      if (!d.isDirectory()) continue;
      let names = []; try { names = fs.readdirSync(p); } catch { continue; }
      for (const n of names) { try { const st = fs.statSync(path.join(p, n)); files.push({ file: path.join(p, n), bytes: st.size, at: st.mtimeMs, part: /\.part\./.test(n) }); } catch { /* gone */ } }
    }
    return files;
  }

  /** Holds the cache under its limit: half-made files go, then the least recently looked at, down to 80%. */
  function prune({ limit = maxBytes } = {}) {
    const files = walk();
    let total = files.reduce((n, x) => n + x.bytes, 0);
    let removed = 0, freed = 0;
    const drop = (x) => { try { fs.unlinkSync(x.file); removed += 1; freed += x.bytes; total -= x.bytes; } catch { /* in use */ } };
    const old = Date.now() - 10 * 60 * 1000;
    for (const x of files) if (x.part && x.at < old) drop(x);
    if (total > limit) {
      const keep = limit * 0.8;
      for (const x of files.filter((y) => !y.part).sort((a, b) => a.at - b.at)) { if (total <= keep) break; drop(x); }
    }
    return { removed, freed, bytes: total, files: files.length - removed, limit };
  }

  function stats() { const files = walk(); return { files: files.length, bytes: files.reduce((n, x) => n + x.bytes, 0), limit: maxBytes, dir: cacheDir }; }

  /** Empties the cache folder. Only thumbnails live there; no source file is ever touched. */
  function clear() { const files = walk(); let removed = 0; for (const x of files) { try { fs.unlinkSync(x.file); removed += 1; } catch { /* in use */ } } return { removed }; }

  return { get, still, frameAt, prune, stats, clear, kindOf };
}

module.exports = { createMediaThumbs, kindOf, snapSize, frameArgs, imageArgs, coverArgs, waveArgs, stillArgs, SIZES, DEFAULT_MAX_BYTES };
