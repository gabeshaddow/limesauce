// IPC for the job engine and the Agents control room (Live, Needs me, Schedule, Health).
// One register call in main.js. Every handler is gated by the security lock.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const childProcess = require('node:child_process');
const { createJobsCore, createGpuScheduler, loadVramEstimates } = require('./jobs-core.cjs');
const { BASE, PORT } = require('./comfy-address.cjs');
const comfyEngine = require('./comfy-start.cjs');
const { outsideJobs } = require('./outside-gpu.cjs');

// Not the old llama.cpp router: it is retired, and the Chat line of the health check says what answers.
const SERVICES = [
  { id: 'comfyui', name: 'Pictures and video', url: BASE + '/system_stats', engine: true },
  { id: 'backup-llm', name: 'Backup chat', url: 'http://127.0.0.1:18435/health' },
  { id: 'openshorts', name: 'Old clips', url: 'http://127.0.0.1:18744/health' },
  { id: 'studioiq', name: 'YouTube helper', url: `http://127.0.0.1:${Number(process.env.SIQ_PORT) || 37831}/` },
  { id: 'postiz', name: 'Post scheduler', url: 'http://127.0.0.1:4007/' },
];

/** What start-services.ps1 may start for us. Not ComfyUI (comfy-start.cjs does that), not 'mc' (the old CommandCenter app,
 * which would open as a second studio), and not NEXORA or VoiceStudio, which v3 does not use. */
// openshorts and backup rest until something needs them (service-control.cjs onDemand), so Restart leaves them alone.
const OTHER_SERVICES = ['wsl'];

async function probeUrl(url, fetchImpl = globalThis.fetch, ms = 2500) {
  const t0 = Date.now();
  try { const r = await fetchImpl(url, { signal: AbortSignal.timeout(ms) }); return { up: true, code: r.status, ms: Date.now() - t0 }; } catch (e) { return { up: false, error: String((e && e.message) || e).slice(0, 120) }; }
}

/** Our own ComfyUI: another program on the port is not 'up'. */
async function probeEngine(fetchImpl = globalThis.fetch) {
  const t0 = Date.now(), s = await comfyEngine.look({ fetchImpl, ms: 2500 });
  return s.state === 'ours' ? { up: true, code: s.status, ms: Date.now() - t0 } : { up: false, error: String(s.error || '').slice(0, 200) };
}

/** Work outside our scheduler: our engine's queue, then another ComfyUI on this PC (Comfy Desktop). Only read, never touched. */
function comfyProbe(fetchImpl = globalThis.fetch, { smi = () => smiUtil(), owners = () => require('./gpu-owners.cjs').gpuOwners() } = {}) {
  /** What another ComfyUI is doing. One that is open but does not answer counts only when the card really is busy. */
  const outside = async () => {
    const o = await outsideJobs({ fetchImpl });
    if (o.count) return { busy: true, reasons: [`Another ComfyUI on this PC has ${o.count} job${o.count > 1 ? 's' : ''} running or waiting`] };
    const u = o.silent ? await smi() : null;
    return u != null && u >= 70 ? { busy: true, reasons: [`Another ComfyUI on this PC is not answering and the GPU is ${u}% busy`] } : { busy: false, reasons: [] };
  };
  return async () => {
    try {
      const r = await fetchImpl(BASE + '/queue', { signal: AbortSignal.timeout(3000) });
      const q = await r.json();
      const n = (q.queue_running || []).length + (q.queue_pending || []).length;
      if (n) return { busy: true, reasons: [`ComfyUI has ${n} job${n > 1 ? 's' : ''} queued`] };
    } catch {
      // ComfyUI stops answering HTTP while a heavy render holds it: an unreachable ComfyUI is not proof of
      // a free GPU. Ask the card itself; ComfyUI being down with an idle card still lets work start.
      const u = await smi();
      if (u != null && u >= 70) {
        let who = null; try { who = await owners(); } catch { who = null; }
        return { busy: true, reasons: [`ComfyUI is not answering and the GPU is ${u}% busy, ${require('./gpu-owners.cjs').ownerText(who)}`] };
      }
    }
    return outside();
  };
}

/** GPU utilisation in percent from nvidia-smi, or null. */
function smiUtil(exe = 'nvidia-smi') {
  return new Promise((resolve) => childProcess.execFile(exe, ['--query-gpu=utilization.gpu', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 5000 }, (err, out) => {
    const n = err ? NaN : Number(String(out).trim().split(/\r?\n/)[0]);
    resolve(Number.isFinite(n) ? n : null);
  }));
}

/** The chat model that would answer now: Ollama's, or the old router's when that really serves one. Only looks. */
async function chatLoad({ serverJson, fetchImpl = globalThis.fetch, route = require('./llm-route.cjs').createLlmRoute({ serverJson, fetchImpl, starter: null }) }) {
  const a = await route.answering().catch(() => ({ up: false }));
  if (a.by === 'router') return routerLoad({ serverJson, fetchImpl });
  return a.up ? { slots: null, busy: null, model: a.label, loaded: a.inMemory } : { slots: null, busy: null, model: null, note: 'No chat model is running' };
}

/** Router slots without ever returning the key. */
async function routerLoad({ serverJson, fetchImpl = globalThis.fetch }) {
  try {
    const sj = JSON.parse(fs.readFileSync(serverJson, 'utf8'));
    const base = String(sj.base_url || 'http://127.0.0.1:18434/v1').replace(/\/v1\/?$/, '');
    const headers = sj.api_key ? { Authorization: 'Bearer ' + sj.api_key } : {};
    // The router serves several models: /slots needs ?model= (the loaded one).
    const mr = await fetchImpl(base + '/v1/models', { headers, signal: AbortSignal.timeout(2500) });
    const models = mr.ok ? ((await mr.json()).data || []) : [];
    const loaded = models.filter((m) => !m.status || m.status.value === 'loaded');
    if (!loaded.length) return { slots: 0, busy: 0, decoded: 0, model: null, note: 'No model loaded right now' };
    const r = await fetchImpl(base + '/slots?model=' + encodeURIComponent(loaded[0].id) + '&autoload=false', { headers, signal: AbortSignal.timeout(2500) }); // a probe never loads the model
    if (!r.ok) return { slots: null, busy: null, model: loaded[0].id, error: 'HTTP ' + r.status };
    const slots = await r.json();
    const busy = slots.filter((s) => s.is_processing).length;
    const decoded = slots.reduce((a, s) => a + (Number(s.n_decoded || (s.next_token && s.next_token[0] && s.next_token[0].n_decoded)) || 0), 0);
    return { slots: slots.length, busy, decoded, model: loaded[0].id };
  } catch (e) { return { slots: null, busy: null, error: String((e && e.message) || e).slice(0, 120) }; }
}

/**
 * Dismissed stopped jobs (the Activity tray and Needs me 'Dismiss'): job id -> the updatedAt it had when
 * dismissed, saved in <dataDir>/jobs-dismissed.json. A dismissed job is marked `dismissed: true` until it
 * changes again (a retry that fails again shows up again). Works for adapter jobs too, which the job
 * store cannot remove (their module owns them).
 */
const STOPPED = new Set(['error', 'interrupted', 'paused']);
function createDismissed(file) {
  let map = {};
  try { map = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { map = {}; }
  const save = () => { try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(map)); } catch { /* best effort */ } };
  const stamp = (j) => String(j.updatedAt || j.createdAt || '');
  return {
    mark: (list) => (list || []).map((j) => (j && map[j.id] != null && map[j.id] === stamp(j) && STOPPED.has(j.status) ? { ...j, dismissed: true } : j)),
    dismiss(job) {
      if (!job) return { ok: false, error: 'No such job.' };
      if (!STOPPED.has(job.status)) return { ok: false, error: 'Only stopped jobs can be dismissed.' };
      map[job.id] = stamp(job);
      const ids = Object.keys(map); if (ids.length > 500) for (const k of ids.slice(0, ids.length - 500)) delete map[k];
      save();
      return { ok: true, note: 'Dismissed. It comes back if the job changes again.' };
    },
  };
}

/** VRAM ComfyUI holds as its own cache (torch reserved) while idle: it frees that itself for the next prompt. */
// ComfyUI's dynamic VRAM loader keeps idle models outside torch's allocator, so /system_stats can say
// 0.1 GB held while the process holds 25 GB of idle cache (seen 2026-10-25: a draft upscale waited forever
// on 'needs 4 GB, 5.3 GB free'). On Windows the per-process dedicated GPU memory of the process that owns
// our port is read too (cached 20 s). The scheduler only counts this while ComfyUI has nothing queued.
let procMbCache = { at: 0, mb: 0 };
function comfyProcessMb({ exec = null, now = () => Date.now() } = {}) {
  if (process.platform !== 'win32') return Promise.resolve(0);
  if (now() - procMbCache.at < 20000) return Promise.resolve(procMbCache.mb);
  const ps = "$p=(Get-NetTCPConnection -LocalPort " + PORT + " -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess; if ($p) { $s=(Get-Counter ('\\GPU Process Memory(pid_' + $p + '_*)\\Dedicated Usage') -ErrorAction SilentlyContinue).CounterSamples | Measure-Object CookedValue -Sum; [math]::Round($s.Sum / 1MB) } else { 0 }";
  const run = exec || ((cmd, args) => new Promise((res) => require('node:child_process').execFile(cmd, args, { timeout: 10000, windowsHide: true }, (e, out) => res(e ? '' : String(out)))));
  return run('powershell.exe', ['-NoProfile', '-Command', ps]).then((out) => { const mb = Number(String(out).trim()) || 0; procMbCache = { at: now(), mb }; return mb; }).catch(() => 0);
}
function comfyHeldMb(fetchImpl = globalThis.fetch, { procMb = comfyProcessMb } = {}) {
  return async () => {
    const { state, stats } = await comfyEngine.look({ fetchImpl, ms: 2500 });
    if (state !== 'ours') return 0;
    const d = (stats.devices || [])[0];
    const torch = d && d.torch_vram_total ? d.torch_vram_total / 1048576 : 0;
    let proc = 0; try { proc = await procMb(); } catch { proc = 0; }
    return Math.max(torch, proc);
  };
}

function registerJobsIpc({ ipcMain, getWin, isLocked, lockedReply, dataDir, P, engine = comfyEngine, automations = null, startServicesPs1 = null, fetchImpl = globalThis.fetch, exec = null, llm = undefined }) {
  // The job queue (hardening Phase 6): priorities and VRAM-aware admission. The resident 27B is freed only
  // through llm-guard's guarded unload (loaded AND idle on two probes); the router itself is never touched.
  const G = require('./llm-guard.cjs');
  const estimates = loadVramEstimates();
  let cardMb = null; // asked once; a failed ask is tried again
  const cardTotal = async () => cardMb || (cardMb = (await require('./upscaler.cjs').readVramTotal()) || null);
  let guard = llm;
  if (guard === undefined) { try { guard = G.createSharedGuard(); } catch { guard = null; } }
  // ComfyUI VRAM hygiene (comfy-hygiene.cjs): /free between heavy model families; restart a bloated idle ComfyUI.
  let gpu = null;
  const hygiene = require('./comfy-hygiene.cjs').createComfyHygiene({
    fetchImpl, settings: estimates.hygiene || {}, heldMb: comfyHeldMb(fetchImpl), gpuIdle: async () => !!(gpu && gpu.idle && gpu.idle()),
    restart: () => engine.restartComfy(),
    log: (e) => { try { require('./log.cjs').getLogger().info('comfy-hygiene', e.what, e); } catch { /* logging never blocks */ } },
  });
  gpu = createGpuScheduler({ hygiene, probe: comfyProbe(fetchImpl), vram: { free: () => G.nvidiaFree(), total: cardTotal, comfyHeld: comfyHeldMb(fetchImpl) }, llm: guard, thermal: estimates.thermal ? { gateC: estimates.thermal.gateC, waitS: estimates.thermal.waitS, read: () => G.nvidiaTemp() } : null, marginMb: estimates.marginGb * 1024 });
  const core = createJobsCore({ file: path.join(dataDir, 'jobs.db'), gpu, estimates });
  core.llmGuard = guard;
  // Hyperframes renders (any caller of the shared renderer) wait in this queue too (Leftovers a).
  try { require('./hyperframes-render.cjs').useGpuQueue(require('./jobs-core.cjs').gpuGate(gpu, estimates)); } catch { /* renders fall back to their own ComfyUI check */ }
  const dismissed = createDismissed(path.join(dataDir, 'jobs-dismissed.json'));
  const send = (ch, v) => { try { const w = getWin(); if (w && !w.isDestroyed()) require('./event-stream.cjs').emit(ch, v); } catch { /* window gone */ } };
  core.onChange((list) => send('cc:jobs:changed', dismissed.mark(list)));
  const gate = (fn) => async (e, ...a) => {
    if (isLocked()) return lockedReply();
    try { return await fn(...a); } catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
  };
  const strip = (r) => { if (r && r.promise) { r.promise.catch(() => {}); const { promise, ...rest } = r; return rest; } return r; };

  const OPS = {
    list: (o) => ({ ok: true, jobs: dismissed.mark(core.list({ limit: Math.min(200, Number(o && o.limit) || 60) })), summary: core.summary() }),
    dismiss: (id) => { if (/^cron:/.test(String(id || ''))) return automations && automations.hide ? automations.hide(String(id).slice(5)) : { ok: false, error: 'Schedules are not available.' };
      const r = dismissed.dismiss(core.list({ limit: 200 }).find((j) => j.id === String(id || ''))); if (r.ok) send('cc:jobs:changed', dismissed.mark(core.list({ limit: 60 }))); return r; },
    retry: async (id, step) => strip(await core.retryFrom(String(id || ''), String(step || ''))),
    resume: (id) => strip(core.resume(String(id || ''))),
    cancel: (id) => core.cancel(String(id || '')),
    remove: (id) => core.remove(String(id || '')),
    points: (id) => ({ ok: true, steps: core.retryPoints(String(id || '')) }),
    rerun: (id) => strip(core.rerun(String(id || ''))),
    queue: () => ({ ok: true, gpu: core.gpu.state() }),
    summary: () => ({ ok: true, ...core.summary() }),
  };
  ipcMain.handle('cc:jobs', gate((op, ...args) => {
    const f = OPS[String(op || '')];
    return f ? f(...args) : { ok: false, error: 'unknown op' };
  }));

  // ---------- Schedule: Hermes crons through the Hermes CLI ----------
  ipcMain.handle('cc:control:cron', gate((jobId, action) => {
    if (!automations || !automations.act) return { ok: false, error: 'Schedule control is not available.' };
    return automations.act(String(jobId || ''), String(action || ''));
  }));

  // ---------- Health: services, GPU, 27B, disk, paid usage ----------
  const serverJson = P ? path.join(P.HERMES_HOME, 'runtimes', 'llamacpp', 'server.json') : '';
  const servicesPs1 = startServicesPs1 || path.join(os.homedir(), 'AppData', 'Local', 'hermes', 'scripts', 'start-services.ps1');
  const execRun = exec || ((file, args, opts) => new Promise((resolve) => childProcess.execFile(file, args, opts, (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') }))));
  const svc = require('./service-control.cjs').createServiceControl({ ps1: servicesPs1, run: execRun, engine, busy: () => (core.summary().running || 0) > 0 });
  ipcMain.handle('cc:control:health', gate(async () => {
    const services = svc.decorate(await Promise.all(SERVICES.map(async (s) => ({ id: s.id, name: s.name, ...(await (s.engine ? probeEngine(fetchImpl) : probeUrl(s.url, fetchImpl))) }))));
    let sys = null; try { sys = await require('./system-health.cjs').getHealth({ fast: true }); } catch { sys = null; }
    const brain = serverJson ? await chatLoad({ serverJson, fetchImpl }) : null;
    return { ok: true, services, system: sys, brain, jobs: core.summary(), at: new Date().toISOString() };
  }));

  // ---------- One service: start / stop / restart (service-control.cjs) ----------
  ipcMain.handle('cc:control:service', gate(async (id, action) => {
    if (id !== 'comfyui' && !fs.existsSync(servicesPs1)) return { ok: false, error: 'start-services.ps1 not found at ' + servicesPs1 };
    return svc.act(String(id || ''), String(action || ''));
  }));

  // ---------- Restart: starts only what is down (never stops the router or a render) ----------
  // Our ComfyUI starts through comfy-start.cjs. start-services.ps1 starts the rest one by one: run whole, it
  // would also start a second ComfyUI on the default port.
  let restarting = null;
  const firstLines = (s) => String(s || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  ipcMain.handle('cc:control:restart', gate(() => {
    if (restarting) return restarting;
    restarting = (async () => {
      const lines = [], errors = [];
      const c = await svc.start('comfyui');
      if (c.ok) lines.push(...c.lines); else errors.push(c.error);
      if (fs.existsSync(servicesPs1)) for (const only of OTHER_SERVICES) {
        const r = await execRun('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', servicesPs1, '-Only', only], { timeout: 180000, windowsHide: true });
        lines.push(...firstLines(r.stdout));
        if (r.code !== 0) errors.push(String(r.stderr || '').slice(0, 300) || 'start-services exited with code ' + r.code);
      }
      return { ok: !errors.length, lines: lines.slice(0, 30), error: errors.length ? errors.join(' ') : null };
    })().finally(() => { restarting = null; });
    return restarting;
  }));

  return core;
}

module.exports = { registerJobsIpc, createDismissed, comfyProbe, comfyHeldMb, smiUtil, routerLoad, chatLoad, probeUrl, SERVICES };
