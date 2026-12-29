'use strict';
// Which local model answers right now (CHANGELOG next-5 #5, docs/evolve/PHASE-BACKUP-MODEL.md).
//   first   = the model picked in the top bar, run by Ollama on :11434 (chat-models.cjs keeps the choice).
//             It is never loaded on top of a running render: the question waits for the render to end.
//   The two below only answer when Ollama is not running or has no chat model.
//   primary = the 27B behind the llama.cpp router on :18434 (never stopped or reconfigured here)
//   backup  = a small CPU-only llama-server on :18435 (Qwen3.5-4B, -ngl 0, --device none),
//             off until it is needed: pick() starts it (service-control.cjs onDemand) and waits for it.
// Rules: use the 27B when it is loaded and no ComfyUI render is running. Use the backup when the
// GPU guard (llm-guard.cjs) has unloaded the 27B, when a render holds the card, or when the router
// does not answer. If the backup itself is down, fall back to the 27B (old behaviour).
// Probes only read: /models (no autoload), /health, ComfyUI /queue. Never loads or unloads a model.
// The router is retired (22 Dec 2026). answering() is the one honest answer to 'which local model would answer?'.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const SERVER_JSON = path.join(os.homedir(), 'AppData', 'Local', 'hermes', 'runtimes', 'llamacpp', 'server.json');
const BACKUP_PORT = Number(process.env.CC_BACKUP_LLM_PORT) || 18435;
const BACKUP_BASE = 'http://127.0.0.1:' + BACKUP_PORT + '/v1';
const BACKUP_MODEL = 'Qwen3.5-4B-Q4_K_M';
const BACKUP_LABEL = 'backup model (Qwen3.5-4B on CPU)';

function readPrimary(file = SERVER_JSON) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { base: String(j.base_url || 'http://127.0.0.1:18434/v1').replace(/\/+$/, ''), key: j.api_key || '' };
  } catch { return { base: 'http://127.0.0.1:18434/v1', key: '' }; }
}

/** Pure decision. primary: {up, status, id}; renderRunning: bool|null; backupUp: bool. */
function decide({ primary, renderRunning, backupUp, force = '' }) {
  if (force === 'primary') return { target: 'primary', reason: 'forced (CC_LLM_ROUTE=primary)' };
  if (force === 'backup') return backupUp ? { target: 'backup', reason: 'forced (CC_LLM_ROUTE=backup)' } : { target: 'primary', reason: 'forced backup, but the backup is not answering' };
  let why = null;
  if (!primary || !primary.up) why = 'the 27B router is not answering';
  else if (primary.status && primary.status !== 'loaded') why = 'the 27B is ' + primary.status + ' (GPU guard unloaded it)';
  else if (renderRunning) why = 'a ComfyUI render holds the GPU';
  if (!why) return { target: 'primary', reason: '27B loaded and the GPU has no render' };
  if (!backupUp) return { target: 'primary', reason: why + ', but the backup model is not answering' };
  return { target: 'backup', reason: why };
}

/** The local model picked in the top bar. Read from its file, so Studio IQ's own process follows it too. */
function pickedModel(file = null) {
  try { file = file || path.join(process.env.CC_DATA_DIR || require('./paths.cjs').DATA_DIR, 'chat-model.json'); return String(JSON.parse(fs.readFileSync(file, 'utf8')).local || '') || null; } catch { return null; }
}
const NO_MODEL = 'No chat model is running on this PC. Set one up with the chat button at the top.';

function createLlmRoute({ serverJson = SERVER_JSON, backupBase = BACKUP_BASE, comfyUrl = require('./comfy-address.cjs').BASE, fetchImpl = globalThis.fetch, cacheMs = 3000, now = () => Date.now(), env = process.env, ollama = null, picked = pickedModel, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), waitMs = 45 * 60000, freeMb = () => require('./llm-guard.cjs').nvidiaFree(), starter = undefined } = {}) {
  if (starter === undefined) starter = fetchImpl === globalThis.fetch ? require('./service-control.cjs').onDemand() : null; // fakes never start anything
  const oll = ollama || require('./ollama.cjs').createOllama({ fetchImpl });
  let cache = { at: -Infinity, v: null };
  async function getJson(url, headers, ms) {
    const r = await fetchImpl(url, { headers, signal: AbortSignal.timeout(ms) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }
  async function probePrimary() {
    const { base, key } = readPrimary(serverJson);
    try {
      const d = await getJson(base + '/models', key ? { authorization: 'Bearer ' + key } : {}, 3000);
      const list = (d && d.data) || [];
      // Prefer the model that is loaded; a multi-model router lists the rest as unloaded.
      const m = list.find((x) => x && x.status && x.status.value === 'loaded') || list[0];
      if (!m) return { up: true, status: 'none', id: null, base, key };
      return { up: true, status: m.status && m.status.value ? m.status.value : 'loaded', id: m.id, base, key };
    } catch { return { up: false, status: null, id: null, base, key }; }
  }
  async function probeRender() {
    let own = null;
    try { const q = await getJson(comfyUrl + '/queue', {}, 2500); own = Array.isArray(q.queue_running) && q.queue_running.length > 0; } catch { own = null; }
    return own || (await require('./outside-gpu.cjs').outsideBusy({ fetchImpl })) || own; // Comfy Desktop shares the card
  }
  async function probeBackup() {
    try { const r = await fetchImpl(backupBase.replace(/\/v1$/, '') + '/health', { signal: AbortSignal.timeout(2000) }); return r.ok; } catch { return false; }
  }
  /** The Ollama answer route, or null when Ollama is not running or has no chat model. */
  async function fromOllama({ model = null, signal = null, onWait = null } = {}) {
    const list = await oll.models();
    if (!list || !list.length) { if (model) throw new Error(NO_MODEL); return null; }
    const want = model || picked() || require('./chat-models.cjs').DEFAULT_LOCAL;
    let m = list.find((x) => x.name === want) || (model ? null : list.find((x) => x.tools) || list[0]);
    if (!m) throw new Error('That chat model is not on this PC any more. Pick another one at the top.');
    const twin = oll.inMemoryFor ? await oll.inMemoryFor(m.name) : null; // the same model under another name is up: use it
    if (twin) m = list.find((x) => x.name === twin) || m;
    const inMemory = async () => (await oll.loaded().catch(() => [])).some((x) => x.name === m.name);
    if (!(await inMemory())) {
      const t0 = now(); let told = false;
      while (require('./ollama.cjs').claimed() || (await probeRender())) {
        if (signal && signal.aborted) throw Object.assign(new Error('Stopped.'), { stopped: true });
        if (now() - t0 > waitMs) throw new Error('A render is still using the graphics card. Ask again when it is done.');
        if (onWait && !told) { told = true; onWait('Waiting for the render to finish'); }
        await sleep(2000);
      }
      if (told && onWait) onWait('');
      // ComfyUI keeps its last model in memory while idle. The chat model needs that room, or it runs many times slower.
      const free = await freeMb().catch(() => null);
      if (free != null && free < 26000) { try { await fetchImpl(comfyUrl + '/free', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(5000) }); await sleep(1500); } catch { /* ComfyUI is closed */ } }
    }
    const { localLabel } = require('./chat-models.cjs');
    return { target: 'ollama', reason: 'picked in the top bar', backup: false, base: oll.base + '/v1', key: '', model: m.name, label: localLabel(m.name), tools: m.tools, extra: { reasoning_effort: 'none' } };
  }
  const stoppable = (p, signal) => (!signal ? p : new Promise((resolve, reject) => {
    const stop = () => reject(Object.assign(new Error('Stopped.'), { stopped: true }));
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  }));
  /**
   * The local model that would answer now. Only looks: loads, pulls and starts nothing.
   * model: the one the top bar names now, when it is not the saved pick.
   * -> { up, by: 'ollama' | 'router' | 'backup' | null, id, label, inMemory, ollamaUp }
   */
  async function answering({ model = null } = {}) {
    const list = await Promise.resolve(oll.models()).catch(() => null), ollamaUp = !!list;
    if (list && list.length) {
      const m = list.find((x) => x.name === (model || picked() || require('./chat-models.cjs').DEFAULT_LOCAL)) || list.find((x) => x.tools) || list[0];
      // The same model under another name counts as awake: pick() uses that one.
      const inMemory = oll.inMemoryFor ? !!(await oll.inMemoryFor(m.name).catch(() => null)) : (await Promise.resolve(oll.loaded()).catch(() => [])).some((x) => x.name === m.name);
      return { up: true, by: 'ollama', id: m.name, label: require('./chat-models.cjs').localLabel(m.name), inMemory, ollamaUp };
    }
    const [p, b] = await Promise.all([probePrimary(), probeBackup()]);
    if (p.up && p.id) return { up: true, by: 'router', id: p.id, label: p.id, inMemory: p.status === 'loaded', ollamaUp };
    if (b) return { up: true, by: 'backup', id: BACKUP_MODEL, label: BACKUP_LABEL, inMemory: true, ollamaUp };
    return { up: false, by: null, id: null, label: '', inMemory: false, ollamaUp };
  }
  /** -> {target, reason, base, key, model, label, backup:boolean, extra?} (cached cacheMs). opts: {fresh, model, signal, onWait} */
  async function pick({ fresh = false, model = null, signal = null, onWait = null } = {}) {
    if (!env.CC_LLM_ROUTE) { const o = await fromOllama({ model, signal, onWait }); if (o) return o; }
    if (!fresh && cache.v && now() - cache.at < cacheMs) return cache.v;
    const [primary, renderRunning, up] = await Promise.all([probePrimary(), probeRender(), probeBackup()]);
    const force = String(env.CC_LLM_ROUTE || '').toLowerCase(); let backupUp = up;
    // The backup would answer this one but it is resting: start it now.
    if (!backupUp && starter && decide({ primary, renderRunning, backupUp: true, force }).target === 'backup') {
      if (onWait) onWait('Starting the backup chat model');
      const r = await stoppable(starter.ensure('backup'), signal);
      backupUp = !!(r && r.ok);
      if (onWait) onWait('');
    }
    const d = decide({ primary, renderRunning, backupUp, force });
    if (!(primary.up && primary.id) && !backupUp) throw new Error(NO_MODEL);
    const v = d.target === 'backup'
      ? { ...d, backup: true, base: backupBase, key: '', model: BACKUP_MODEL, label: BACKUP_LABEL }
      : { ...d, backup: false, base: primary.base, key: primary.key, model: primary.id || 'local', label: primary.id || 'local' };
    cache = { at: now(), v };
    return v;
  }
  return { pick, answering, probePrimary, probeRender, probeBackup };
}

module.exports = { createLlmRoute, SERVER_JSON, decide, pickedModel, NO_MODEL, readPrimary, BACKUP_BASE, BACKUP_PORT, BACKUP_MODEL, BACKUP_LABEL };
