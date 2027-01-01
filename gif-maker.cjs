'use strict';
// GIF maker: the part that runs. A stretch of any video on this PC becomes a looping GIF, WebP or
// silent MP4 with ffmpeg, started as an outside program. The source is never changed. A GIF is made
// in two passes (palettegen, then paletteuse) so its colors stay clean. One is made at a time.
// Every number the page shows (facts, frames, percent, sizes) comes from ffprobe, ffmpeg's own
// progress output or the finished file. The rules are in gif-core.cjs.
const fs = require('node:fs');
const safeJson = require('./safe-json.cjs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const core = require('./gif-core.cjs');
const { needReply } = require('./helpers.cjs');

const MAX_RECENT = 40;
const CACHE_DAYS = 14;
const WORK_DAYS = 2;
const WORK_DIR = /^limesauce-gif-/;

/** Run a program to the end and keep what it printed. */
function captureRun(bin, args, { timeout = 30000, cwd = undefined, env = undefined } = {}) {
  return new Promise((resolve) => {
    let out = '', err = '', done = false, child;
    const finish = (code) => { if (!done) { done = true; clearTimeout(timer); resolve({ code, out, err }); } };
    try { child = spawn(bin, args, { windowsHide: true, cwd, env }); } catch (e) { return resolve({ code: -1, out: '', err: e.message }); }
    const timer = setTimeout(() => { try { child.kill(); } catch {} finish(-2); }, timeout);
    child.stdout.on('data', (d) => { if (out.length < 4e6) out += d; });
    child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    child.on('error', (e) => { err = e.message; finish(-1); });
    child.on('close', (code) => finish(code));
  });
}
/** Put a file on the clipboard the way Explorer does, so it can be pasted into a chat or a folder. */
async function copyFileToClipboard(file, capture = captureRun) {
  if (process.platform !== 'win32') return { ok: false, error: 'Copying the file works on Windows only. Use Show in folder.' };
  // The path travels in an environment variable, so no part of it is ever read as a command.
  const r = await capture('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Set-Clipboard -LiteralPath $env:LIMESAUCE_COPY_FILE'], { timeout: 15000, env: { ...process.env, LIMESAUCE_COPY_FILE: file } });
  return r.code === 0 ? { ok: true } : { ok: false, error: 'Windows could not put the file on the clipboard.' };
}

// ffmpeg's last line, without its own "[gif @ 000001a2b3c4]" tag in front.
const lastLine = (s) => (String(s || '').trim().split(/\r?\n/).filter(Boolean).pop() || '').replace(/^(\[[^\]]*\]\s*)+/, '').trim();
const dropDir = (dir) => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 120 }); } catch {} };
/** Move a finished file into place. A plain rename, or a copy when the work folder is on another drive. */
function moveFile(from, to) {
  try { fs.renameSync(from, to); } catch { fs.copyFileSync(from, to); try { fs.rmSync(from, { force: true }); } catch {} }
}
const mbText = (n) => (n >= core.MB ? (n / core.MB).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

function createGifMaker({ ffmpeg, ffprobe = null, outDir, dataDir = null, cacheDir = null, workRoot = os.tmpdir(), assets = null, capture = captureRun, spawnFn = spawn, now = () => new Date(), fonts = core.fontCandidates(), copyFile = null, thumbs: thumbsOpt = null }) {
  const probeBin = ffprobe || (ffmpeg ? path.join(path.dirname(ffmpeg), 'ffprobe' + path.extname(ffmpeg)) : null);
  const data = dataDir || path.join(outDir, '.limesauce');
  const cache = cacheDir || path.join(data, 'gif-cache');
  const store = path.join(data, 'gif-recent.json');
  const listeners = new Set();
  const probes = new Map();
  let recent = [], loaded = false, job = null, pruned = false;
  let estToken = 0, estChild = null;

  const available = () => !!ffmpeg && fs.existsSync(ffmpeg) && !!probeBin && fs.existsSync(probeBin);
  // Frames come from the one thumbnail service (media-thumbs.cjs). The app passes its shared one; on its own
  // this tool makes one that runs through capture. Either way they are kept in this tool's cache folder.
  let thumbsOwn = null;
  const thumbs = () => thumbsOpt || thumbsOwn || (thumbsOwn = require('./media-thumbs.cjs').createMediaThumbs({ ffmpeg, cacheDir: cache, run: (bin, args, { timeoutMs } = {}) => capture(bin, args, { timeout: timeoutMs }).then((r) => r.code === 0) }));
  const pubJob = () => { if (!job) return null; const o = {}; for (const k of Object.keys(job)) if (k[0] !== '_') o[k] = job[k]; return o; };
  /** The GIFs made here, newest first. One whose file was moved or deleted is marked, not hidden. */
  const list = () => { load(); return recent.map((r) => ({ ...r, missing: !fs.existsSync(r.file) })); };
  const state = () => ({ job: pubJob(), recent: list() });
  const emit = () => { const s = state(); for (const cb of listeners) { try { cb(s); } catch {} } };
  const persist = () => { try { safeJson.writeJson(store, { recent }, { space: 0, once: true }); } catch {} };

  function load() {
    if (loaded) return;
    loaded = true;
    try { recent = (safeJson.readJson(store, {}).recent || []).filter((r) => r && r.id && r.file); } catch { recent = []; }
    // Work folders left by a run that was cut off (the app was closed or killed) go once they are days old.
    try {
      const old = Date.now() - WORK_DAYS * 864e5;
      for (const n of fs.readdirSync(workRoot)) { if (!WORK_DIR.test(n)) continue; const p = path.join(workRoot, n); try { if (fs.statSync(p).mtimeMs < old) dropDir(p); } catch {} }
    } catch {}
  }

  function statKey(file) { try { const s = fs.statSync(file); return s.isFile() ? { key: `${file}|${s.mtimeMs}|${s.size}`, bytes: s.size } : null; } catch { return null; } }

  /** The real facts of a video, straight from ffprobe. */
  async function probe(input) {
    const file = path.resolve(String(input || ''));
    const st = input ? statKey(file) : null;
    if (!st || !core.VIDEO_EXT.test(file)) return { ok: false, error: 'Pick a video file on this PC.' };
    if (!available()) return needReply('ffmpeg');
    if (probes.has(st.key)) return probes.get(st.key);
    const r = await capture(probeBin, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], { timeout: 30000 });
    const facts = r.code === 0 ? core.parseProbe(r.out) : null;
    const res = facts ? { ok: true, file, name: path.basename(file), bytes: st.bytes, probe: facts } : { ok: false, error: 'This file could not be read as a video.' };
    if (probes.size > 100) probes.clear();
    probes.set(st.key, res);
    return res;
  }

  function pruneCache() {
    if (pruned) return; pruned = true;
    try {
      load();
      const keep = new Set(recent.map((r) => r.poster).filter(Boolean).map((f) => path.basename(f)));
      const old = Date.now() - CACHE_DAYS * 864e5;
      for (const f of fs.readdirSync(cache)) { if (keep.has(f)) continue; const p = path.join(cache, f); try { if (fs.statSync(p).mtimeMs < old) fs.rmSync(p, { force: true }); } catch {} }
    } catch {}
  }
  /** One real frame at `at`, `height` tall (a GIF too). Made and kept by file identity by the thumbnail service. */
  async function grab(file, at, height, { urgent = false } = {}) {
    pruneCache();
    const r = await thumbs().still(file, { kind: 'video', at, height, q: 5, dir: cache, urgent });
    return r.ok && fs.existsSync(r.file) ? r.file : null;
  }

  /** One real frame of the video at `t`, as a JPG. Cached on disk. */
  async function frame(input, { t = 0, height = 360 } = {}) {
    const p = await probe(input);
    if (!p.ok) return p;
    const at = Math.max(0, Math.min(Number(t) || 0, Math.max(0, p.probe.duration - 0.05)));
    const h = Math.max(40, Math.min(720, Math.round(Number(height) || 360) & ~1));
    const out = await grab(p.file, at, h, { urgent: true });
    return out ? { ok: true, file: out, t: at } : { ok: false, error: 'No picture could be made from this video.' };
  }

  /** Real frames spread evenly over the whole video, for the strip under the preview. */
  async function strip(input, { count = 12, height = 64 } = {}) {
    const p = await probe(input);
    if (!p.ok) return p;
    const n = Math.max(4, Math.min(24, Math.round(Number(count) || 12)));
    const times = Array.from({ length: n }, (_, i) => Math.min(Math.max(0, p.probe.duration - 0.05), (p.probe.duration * (i + 0.5)) / n));
    const frames = new Array(n).fill(null);
    let next = 0;
    // Three at a time: quick, without taking the whole processor.
    await Promise.all([0, 1, 2].map(async () => { for (let i = next++; i < n; i = next++) { const f = await grab(p.file, times[i], Math.max(40, Math.min(160, Math.round(height) & ~1))); frames[i] = f ? { t: Math.round(times[i] * 100) / 100, file: f } : null; } }));
    const got = frames.filter(Boolean);
    return got.length ? { ok: true, frames: got, duration: p.probe.duration } : { ok: false, error: 'No pictures could be made from this video.' };
  }

  async function planFor(input, opts, at = now()) {
    const p = await probe(input);
    if (!p.ok) return p;
    const plan = core.planJob({ input: p.file, probe: p.probe, opts, outDir, now: at, exists: fs.existsSync });
    return { ...plan, name: p.name };
  }
  const summary = (plan) => ({
    ok: true, settings: plan.s, width: plan.lay.width, height: plan.lay.height, frames: plan.lay.frames, seconds: plan.lay.outSeconds,
    crop: plan.lay.crop, caption: plan.lay.caption, notes: plan.notes, targetBytes: plan.targetBytes, outName: path.basename(plan.out),
  });
  /** What a run would make, without running it: the picture size, frame count, crop and caption lines. */
  async function plan(input, opts) { const p = await planFor(input, opts); return p.ok ? summary(p) : p; }

  /** The caption lines and the font are put in the work folder under plain names, so ffmpeg reads them from there. */
  function stage(plan, tmp) {
    const lines = plan.lay.caption.lines;
    if (!lines.length) return null;
    const font = fonts.find((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } });
    if (!font) return 'No bold font was found on this PC for the caption. Clear the caption to go on.';
    try {
      const dst = path.join(tmp, core.FONT_FILE);
      if (!fs.existsSync(dst)) fs.copyFileSync(require('./text-font.cjs').fontFileFor(font, lines.join(' ')), dst);
      lines.forEach((l, i) => fs.writeFileSync(path.join(tmp, core.captionFile(i)), l, 'utf8'));
    } catch (e) { return 'The caption could not be set up: ' + e.message; }
    return null;
  }

  /** One ffmpeg run. Resolves with the exit code; never rejects. */
  function runFfmpeg(args, { cwd, onProgress = null, hold = null } = {}) {
    return new Promise((resolve) => {
      let err = '', child;
      try { child = spawnFn(ffmpeg, args, { windowsHide: true, cwd }); } catch (e) { return resolve({ code: -1, err: e.message }); }
      const feed = core.createProgressParser((p) => { if (onProgress) onProgress(p); });
      child.stdout.on('data', (d) => feed(String(d)));
      child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
      child.on('error', (e) => resolve({ code: -1, err: e.message }));
      child.on('close', (code) => resolve({ code, err }));
      // Handed over last, so a run that is stopped the moment it starts is still heard ending.
      if (hold) hold(child);
    });
  }

  /** A few real frames encoded with the real settings, scaled up to the whole thing. */
  async function sample(plan, tmp, tune, live, hold) {
    const bad = stage(plan, tmp);
    if (bad) return { ok: false, error: bad };
    const ext = core.FORMATS[plan.s.format].ext;
    const { whole, pieces } = core.samplePieces(plan.s);
    const one = async (name, clip) => {
      const out = path.join(tmp, `${name}.${ext}`);
      const r = await runFfmpeg(core.argsSample(plan, out, clip, tune), { cwd: tmp, hold });
      hold(null);
      if (!live()) return { stop: true };
      if (r.code !== 0 || !fs.existsSync(out)) return { error: 'The test encode did not work: ' + (lastLine(r.err) || 'ffmpeg stopped.') };
      return { bytes: fs.statSync(out).size };
    };
    let firstBytes = 0;
    if (!whole) {
      const f = await one('first', { ...pieces[0], frames: 1 });
      if (f.stop) return { ok: false, superseded: true };
      if (f.error) return { ok: false, error: f.error };
      firstBytes = f.bytes;
    }
    const got = [];
    for (let i = 0; i < pieces.length; i++) {
      const r = await one('piece' + i, pieces[i]);
      if (r.stop) return { ok: false, superseded: true };
      if (r.error) return { ok: false, error: r.error };
      got.push({ bytes: r.bytes, frames: pieces[i].frames });
    }
    return { ok: true, whole, bytes: core.estimateBytes({ firstBytes, pieces: got, frames: plan.lay.frames, whole, boomerang: plan.s.boomerang }) };
  }

  /** The size before the run, from a short test encode of the real file. The newest request wins. */
  async function estimate(input, opts) {
    const my = ++estToken;
    if (estChild) { try { estChild.kill(); } catch {} }
    if (job) return { ok: false, superseded: true };
    const p = await planFor(input, opts);
    if (!p.ok) return p;
    if (my !== estToken) return { ok: false, superseded: true };
    const tmp = fs.mkdtempSync(path.join(workRoot, 'limesauce-gif-'));
    try {
      const r = await sample(p, tmp, {}, () => my === estToken, (c) => { estChild = c; });
      if (!r.ok) return r;
      return { ...summary(p), estimate: { bytes: r.bytes, whole: r.whole }, fits: p.targetBytes ? r.bytes <= p.targetBytes : null };
    } finally { dropDir(tmp); }
  }

  /** Make the file for real. Resolves when it is done, failed or cancelled; progress goes to onChange listeners. */
  async function make(input, opts = {}) {
    load();
    if (!available()) return needReply('ffmpeg');
    if (job) return { ok: false, error: 'One is already being made. Try again when it is done.' };
    const started = now();
    job = { id: crypto.randomBytes(6).toString('hex'), file: String(input || ''), name: path.basename(String(input || '')), status: 'running', stage: 'reading', percent: 0, attempt: 1, note: '', format: 'gif', _child: null, _cancel: false };
    // A size test still running for the page is dropped, so it does not slow the real work.
    estToken++; if (estChild) { try { estChild.kill(); } catch {} }
    emit();
    let tmp = null;
    const cancelled = () => job._cancel;
    try {
      const base = await planFor(input, opts, started);
      if (!base.ok) return base;
      if (cancelled()) return { ok: false, cancelled: true };
      Object.assign(job, { file: base.input, name: base.name, format: base.s.format, targetBytes: base.targetBytes || null });
      tmp = fs.mkdtempSync(path.join(workRoot, 'limesauce-gif-'));
      fs.mkdirSync(path.dirname(base.out), { recursive: true });
      // Cancel may land before a pass has started (while the file is still being read, say). The
      // pass that starts after it is stopped at once, so Cancel never waits for a whole pass.
      const hold = (c) => { job._child = c; if (c && job._cancel) { try { c.kill(); } catch {} } };
      const asked = base.s;
      let cur = { s: asked, tune: {}, asked, outSeconds: base.lay.outSeconds };
      if (base.targetBytes) {
        // Weigh a few test frames first, so tries that cannot fit are skipped.
        job.stage = 'weighing'; emit();
        const est = await sample(base, tmp, {}, () => !cancelled(), hold);
        if (cancelled()) return { ok: false, cancelled: true };
        if (!est.ok) return est;
        cur = core.firstTry(cur, est.bytes, base.targetBytes);
      }
      const work = path.join(tmp, 'result.' + core.FORMATS[base.s.format].ext);
      let plan = base, size = 0, tries = 0;
      for (;;) {
        tries++;
        plan = core.planWith(base, cur.s);
        const bad = stage(plan, tmp);
        if (bad) return { ok: false, error: bad };
        Object.assign(job, { attempt: tries, percent: 0, width: plan.lay.width, height: plan.lay.height });
        if (plan.s.format === 'gif') {
          job.stage = 'colors'; emit();
          const p1 = await runFfmpeg(core.argsPalette(plan, 'palette.png'), { cwd: tmp, hold });
          hold(null);
          if (cancelled()) return { ok: false, cancelled: true };
          if (p1.code !== 0 || !fs.existsSync(path.join(tmp, 'palette.png'))) return { ok: false, error: 'ffmpeg could not read the colors' + (lastLine(p1.err) ? ': ' + lastLine(p1.err) : '.') };
        }
        job.stage = 'drawing'; emit();
        // The file is made in the work folder and only moved into the GIFs folder once it is whole and
        // under its limit, so a run that is cancelled or cut off never leaves a half-made file there.
        const r = await runFfmpeg(core.argsFinal(plan, work, { palette: 'palette.png', q: cur.tune.q, kbps: cur.tune.kbps }), {
          cwd: tmp, hold, onProgress: (p) => { const pc = core.percentOf(p.seconds, plan.lay.outSeconds); if (pc !== job.percent) { job.percent = pc; emit(); } },
        });
        hold(null);
        if (cancelled()) return { ok: false, cancelled: true };
        if (r.code !== 0 || !fs.existsSync(work)) return { ok: false, error: 'ffmpeg could not make the file' + (lastLine(r.err) ? ': ' + lastLine(r.err) : '.') };
        size = fs.statSync(work).size;
        if (!base.targetBytes || size <= base.targetBytes) break;
        const n = tries < core.MAX_TRIES ? core.nextTry(cur, size, base.targetBytes) : null;
        if (!n) return { ok: false, error: `This could not be made to fit under ${mbText(base.targetBytes)}. The smallest try was ${mbText(size)}. Pick a shorter part.` };
        cur = { ...cur, s: n.s, tune: n.tune };
        job.note = `That try was ${mbText(size)}, over the limit. Making it again smaller.`;
        emit();
      }
      job.stage = 'finishing'; job.percent = 100; emit();
      moveFile(work, plan.out);
      const ended = now();
      const entry = {
        id: job.id, file: plan.out, name: path.basename(plan.out), source: base.input, format: plan.s.format, bytes: size,
        width: plan.lay.width, height: plan.lay.height, frames: plan.lay.frames, seconds: plan.lay.outSeconds, fps: plan.s.fps,
        settings: plan.s, asked, tries, targetBytes: base.targetBytes || null, underTarget: base.targetBytes ? size <= base.targetBytes : null,
        note: base.targetBytes ? core.fitNote(asked, plan.s, cur.tune) : '', createdAt: ended.toISOString(), took: Math.round((ended - started) / 100) / 10, poster: null, assetId: null,
      };
      // The small still for the list is the first frame of the finished file itself. ffmpeg cannot read
      // a moving WebP back, so a WebP row shows the file itself instead.
      if (plan.s.format !== 'webp') { const st = statKey(plan.out); const shot = st ? await grab(plan.out, 0, 120).catch(() => null) : null; if (shot) entry.poster = shot; }
      if (assets && assets.add) { try { const a = assets.add(plan.out, { origin: 'Mission Control', title: path.basename(plan.out).replace(/\.[^.]+$/, '') + ` (${core.FORMATS[plan.s.format].label})` }); entry.assetId = a ? a.id : null; } catch {} }
      recent = [entry, ...recent.filter((r) => r.file !== entry.file)].slice(0, MAX_RECENT);
      persist();
      return { ok: true, ...entry };
    } catch (e) {
      return { ok: false, error: 'The run stopped: ' + (e && e.message ? e.message : String(e)) };
    } finally {
      if (tmp) dropDir(tmp);
      job = null;
      emit();
    }
  }

  function cancel() {
    if (!job) return { ok: false, error: 'Nothing is being made right now.' };
    job._cancel = true;
    if (job._child) { try { job._child.kill(); } catch {} }
    return { ok: true };
  }
  /** A file this tool made, only while it is still on disk. Open, Show in folder and Copy go through this. */
  function outputOf(id) { load(); const r = recent.find((x) => x.id === String(id)); return r && fs.existsSync(r.file) ? r.file : null; }
  /** Take a row off the list. The file itself stays where it is. */
  function remove(id) { load(); recent = recent.filter((r) => r.id !== String(id)); persist(); emit(); return { ok: true }; }
  function clear() { load(); recent = []; persist(); emit(); return { ok: true }; }
  async function copy(id) {
    const f = outputOf(id);
    if (!f) return { ok: false, error: 'That file is not there any more.' };
    return copyFile ? copyFile(f) : copyFileToClipboard(f, capture);
  }

  /** Everything the page needs to draw itself. */
  function status() {
    load();
    return {
      ok: true, available: available(), outDir, ...state(),
      limits: core.LIMITS, fpsChoices: core.FPS_CHOICES, widthChoices: core.WIDTH_CHOICES, speedChoices: core.SPEED_CHOICES, targetChoices: core.TARGET_CHOICES,
      colorChoices: core.COLOR_CHOICES, aspects: Object.keys(core.ASPECTS), defaults: core.normalize({ seconds: 4 }),
    };
  }
  function shutdown() {
    if (estChild) { try { estChild.kill(); } catch {} }
    if (job) cancel();
  }

  return {
    outDir, available, probe, frame, strip, plan, estimate, make, cancel, list, state, status, outputOf, remove, clear, copy, shutdown,
    onChange(cb) { listeners.add(cb); return () => listeners.delete(cb); },
  };
}

module.exports = { createGifMaker, captureRun, copyFileToClipboard, normalize: core.normalize, outName: core.outName, LIMITS: core.LIMITS };
