'use strict';
// Shared main-process Hyperframes renderer: template + data -> mp4, as a resumable job.
//
//  - A template is a module in hyperframes-templates/<id>.cjs exporting build(data, ctx) ->
//    { html, width, height, fps, duration }. ctx.asset(file) copies a file into the project and returns
//    its relative URL; GSAP and the fonts are vendored (no network at render time).
//  - Jobs run one at a time in the main process (FIFO), state saved to <dataDir>/hyperframes-jobs.json after
//    every change, progress parsed from the CLI's `@hf-progress {...}` lines.
//  - Before a render the job waits while ComfyUI has anything running or pending (GET /queue). It never
//    cancels or touches a ComfyUI job.
//  - Only Cancel stops a render (taskkill of the CLI tree). The CLI writes to <out>.partial.mp4 and the file
//    is renamed on success, so a cancelled or crashed render never leaves a broken output.
//  - Resumable: a job that was running when the app closed is 'interrupted' and resume(id) runs it again
//    from its saved template + data; a start() whose template + data hash matches a finished job whose file
//    still exists returns that job without rendering again.
const fs = require('node:fs');
const safeJson = require('./safe-json.cjs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');

const HF_VERSION = '0.8.170';
const TEMPLATES_DIR = path.join(__dirname, 'hyperframes-templates');

/** The CLI entry: the cached npx copy of hyperframes@HF_VERSION run with node, else npx itself. */
// The Hyperframes CLI needs ffmpeg on PATH. Mission Control is started detached (start-services.ps1),
// so its PATH has none and every render failed 'winget install --id Gyan.FFmpeg'. Same fix as
// agent-apps/openshorts/launch-local.py: put the Hermes ffmpeg first on the child's PATH.
const FFMPEG_DIR = require('./paths.cjs').FFMPEG_DIR;
function childEnv(base = process.env, ffDir = FFMPEG_DIR) {
  const env = { ...base };
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const cur = String(env[key] || '');
  if (ffDir && fs.existsSync(ffDir) && !cur.toLowerCase().split(path.delimiter).includes(ffDir.toLowerCase())) env[key] = ffDir + path.delimiter + cur;
  return env;
}

function resolveCli({ version = HF_VERSION, npxCache = path.join(os.homedir(), 'AppData', 'Local', 'npm-cache', '_npx') } = {}) {
  // Inside the app process.execPath is LimeSauce itself: started without nodeRt.env it would open a second window.
  const nodeRt = process.versions.electron ? require('./node-runtime.cjs').nodeRuntime() : { bin: process.execPath, env: {} };
  try {
    for (const d of fs.readdirSync(npxCache)) {
      const pkg = path.join(npxCache, d, 'node_modules', 'hyperframes', 'package.json');
      try {
        const j = JSON.parse(fs.readFileSync(pkg, 'utf8'));
        const bin = path.join(path.dirname(pkg), 'bin', 'hyperframes.mjs');
        if (j.version === version && fs.existsSync(bin)) return { exe: nodeRt.bin, pre: [bin], shell: false, env: nodeRt.env, via: 'npx cache ' + d };
      } catch {}
    }
  } catch {}
  const pkg = ['-y', `hyperframes@${version}`];
  if (process.platform !== 'win32') return { exe: 'npx', pre: pkg, shell: false, via: 'npx' };
  // Not npx.cmd: that needs a command shell, which breaks on a user folder with a space in its name.
  const npx = npxCli(); if (npx) return { exe: npx.node, pre: [npx.cli, ...pkg], shell: false, via: 'npx' };
  throw new Error('Node.js was not found. Install it from nodejs.org, then start LimeSauce again.');
}
/** Node and its npx as plain files, from the places Windows looks for programs. */
function npxCli(env = process.env) {
  const list = String(env.PATH || env.Path || '').split(path.delimiter).concat(path.join(env.ProgramFiles || 'C:/Program Files', 'nodejs')).filter(Boolean);
  for (const d of list) { const node = path.join(d, 'node.exe'), cli = path.join(d, 'node_modules', 'npm', 'bin', 'npx-cli.js'); if (fs.existsSync(node) && fs.existsSync(cli)) return { node, cli }; }
  return null;
}

/** One progress line from the CLI -> { code, pct, done, total } or null. */
function parseProgress(line) {
  const m = /@hf-progress\s+(\{.*\})/.exec(String(line || ''));
  if (!m) return null;
  try { const j = JSON.parse(m[1]); return { code: String(j.code || ''), pct: Number(j.pct) || 0, done: j.done != null ? Number(j.done) : null, total: j.total != null ? Number(j.total) : null }; } catch { return null; }
}
const STAGE_WORDS = { compile: 'Preparing the scenes', extract_video: 'Reading video clips', process_audio: 'Mixing the sound', start_browsers: 'Starting the renderer', capture: 'Drawing frames', encode: 'Encoding the video', assemble: 'Writing the file' };
function stageWords(p) { const w = STAGE_WORDS[p.code] || 'Rendering'; return p.total ? `${w} ${p.done}/${p.total}` : w; }

function hashOf(template, data, opts) { return crypto.createHash('sha256').update(JSON.stringify([template, data, opts || {}])).digest('hex').slice(0, 16); }

function loadTemplate(id, dir = TEMPLATES_DIR) {
  if (!/^[a-z0-9-]+$/.test(String(id || ''))) throw new Error('Bad template id: ' + id);
  const file = path.join(dir, id + '.cjs');
  if (!fs.existsSync(file)) throw new Error('No Hyperframes template named ' + id);
  delete require.cache[require.resolve(file)];
  return require(file);
}

/** Write a renderable project for template + data into dir. Returns { dir, width, height, fps, duration }. */
function buildProject({ template, data, dir, templatesDir = TEMPLATES_DIR }) {
  const t = loadTemplate(template, templatesDir);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'vendor'), { recursive: true });
  fs.copyFileSync(path.join(templatesDir, 'vendor', 'gsap.min.js'), path.join(dir, 'vendor', 'gsap.min.js'));
  const used = new Map();
  const ctx = {
    asset(file, name) {
      if (!file || !fs.existsSync(file)) throw new Error('Missing asset: ' + file);
      const key = path.resolve(file);
      if (used.has(key)) return used.get(key);
      const base = (name || path.basename(file)).replace(/[^\w.-]+/g, '_');
      const rel = 'assets/' + (used.size + 1) + '-' + base;
      fs.copyFileSync(file, path.join(dir, rel));
      used.set(key, rel);
      return rel;
    },
    font(id) {
      const f = FONTS[id];
      if (!f) throw new Error('Unknown font ' + id);
      const src = f.files.find((p) => fs.existsSync(p));
      if (!src) return null;
      const rel = 'assets/font-' + id + path.extname(src);
      if (!fs.existsSync(path.join(dir, rel))) fs.copyFileSync(src, path.join(dir, rel));
      return `@font-face { font-family: "${f.family}"; src: url("${rel}"); font-weight: ${f.weight || '100 900'}; font-style: ${f.style || 'normal'}; font-display: block; }`;
    },
    esc,
  };
  const r = t.build(data || {}, ctx);
  if (!r || !r.html) throw new Error(`Template ${template} returned no HTML.`);
  fs.writeFileSync(path.join(dir, 'index.html'), r.html);
  return { dir, width: r.width, height: r.height, fps: r.fps || 30, duration: r.duration };
}

const FONTS = {
  inter: { family: 'Inter', files: [path.join(TEMPLATES_DIR, 'fonts', 'Inter.ttf')] },
  serif: { family: 'HFSerif', files: ['C:/Windows/Fonts/georgia.ttf', path.join(TEMPLATES_DIR, 'fonts', 'Inter.ttf')], weight: '400' },
  'serif-bold': { family: 'HFSerifBold', files: ['C:/Windows/Fonts/georgiab.ttf', path.join(TEMPLATES_DIR, 'fonts', 'Inter.ttf')], weight: '700' },
  'serif-italic': { family: 'HFSerifItalic', files: ['C:/Windows/Fonts/georgiai.ttf', path.join(TEMPLATES_DIR, 'fonts', 'Inter.ttf')], weight: '400' },
  // Caption fonts, the same files the Clips burn uses (config/lyrics-fonts, Windows fonts), so a copied style
  // looks the same in a Hyperframes motion template and in a Clips caption.
  anton: { family: 'HFAnton', files: [path.join(__dirname, 'config', 'lyrics-fonts', 'Anton-Regular.ttf'), 'C:/Windows/Fonts/impact.ttf'], weight: '400' },
  montserrat: { family: 'HFMontserrat', files: [path.join(__dirname, 'config', 'lyrics-fonts', 'Montserrat-ExtraBold.ttf'), path.join(TEMPLATES_DIR, 'fonts', 'Inter.ttf')], weight: '800' },
  impact: { family: 'HFImpact', files: ['C:/Windows/Fonts/impact.ttf', path.join(__dirname, 'config', 'lyrics-fonts', 'Anton-Regular.ttf')], weight: '400' },
  script: { family: 'HFScript', files: ['C:/Windows/Fonts/segoesc.ttf', 'C:/Windows/Fonts/georgiai.ttf'], weight: '400' },
};

function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

async function comfyQueueBusy({ base = require('./comfy-address.cjs').BASE, fetchImpl = globalThis.fetch } = {}) {
  try {
    const r = await fetchImpl(base + '/queue', { signal: AbortSignal.timeout(3000) });
    const q = await r.json();
    if ((q.queue_running || []).length + (q.queue_pending || []).length > 0) return true;
  } catch { /* ComfyUI down = nothing is using the GPU through it */ }
  return require('./outside-gpu.cjs').outsideBusy({ fetchImpl }); // Comfy Desktop shares the card
}

function readDb(file) { try { const j = safeJson.readJson(file, {}); return Array.isArray(j.jobs) ? j : { jobs: [] }; } catch { return { jobs: [] }; } }

/**
 * createHyperframesRenderer({ dataDir, workRoot, templatesDir, cli, spawn, gpuBusy, probe, onChange, sleep, now, pollMs })
 *  start({ template, data, out, owner, label, quality, fps, waitGpu }) -> { ok, id, promise, reused? }
 *  render(opts) -> Promise<job>  (rejects with err.cancelled on Cancel)
 *  resume(id), cancel(id), remove(id), list(), get(id)
 */
function createHyperframesRenderer(o = {}) {
  const dataDir = o.dataDir || path.join(os.tmpdir(), 'hyperframes-render');
  const workRoot = o.workRoot || path.join(dataDir, 'hyperframes-work');
  const templatesDir = o.templatesDir || TEMPLATES_DIR;
  const spawnFn = o.spawn || childProcess.spawn;
  const gpuBusy = o.gpuBusy || (() => comfyQueueBusy());
  const probe = o.probe || null;
  const onChange = o.onChange || (() => {});
  const sleep = o.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const now = o.now || (() => Date.now());
  const pollMs = o.pollMs || 5000;
  const file = path.join(dataDir, 'hyperframes-jobs.json');
  let cli = o.cli || null;
  const db = readDb(file);
  for (const j of db.jobs) if (['running', 'waiting-gpu', 'building', 'queued'].includes(j.status)) { j.status = 'interrupted'; j.note = 'LimeSauce closed while this was rendering. Resume renders it again from the saved scenes.'; }
  const queue = []; // { id, resolve, reject }
  let current = null; // { id, cancelled, child }
  const waiters = new Map(); // id -> [{resolve,reject}]
  let pumping = false;

  const save = () => { db.jobs = db.jobs.slice(-60); safeJson.writeJson(file, db, { space: 2, once: true }); try { onChange(list()); } catch {} };
  const list = () => db.jobs.map((j) => ({ ...j, data: undefined }));
  const get = (id) => db.jobs.find((j) => j.id === id) || null;
  const patch = (job, p) => { Object.assign(job, p, { updatedAt: new Date(now()).toISOString() }); save(); };

  function settle(job) {
    const ws = waiters.get(job.id) || []; waiters.delete(job.id);
    for (const w of ws) {
      if (job.status === 'done') w.resolve({ ...job });
      else w.reject(Object.assign(new Error(job.error || (job.status === 'cancelled' ? 'Cancelled.' : 'Render failed.')), { cancelled: job.status === 'cancelled', job: { ...job } }));
    }
  }
  function wait(id) { return new Promise((resolve, reject) => { const a = waiters.get(id) || []; a.push({ resolve, reject }); waiters.set(id, a); }); }

  async function runOne(job) {
    current = { id: job.id, cancelled: false, child: null };
    let release = null;
    const check = () => { if (current.cancelled) throw Object.assign(new Error('Cancelled.'), { cancelled: true }); };
    try {
      const gq = o.gpuQueue || sharedGpuQueue;
      if (job.waitGpu !== false && gq) {
        // The shared priority and VRAM queue (Leftovers a). Work started from inside a jobs-core GPU step
        // (job.parentGpu, captured at start) runs under that step's slot instead of queueing behind it.
        let waited = false;
        release = await gq('hyperframes:' + job.id, 'hyperframes', 'render', {
          label: 'Render: ' + job.label, priority: job.priority || 'normal', parent: job.parentGpu || null,
          isCancelled: () => current.cancelled,
          onWait: (w) => { if (!waited) waited = true; patch(job, { status: 'waiting-gpu', stage: (w.text || 'Waiting for the GPU') + ' (nothing is cancelled from here).' }); },
        });
        check();
      } else if (job.waitGpu !== false) {
        let waited = false;
        while (await gpuBusy()) {
          check();
          if (!waited) { waited = true; patch(job, { status: 'waiting-gpu', stage: 'Waiting for the GPU: ComfyUI is busy with another job (it is never cancelled from here).' }); }
          await sleep(pollMs);
        }
        check();
      }
      patch(job, { status: 'building', stage: 'Writing the scenes', pct: 0 });
      const projDir = path.join(workRoot, job.id);
      const meta = buildProject({ template: job.template, data: job.data, dir: projDir, templatesDir });
      check();
      fs.mkdirSync(path.dirname(job.out), { recursive: true });
      const partial = job.out.replace(/\.mp4$/i, '') + '.partial.mp4';
      try { fs.rmSync(partial, { force: true }); } catch {}
      if (!cli) cli = resolveCli();
      const args = [...cli.pre, 'render', projDir, '-o', partial, '-q', job.quality || 'looks'];
      if (job.fps) args.push('-f', String(job.fps));
      patch(job, { status: 'running', stage: 'Starting the renderer', project: projDir, width: meta.width, height: meta.height, seconds: meta.duration, cli: cli.via });
      await new Promise((resolve, reject) => {
        let child;
        try { child = spawnFn(cli.exe, args, { cwd: projDir, windowsHide: true, shell: !!cli.shell, env: childEnv({ ...process.env, ...(cli.env || {}) }, o.ffmpegDir || FFMPEG_DIR) }); } catch (e) { return reject(e); }
        current.child = child;
        if (typeof job._onChild === 'function') try { job._onChild(child); } catch {}
        let buf = '', tail = '', lastPct = -1;
        const onData = (d) => {
          const s = String(d); tail = (tail + s).slice(-4000); buf += s;
          const lines = buf.split(/\r?\n|\r/); buf = lines.pop();
          for (const l of lines) {
            const p = parseProgress(l);
            if (p && (p.pct !== lastPct)) { lastPct = p.pct; patch(job, { pct: Math.min(99, p.pct), stage: stageWords(p) }); }
          }
        };
        child.stdout && child.stdout.on('data', onData);
        child.stderr && child.stderr.on('data', onData);
        child.on('error', reject);
        child.on('close', (code) => {
          if (current.cancelled) return reject(Object.assign(new Error('Cancelled.'), { cancelled: true }));
          if (code === 0 && fs.existsSync(partial)) return resolve();
          const last = tail.split(/\r?\n|\r/).map((x) => x.trim()).filter((x) => x && !x.startsWith('@hf-progress')).slice(-4).join(' | ');
          reject(new Error(`Hyperframes render failed (exit ${code}): ${last.slice(0, 500)}`));
        });
      });
      fs.rmSync(job.out, { force: true });
      fs.renameSync(partial, job.out);
      let pr = null;
      if (probe) { pr = await probe(job.out); if (!(pr && pr.duration > 0)) throw new Error('The rendered file has no duration.'); }
      patch(job, { status: 'done', pct: 100, stage: 'Done', probe: pr, sizeBytes: fs.statSync(job.out).size, endedAt: new Date(now()).toISOString() });
    } catch (err) {
      if ((err && err.cancelled) || current.cancelled) patch(job, { status: 'cancelled', stage: 'Cancelled' });
      else patch(job, { status: 'error', error: String(err && err.message || err), stage: 'Failed' });
    } finally {
      if (release) { try { release(); } catch {} }
      delete job._onChild;
      current = null; save();
      settle(job);
    }
  }

  async function pump() {
    if (pumping) return; pumping = true;
    try {
      while (queue.length) {
        const id = queue.shift();
        const job = get(id);
        if (!job || job.status !== 'queued') { if (job) settle(job); continue; }
        await runOne(job);
      }
    } finally { pumping = false; }
  }

  function start(input = {}) {
    const template = String(input.template || '');
    const out = input.out ? path.resolve(String(input.out)) : null;
    if (!template) return { ok: false, error: 'No template.' };
    if (!out || !/\.mp4$/i.test(out)) return { ok: false, error: 'The output must be an .mp4 path.' };
    try { loadTemplate(template, templatesDir); } catch (e) { return { ok: false, error: e.message }; }
    const opts = { quality: input.quality || 'looks', fps: input.fps || null };
    const hash = hashOf(template, input.data || {}, opts);
    const prev = [...db.jobs].reverse().find((j) => j.hash === hash && j.out === out && j.status === 'done' && fs.existsSync(j.out));
    if (prev && input.force !== true) return { ok: true, id: prev.id, reused: true, promise: Promise.resolve({ ...prev }) };
    const id = 'hf-' + now().toString(36) + '-' + crypto.randomBytes(2).toString('hex');
    const job = { id, template, data: input.data || {}, out, hash, owner: String(input.owner || ''), label: String(input.label || template).slice(0, 120), quality: opts.quality, fps: opts.fps, waitGpu: input.waitGpu !== false, status: 'queued', stage: 'Queued', pct: 0, createdAt: new Date(now()).toISOString() };
    if (input.priority) job.priority = String(input.priority);
    { let parent = null; try { parent = require('./jobs-core.cjs').gpuParent(); } catch { parent = null; } if (parent) Object.defineProperty(job, 'parentGpu', { value: parent, enumerable: false, writable: true, configurable: true }); }
    if (input.onChild) Object.defineProperty(job, '_onChild', { value: input.onChild, enumerable: false, writable: true, configurable: true });
    db.jobs.push(job); save();
    const promise = wait(id);
    queue.push(id); pump();
    return { ok: true, id, promise };
  }

  function render(input) {
    const r = start(input);
    if (!r.ok) return Promise.reject(new Error(r.error));
    return r.promise;
  }

  function resume(id) {
    const job = get(id);
    if (!job) return { ok: false, error: 'No such render.' };
    if (!['interrupted', 'error', 'cancelled'].includes(job.status)) return { ok: false, error: 'Only stopped renders can resume.' };
    patch(job, { status: 'queued', stage: 'Queued', error: undefined, note: undefined, pct: 0 });
    const promise = wait(id);
    queue.push(id); pump();
    return { ok: true, id, promise };
  }

  function cancel(id) {
    const job = get(id);
    if (!job) return { ok: false, error: 'No such render.' };
    if (job.status === 'queued') { const i = queue.indexOf(id); if (i >= 0) queue.splice(i, 1); patch(job, { status: 'cancelled', stage: 'Cancelled' }); settle(job); return { ok: true }; }
    if (!current || current.id !== id) return { ok: false, error: 'That render is not running.' };
    current.cancelled = true;
    const c = current.child;
    if (c && c.pid) { try { (o.kill || ((pid) => childProcess.spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true })))(c.pid, c); } catch {} }
    return { ok: true, note: 'Stopping the render. ComfyUI jobs are never touched.' };
  }

  function remove(id) {
    if (current && current.id === id) return { ok: false, error: 'Cancel it first.' };
    db.jobs = db.jobs.filter((j) => j.id !== id); save();
    return { ok: true };
  }

  return { start, render, resume, cancel, remove, list, get, file };
}

let shared = null;
/** One renderer per process (Faceless, Fireplace, Clips and the lyric video share the queue). */
// The shared GPU queue for every renderer (jobs-ipc sets it once jobs-core exists; Leftovers a).
let sharedGpuQueue = null;
function useGpuQueue(fn) { sharedGpuQueue = typeof fn === 'function' ? fn : null; }
function sharedRenderer(o = {}) {
  if (!shared) shared = createHyperframesRenderer(o);
  return shared;
}

module.exports = { createHyperframesRenderer, sharedRenderer, useGpuQueue, childEnv, FFMPEG_DIR, buildProject, loadTemplate, resolveCli, parseProgress, stageWords, comfyQueueBusy, hashOf, esc, HF_VERSION, TEMPLATES_DIR, FONTS };
