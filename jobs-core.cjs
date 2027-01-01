// jobs-core: one durable job and step engine for every long task (Phase 2.1, DIRECTIVE-NEXT-EVOLUTION).
//
// - State lives in memory (main is the only writer) and every change is persisted to SQLite
//   (%APPDATA%/CommandCenter/jobs.db) through jobs-store-sqlite.cjs: directly when this Node has
//   node:sqlite (in-process since v3 moved to Electron 45), else through a system-Node child process.
// - Two kinds of jobs share one list, one change stream and one Activity tray:
//     engine jobs:  define(kind, steps) + start(kind, input). Steps have dependencies, retries with
//                   backoff, cancel (AbortSignal, only this job), resume after a restart, and gpu:true
//                   steps go through the one GPU scheduler.
//     adapted jobs: existing job modules (Fireplace one-shot, Clips) keep their own runners and IPC;
//                   registerAdapter(kind, {...}) + mirror(kind, list) copies their jobs and steps in,
//                   and Retry from this step / Cancel are delegated back to them.
// - The GPU scheduler queues ComfyUI, Whisper-on-GPU and Hyperframes work so jobs never fight. It never
//   touches the LLM router (:18434) and never cancels a ComfyUI prompt; it only decides who starts next.
'use strict';
const path = require('node:path');
const fs = require('node:fs');
const childProcess = require('node:child_process');
const { AsyncLocalStorage } = require('node:async_hooks');

// The jobs-core step that holds the GPU right now, for work it starts itself (a recipe step that renders
// Hyperframes): nested GPU work runs under its parent's slot instead of queueing behind it (a deadlock).
const gpuAls = new AsyncLocalStorage();
/** Owner of the jobs-core GPU slot the caller runs inside, or null. */
function gpuParent() { const st = gpuAls.getStore(); return st ? st.owner : null; }

const ACTIVE = new Set(['queued', 'running', 'waiting-gpu']);
const STOPPED = new Set(['error', 'cancelled', 'interrupted', 'paused']);
const LOG_LINES = 40;
const OVER = new Set(['done', 'error', 'cancelled']);
const KEEP_JOBS = 500, KEEP_DAYS = 90, AUTO_TRIES = 3;

function iso(ms) { return new Date(ms).toISOString(); }
function newId(prefix = 'job') { return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`; }

/** Tools that were removed: Faceless videos (and its breakout recipe) and Cinematics. */
const RETIRED_KINDS = new Set(['faceless', 'recipe:faceless-breakout', 'cinematics']);

/** Pick the persistence layer. Returns {load(), apply(op), close(), kind}. */
function openStore(file, { forceChild = false, nodeExe = null } = {}) {
  const script = path.join(__dirname, 'jobs-store-sqlite.cjs');
  if (!forceChild) {
    try { require('node:sqlite'); return require('./jobs-store-sqlite.cjs').openSqlite(file); } catch { /* no node:sqlite in this runtime */ }
  }
  const nodeRt = nodeExe ? { bin: nodeExe, env: {} } : require('./node-runtime.cjs').nodeRuntime({ sqlite: true });
  const node = nodeRt.bin;
  if (!node) return { load: () => ({ jobs: [], steps: [] }), apply: () => {}, close: () => {}, kind: 'memory', warning: 'No system Node found: jobs are kept in memory only until LimeSauce closes.' };
  let initial = { jobs: [], steps: [] };
  try {
    const out = childProcess.execFileSync(node, [script, 'dump', file], { windowsHide: true, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8', env: { ...process.env, ...nodeRt.env, NODE_NO_WARNINGS: '1' } });
    initial = JSON.parse(out || '{"jobs":[],"steps":[]}');
  } catch { /* fresh store */ }
  let child = null;
  const spawnChild = () => {
    child = childProcess.spawn(node, [script, 'serve', file], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'], env: { ...process.env, ...nodeRt.env, NODE_NO_WARNINGS: '1' } });
    child.on('exit', () => { child = null; });
    child.stdin.on('error', () => {});
  };
  spawnChild();
  return {
    kind: 'sqlite-child',
    load: () => initial,
    apply: (op) => { if (!child) spawnChild(); try { child.stdin.write(JSON.stringify(op) + '\n'); } catch { /* best effort */ } },
    close: () => { try { if (child) child.stdin.end(); } catch { /* ignore */ } },
  };
}

/** Priority words -> rank. User-started work goes first, background work after it, style previews last. */
const PRIORITY = { high: 0, normal: 1, low: 2, lowest: 3 };
const prioRank = (p) => (p in PRIORITY ? PRIORITY[p] : 1);
const gbText = (mb) => { const g = mb / 1024; return (g >= 10 ? Math.round(g) : Math.round(g * 10) / 10) + ' GB'; };

/**
 * The GPU scheduler (hardening Phase 6): a priority queue with VRAM-aware admission.
 * - Waiters are ordered by priority (high, normal, low, lowest), then by arrival. Only the head may start,
 *   so a big job is never starved by a stream of small ones.
 * - A job may start next to running GPU work only when both say how much VRAM they need, at most one of
 *   them is a ComfyUI job (ComfyUI runs one prompt at a time) and the need fits in the free VRAM. A job
 *   without an estimate never co-runs (the old one-at-a-time rule).
 * - `vram.free()` reads the card (nvidia-smi). Jobs admitted in the last `loadMs` have not loaded yet, so
 *   their estimate is taken off the free number. For a ComfyUI job, the models an idle ComfyUI keeps
 *   cached (`vram.comfyHeld()`) count as free: ComfyUI unloads them itself for the next prompt.
 * - The resident 27B (about 29 GB) is freed only through llm-guard's guarded unload (`llm.freeFor`): only
 *   when it is loaded AND idle on two probes; a busy model is never touched, the job waits and says why.
 * - `probe()` reports work outside Mission Control (the owner's own ComfyUI queue); it is read when nothing of
 *   ours holds the GPU. It never touches the router or a ComfyUI prompt.
 * - Work that wants more than the whole card (the estimates are from a 32 GB one) waits for most of the card and then
 *   starts: ComfyUI keeps what does not fit in normal memory. Waiting for the full number would be waiting for ever.
 * - `alone: true` work is sized for admission but never shares the card (FreeVideo fills whatever is free).
 * claim/unclaim let adapted modules that run their own GPU work say "I am on the GPU now".
 */
function createGpuScheduler({ hygiene = null, probe = null, pollMs = 15000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onChange = () => {}, vram = null, llm = null, thermal = null, marginMb = 1536, loadMs = 90000, llmRetryMs = 120000, now = () => Date.now() } = {}) {
  const holders = [];          // admitted acquire() calls
  const queue = [];
  const claims = new Map();
  let seq = 0;
  let llmTriedAt = -Infinity;
  const pub = (h) => ({ owner: h.owner, label: h.label, since: h.since, needGb: h.needMb != null ? Math.round(h.needMb / 102.4) / 10 : null, priority: h.priority, comfy: !!h.comfy, hot: !!h.thermalWaived });
  const ordered = () => queue.slice().sort((a, b) => prioRank(a.priority) - prioRank(b.priority) || a.seq - b.seq);
  const state = () => ({
    holder: holders[0] ? pub(holders[0]) : null,
    holders: holders.map(pub),
    claims: [...claims.entries()].map(([owner, c]) => ({ owner, label: c.label, since: c.since, needGb: c.needMb != null ? Math.round(c.needMb / 102.4) / 10 : null })),
    queue: ordered().map((q, i) => ({ ...pub(q), position: i + 1, of: queue.length, reason: q.reason || '', text: q.text || '' })),
  });
  const changed = () => { try { onChange(state()); } catch { /* ignore */ } };

  /**
   * Thermal admission (pattern taken from the Imagination Studio memory guard): on their 32 GB card,
   * back-to-back 5 s clip renders pushed the GPU to 88-89 C and the throttling accumulated, while a
   * 60 s gap kept it flat at 60-70 C. If the card is still hot from the previous job, hold this one
   * until it cools below gateC; if it stays hot past waitS, start anyway and flag the holder (hot)
   * so the queue can show it started warm. thermal.read() returns the temperature in C or null.
   */
  async function thermalHold(me) {
    if (!thermal || typeof thermal.read !== 'function' || me.thermalWaived) return null;
    let t = null;
    try { t = await thermal.read(); } catch { t = null; }
    if (!Number.isFinite(t) || t < thermal.gateC) return null;
    if (!me.thermalSince) me.thermalSince = now();
    const waitMs = (thermal.waitS != null ? thermal.waitS : 300) * 1000;
    if (now() - me.thermalSince > waitMs) { me.thermalWaived = true; return null; }
    return { reason: 'cooling the GPU', text: `The GPU is hot: ${Math.round(t)} C. Waiting for it to drop to ${thermal.gateC} C (it starts anyway after ${Math.round(waitMs / 60000)} min).` };
  }

  /** Can `me` start now? Returns { go } or { go:false, reason, text, llm? }. */
  async function admit(me) {
    const core = await admitCore(me);
    if (!core.go) return core;
    const hold = await thermalHold(me);
    return hold ? { go: false, ...hold } : core;
  }

  async function admitCore(me) {
    const head = ordered()[0];
    if (head !== me) {
      const pos = ordered().indexOf(me) + 1;
      return { go: false, reason: `queue position ${pos}`, text: `Queue position ${pos} of ${queue.length}: ${head.label || head.owner} goes first.` };
    }
    const others = holders.filter((h) => h.owner !== me.owner);
    const otherClaims = [...claims.entries()].filter(([k]) => k !== me.owner).map(([owner, c]) => ({ owner, ...c }));
    const busy = [...others, ...otherClaims];
    if (busy.length) {
      const first = busy[0];
      const who = first.label || first.owner;
      const canShare = !me.alone && !busy.some((b) => b.alone) && me.needMb != null && busy.every((b) => b.needMb != null) && !(me.comfy && busy.some((b) => b.comfy));
      if (!canShare) return { go: false, reason: `${who} is using the GPU`, text: `Waiting for GPU: ${who} is using the GPU` };
    } else if (probe) {
      let ext = null; try { ext = await probe(); } catch { ext = null; }
      if (ext && ext.busy) { const r = (ext.reasons && ext.reasons.join(', ')) || 'GPU busy'; return { go: false, reason: r, text: 'Waiting for GPU: ' + r }; }
    }
    if (me.needMb == null || !vram || !vram.free) return { go: true };
    let free = null; try { free = await vram.free(); } catch { free = null; }
    if (free == null) return { go: true }; // the card cannot be read: fall back to the one-at-a-time rule above
    const loading = holders.filter((h) => h.needMb != null && h.sinceMs && now() - h.sinceMs < loadMs).reduce((a, h) => a + h.needMb, 0);
    let held = 0;
    if (me.comfy && vram.comfyHeld && !busy.some((b) => b.comfy)) { try { held = Number(await vram.comfyHeld()) || 0; } catch { held = 0; } }
    const avail = Math.max(0, free - loading + held);
    let want = me.needMb + marginMb, gbs = me.needMb;
    if (vram.total) {
      let total = 0; try { total = Number(await vram.total()) || 0; } catch { total = 0; }
      if (total && want > total * 0.9) { want = gbs = Math.round(total * 0.75); }
    }
    me.wantMb = want;
    if (avail >= want) return { go: true };
    let llmLine = '';
    let llmLoaded = false;
    if (llm && llm.status) { try { llmLoaded = (await llm.status()) === 'loaded'; } catch { llmLoaded = false; } }
    if (llmLoaded) llmLine = ` The local chat model holds about ${gbText(llm.residentMb || 29 * 1024)}; it is unloaded when it is idle.`;
    return { go: false, reason: `needs ${gbText(gbs)}, ${gbText(avail)} free`, text: `Waiting: needs ${gbText(gbs)}, ${gbText(avail)} free.${llmLine || (gbs < me.needMb ? ' Close other programs that use the graphics card.' : '')}`, llm: llmLoaded && !busy.length };
  }

  async function acquire(owner, { label = '', signal = null, onWait = () => {}, priority = 'normal', vramGb = null, comfy = false, alone = false, engine = null } = {}) {
    const me = { owner, label, since: null, sinceMs: null, seq: seq++, priority: priority in PRIORITY ? priority : 'normal', needMb: vramGb != null && Number.isFinite(Number(vramGb)) ? Math.round(Number(vramGb) * 1024) : null, comfy: !!comfy, alone: !!alone, reason: '', text: '' };
    queue.push(me); changed();
    try {
      for (;;) {
        if (signal && signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true });
        const a = await admit(me);
        if (a.go) break;
        if (a.text !== me.text) { me.reason = a.reason; me.text = a.text; changed(); }
        onWait({ reason: a.reason, text: a.text, position: ordered().indexOf(me) + 1, of: queue.length });
        if (a.llm && llm && llm.freeFor && now() - llmTriedAt >= llmRetryMs) {
          llmTriedAt = now();
          try { const r = await llm.freeFor(me.wantMb || me.needMb + marginMb, { maxWaitMs: 0, signal }); if (r && r.unloaded) continue; } catch (e) { if (e && e.cancelled) throw e; }
        }
        const quick = holders.length || claims.size || ordered()[0] !== me;
        await sleep(quick ? Math.min(pollMs, 1000) : pollMs);
      }
    } finally {
      const i = queue.indexOf(me); if (i >= 0) queue.splice(i, 1);
    }
    me.since = new Date(now()).toISOString(); me.sinceMs = now(); me.reason = ''; me.text = '';
    holders.push(me); changed();
    // VRAM hygiene (comfy-hygiene.cjs): the slot is already ours, so nothing starts while ComfyUI frees models.
    if (me.comfy && hygiene) { try { await hygiene.beforeComfy({ engine, gb: me.needMb != null ? me.needMb / 1024 : null }); } catch { /* hygiene never blocks a job */ } }
    let released = false;
    return () => {
      if (released) return; released = true; const i = holders.indexOf(me); if (i >= 0) holders.splice(i, 1); changed();
      if (me.comfy && hygiene) { try { hygiene.afterComfy().catch(() => {}); } catch { /* ignore */ } }
    };
  }
  function claim(owner, label = '', { vramGb = null, comfy = false } = {}) { if (!claims.has(owner)) { claims.set(owner, { label, since: new Date(now()).toISOString(), needMb: vramGb != null ? Math.round(Number(vramGb) * 1024) : null, comfy: !!comfy }); changed(); } }
  function unclaim(owner) { if (claims.delete(owner)) changed(); }
  /** For modules with their own GPU wait: the label of whoever else holds or claims the GPU, else null.
      `owner` is a prefix: 'fireplace' matches its own claims 'fireplace:<job id>'. */
  function busyFor(owner) {
    const mine = (k) => k === owner || String(k).startsWith(owner + ':');
    const h = holders.find((x) => !mine(x.owner));
    if (h) return h.label || h.owner;
    const k = [...claims.keys()].find((x) => !mine(x));
    return k ? (claims.get(k).label || k) : null;
  }
  /** True while nothing of ours holds, claims or waits for the GPU (hygiene only restarts ComfyUI then). */
  const idle = () => !holders.length && !claims.size && !queue.length;
  return { acquire, claim, unclaim, busyFor, state, idle };
}

/**
 * VRAM estimate for a GPU step: config/vram-estimates.json maps "kind/step", then "kind", then a kind
 * prefix ("recipe:*") to an engine id with { gb, comfy, source }. Unknown work returns null (never co-runs).
 */
function loadVramEstimates(file = path.join(__dirname, 'config', 'vram-estimates.json')) {
  let cfg = null; try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { cfg = null; }
  const engines = (cfg && cfg.engines) || {}; const jobs = (cfg && cfg.jobs) || {};
  const resolve = (kind, step) => {
    const keys = [`${kind}/${step}`, kind, ...Object.keys(jobs).filter((k) => k.endsWith('*') && String(kind).startsWith(k.slice(0, -1)))];
    for (const k of keys) { const id = jobs[k]; if (id && engines[id]) return { engine: id, ...engines[id] }; }
    return null;
  };
  return { hygiene: (cfg && cfg.hygiene) || null, resolve, engines, jobs, residentLlmGb: (cfg && cfg.residentLlmGb) || 29, marginGb: (cfg && cfg.marginGb) || 1.5, thermal: cfg && cfg.thermal ? { gateC: Number(cfg.thermal.gateC) || 80, waitS: Number(cfg.thermal.waitS) || 300 } : null };
}

/**
 * A module's own GPU wait through the shared queue (Leftovers a). Fireplace, Faceless and Hyperframes used to
 * poll ComfyUI on their own; now they ask the same priority and VRAM queue as jobs-core steps, so clicks go
 * before agents, previews go last and work that does not fit next to the resident 27B waits and says why.
 * gpuGate(scheduler, estimates)(owner, kind, step, { label, priority, isCancelled, signal, onWait, parent })
 *   -> release(). `owner` should be the module's jobs-core mirror id ('fireplace:<id>'), so the module's own
 *   adapter claim never blocks it. `parent`: the owner of a slot the caller runs inside (gpuParent()); while
 *   that slot is held the work runs under it and the queue is not asked again.
 */
function gpuGate(scheduler, estimates = null) {
  const est = estimates || loadVramEstimates();
  return async function acquireFor(owner, kind, step, { label = '', priority = 'normal', isCancelled = null, signal = null, onWait = () => {}, parent = null } = {}) {
    if (!scheduler || !scheduler.acquire) return () => {};
    if (parent && scheduler.state && (scheduler.state().holders || []).some((h) => h.owner === parent)) return () => {};
    const e = est && est.resolve ? est.resolve(kind, step) : null;
    const sig = signal || (isCancelled ? { get aborted() { try { return !!isCancelled(); } catch { return false; } } } : null);
    return scheduler.acquire(owner, { label, priority, signal: sig, onWait, vramGb: e ? e.gb : null, comfy: e ? !!e.comfy : false, alone: !!(e && e.alone), engine: e ? e.engine : null });
  };
}

function createJobsCore({ file = null, store = null, gpu = null, estimates = null, now = () => Date.now(), retryDelayMs = (n) => Math.min(60000, 2000 * 2 ** (n - 1)), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), forceChild = false } = {}) {
  const st = store || (file ? openStore(file, { forceChild }) : { load: () => ({ jobs: [], steps: [] }), apply: () => {}, close: () => {}, kind: 'memory' });
  const scheduler = gpu || createGpuScheduler({});
  const jobs = new Map();      // id -> job
  const steps = new Map();     // id -> Map(name -> step)
  const kinds = new Map();     // engine kind -> definition
  const adapters = new Map();  // adapted kind -> adapter
  const running = new Map();   // id -> AbortController
  const listeners = new Set();
  let emitTimer = null;

  // ---- load + interrupted marking ----
  const initial = st.load() || { jobs: [], steps: [] };
  // Jobs of a tool that was taken out stay in the file but are not listed: nothing could retry, open or clear them.
  for (const j of initial.jobs || []) if (!RETIRED_KINDS.has(j.kind)) jobs.set(j.id, j);
  for (const s of initial.steps || []) { if (!jobs.has(s.jobId)) continue; if (!steps.has(s.jobId)) steps.set(s.jobId, new Map()); steps.get(s.jobId).set(s.name, s); }
  // Old finished jobs leave the list: the newest 500 stay, and so does everything from the last 90 days. Their files are not touched.
  for (const j of [...jobs.values()].filter((x) => x.source === 'engine' && OVER.has(x.status)).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(KEEP_JOBS)) {
    if (!(now() - Date.parse(j.updatedAt) > KEEP_DAYS * 864e5)) continue;
    jobs.delete(j.id); steps.delete(j.id); st.apply({ op: 'del', id: j.id });
  }
  const doneSteps = (id) => [...(steps.get(id) || new Map()).values()].filter((s) => s.state === 'done').length;
  for (const j of jobs.values()) {
    // It went on by itself last time and was cut off again: it may go on once more, unless it got stuck at the same place 3 times.
    if (j.autoResumed && ACTIVE.has(j.status)) {
      if (doneSteps(j.id) > (j.autoFrom || 0)) j.autoTries = 0;
      if ((j.autoTries == null ? 1 : j.autoTries) < AUTO_TRIES) j.autoResumed = false;
    }
    if (j.source === 'engine' && ACTIVE.has(j.status)) {
      j.lastRunningAt = j.updatedAt || null; j.status = 'interrupted'; j.interruptedAt = iso(now()); j.note = j.autoResumed ? 'LimeSauce closed 3 times at the same place in this job, so it waits for you. Press Resume: finished steps are kept.' : 'LimeSauce closed while this was running. Press Resume: finished steps are kept.';
      for (const s of (steps.get(j.id) || new Map()).values()) if (['running', 'waiting-gpu'].includes(s.state)) { s.state = 'interrupted'; s.detail = 'Stopped when LimeSauce closed.'; st.apply({ op: 'step', row: s }); }
      st.apply({ op: 'job', row: j });
    }
  }

  // ---- views + events ----
  const view = (j) => ({ ...j, steps: [...(steps.get(j.id) || new Map()).values()].sort((a, b) => a.idx - b.idx).map((s) => ({ ...s, log: (s.log || []).slice(-LOG_LINES) })) });
  function list({ limit = 60, kind = null } = {}) {
    return [...jobs.values()].filter((j) => !kind || j.kind === kind).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, limit).map(view);
  }
  const get = (id) => (jobs.has(id) ? view(jobs.get(id)) : null);
  function emit() {
    if (emitTimer) return;
    emitTimer = setTimeout(() => { emitTimer = null; const l = list(); for (const fn of listeners) { try { fn(l); } catch { /* ignore */ } } }, 150);
  }
  const saveJob = (j) => { j.updatedAt = iso(now()); st.apply({ op: 'job', row: j }); emit(); };
  const saveStep = (s) => { st.apply({ op: 'step', row: s }); emit(); };
  function setStep(jobId, name, patch) {
    const m = steps.get(jobId); const s = m && m.get(name); if (!s) return null;
    Object.assign(s, patch); saveStep(s);
    const j = jobs.get(jobId); if (j) { j.stage = s.label || s.name; saveJob(j); }
    return s;
  }

  // ---- engine jobs ----
  function define(kind, def) {
    if (!def || !Array.isArray(def.steps) || !def.steps.length) throw new Error('define needs steps');
    const names = new Set(def.steps.map((s) => s.name));
    for (const s of def.steps) for (const d of s.deps || []) if (!names.has(d)) throw new Error(`step ${s.name} depends on unknown ${d}`);
    kinds.set(kind, def);
  }
  function start(kind, input = {}, { title = '', priority = null, rerunOf = null } = {}) {
    const def = kinds.get(kind); if (!def) return { ok: false, error: 'Unknown job kind: ' + kind };
    const id = newId(kind);
    // The full input is stored on the job (seeds included), so Run again and Save as preset reproduce it exactly.
    const j = { id, kind, source: 'engine', title: title || def.title || kind, status: 'queued', input, priority: priority || def.priority || 'high', result: null, error: null, createdAt: iso(now()), updatedAt: iso(now()), stage: '', ...(rerunOf ? { rerunOf } : {}) };
    jobs.set(id, j);
    const m = new Map();
    def.steps.forEach((s, idx) => m.set(s.name, { jobId: id, name: s.name, label: s.label || s.name, idx, deps: s.deps || [], gpu: !!s.gpu, state: 'pending', detail: '', pct: null, attempts: 0, log: [], out: null, startedAt: null, endedAt: null }));
    steps.set(id, m);
    for (const s of m.values()) st.apply({ op: 'step', row: s });
    saveJob(j);
    const promise = run(id);
    return { ok: true, id, promise };
  }
  function nextReady(id) {
    const m = steps.get(id);
    for (const s of [...m.values()].sort((a, b) => a.idx - b.idx)) {
      if (s.state === 'done' || s.state === 'skipped') continue;
      if ((s.deps || []).every((d) => ['done', 'skipped'].includes(m.get(d).state))) return s;
      return null; // sequential: an unfinished earlier step blocks later ones
    }
    return null;
  }
  async function run(id) {
    const j = jobs.get(id); const def = kinds.get(j.kind);
    if (!def) { j.status = 'error'; j.error = 'This kind of job is not available any more.'; saveJob(j); return; }
    const ac = new AbortController(); running.set(id, ac);
    j.status = 'running'; j.error = null; j.note = undefined; saveJob(j);
    try {
      for (let s = nextReady(id); s; s = nextReady(id)) {
        const sd = def.steps.find((x) => x.name === s.name);
        const max = Math.max(1, (sd.retries || 0) + 1);
        for (;;) {
          if (ac.signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true });
          s.attempts += 1; s.startedAt = iso(now()); s.endedAt = null; s.detail = ''; s.pct = null;
          let release = null;
          try {
            const m = steps.get(id);
            const ctx = {
              input: j.input, job: { id, kind: j.kind, title: j.title }, signal: ac.signal,
              out: (name) => (m.get(name) ? m.get(name).out : null),
              log: (line) => { s.log = [...(s.log || []), String(line).slice(0, 500)].slice(-LOG_LINES); saveStep(s); },
              progress: (pct, detail) => setStep(id, s.name, { pct: pct == null ? null : Math.max(0, Math.min(100, Number(pct))), ...(detail != null ? { detail: String(detail) } : {}) }),
            };
            // needsGpu: a GPU step that has nothing to do for this input runs at once, never behind other people's renders.
            if (s.gpu && (!sd.needsGpu || sd.needsGpu(ctx))) {
              setStep(id, s.name, { state: 'waiting-gpu' }); j.status = 'waiting-gpu'; saveJob(j);
              let est = (sd.vramGb != null ? { gb: sd.vramGb, comfy: !!sd.comfy } : null) || (estimates && estimates.resolve ? estimates.resolve(j.kind, s.name) : null);
              // needGb: the estimate is for the biggest input; a step can ask for less when this one is small, or refuse (throw noRetry).
              if (est && sd.needGb) est = { ...est, gb: await sd.needGb(ctx, est.gb) };
              if (est && s.vramGb !== est.gb) { s.vramGb = est.gb; saveStep(s); }
              release = await scheduler.acquire(`${j.kind}:${id}`, { label: `${j.title}: ${s.label}`, signal: ac.signal, priority: j.priority || 'high', vramGb: est ? est.gb : null, comfy: est ? !!est.comfy : false, engine: est ? est.engine || null : null,
                onWait: (w) => { const text = w.text || 'Waiting for GPU: ' + w.reason; j.queue = { position: w.position, of: w.of || null, text }; setStep(id, s.name, { detail: text }); } });
              j.queue = undefined; j.status = 'running'; saveJob(j);
            }
            setStep(id, s.name, { state: 'running', detail: '' });
            const out = await (release ? gpuAls.run({ owner: `${j.kind}:${id}` }, () => sd.run(ctx)) : sd.run(ctx));
            if (ac.signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true });
            setStep(id, s.name, { state: 'done', out: out === undefined ? null : out, endedAt: iso(now()), pct: 100, detail: s.detail || 'Done' });
            break;
          } catch (err) {
            if ((err && err.cancelled) || ac.signal.aborted) throw Object.assign(err instanceof Error ? err : new Error('Cancelled.'), { cancelled: true });
            const msg = String((err && err.message) || err);
            s.log = [...(s.log || []), 'Error: ' + msg].slice(-LOG_LINES);
            if (s.attempts < max && !(err && err.noRetry)) {
              setStep(id, s.name, { state: 'retrying', detail: `Failed (${msg}). Trying again, attempt ${s.attempts + 1} of ${max}.` });
              await sleep(retryDelayMs(s.attempts));
              continue;
            }
            setStep(id, s.name, { state: 'error', detail: msg, endedAt: iso(now()) });
            throw Object.assign(new Error(msg), { stepFailed: s.name });
          } finally { if (release) release(); }
        }
      }
      j.status = 'done'; j.stage = 'Done';
      const lastName = [...steps.get(id).values()].sort((a, b) => b.idx - a.idx)[0].name;
      j.result = steps.get(id).get(lastName).out; saveJob(j);
    } catch (err) {
      if (err && err.cancelled) {
        j.status = 'cancelled'; j.stage = 'Cancelled';
        for (const s of steps.get(id).values()) if (['running', 'waiting-gpu', 'retrying'].includes(s.state)) setStep(id, s.name, { state: 'cancelled', detail: 'Cancelled.' });
      } else { j.status = 'error'; j.error = String((err && err.message) || err); j.failedStep = err && err.stepFailed; }
      saveJob(j);
    } finally { running.delete(id); }
  }
  function descendants(id, name) {
    const m = steps.get(id); const out = new Set([name]);
    let grew = true;
    while (grew) { grew = false; for (const s of m.values()) if (!out.has(s.name) && (s.deps || []).some((d) => out.has(d))) { out.add(s.name); grew = true; } }
    // sequential runner: every later step runs again too, so their inputs are fresh
    const idx = m.get(name).idx;
    for (const s of m.values()) if (s.idx > idx) out.add(s.name);
    return out;
  }

  // ---- adapted jobs ----
  function registerAdapter(kind, adapter) { adapters.set(kind, adapter); }
  /** Replace the mirrored jobs of one adapted kind with `rows` = [{job, steps}] from adapter.map. */
  function mirror(kind, external) {
    const ad = adapters.get(kind); if (!ad) return;
    const seen = new Set();
    for (const ext of external || []) {
      let mapped; try { mapped = ad.map(ext); } catch { mapped = null; }
      if (!mapped || !mapped.job || !mapped.job.id) continue;
      const id = `${kind}:${mapped.job.id}`; seen.add(id);
      const prev = jobs.get(id);
      const j = { ...(prev || {}), ...mapped.job, id, extId: mapped.job.id, kind, source: 'adapter', createdAt: mapped.job.createdAt || (prev && prev.createdAt) || iso(now()) };
      const m = new Map();
      (mapped.steps || []).forEach((s, idx) => {
        const old = steps.get(id) && steps.get(id).get(s.name);
        const row = { jobId: id, idx, deps: [], gpu: false, attempts: 0, out: null, ...s, log: (s.log || (old && old.log) || []).slice(-LOG_LINES) };
        m.set(s.name, row);
        if (!old || JSON.stringify(old) !== JSON.stringify(row)) st.apply({ op: 'step', row });
      });
      steps.set(id, m);
      const changed = !prev || JSON.stringify({ ...prev, updatedAt: 0 }) !== JSON.stringify({ ...j, updatedAt: 0 });
      if (changed) { j.updatedAt = mapped.job.updatedAt || iso(now()); jobs.set(id, j); st.apply({ op: 'job', row: j }); emit(); }
      if (ad.gpuSteps && scheduler.claim) {
        const onGpu = (mapped.steps || []).some((s) => s.state === 'running' && ad.gpuSteps.has(s.name));
        if (onGpu) scheduler.claim(id, j.title); else scheduler.unclaim(id);
      }
    }
    if (ad.removeMissing !== false) for (const id of [...jobs.keys()]) if (jobs.get(id).kind === kind && jobs.get(id).source === 'adapter' && !seen.has(id)) { jobs.delete(id); steps.delete(id); st.apply({ op: 'del', id }); if (scheduler.unclaim) scheduler.unclaim(id); emit(); }
  }

  // ---- actions shared by both ----
  async function retryFrom(id, name) {
    const j = jobs.get(id); if (!j) return { ok: false, error: 'No such job.' };
    if (j.source === 'adapter') {
      const ad = adapters.get(j.kind); if (!ad || !ad.retryFrom) return { ok: false, error: 'This job cannot be retried from here.' };
      return ad.retryFrom(j.extId, name);
    }
    if (running.has(id)) return { ok: false, error: 'It is still running. Cancel it first.' };
    const m = steps.get(id); if (!m || !m.has(name)) return { ok: false, error: 'Unknown step.' };
    for (const n of descendants(id, name)) { const s = m.get(n); Object.assign(s, { state: 'pending', detail: '', pct: null, out: null, attempts: 0, startedAt: null, endedAt: null }); saveStep(s); }
    j.failedStep = undefined; j.status = 'queued'; saveJob(j);
    const promise = run(id);
    return { ok: true, id, promise };
  }
  function resume(id, { auto = false } = {}) {
    const j = jobs.get(id); if (!j) return { ok: false, error: 'No such job.' };
    if (auto) { j.autoTries = (j.autoTries || 0) + 1; j.autoFrom = doneSteps(id); } else { j.autoTries = 0; j.autoResumed = false; }
    if (j.source === 'adapter') { const ad = adapters.get(j.kind); return ad && ad.resume ? ad.resume(j.extId) : { ok: false, error: 'Resume this one on its own page.' }; }
    if (running.has(id) || !STOPPED.has(j.status)) return { ok: false, error: 'Only stopped jobs can continue.' };
    for (const s of steps.get(id).values()) if (!['done', 'skipped'].includes(s.state)) { Object.assign(s, { state: 'pending', detail: '', pct: null }); saveStep(s); }
    const promise = run(id);
    return { ok: true, id, promise };
  }
  function cancel(id) {
    const j = jobs.get(id); if (!j) return { ok: false, error: 'No such job.' };
    if (j.source === 'adapter') { const ad = adapters.get(j.kind); return ad && ad.cancel ? ad.cancel(j.extId) : { ok: false, error: 'Cancel this one on its own page.' }; }
    const ac = running.get(id); if (!ac) return { ok: false, error: 'That job is not running.' };
    ac.abort(); return { ok: true };
  }
  function remove(id) {
    const j = jobs.get(id); if (!j) return { ok: false, error: 'No such job.' };
    if (j.source === 'adapter') return { ok: false, error: 'Remove this one on its own page.' };
    if (running.has(id)) return { ok: false, error: 'Cancel it first.' };
    jobs.delete(id); steps.delete(id); st.apply({ op: 'del', id }); emit(); return { ok: true };
  }
  /** Steps a failed or stopped job can restart from (adapters may limit this; OpenShorts can only start over). */
  function retryPoints(id) {
    const j = jobs.get(id); if (!j) return [];
    if (j.source === 'adapter') { const ad = adapters.get(j.kind); return ad && ad.retryPoints ? ad.retryPoints(view(j)) : []; }
    return [...steps.get(id).values()].map((s) => s.name);
  }
  /** Run again: a new job of the same kind with an exact copy of the stored input (seed included). */
  function rerun(id, { priority = 'high' } = {}) {
    const j = jobs.get(id); if (!j) return { ok: false, error: 'No such job.' };
    if (j.source === 'adapter') { const ad = adapters.get(j.kind); return ad && ad.rerun ? ad.rerun(j.extId) : { ok: false, error: 'Run this one again on its own page.' }; }
    if (!kinds.has(j.kind)) return { ok: false, error: 'This kind of job is not available any more.' };
    return start(j.kind, JSON.parse(JSON.stringify(j.input || {})), { title: j.title, priority, rerunOf: j.id });
  }
  /**
   * After a restart: every engine job that Mission Control closed on either continues (finished steps are
   * kept) or says plainly why it cannot. Call once, after every module has defined its kinds.
   */
  function autoResume({ maxAgeMs = 12 * 3600000, filter = () => true } = {}) {
    const out = [];
    for (const j of [...jobs.values()]) {
      // Adapted modules (Faceless, Hyperframes, Fireplace) keep their own state; the ones that opt in
      // (adapter.autoResume) continue the same way their Resume button does.
      if (j.source === 'adapter' && j.status === 'interrupted' && !j.autoResumed) {
        const ad = adapters.get(j.kind); j.autoResumed = true;
        if (!ad || !ad.autoResume || !ad.resume) continue;
        const age = now() - Date.parse(j.updatedAt || j.createdAt || 0);
        if (!(age <= maxAgeMs) || !filter(j)) { out.push({ id: j.id, kind: j.kind, resumed: false, note: j.note || 'Press Resume on its page.' }); continue; }
        let r; try { r = resume(j.id, { auto: true }); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
        if (r && r.promise) r.promise.catch(() => {});
        out.push({ id: j.id, kind: j.kind, resumed: !!(r && r.ok), note: r && r.ok ? 'Continued after LimeSauce restarted.' : 'Could not continue: ' + ((r && r.error) || 'unknown reason') });
        continue;
      }
      if (j.source !== 'engine' || j.status !== 'interrupted' || running.has(j.id) || j.autoResumed) continue;
      const def = kinds.get(j.kind);
      // Age from the last moment it was seen running: a job left running when the app closed days ago does not restart by itself.
      const age = now() - Date.parse(j.lastRunningAt || j.interruptedAt || j.updatedAt || 0);
      let note = null; let resumed = false;
      if (!def) note = 'LimeSauce closed while this was running, and this kind of job is not available any more, so it cannot continue.';
      else if (def.resume === false) note = 'LimeSauce closed while this was running. ' + (def.noResumeWhy || 'This kind of job cannot continue half way: press Run again to start it over with the same settings.');
      else if (!(age <= maxAgeMs)) note = `LimeSauce closed while this was running, more than ${Math.round(maxAgeMs / 3600000)} hours ago, so it did not continue on its own. Press Resume: finished steps are kept.`;
      else if (!filter(j)) note = 'LimeSauce closed while this was running. Press Resume: finished steps are kept.';
      else { const r = resume(j.id, { auto: true }); resumed = !!(r && r.ok); if (r && r.promise) r.promise.catch(() => {}); if (!resumed) note = 'LimeSauce closed while this was running and it could not continue: ' + ((r && r.error) || 'unknown reason'); }
      j.autoResumed = true;
      if (resumed) { j.note = 'Continued after LimeSauce restarted. Finished steps were kept.'; saveJob(j); } else { j.note = note; saveJob(j); }
      out.push({ id: j.id, kind: j.kind, resumed, note: resumed ? j.note : note });
    }
    return out;
  }
  function summary() {
    const all = [...jobs.values()];
    return { running: all.filter((j) => ACTIVE.has(j.status)).length, failed: all.filter((j) => j.status === 'error').length, gpu: scheduler.state(), store: st.kind, warning: st.warning || null };
  }
  return { define, start, rerun, autoResume, list, get, retryFrom, resume, cancel, remove, retryPoints, registerAdapter, mirror, summary, kinds: () => [...kinds.keys()], gpu: scheduler, storeKind: st.kind, onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); }, close: () => st.close() };
}

module.exports = { RETIRED_KINDS, createJobsCore, createGpuScheduler, loadVramEstimates, gpuGate, gpuParent, openStore, ACTIVE, PRIORITY };
