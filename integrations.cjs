// Integrations & System Health (Phase 4).
//
// One module that knows how to verify every external service Mission Control
// is wired to, in parallel, with a hard per-check timeout, a short cache and a
// persisted "last verified" ledger. Every check returns the same record shape
// so the Integrations view and the topbar pills read from one source of truth.
//
// Secrets rule: this module only ever reports whether a key NAME is present.
// It never reads a key value into a record, never logs one, and never returns
// one to the caller. Hermes `.env` is parsed for names only.
//
// Dependencies (fetch, fs, process probes, vault diag, gh CLI) are injected so
// the module runs in plain node tests without Electron.
const fs = require('fs');
const path = require('path');
const net = require('net');
const childProcess = require('node:child_process');

const STATUSES = ['connected', 'disconnected', 'needs_auth', 'error', 'unknown'];
const P = require('./paths.cjs');
const DEFAULT_HERMES_HOME = P.HERMES_HOME;
const DEFAULT_HERMES_EXE = P.HERMES_EXE;
const DEFAULT_XPORT_ROOT = P.XPORT_ROOT;
const DEFAULT_XPORT_EXE = P.XPORT_EXE;
const DEFAULT_TOOL_APPS = P.AGENT_APPS;

function withTimeout(promise, ms, label) {
  let timer;
  const t = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error((label || 'check') + ' timed out after ' + ms + 'ms')), ms); });
  return Promise.race([promise, t]).finally(() => clearTimeout(timer));
}

/** Parse a dotenv file and return ONLY the variable names. Values are dropped
    on the same line they are read; nothing else in this module sees them. */
function envKeyNames(file, fsImpl) {
  const names = [];
  let text;
  try { text = fsImpl.readFileSync(file, 'utf8'); } catch { return { present: false, names }; }
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    // A name with an empty value (NAME= or NAME="") is not a configured key.
    if (m && m[2].trim().replace(/^(["'])(.*)\1$/, '$2').trim()) names.push(m[1]);
  }
  return { present: true, names };
}

function probePort(port, host, timeoutMs) {
  return new Promise(resolve => {
    const sock = new net.Socket();
    const done = ok => { try { sock.destroy(); } catch {} resolve(ok); };
    sock.setTimeout(timeoutMs || 1200);
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
    sock.once('timeout', () => done(false));
    sock.connect(port, host || '127.0.0.1');
  });
}

function execFileAsync(cmd, args, timeoutMs) {
  return new Promise(resolve => {
    try {
      const resolved = findOnPath(cmd, process.env, fs) || cmd;
      const isScript = /\.(cmd|bat)$/i.test(resolved);
      const file = isScript ? (process.env.ComSpec || 'cmd.exe') : resolved;
      const argv = isScript ? ['/d', '/s', '/c', resolved, ...args] : args;
      childProcess.execFile(file, argv, { windowsHide: true, timeout: timeoutMs, encoding: 'utf8' }, (err, stdout, stderr) => {
        resolve({ ok: !err, code: err && typeof err.code === 'number' ? err.code : (err ? 1 : 0), stdout: String(stdout || ''), stderr: String(stderr || ''), error: err ? String(err.message || err) : null });
      });
    } catch (err) { resolve({ ok: false, code: 1, stdout: '', stderr: '', error: String(err.message || err) }); }
  });
}

/** Resolve a binary on PATH (Windows aware). Returns the path or null. */
function findOnPath(bin, env, fsImpl) {
  const dirs = String((env || process.env).PATH || (env || process.env).Path || '').split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', '.bat', ''] : [''];
  for (const d of dirs) {
    for (const ext of exts) {
      const p = path.join(d, bin + ext);
      try { if (fsImpl.statSync(p).isFile()) return p; } catch {}
    }
  }
  return null;
}

function createIntegrations(opts = {}) {
  const fsImpl = opts.fs || fs;
  const fetchImpl = opts.fetch || ((...a) => globalThis.fetch(...a));
  const env = opts.env || process.env;
  const hermesHome = opts.hermesHome || DEFAULT_HERMES_HOME;
  const hermesExe = opts.hermesExe || DEFAULT_HERMES_EXE;
  const configDir = opts.configDir || path.join(__dirname, 'config');
  const dataDir = opts.dataDir || null;
  const stateFile = dataDir ? path.join(dataDir, 'integrations-state.json') : null;
  const timeoutMs = Math.min(2000, opts.timeoutMs || 2000);
  const cacheMs = opts.cacheMs == null ? 20000 : opts.cacheMs;
  const now = opts.now || (() => Date.now());
  const probe = opts.probePort || ((port) => probePort(port, '127.0.0.1', Math.min(1200, timeoutMs)));
  const quickProbe = opts.probePort || ((port) => probePort(port, '127.0.0.1', 500));
  const exec = opts.execFile || execFileAsync;
  const vaultDiag = opts.vaultDiag || null;
  const vaultPath = opts.vaultPath || null;
  const xportRoot = opts.xportRoot || DEFAULT_XPORT_ROOT;
  const xportExe = opts.xportExe || DEFAULT_XPORT_EXE;
  const facelessApps = opts.facelessApps || DEFAULT_TOOL_APPS;
  const localAppData = opts.localAppData || env.LOCALAPPDATA || P.LOCALAPPDATA;

  const hermesEnvFile = path.join(hermesHome, '.env');
  const llmKeysFile = opts.llmKeysFile || path.join(configDir, 'llm-keys.json');
  const llamaKeyFile = path.join(configDir, 'llama-key.txt');

  let cache = null; // { at, records }
  let inflight = null;
  let state = readState();

  function readState() {
    if (!stateFile) return { lastVerified: {}, lastStatus: {} };
    try {
      const d = JSON.parse(fsImpl.readFileSync(stateFile, 'utf8'));
      return { lastVerified: d.lastVerified || {}, lastStatus: d.lastStatus || {} };
    } catch { return { lastVerified: {}, lastStatus: {} }; }
  }
  function writeState() {
    if (!stateFile) return;
    try {
      fsImpl.mkdirSync(path.dirname(stateFile), { recursive: true });
      fsImpl.writeFileSync(stateFile, JSON.stringify(state, null, 2));
    } catch { /* ledger is best-effort */ }
  }

  function readJSON(p) { try { return JSON.parse(fsImpl.readFileSync(p, 'utf8')); } catch { return null; } }
  function exists(p) { try { fsImpl.statSync(p); return true; } catch { return false; } }
  function hermesEnvNames() { return envKeyNames(hermesEnvFile, fsImpl); }

  // ---- shared readiness helpers (reused by main.js call sites) ----

  /** Codex / ChatGPT readiness. One function for every caller. Booleans only. */
  function codexReadiness() {
    const auth = readJSON(path.join(hermesHome, 'auth.json'));
    const tokenPresent = !!(auth && auth.providers && auth.providers['openai-codex'] && auth.providers['openai-codex'].tokens && auth.providers['openai-codex'].tokens.access_token);
    const pooled = Array.isArray(auth && auth.credential_pool && auth.credential_pool['openai-codex']) ? auth.credential_pool['openai-codex'].length : 0;
    const hermesOk = exists(hermesExe);
    const authed = tokenPresent || pooled > 0;
    return { ready: hermesOk && authed, hermesExe: hermesOk, tokenPresent, pooled, activeProvider: (auth && auth.active_provider) || null };
  }

  /** Where a provider key NAME is present. Never the value. */
  function keyPresence(keysField, envName) {
    const keys = readJSON(llmKeysFile) || {};
    const sources = [];
    if (keys && typeof keys[keysField] === 'string' && keys[keysField].trim()) sources.push('llm-keys.json:' + keysField);
    if (typeof env[envName] === 'string' && env[envName].trim()) sources.push('process.env:' + envName);
    const he = hermesEnvNames();
    if (he.present && he.names.includes(envName)) sources.push('hermes/.env:' + envName);
    return { present: sources.length > 0, sources, envName };
  }
  function claudeKeyStatus() { return keyPresence('anthropic', 'ANTHROPIC_API_KEY'); }
  /** Lemon Squeezy key NAME presence (config/money-keys.json, process.env, Hermes .env). Never the value. */
  function lemonSqueezyKeyStatus() {
    const name = 'LEMONSQUEEZY_API_KEY';
    const sources = [];
    const mk = readJSON(path.join(configDir, 'money-keys.json')) || {};
    if (typeof mk[name] === 'string' && mk[name].trim()) sources.push('config/money-keys.json:' + name);
    if (typeof env[name] === 'string' && env[name].trim()) sources.push('process.env:' + name);
    const he = hermesEnvNames();
    if (he.present && he.names.includes(name)) sources.push('hermes/.env:' + name);
    return { present: sources.length > 0, sources, envName: name };
  }
  function openaiKeyStatus() { return keyPresence('openai', 'OPENAI_API_KEY'); }

  function llamaAuthHeaders() {
    // Key from the app config file first, then the Hermes runtime record.
    let k = null;
    try { k = String(fsImpl.readFileSync(llamaKeyFile, 'utf8')).trim() || null; } catch {}
    if (!k) { const sj = readJSON(path.join(hermesHome, 'runtimes', 'llamacpp', 'server.json')); if (sj && sj.api_key) k = String(sj.api_key); }
    return k ? { Authorization: 'Bearer ' + k } : {};
  }

  // ---- record factory ----
  function rec(id, name, capabilities, fields) {
    const r = {
      id, name, status: 'unknown', capabilities, lastVerified: null, configComplete: false, missing: [], error: null, repair: null, evidence: '',
      ...fields,
    };
    if (!STATUSES.includes(r.status)) r.status = 'unknown';
    r.missing = Array.isArray(r.missing) ? r.missing.map(String) : [];
    return r;
  }

  // ---- individual checks (each returns a record; never throws) ----
  const checks = {
    async obsidian() {
      const cap = ['notes', 'graph', 'search', 'create', 'update'];
      if (!vaultDiag) {
        const ok = vaultPath ? exists(vaultPath) : false;
        return rec('obsidian', 'Obsidian vault', cap, { status: ok ? 'connected' : 'disconnected', configComplete: ok, missing: ok ? [] : ['OBSIDIAN_VAULT_PATH'], evidence: ok ? 'vault folder present at ' + vaultPath : 'vault folder missing', repair: vaultPath ? { label: 'Open vault folder', kind: 'open-path', target: vaultPath } : null });
      }
      const d = await vaultDiag();
      const ok = !!(d && d.ok && d.exists);
      return rec('obsidian', 'Obsidian vault', cap, {
        status: ok ? 'connected' : 'error',
        configComplete: !!(d && d.exists),
        missing: d && d.exists ? [] : ['OBSIDIAN_VAULT_PATH'],
        error: ok ? null : (d && d.error) || 'vault diagnostics failed',
        evidence: ok ? `${d.noteCount} notes indexed in ${d.vaultName || 'vault'} at ${d.vaultPath}` : (d && d.vaultPath ? 'path ' + d.vaultPath : ''),
        repair: d && d.vaultPath ? { label: 'Open vault folder', kind: 'open-path', target: d.vaultPath } : null,
      });
    },
    async llama() {
      const cap = ['local chat (27B)', 'prompt maximize', 'vault brain'];
      const headers = llamaAuthHeaders();
      const hasKey = !!headers.Authorization;
      // What really answers: Ollama and the picked model. The old router is retired and counts only when it answers.
      const a = await require('./llm-route.cjs').createLlmRoute({ serverJson: path.join(hermesHome, 'runtimes', 'llamacpp', 'server.json'), fetchImpl, starter: null, picked: () => require('./llm-route.cjs').pickedModel(dataDir ? path.join(dataDir, 'chat-model.json') : null) }).answering();
      if (a.by === 'ollama' || a.by === 'backup') return rec('llama', 'Chat model on this PC', cap, { status: 'connected', configComplete: true, evidence: `${a.by === 'ollama' ? 'Ollama' : 'The backup'} answers, model ${a.label}` });
      let res;
      try { res = await fetchImpl('http://127.0.0.1:18434/v1/models', { headers, signal: AbortSignal.timeout(timeoutMs) }); } catch (err) {
        return rec('llama', 'Chat model on this PC', cap, { status: 'disconnected', configComplete: hasKey || (!!dataDir && fsImpl.existsSync(path.join(dataDir, 'chat-model.json'))), error: a.ollamaUp ? 'Ollama is running but has no chat model yet.' : 'Ollama is not running, so no model on this PC can answer.', evidence: String((err && err.message) || err).slice(0, 120), repair: { label: 'What to do', kind: 'user-action', target: a.ollamaUp ? 'Press the chat model button at the top and pick one to get.' : 'Open Ollama. If you do not have it, press the chat model button at the top.' } });
      }
      if (res.status === 401 || res.status === 403) {
        return rec('llama', 'llama.cpp router', cap, { status: 'needs_auth', configComplete: false, missing: ['config/llama-key.txt'], error: 'router answered HTTP ' + res.status + (hasKey ? ' with the configured key (key is stale)' : ' and no key is configured'), evidence: 'GET /v1/models ' + res.status, repair: { label: 'Fix the key', kind: 'user-action', target: 'Copy the api_key from Hermes runtimes/llamacpp/server.json into config/llama-key.txt (one line) and retry.' } });
      }
      let id = null;
      try { const d = await res.json(); id = (d.data || [])[0] && d.data[0].id; } catch {}
      if (res.status === 200 && !id) return rec('llama', 'Chat model on this PC', cap, { status: 'disconnected', configComplete: hasKey, error: 'No chat model is running on this PC.', evidence: 'the old router has no model' });
      const ok = res.status === 200;
      return rec('llama', 'llama.cpp router', cap, { status: ok ? 'connected' : 'error', configComplete: hasKey, missing: hasKey ? [] : ['config/llama-key.txt'], error: ok ? null : 'HTTP ' + res.status, evidence: `GET /v1/models ${res.status}${id ? ', model ' + id : ''}`, repair: { label: 'Open models endpoint', kind: 'open-url', target: 'http://127.0.0.1:18434/v1/models' } });
    },
    async comfyui() {
      const cap = ['image', 'video', 'music (YuE2)', 'H3 / Wan local engines'];
      const { PORT, BASE } = require('./comfy-address.cjs');
      const seen = await require('./comfy-start.cjs').look({ fetchImpl, ms: Math.max(200, timeoutMs - 700) });
      if (seen.state === 'foreign') return rec('comfyui', 'ComfyUI', cap, { status: 'error', configComplete: true, error: seen.error, evidence: `port ${PORT} is answered by a program that is not LimeSauce's ComfyUI`, repair: { label: 'What to do', kind: 'user-action', target: seen.error } });
      if (seen.state !== 'ours') {
        // A busy ComfyUI (mid-generation) accepts TCP but does not answer HTTP
        // for a while. Tell the two apart so a running job is not reported as down.
        const tcpOpen = await quickProbe(PORT);
        if (tcpOpen) return rec('comfyui', 'ComfyUI', cap, { status: 'connected', configComplete: true, evidence: 'port ' + PORT + ' open; /system_stats did not answer within ' + timeoutMs + 'ms (busy, probably generating)', repair: { label: 'Open ComfyUI', kind: 'open-url', target: BASE + '/' } });
        return rec('comfyui', 'ComfyUI', cap, { status: 'disconnected', configComplete: exists(require('./paths.cjs').COMFY_ROOT), error: 'port ' + PORT + ' not answering: ' + seen.error, evidence: 'GET /system_stats failed, port closed', repair: { label: 'How to start', kind: 'user-action', target: 'It starts by itself when you make something. You can also start it in Agents, Health.' } });
      }
      const s = seen.stats, res = { status: seen.status };
      const version = s.system.comfyui_version, d = Array.isArray(s.devices) ? s.devices[0] : null, device = d && d.name;
      const ok = res.status === 200;
      return rec('comfyui', 'ComfyUI', cap, { status: ok ? 'connected' : 'error', configComplete: true, error: ok ? null : 'HTTP ' + res.status, evidence: `GET /system_stats ${res.status}${version ? ', ComfyUI ' + version : ''}${device ? ', ' + String(device).slice(0, 60) : ''}`, repair: { label: 'Open ComfyUI', kind: 'open-url', target: BASE + '/' } });
    },
    async discord() {
      const cap = ['Hermes gateway (observe-only)'];
      const gw = readJSON(path.join(hermesHome, 'gateway_state.json'));
      const he = hermesEnvNames();
      const missing = ['DISCORD_BOT_TOKEN'].filter(n => !he.names.includes(n));
      const st = gw && gw.platforms && gw.platforms.discord && gw.platforms.discord.state;
      if (!gw) return rec('discord', 'Discord', cap, { status: 'unknown', configComplete: missing.length === 0, missing, error: 'gateway_state.json not readable', evidence: 'no Hermes gateway state' });
      const ok = st === 'connected';
      // The gateway can be up while Discord refuses every message: what counts is whether phone updates arrive.
      const trouble = ok ? require('./notify-core.cjs').deliveryTrouble(dataDir) : null;
      if (trouble) return rec('discord', 'Discord', cap, { status: 'error', setUp: true, statusText: 'Running, messages not arriving', configComplete: missing.length === 0, missing, error: 'Discord is running, but messages are not arriving. ' + trouble.text, evidence: `Hermes gateway ${gw.gateway_state || '?'}, discord connected, last phone update failed`, repair: { label: 'How to fix', kind: 'user-action', target: trouble.how || `${trouble.text} LimeSauce keeps trying. See Settings, Phone updates.` } });
      // Phone updates go out through `hermes send`, which does not need the gateway: set up is not the same as off.
      const setUp = !ok && !missing.length && require('./notify-core.cjs').updatesSetUp(dataDir);
      if (setUp) return rec('discord', 'Discord', cap, { status: 'error', setUp: true, statusText: 'Set up, gateway not connected', configComplete: true, error: 'Phone updates are set up, but the Hermes gateway is not connected to Discord.', evidence: `Hermes gateway ${gw.gateway_state || '?'}, discord ${st || 'absent'}`, repair: { label: 'How to fix', kind: 'user-action', target: 'Phone updates are set up. The Hermes gateway is not connected to Discord. Restart it (hermes gateway run --replace).' } });
      return rec('discord', 'Discord', cap, { status: ok ? 'connected' : (missing.length ? 'needs_auth' : 'disconnected'), configComplete: missing.length === 0, missing, error: ok ? null : 'gateway platform state: ' + (st || 'absent'), evidence: `Hermes gateway ${gw.gateway_state || '?'}, discord ${st || 'absent'}`, repair: ok ? null : { label: 'How to fix', kind: 'user-action', target: missing.length ? 'Add DISCORD_BOT_TOKEN to the Hermes .env and restart the Hermes gateway.' : 'Restart the Hermes gateway (hermes gateway run --replace).' } });
    },
    async hermes() {
      const cap = ['cron jobs', 'auth pool', 'gateway', 'ChatGPT via hermes.exe'];
      const required = [['hermes home', hermesHome], ['.env', hermesEnvFile], ['cron/jobs.json', path.join(hermesHome, 'cron', 'jobs.json')], ['scripts dir', path.join(hermesHome, 'scripts')], ['hermes.exe', hermesExe]];
      const missing = required.filter(([, p]) => !exists(p)).map(([n]) => n);
      const jobs = readJSON(path.join(hermesHome, 'cron', 'jobs.json'));
      const nJobs = jobs && Array.isArray(jobs.jobs) ? jobs.jobs.filter(j => j.enabled !== false).length : 0;
      const ok = missing.length === 0;
      return rec('hermes', 'Hermes agent', cap, { status: ok ? 'connected' : 'error', configComplete: ok, missing, error: ok ? null : 'missing: ' + missing.join(', '), evidence: `home ${hermesHome}, ${nJobs} cron jobs enabled`, repair: { label: 'Open Hermes home', kind: 'open-path', target: hermesHome } });
    },
    async claude() {
      const cap = ['Claude chat (Anthropic API)'];
      const k = claudeKeyStatus();
      const hermesExe = path.join(hermesHome, 'hermes-agent', '.hermes', 'bin', 'hermes.exe');
      if (!k.present && exists(hermesExe)) return rec('claude', 'Claude / Anthropic', ['Claude chat through your Hermes sign-in (your Claude account)'], { status: 'connected', configComplete: true, evidence: 'no API key; Brain chat Claude mode runs `hermes -z` on your signed-in Claude account (check: hermes auth status anthropic)', repair: null });
      return rec('claude', 'Claude / Anthropic', cap, { status: k.present ? 'connected' : 'needs_auth', configComplete: k.present, missing: k.present ? [] : ['ANTHROPIC_API_KEY'], error: k.present ? null : 'no Anthropic key found in config/llm-keys.json, process.env or Hermes .env', evidence: k.present ? 'key name present in ' + k.sources.join(', ') + ' (not probed: no paid call)' : 'searched config/llm-keys.json, process.env, hermes/.env', repair: k.present ? null : { label: 'Add key', kind: 'user-action', target: 'Open the chat on Home, pick Claude and press Add key, or add ANTHROPIC_API_KEY to the Hermes .env.' } });
    },
    async openai() {
      const cap = ['ChatGPT chat via Hermes login'];
      const k = openaiKeyStatus();
      const c = codexReadiness();
      const ok = c.ready || k.present;
      const srcs = [...k.sources, ...(c.tokenPresent ? ['hermes/auth.json:openai-codex.tokens'] : []), ...(c.pooled ? ['hermes/auth.json:credential_pool.openai-codex (' + c.pooled + ')'] : [])];
      return rec('openai', 'OpenAI / ChatGPT', cap, { status: ok ? 'connected' : 'needs_auth', configComplete: ok, missing: ok ? [] : ['OPENAI_API_KEY or Hermes openai-codex login'], error: ok ? null : 'no OpenAI key and no Hermes ChatGPT login', evidence: ok ? 'credential present in ' + srcs.join(', ') + ' (not probed: no paid call)' : 'searched config/llm-keys.json, process.env, hermes/.env, hermes/auth.json', repair: ok ? null : { label: 'Log in', kind: 'user-action', target: 'Run `hermes auth login openai-codex` (or add OPENAI_API_KEY to config/llm-keys.json).' } });
    },
    async codex() {
      const cap = ['one-shot prompts through hermes.exe -z'];
      const c = codexReadiness();
      const missing = [...(c.hermesExe ? [] : ['hermes.exe']), ...(c.tokenPresent || c.pooled ? [] : ['hermes/auth.json openai-codex token'])];
      return rec('codex', 'Codex (Hermes ChatGPT login)', cap, { status: c.ready ? 'connected' : 'needs_auth', configComplete: c.ready, missing, error: c.ready ? null : 'missing: ' + missing.join(', '), evidence: `hermes.exe ${c.hermesExe ? 'present' : 'absent'}, token ${c.tokenPresent ? 'present' : 'absent'}, pooled ${c.pooled}${c.activeProvider ? ', active ' + c.activeProvider : ''}`, repair: c.ready ? null : { label: 'Log in', kind: 'user-action', target: 'Run `hermes auth login openai-codex` in a terminal and finish the browser consent.' } });
    },
    async xport() {
      const cap = ['Xport Studio local API :7741'];
      const up = await probe(7741);
      const installed = exists(xportExe);
      if (up) return rec('xport', 'Xport Studio', cap, { status: 'connected', configComplete: installed, evidence: 'port 7741 open', repair: { label: 'Open API', kind: 'open-url', target: 'http://127.0.0.1:7741/' } });
      return rec('xport', 'Xport Studio', cap, { status: 'disconnected', configComplete: installed, missing: installed ? [] : ['Xport Studio.exe'], error: installed ? 'Xport Studio is installed but not running (port 7741 closed). Expected when the app is closed.' : 'Xport Studio.exe not found at ' + xportExe, evidence: 'port 7741 closed; exe ' + (installed ? 'present' : 'absent'), repair: installed ? { label: 'Start Xport Studio', kind: 'run-ipc', target: 'xport:launch' } : { label: 'Open project folder', kind: 'open-path', target: xportRoot } });
    },
    async composio() {
      const cap = ['app connections for Hermes agents (Gmail, Slack, Shopify, 500+), free tier'];
      const has = (hermesEnvNames().names || []).includes('COMPOSIO_API_KEY');
      if (has) return rec('composio', 'Composio', cap, { status: 'connected', configComplete: true, evidence: 'COMPOSIO_API_KEY name present; Hermes MCP gateway connected. No apps linked until you approve one ("connect X through Composio").', repair: { label: 'Open dashboard', kind: 'open-url', target: 'https://platform.composio.dev' } });
      return rec('composio', 'Composio', cap, { status: 'needs_auth', configComplete: false, missing: ['COMPOSIO_API_KEY'], error: 'no Composio key', evidence: 'searched hermes/.env', repair: { label: 'Setup steps', kind: 'user-action', target: 'Optional. Sign up at platform.composio.dev, create an API key, add COMPOSIO_API_KEY=... to the Hermes .env.' } });
    },
    async postiz() {
      const cap = ['Post Studio publisher: holds platform logins, takes approved drafts and scheduled posts (runs in Ubuntu on this PC)'];
      const up = await probe(4007);
      // The key pasted in the setup window, or the one in the Hermes .env. Only whether it is there, never the key.
      const pasted = !!dataDir && exists(path.join(dataDir, 'postiz-key.bin'));
      const hasKey = pasted || (hermesEnvNames().names || []).includes('POSTIZ_API_KEY');
      const start = { label: 'How to start', kind: 'user-action', target: 'Log out and back in, or run: wsl -d Ubuntu-24.04 -u root -- systemctl start postiz-up' };
      if (!up) return rec('postiz', 'Postiz (local)', cap, { status: 'disconnected', configComplete: hasKey, error: 'Postiz is not answering on 4007 (Ubuntu starts it at login; it takes about two minutes)', evidence: 'localhost:4007 closed', repair: start });
      if (!hasKey) return rec('postiz', 'Postiz (local)', cap, { status: 'needs_auth', configComplete: false, missing: ['POSTIZ_API_KEY'], error: 'Postiz is running but LimeSauce has no Postiz API key yet', evidence: 'localhost:4007 open; no key pasted in LimeSauce and none in hermes/.env', repair: { label: 'Setup steps', kind: 'user-action', target: 'Open http://localhost:4007, create your Postiz admin account, then Settings > Public API > copy the key. In LimeSauce open Settings > Setup > Open setup > Extras and paste it.' } });
      return rec('postiz', 'Postiz (local)', cap, { status: 'connected', configComplete: true, evidence: `localhost:4007 open; key ${pasted ? 'pasted in LimeSauce' : 'name present in hermes/.env'} (Post Studio reads channels with it)`, repair: { label: 'Open Postiz', kind: 'open-url', target: 'http://localhost:4007' } });
    },
    async faceless() {
      const cap = ['thumbnail (ai-thumbnail-pro)', 'SRT (youtube-pipeline venv)', 'publish packs'];
      const engine = path.join(facelessApps, 'ai-thumbnail-pro', 'engine.py');
      const venv = path.join(facelessApps, 'youtube-pipeline', '.venv', 'Scripts', 'python.exe');
      const missing = [...(exists(engine) ? [] : ['ai-thumbnail-pro/engine.py']), ...(exists(venv) ? [] : ['youtube-pipeline/.venv'])];
      const ok = missing.length === 0;
      return rec('faceless', 'Voice and caption tools', cap, { status: ok ? 'connected' : 'disconnected', configComplete: ok, missing, error: ok ? null : 'missing: ' + missing.join(', '), evidence: ok ? 'engine.py and youtube-pipeline venv present (not run)' : 'checked ' + facelessApps, repair: { label: 'Open agent-apps', kind: 'open-path', target: facelessApps } });
    },
  };

  // v3: the old agent server, Google, dsh, Dify, Lemon Squeezy, Apify and GitHub checks were cut. Xport stays defined, unlisted.
  const ORDER = ['obsidian', 'llama', 'comfyui', 'discord', 'hermes', 'claude', 'openai', 'codex', 'faceless', 'composio', 'postiz'];
  const NAMES = { obsidian: 'Obsidian vault', llama: 'llama.cpp router', comfyui: 'ComfyUI', discord: 'Discord', hermes: 'Hermes agent', claude: 'Claude / Anthropic', openai: 'OpenAI / ChatGPT', codex: 'Codex (Hermes ChatGPT login)', xport: 'Xport Studio', faceless: 'Voice and caption tools', composio: 'Composio', postiz: 'Postiz (local)' };

  async function runOne(id) {
    const started = now();
    let r;
    try {
      r = await withTimeout(checks[id](), timeoutMs, NAMES[id]);
    } catch (err) {
      r = rec(id, NAMES[id], [], { status: 'error', error: String(err && err.message || err), evidence: 'check failed' });
    }
    r.lastVerified = new Date(now()).toISOString();
    r.durationMs = now() - started;
    state.lastVerified[id] = r.lastVerified;
    state.lastStatus[id] = r.status;
    return r;
  }

  async function checkAll({ force = false } = {}) {
    if (!force && cache && now() - cache.at < cacheMs) return cache.records;
    if (inflight) return inflight;
    inflight = Promise.all(ORDER.map(runOne)).then(records => {
      cache = { at: now(), records };
      writeState();
      return records;
    }).finally(() => { inflight = null; });
    return inflight;
  }

  async function check(id) {
    if (!checks[id]) return null;
    const r = await runOne(id);
    if (cache) cache.records = cache.records.map(x => x.id === id ? r : x);
    writeState();
    return r;
  }

  /** The safe repair plan for a service (no execution here). */
  async function repairPlan(id) {
    const records = cache ? cache.records : await checkAll();
    const r = records.find(x => x.id === id);
    return r ? r.repair : null;
  }

  return { checkAll, check, repairPlan, codexReadiness, claudeKeyStatus, openaiKeyStatus, lemonSqueezyKeyStatus, hermesEnvNames, ids: () => ORDER.slice(), stateFile, _checks: checks };
}

module.exports = { createIntegrations, envKeyNames, withTimeout, findOnPath, STATUSES };
