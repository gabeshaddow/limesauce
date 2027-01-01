'use strict';
/**
 * Video text and object removal: ONE shared step for Fireplace tune and Clips.
 *
 *   intent(text)          'remove the text' / 'remove the logo' / 'remove the watermark' / 'remove the object'
 *   detect(video)         regions from the existing burned-in text finder (source-clean findSourceText)
 *   preview(...)          one frame through the same inpaint code as the render (warm LaMa worker, ~0.2-2 s)
 *   start(...)            the full render as a jobs-core engine job ('video:remove', gpu step, cooperative
 *                         Cancel that kills only this job's process tree, progress per 10 frames)
 *   run(...)              the same render awaited (Clips cleanClipText goes through start() when jobs-core is on)
 *
 * The model is the LaMa checkpoint the Clips inpaint tier already uses (big-lama.pt, Apache-2.0), run by
 * inpaint/lama-remove.py in ComfyUI's embedded python. Regions are fractions of the frame (0..1, top-left).
 * Modes: 'static' (overlays, logos, captions: fixed boxes, temporal smoothing) and 'track' (a moving object:
 * the boxes are where it is at `anchor` seconds and are followed across the video).
 * Originals are never modified: the result is a new `removed_<name>.mp4` next to the source (or `out`).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const LAMA_MODEL = process.env.LAMA_MODEL || require('./paths.cjs').COMFY_ROOT + '/models/lama/big-lama.pt';
const PY = process.env.CC_COMFY_PY || require('./paths.cjs').COMFY_PYTHON;
const TOOL = path.join(__dirname, 'inpaint', 'lama-remove.py');
const FFBIN = require('./paths.cjs').FFMPEG_DIR;
const COMFY_MODELS = require('./paths.cjs').COMFY_ROOT + '/models';
const KIND = 'video:remove';

/** What does a plain-English request ask to remove? null when it is not a removal. */
function intent(text) {
  const s = String(text || '').toLowerCase();
  if (!/\b(remove|erase|delete|get rid of|take (out|off)|hide|clean (up |off )?|wipe)\b/.test(s)) return null;
  if (/\b(watermark)s?\b/.test(s)) return { what: 'watermark', auto: true, mode: 'static' };
  if (/\b(logo|badge|bug|channel mark)s?\b/.test(s)) return { what: 'logo', auto: true, mode: 'static' };
  if (/\b(text|caption|subtitle|title|words?|lettering|overlay|credits?|ticker)s?\b/.test(s)) return { what: 'text', auto: true, mode: 'static' };
  if (/\b(object|thing|person|people|man|woman|bird|car|sign|item|it|that)\b/.test(s)) return { what: 'object', auto: false, mode: 'track' };
  return null;
}

/** Clean, clamped region list ({x1,y1,x2,y2} fractions); drops specks. */
function cleanRegions(list) {
  const c = (v) => Math.max(0, Math.min(1, Number(v)));
  return (Array.isArray(list) ? list : [])
    .filter((r) => r && ['x1', 'y1', 'x2', 'y2'].every((k) => Number.isFinite(Number(r[k]))))
    .map((r) => { const x1 = c(Math.min(r.x1, r.x2)), x2 = c(Math.max(r.x1, r.x2)), y1 = c(Math.min(r.y1, r.y2)), y2 = c(Math.max(r.y1, r.y2)); return { x1, y1, x2, y2 }; })
    .filter((r) => r.x2 - r.x1 > 0.005 && r.y2 - r.y1 > 0.005)
    .slice(0, 12);
}

const claimed = new Set(); // names given to jobs that are still waiting, so two in a row do not share one
function outPathFor(video, out, claim = false) {
  if (out) return out;
  const base = path.basename(video).replace(/\.[^.]+$/, '');
  // Never over an earlier result, or over a file of the person's own with that name.
  for (let i = 1; ; i++) { const f = path.join(path.dirname(video), `removed_${base}${i === 1 ? '' : '-' + i}.mp4`); if (fs.existsSync(f) || (claim && claimed.has(f.toLowerCase()))) continue; if (claim) claimed.add(f.toLowerCase()); return f; }
}

/** Optional higher-quality ComfyUI tier: reported, not wired (see docs/evolve/PHASE-VIDEO-REMOVAL.md). */
function hqStatus(modelsDir = COMFY_MODELS) {
  const has = (sub, re) => { try { return fs.readdirSync(path.join(modelsDir, sub)).filter((n) => re.test(n)); } catch { return []; } };
  const vace = [...has('diffusion_models', /vace/i), ...has('unet', /vace/i)];
  const minimaxRemove = [...has('diffusion_models', /minimax.*remov/i), ...has('unet', /minimax.*remov/i)];
  return { vace, minimaxRemove, wired: false, note: vace.length ? 'Wan VACE 14B fp16 is on disk but not wired: it needs about 34 GB for weights alone (more than the 32 GB card), and minutes per second of video. LaMa is the removal path.' : 'No VACE or MiniMax-Remover model on disk; LaMa is the removal path.' };
}

function available() {
  return { ok: fs.existsSync(LAMA_MODEL) && fs.existsSync(PY) && fs.existsSync(TOOL) && fs.existsSync(path.join(FFBIN, 'ffmpeg.exe')), model: fs.existsSync(LAMA_MODEL), py: fs.existsSync(PY), tool: fs.existsSync(TOOL), ffmpeg: fs.existsSync(path.join(FFBIN, 'ffmpeg.exe')) };
}

/** Kill a child and everything it started (python + its ffmpeg pipes) - only this process tree. */
function killTree(p) {
  if (!p || p.exitCode != null) return;
  if (process.platform === 'win32') { try { spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true }); } catch {} }
  try { p.kill(); } catch {}
}

function createVideoRemove({ jobsCore = null, gpuBusy = async () => null, py = PY, tool = TOOL, ffbin = FFBIN, scratch = path.join(os.tmpdir(), 'cc-video-remove'), idleMs = 180000 } = {}) {
  fs.mkdirSync(scratch, { recursive: true });

  // ---- warm preview worker (one per device; GPU when free, CPU while ComfyUI or a job holds the GPU) ----
  const workers = new Map();
  function worker(device) {
    let w = workers.get(device);
    if (w && w.p.exitCode == null) { clearTimeout(w.timer); w.timer = setTimeout(() => stop(device), idleMs); return w; }
    const p = spawn(py, [tool, 'serve', '--ffbin', ffbin, '--device', device], { cwd: __dirname, windowsHide: true, env: { ...process.env, LAMA_MODEL } });
    w = { p, device, pending: new Map(), seq: 0, buf: '', ready: null, timer: null, err: '' };
    w.ready = new Promise((resolve, reject) => { w.onReady = resolve; w.onFail = reject; });
    p.stdout.on('data', (d) => {
      w.buf += d.toString();
      let i;
      while ((i = w.buf.indexOf('\n')) >= 0) {
        const line = w.buf.slice(0, i).trim(); w.buf = w.buf.slice(i + 1);
        if (line.startsWith('READY ')) { try { w.info = JSON.parse(line.slice(6)); } catch {} w.onReady(w.info); }
        else if (line.startsWith('RESULT ')) { let r; try { r = JSON.parse(line.slice(7)); } catch { continue; } const cb = w.pending.get(r.id); if (cb) { w.pending.delete(r.id); cb(r); } }
        else if (line.startsWith('REMOVE_ERROR ')) w.err = line.slice(13);
      }
    });
    p.stderr.on('data', (d) => { w.err = (w.err + d.toString()).slice(-400); });
    p.on('close', () => { workers.delete(device); const e = new Error('The preview worker stopped: ' + w.err.slice(-200)); w.onFail(e); for (const cb of w.pending.values()) cb({ ok: false, error: e.message }); w.pending.clear(); });
    w.timer = setTimeout(() => stop(device), idleMs);
    workers.set(device, w);
    return w;
  }
  function stop(device) { const w = workers.get(device); if (!w) return; workers.delete(device); try { w.p.stdin.write('{"op":"quit"}\n'); } catch {} setTimeout(() => killTree(w.p), 3000); }
  function stopAll() { for (const d of [...workers.keys()]) stop(d); }
  /** Start the preview worker ahead of the first preview (the removal panel opened). */
  async function warm() {
    if (!available().ok) return { ok: false, error: 'The local LaMa model or ComfyUI python is missing.' };
    let busy = null; try { busy = await gpuBusy(); } catch {}
    const device = busy ? 'cpu' : 'cuda';
    worker(device);
    return { ok: true, device };
  }

  /**
   * One frame through the removal: { ok, before, after (data URLs), beforeFile, afterFile, ms, msInpaint, device, cold }.
   * GPU is used only when nothing else holds it (ComfyUI queue empty and no jobs-core GPU holder); otherwise CPU.
   */
  async function preview({ video, regions, at = null, pad = 0.012 } = {}) {
    if (!video || !fs.existsSync(video)) return { ok: false, error: 'Video file not found.' };
    const rg = cleanRegions(regions);
    if (!rg.length) return { ok: false, error: 'Mark a box or let the text finder find the text first.' };
    if (!available().ok) return { ok: false, error: 'The local LaMa model or ComfyUI python is missing.' };
    const t0 = Date.now();
    let busy = null; try { busy = await gpuBusy(); } catch {}
    const device = busy ? 'cpu' : 'cuda';
    const cold = !workers.has(device);
    const w = worker(device);
    try { await w.ready; } catch (e) { return { ok: false, error: String(e.message || e) }; }
    const id = ++w.seq;
    const tag = `${Date.now().toString(36)}_${id}`;
    const before = path.join(scratch, `pv_${tag}_before.jpg`).replace(/\\/g, '/');
    const after = path.join(scratch, `pv_${tag}_after.jpg`).replace(/\\/g, '/');
    const r = await new Promise((resolve) => { w.pending.set(id, resolve); w.p.stdin.write(JSON.stringify({ id, video: video.replace(/\\/g, '/'), at: at == null ? 1 : Number(at), regions: rg, pad, before, after }) + '\n'); });
    if (!r.ok) return { ok: false, error: r.error || 'Preview failed.' };
    const url = (f) => 'data:image/jpeg;base64,' + fs.readFileSync(f).toString('base64');
    return { ok: true, before: url(r.before), after: url(r.after), beforeFile: r.before, afterFile: r.after, at: r.at, width: r.width, height: r.height, ms: Date.now() - t0, msInpaint: r.msInpaint, device, cold, busy: busy || null, regions: rg };
  }

  /** The full render (the one render path). onProgress(pct, detail). Resolves { file, frames, seconds, mode, device }. */
  function render({ video, regions, mode = 'static', anchor = 0, out = null, pad = 0.012, device = 'cuda', signal = null, onProgress = () => {} }) {
    return new Promise((resolve, reject) => {
      if (!video || !fs.existsSync(video)) return reject(new Error('Video file not found.'));
      const rg = cleanRegions(regions);
      if (!rg.length) return reject(new Error('No regions to remove.'));
      const outp = outPathFor(video, out);
      if (path.resolve(outp) === path.resolve(video)) return reject(new Error('The result must not overwrite the original.'));
      const args = [tool, 'render', '--video', video, '--regions', JSON.stringify(rg), '--out', outp, '--ffbin', ffbin, '--pad', String(pad), '--mode', mode === 'track' ? 'track' : 'static', '--anchor', String(Number(anchor) || 0), '--device', device];
      const p = spawn(py, args, { cwd: __dirname, windowsHide: true, env: { ...process.env, LAMA_MODEL } });
      let buf = '', err = '', done = false;
      const finish = (e, v) => { if (done) return; done = true; if (signal) signal.removeEventListener('abort', onAbort); if (e) { try { fs.rmSync(outp + '.part.mp4', { force: true }); } catch {} reject(e); } else resolve(v); };
      const onAbort = () => { killTree(p); finish(Object.assign(new Error('Cancelled.'), { cancelled: true })); };
      if (signal) { if (signal.aborted) return onAbort(); signal.addEventListener('abort', onAbort); }
      p.stdout.on('data', (d) => {
        buf += d.toString();
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          const m = /^REMOVE_PROGRESS (\d+)\/(\d+) (\d+)/.exec(line);
          if (m) { const n = +m[1], t = +m[2]; try { onProgress(t ? Math.min(99, (100 * n) / t) : null, `Removing: frame ${n}/${t} (${m[3]} s)`); } catch {} continue; }
          if (line.startsWith('REMOVE_DONE ')) { let j = {}; try { j = JSON.parse(line.slice(12)); } catch {} if (!fs.existsSync(outp)) return finish(new Error('The removal finished but the file is missing.')); finish(null, { file: outp.replace(/\\/g, '/'), frames: j.frames, seconds: j.seconds, mode: j.mode, device: j.device, regions: rg }); }
          if (line.startsWith('REMOVE_ERROR ')) err = line.slice(13);
        }
      });
      p.stderr.on('data', (d) => { if (!/FutureWarning|warnings.warn/.test(String(d))) err = (err + d.toString()).slice(-400); });
      p.on('error', (e) => finish(new Error('Could not start the removal: ' + e.message)));
      p.on('close', (code) => finish(new Error(`The removal stopped (exit ${code})${err ? ': ' + err.slice(-240) : ''}. The original is untouched.`)));
    });
  }

  if (jobsCore && jobsCore.define) {
    jobsCore.define(KIND, {
      title: 'Remove text or object',
      steps: [{ name: 'render', label: 'Remove with LaMa (local)', gpu: true, vramGb: 3, run: (ctx) => render({ ...ctx.input, signal: ctx.signal, onProgress: (pct, d) => ctx.progress(pct, d) }) }],
    });
  }

  /** Start the render as a jobs-core job: { ok, id, promise }. Without jobs-core it runs directly. */
  function start(input = {}, { title = '' } = {}) {
    const rg = cleanRegions(input.regions);
    if (!input.video || !fs.existsSync(input.video)) return { ok: false, error: 'Video file not found.' };
    if (!rg.length) return { ok: false, error: 'Mark a box or let the text finder find the text first.' };
    const inp = { video: input.video, regions: rg, mode: input.mode === 'track' ? 'track' : 'static', anchor: Number(input.anchor) || 0, out: outPathFor(input.video, input.out || null, true), pad: Number(input.pad) || 0.012, origin: String(input.origin || '') };
    if (jobsCore && jobsCore.start) {
      const r = jobsCore.start(KIND, inp, { title: title || `Remove ${input.what || 'region'}: ${path.basename(input.video)}` });
      if (!r.ok) return r;
      const promise = r.promise.then(() => { const j = jobsCore.get ? jobsCore.get(r.id) : null; return j; });
      return { ok: true, id: r.id, out: inp.out, promise };
    }
    const promise = render(inp);
    return { ok: true, id: null, out: inp.out, promise };
  }

  /** Awaited render through the same path (jobs-core when present). Throws on error/cancel. */
  async function run(input, opts = {}) {
    const s = start(input, opts);
    if (!s.ok) throw new Error(s.error);
    let off = null;
    if (s.id && typeof opts.onProgress === 'function' && jobsCore.onChange) {
      let last = '';
      off = jobsCore.onChange(() => { const j = jobsCore.get(s.id); const st = j && (j.steps || [])[0]; const d = st ? (st.detail || st.state) : ''; if (d && d !== last) { last = d; try { opts.onProgress(d, st.pct); } catch {} } });
    }
    let res;
    try { res = await s.promise; } finally { if (off) off(); }
    if (s.id) {
      if (!res || res.status !== 'done') throw Object.assign(new Error((res && res.error) || ('Removal ' + ((res && res.status) || 'failed') + '.')), { cancelled: res && res.status === 'cancelled' });
      return { file: s.out.replace(/\\/g, '/'), jobId: s.id };
    }
    return res;
  }

  /** Auto-detect text/logo regions with the existing finder (local ComfyUI vision model). */
  async function detect({ video, onStep = () => {} } = {}) {
    if (!video || !fs.existsSync(video)) return { ok: false, error: 'Video file not found.' };
    const SC = require('./source-clean.cjs');
    try {
      const res = await SC.findSourceText({ video, workDir: path.join(scratch, 'detect'), ffbin, onStep, framePrefix: 'vr' });
      return { ok: true, regions: cleanRegions(res.regions), frames: (res.perFrame || []).map((f) => ({ t: f.t, boxes: f.boxes })) };
    } catch (e) { return { ok: false, error: String((e && e.message) || e).slice(0, 300) }; }
  }

  return { intent, cleanRegions, preview, warm, render, start, run, detect, available, hqStatus, stopAll, KIND };
}

let shared = null;
/** The app-wide instance (registered once in main.js); Clips and Fireplace both use it. */
function getShared() { return shared || (shared = createVideoRemove()); }

function registerVideoRemoveIpc({ ipcMain, isLocked, lockedReply, jobsCore = null, gpuBusy = null }) {
  const gate = (fn) => async (_e, ...a) => (isLocked() ? lockedReply() : fn(...a));
  const busy = gpuBusy || (async () => {
    if (jobsCore && jobsCore.gpu && jobsCore.gpu.busyFor) { const b = jobsCore.gpu.busyFor('video:remove-preview'); if (b) return b; }
    try { const r = await fetch(require('./comfy-address.cjs').BASE + '/queue', { signal: AbortSignal.timeout(2000) }); const q = await r.json(); const n = (q.queue_running || []).length + (q.queue_pending || []).length; if (n) return `ComfyUI has ${n} job(s)`; } catch { /* our engine is off */ }
    return (await require('./outside-gpu.cjs').outsideBusy()) ? 'Another ComfyUI on this PC is working' : null;
  });
  shared = createVideoRemove({ jobsCore, gpuBusy: busy });
  const o = (x) => (x && typeof x === 'object' ? x : {});
  ipcMain.handle('cc:video:remove', gate(async (op, a) => {
    a = o(a);
    if (op === 'warm') return shared.warm();
    if (op === 'info') return { ok: true, ...shared.available(), hq: shared.hqStatus() };
    if (op === 'intent') return { ok: true, intent: intent(a.text) };
    if (op === 'detect') return shared.detect({ video: String(a.video || '') });
    if (op === 'preview') return shared.preview({ video: String(a.video || ''), regions: a.regions, at: a.at });
    if (op === 'start') { const r = shared.start({ video: String(a.video || ''), regions: a.regions, mode: a.mode, anchor: a.anchor, origin: a.origin, what: a.what }); if (r.promise) r.promise.catch(() => {}); return { ok: r.ok, id: r.id, out: r.out, error: r.error }; }
    if (op === 'cancel') return jobsCore ? jobsCore.cancel(String(a.id || '')) : { ok: false, error: 'No job engine.' };
    if (op === 'status') { const j = jobsCore && jobsCore.get ? jobsCore.get(String(a.id || '')) : null; return j ? { ok: true, job: j } : { ok: false, error: 'Unknown job.' }; }
    return { ok: false, error: 'Unknown removal action.' };
  }));
  return shared;
}

module.exports = { createVideoRemove, registerVideoRemoveIpc, getShared, intent, cleanRegions, outPathFor, hqStatus, killTree, KIND, TOOL, PY, LAMA_MODEL, FFBIN };
