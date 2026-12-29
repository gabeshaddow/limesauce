'use strict';
// Control > Health: per-service Start / Stop / Restart with Live / Off / Starting.
// - ComfyUI goes through comfy-start.cjs: it starts our own engine and stops nothing but our own engine.
// - For the rest, Start runs Hermes' own start-services.ps1 -Only <name> (it skips what is already up).
// - Stop ends the process listening on the service's port(s). Offered only for services LimeSauce can stop
//   safely: ComfyUI, OpenShorts and the CPU backup brain. The main 27B brain (Hermes' router), Studio IQ
//   (inside this app) and Postiz (WSL Docker) show status only.
// - Stop and Restart are refused while a LimeSauce job is running, so a render is never cut off.
const CONTROLS = {
  comfyui: { engine: true },
  openshorts: { only: 'openshorts', ports: [18744, 18745] },
  'backup-llm': { only: 'backup', ports: [18435] },
};
const START_WINDOW_MS = 3 * 60 * 1000;

/** The script that starts one person's own helpers, and only when it is on this PC. */
const starterFile = () => require('node:path').join(require('node:os').homedir(), 'AppData', 'Local', 'hermes', 'scripts', 'start-services.ps1');
const execRun = (file, args, { timeout = 60000 } = {}) => new Promise((resolve) => require('node:child_process').execFile(file, args, { windowsHide: true, timeout }, (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') })));
/** May this copy start a helper without a click? Never in a --fresh copy, a test or a proof run. */
const quietStarts = (env = process.env, argv = process.argv) => !env.CC_NO_FIND && !env.CC_PROOF && !env.NODE_TEST_CONTEXT && env.CC_NOTIFY !== 'off' && !require('./fresh-copy.cjs').folderFrom(argv);

/** Helpers that stay off until something needs them. */
const ON_DEMAND = {
  openshorts: { only: 'openshorts', url: 'http://127.0.0.1:18744/health', waitMs: 120000 }, // old clip jobs
  backup: { only: 'backup', url: 'http://127.0.0.1:18435/health', waitMs: 90000 }, // chat when Ollama cannot answer
};
/**
 * ensure(id) -> { ok, started?, error? }: starts a resting helper when it is off and waits until it answers.
 * Callers at the same time share one start. After a start that failed it does not try again for restMs.
 */
function createOnDemand({ ps1 = starterFile(), run = execRun, fetchImpl = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now(), exists = require('node:fs').existsSync, services = ON_DEMAND, restMs = 60000 } = {}) {
  const going = new Map(), failed = new Map();
  // An error answer or no answer in time means it is there but busy or still loading: a second one is never started.
  const look = async (s) => { try { return (await fetchImpl(s.url, { signal: AbortSignal.timeout(2500) })).ok ? 'up' : 'busy'; } catch (e) { return e && e.name === 'TimeoutError' ? 'busy' : 'off'; } };
  async function go(s) {
    const first = await look(s);
    if (first === 'up') return { ok: true };
    if (first === 'off') {
      if (!exists(ps1)) return { ok: false, error: 'The program that starts it is not on this PC.' };
      const r = await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-Only', s.only], { timeout: 60000, windowsHide: true });
      if (r.code !== 0 || /missing/i.test(r.stdout || '')) return { ok: false, error: 'It did not start.' };
    }
    const t0 = now();
    while (now() - t0 < s.waitMs) { if ((await look(s)) === 'up') return { ok: true, started: first === 'off' }; await sleep(1500); }
    return { ok: false, error: 'It did not answer in time.' };
  }
  function ensure(id) {
    const s = services[id];
    if (!s) return Promise.resolve({ ok: false, error: 'Unknown helper.' });
    if (going.has(id)) return going.get(id);
    const f = failed.get(id);
    if (f && now() - f.at < restMs) return Promise.resolve(f.r);
    const p = go(s).catch((e) => ({ ok: false, error: String((e && e.message) || e) })).then((r) => { if (r.ok) failed.delete(id); else failed.set(id, { at: now(), r }); return r; }).finally(() => going.delete(id));
    going.set(id, p);
    return p;
  }
  return { ensure };
}
let shared = null;
/** The app's own starter, or null where nothing may start by itself or the start script is not on this PC. */
const onDemand = () => (quietStarts() && require('node:fs').existsSync(starterFile()) ? (shared = shared || createOnDemand()) : null);

function stopScript(ports) {
  const list = ports.filter((p) => Number.isInteger(p) && p > 0 && p < 65536).join(',');
  return `$n=0; foreach($port in @(${list})){ $ids=(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue).OwningProcess | Sort-Object -Unique; foreach($i in $ids){ if($i -gt 4){ Stop-Process -Id $i -Force -ErrorAction SilentlyContinue; $n++ } } }; "stopped $n"`;
}

function createServiceControl({ ps1, run, busy = () => false, now = () => Date.now(), controls = CONTROLS, engine = require('./comfy-start.cjs') }) {
  const starting = new Map(); // id -> started at (ms)

  /** Decorate probe results with state and what each service allows. */
  function decorate(services) {
    return services.map((s) => {
      const c = controls[s.id] || null;
      const t = starting.get(s.id);
      if (s.up || (t !== undefined && now() - t > START_WINDOW_MS)) starting.delete(s.id);
      const state = s.up ? 'live' : starting.has(s.id) ? 'starting' : 'off';
      return { ...s, state, can: { start: !!c && !s.up && state !== 'starting', stop: !!c && s.up, restart: !!c && s.up } };
    });
  }

  async function start(id) {
    const c = controls[id];
    if (!c) return { ok: false, error: 'This service is started by Hermes, not from here.' };
    starting.set(id, now());
    if (c.engine) {
      const r = await engine.startComfy({ onFail: () => starting.delete(id) });
      return r.ok ? { ok: true, lines: [r.ready ? 'ComfyUI is running' : 'ComfyUI is starting'] } : { ok: false, error: r.error };
    }
    const r = await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-Only', c.only], { timeout: 60000, windowsHide: true });
    if (r.code !== 0) { starting.delete(id); return { ok: false, error: String(r.stderr || '').slice(0, 300) || 'start-services exited with code ' + r.code }; }
    return { ok: true, lines: String(r.stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 10) };
  }

  async function stop(id) {
    const c = controls[id];
    if (!c) return { ok: false, error: 'This service cannot be stopped from here.' };
    if (busy()) return { ok: false, error: 'A job is running. Stop or finish it first, so nothing is cut off.' };
    starting.delete(id);
    if (c.engine) {
      const r = await engine.stopComfy();
      return r.ok ? { ok: true, lines: [r.stopped ? 'ComfyUI stopped' : r.cancelledStart ? 'ComfyUI start was cancelled' : 'ComfyUI was not running'] } : r;
    }
    const r = await run('powershell.exe', ['-NoProfile', '-Command', stopScript(c.ports)], { timeout: 20000, windowsHide: true });
    if (r.code !== 0) return { ok: false, error: 'Could not stop it: ' + String(r.stderr || '').slice(0, 200) };
    return { ok: true, lines: [String(r.stdout || '').trim()] };
  }

  async function restart(id) {
    const s = await stop(id);
    if (!s.ok) return s;
    await new Promise((res) => setTimeout(res, 2000));
    return start(id);
  }

  return { decorate, start, stop, restart, act: (id, action) => (action === 'start' ? start(id) : action === 'stop' ? stop(id) : action === 'restart' ? restart(id) : Promise.resolve({ ok: false, error: 'Unknown action.' })) };
}

module.exports = { createServiceControl, createOnDemand, onDemand, quietStarts, starterFile, execRun, stopScript, CONTROLS };
