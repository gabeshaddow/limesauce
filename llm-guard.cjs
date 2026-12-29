// Guarded unload and reload of the router's resident LLM, for GPU work that needs the whole card
// (Round 3B, talking characters). The rules:
//   - only the router's own API is used: GET /models, GET /slots?model=..&autoload=false,
//     GET /metrics, POST /models/unload, POST /models/load. The router process and its config are
//     never touched.
//   - an unreadable /slots counts as BUSY, so a probe failure can never license an unload; idle
//     must hold on two probes a few seconds apart, and it is re-checked right before EVERY unload
//     (other clients reload the model within seconds).
//   - restore loads the model again and proves it with a real short completion.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');

const ROUTER_CFG = path.join(require('./paths.cjs').HERMES_HOME || path.join(os.homedir(), 'AppData', 'Local', 'hermes'), 'runtimes', 'llamacpp', 'server.json');
/** The chat model named in the owner's own model-presets.json (chatModel), or null: then the router's own list decides. */
const ownChatModel = () => require('./model-presets.cjs').load().chatModel || null;

function metric(text, name) {
  for (const line of String(text || '').split(/\r?\n/)) {
    if (line.startsWith(name + ' ') || line.startsWith(name + '{')) { const v = Number(line.trim().split(/\s+/).pop()); return Number.isFinite(v) ? v : null; }
  }
  return null;
}
/** (slots, metricsText) -> { busy, detail }. Same rules as router_busy in the supervisor. */
function busyFrom(slots, metricsText) {
  if (!Array.isArray(slots)) return { busy: true, detail: 'slots unexpected shape' };
  const active = slots.filter((s) => s && typeof s === 'object' && s.is_processing).map((s) => s.id);
  if (active.length) return { busy: true, detail: 'slots processing ' + active.join(',') };
  for (const n of ['llamacpp:requests_processing', 'llamacpp:requests_deferred']) { const v = metric(metricsText, n); if (v) return { busy: true, detail: `${n}=${v}` }; }
  return { busy: false, detail: `${slots.length} slots idle` };
}

function createLlmGuard({ cfgFile = ROUTER_CFG, model = ownChatModel(), fetchImpl = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now(), log = () => {}, vramFree = null, backend = null, settleMs = 3000, pollMs = 10000 } = {}) {
  const cfg = () => JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  const base = () => String(cfg().base_url || '').replace(/\/v1\/?$/, '');
  const auth = () => ({ Authorization: 'Bearer ' + cfg().api_key });
  async function get(p, ms = 30000) {
    const r = await fetchImpl(base() + p, { headers: auth(), signal: AbortSignal.timeout(ms) });
    const t = await r.text();
    if (!r.ok) throw new Error(`router ${p} HTTP ${r.status}`);
    try { return JSON.parse(t); } catch { return t; }
  }
  async function post(p, body, ms = 60000) {
    const r = await fetchImpl(base() + p, { method: 'POST', headers: { ...auth(), 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms) });
    const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = { raw: t.slice(0, 300) }; }
    return { status: r.status, ok: r.ok, body: j };
  }
  // With no model named, the one the router has loaded is meant, and it stays the same one until it is loaded again.
  async function status() {
    if (backend) return backend.status();
    const d = await get('/models'), list = (d && d.data) || [];
    if (!model) { const on = list.find((x) => x.status && x.status.value === 'loaded'); if (on) model = on.id; else if (list.length === 1) model = list[0].id; else return list.length ? 'unloaded' : 'not-found'; }
    const m = list.find((x) => x.id === model);
    return m ? (m.status && m.status.value) || 'unknown' : 'not-found';
  }
  async function busy() {
    if (backend) return backend.busy();
    if (!model) await status().catch(() => null);
    if (!model) return { busy: true, detail: 'no chat model named or loaded' };
    const q = `?model=${encodeURIComponent(model)}&autoload=false`;
    let slots; try { slots = await get('/slots' + q); } catch (e) { return { busy: true, detail: 'slots unreadable: ' + e.message }; }
    let text = null; try { text = await get('/metrics' + q); } catch { text = null; }
    return busyFrom(slots, typeof text === 'string' ? text : '');
  }
  const unload = () => (backend ? backend.unload() : post('/models/unload', { model }));
  /** True when idle on two probes settleMs apart; false when still busy after maxWaitMs (never forces). */
  async function waitIdle({ maxWaitMs = 30 * 60000, signal = null } = {}) {
    const t0 = now(); let last = null;
    for (;;) {
      if (signal && signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true });
      let b = await busy();
      if (!b.busy) { await sleep(settleMs); b = await busy(); if (!b.busy) return true; }
      if (b.detail !== last) { log(`LLM busy (${b.detail}); waiting before unload`); last = b.detail; }
      if (now() - t0 >= maxWaitMs) { log('LLM still busy; unload skipped'); return false; }
      await sleep(pollMs);
    }
  }
  /** Unload only when loaded AND idle. Returns { unloaded, reason }. */
  async function unloadIfIdle(opts = {}) {
    const st = await status();
    if (st !== 'loaded') return { unloaded: false, reason: 'status ' + st };
    if (!(await waitIdle(opts))) return { unloaded: false, reason: 'busy' };
    const r = await unload();
    if (!r.ok) return { unloaded: false, reason: 'unload HTTP ' + r.status };
    log('LLM idle, unloaded through the router API');
    return { unloaded: true, reason: 'idle' };
  }
  /** Free VRAM for a render: unload (guarded) when free MiB is under needMb, then wait for the card. */
  async function freeFor(needMb, opts = {}) {
    const free0 = vramFree ? await vramFree() : null;
    if (free0 != null && free0 >= needMb) return { freeMb: free0, unloaded: false };
    const u = await unloadIfIdle(opts);
    let free = free0;
    // Wait for the card only after our own unload (ComfyUI's own cache is not ours to wait out).
    const until = u.unloaded ? now() + 90000 : now();
    while (vramFree && now() < until) { free = await vramFree(); if (free != null && free >= needMb) break; await sleep(5000); }
    return { freeMb: free, unloaded: u.unloaded, reason: u.reason };
  }
  /** Load the model again (if it is not loaded already) and prove it answers. */
  async function restore() {
    if (backend) return backend.restore ? backend.restore() : { status: 'loads on the next question', completionHttp: 200, answered: true, text: '' };
    let st = await status();
    if (!model) return { status: st, completionHttp: 200, answered: true, text: '' };
    if (st !== 'loaded') {
      await post('/models/load', { model }, 120000);
      for (let i = 0; i < 120 && st !== 'loaded'; i++) { await sleep(5000); st = await status(); }
    }
    const r = await fetchImpl(String(cfg().base_url).replace(/\/$/, '') + '/chat/completions', { method: 'POST', headers: { ...auth(), 'content-type': 'application/json' }, body: JSON.stringify({ model, max_tokens: 8, messages: [{ role: 'user', content: 'Say ok.' }] }), signal: AbortSignal.timeout(300000) });
    let text = ''; try { const j = await r.json(); text = (((j.choices || [])[0] || {}).message || {}).content || ''; } catch { text = ''; }
    log(`LLM restore: ${st}, completion HTTP ${r.status}`);
    return { status: st, completionHttp: r.status, answered: r.ok, text: String(text).slice(0, 40) };
  }
  /** While a render runs: every everyMs, when another client has loaded the model back and it is idle on
   *  two probes, unload it again (at most once per minGapMs). Never touches a model that is answering. */
  function keepFree({ everyMs = 20000, minGapMs = 60000, onUnload = () => {}, timer = setInterval, clear = clearInterval } = {}) {
    let stopped = false; let running = false; let last = -Infinity; let count = 0;
    const tick = async () => {
      if (stopped || running || now() - last < minGapMs) return;
      running = true;
      try {
        if ((await status()) !== 'loaded') return;
        if ((await busy()).busy) return;
        await sleep(settleMs);
        if (stopped || (await busy()).busy) return;
        const r = await unload();
        if (r.ok) { last = now(); count++; log('LLM was loaded again by another client and is idle: unloaded again (guarded)'); onUnload(count); }
      } catch { /* a failed probe never unloads */ } finally { running = false; }
    };
    const iv = timer(tick, everyMs);
    return { tick, count: () => count, stop: () => { stopped = true; clear(iv); return count; } };
  }
  const guard = { status, busy, waitIdle, unloadIfIdle, freeFor, keepFree, restore, unload, get model() { return model; } };
  if (backend && backend.residentMb) Object.defineProperty(guard, 'residentMb', { get: () => backend.residentMb() });
  return guard;
}

/** One guard over every local chat model that can sit in the card's memory: the llama.cpp router's and Ollama's. */
function createSharedGuard({ router = null, ollama = null, vramFree = nvidiaFree, log = () => {}, ...rest } = {}) {
  const r = router || createLlmGuard({ log });
  const o = (ollama || require('./ollama.cjs').createOllama()).backend;
  let routerFreed = false;
  const st = (g) => g.status().catch(() => 'not running');
  const backend = {
    async status() { const [a, b] = await Promise.all([st(r), st(o)]); return a === 'loaded' || b === 'loaded' ? 'loaded' : 'unloaded'; },
    async busy() {
      const [a, b] = await Promise.all([st(r), st(o)]);
      for (const [on, g] of [[a, r], [b, o]]) if (on === 'loaded') { const x = await g.busy(); if (x.busy) return x; }
      return { busy: false, detail: 'idle' };
    },
    async unload() {
      const [a, b] = await Promise.all([st(r), st(o)]); let ok = true;
      if (a === 'loaded') { const x = await r.unload(); ok = ok && x.ok; routerFreed = routerFreed || x.ok; }
      if (b === 'loaded') { const x = await o.unload(); ok = ok && x.ok; }
      return { ok, status: ok ? 200 : 0 };
    },
    // Ollama loads its model by itself on the next question; only the router's has to be put back.
    async restore() { if (routerFreed) { routerFreed = false; return r.restore(); } return { status: 'loads on the next question', completionHttp: 200, answered: true, text: '' }; },
    residentMb: () => o.residentMb() || 29 * 1024,
  };
  return createLlmGuard({ ...rest, backend, vramFree, log });
}

/** Free VRAM in MiB from nvidia-smi (the reliable probe; ComfyUI's /system_stats can read 0). */
function nvidiaFree(bin = 'nvidia-smi') {
  return new Promise((resolve) => childProcess.execFile(bin, ['--query-gpu=memory.free,memory.used', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 20000 }, (e, so) => {
    if (e) return resolve(null);
    const [free] = String(so).trim().split(/\r?\n/)[0].split(',').map((x) => Number(x.trim()));
    resolve(Number.isFinite(free) ? free : null);
  }));
}
function nvidiaUsed(bin = 'nvidia-smi') {
  return new Promise((resolve) => childProcess.execFile(bin, ['--query-gpu=memory.used', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 20000 }, (e, so) => resolve(e ? null : Number(String(so).trim().split(/\r?\n/)[0]) || null)));
}
function nvidiaTemp(bin = 'nvidia-smi') {
  return new Promise((resolve) => childProcess.execFile(bin, ['--query-gpu=temperature.gpu', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 20000 }, (e, so) => {
    if (e) return resolve(null);
    const t = Number(String(so).trim().split(/\r?\n/)[0]);
    resolve(Number.isFinite(t) ? t : null);
  }));
}

module.exports = { createLlmGuard, createSharedGuard, busyFrom, metric, nvidiaFree, nvidiaUsed, nvidiaTemp, ROUTER_CFG };
