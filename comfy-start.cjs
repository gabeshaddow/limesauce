'use strict';
// ComfyUI does the picture and video work. Only Studio used to start it, so with ComfyUI closed every
// other tool (Upscale, Describe, Lyric backgrounds, the Editor's tools, Post) failed with "fetch failed".
// Now there is one starter for the whole app: whoever sends work first starts it, everyone else waits for
// that same start. A ComfyUI that is running but busy is left alone and never started twice.
//
// An answer on our port only counts when it comes from OUR install (look() reads the start command ComfyUI
// reports). Another ComfyUI has other models and add-ons, so work sent to it fails in confusing ways.
//
// ComfyUI can also go deaf on Windows: a dropped connection (WinError 64) closes its port while the program
// stays open. Nothing can reach it, and a new one quits because the deaf one still holds the database. So: a
// deaf ComfyUI this app started is closed and started again; someone else's is never touched, and ours starts
// beside it without the database (--disable-assets, which nothing here uses). The same goes for our install
// already running on another port (an outside starter uses 8188).
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { HOST, PORT, BASE } = require('./comfy-address.cjs');
const inTest = !!process.env.NODE_TEST_CONTEXT;

const FOREIGN = `Another program is using the spot LimeSauce's picture engine needs (port ${PORT}). Close that program, then try again.`;
const STOPPED = 'The picture engine was stopped.';

const clean = (p) => path.resolve(String(p || '')).replace(/\\/g, '/').toLowerCase();
const mainPy = (P) => clean(path.join(P.COMFY_ROOT, 'main.py'));
/** True when this start command runs our install's main.py. A relative path proves nothing: Comfy Desktop's is "ComfyUI\main.py" too. */
const runsOurs = (argv, P) => (Array.isArray(argv) ? argv : []).some((a) => path.isAbsolute(String(a)) && clean(a) === mainPy(P));
/** Our engine by what it says about itself (/system_stats). */
const isOurStats = (stats, P = require('./paths.cjs')) => runsOurs(stats && stats.system && stats.system.argv, P);

/** A Windows command line as its separate words. */
const words = (line) => (String(line || '').match(/"[^"]*"|[^\s"]+/g) || []).map((w) => w.replace(/^"|"$/g, ''));
/** Our engine by its process: python running our main.py on our port. Only such a process is ever stopped. */
function isOurProcess(line, P = require('./paths.cjs'), port = PORT) {
  const w = words(line), i = w.indexOf('--port');
  return runsOurs(w, P) && i >= 0 && w[i + 1] === String(port);
}

/**
 * Who answers on our port: { state, stats?, status?, error? }.
 * ours = our engine, foreign = some other program, busy = something holds on without answering, down = nothing there.
 */
async function look({ fetchImpl = globalThis.fetch, ms = 2000, P = require('./paths.cjs') } = {}) {
  let r;
  try { r = await fetchImpl(BASE + '/system_stats', { signal: AbortSignal.timeout(ms) }); } catch (e) {
    const code = String((e && e.cause && e.cause.code) || (e && e.code) || '');
    const error = String((e && e.message) || e);
    if (/^HPE_/.test(code)) return { state: 'foreign', error: FOREIGN }; // it talks, but not like a web server
    return { state: (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) || code === 'ECONNRESET' ? 'busy' : 'down', error };
  }
  let stats = null;
  try { stats = await r.json(); } catch (e) { if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) return { state: 'busy', error: String(e.message) }; }
  return isOurStats(stats, P) ? { state: 'ours', stats, status: r.status } : { state: 'foreign', status: r.status, error: FOREIGN };
}

/** True when something holds the port, even when it is too busy to answer. */
const portTaken = () => new Promise((res) => {
  const s = net.connect({ host: HOST, port: PORT });
  const end = (v) => { s.destroy(); res(v); };
  s.setTimeout(1500, () => end(false)); s.on('connect', () => end(true)); s.on('error', () => end(false));
});

/** True when netstat shows old connections to one of these ports but nothing that takes new ones. */
function deafIn(netstat, ports) {
  const lines = String(netstat || '').split('\n');
  return ports.some((port) => {
    const mine = lines.filter((l) => new RegExp(`^\\s*TCP\\s+\\S+:${port}\\s`).test(l));
    return mine.some((l) => /ESTABLISHED/.test(l)) && !mine.some((l) => /LISTENING/.test(l));
  });
}
/** A deaf ComfyUI is running: on our port, or on the default one, where an outside starter puts our install. */
const portDeaf = () => new Promise((res) => {
  execFile('netstat', ['-ano', '-p', 'tcp'], { windowsHide: true, timeout: 5000 }, (e, out) => res(!e && deafIn(out, [PORT, 8188])));
});

const UTF8 = 'try{[Console]::OutputEncoding=[Text.Encoding]::UTF8}catch{};'; // names like José in a path come back whole
const powershell = (script) => new Promise((res) => execFile('powershell.exe', ['-NoProfile', '-Command', UTF8 + script], { windowsHide: true, timeout: 20000, maxBuffer: 8 << 20 }, (e, out) => res(e ? null : String(out))));
/** Running Python programs: [{ pid, line, listens }], or null when Windows would not say. listens = it holds our port. */
async function pythons() {
  const out = await powershell(`$o=@((Get-NetTCPConnection -LocalPort ${PORT} -State Listen -ErrorAction SilentlyContinue).OwningProcess); ConvertTo-Json -Compress @(Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'python*' -or $o -contains $_.ProcessId } | ForEach-Object { @{ pid=$_.ProcessId; line=[string]$_.CommandLine; listens=($o -contains $_.ProcessId) } })`);
  if (out == null) return null;
  try { const v = JSON.parse(out.trim() || '[]'); return Array.isArray(v) ? v : [v]; } catch { return null; }
}
/** End one program and what it started itself. */
const endProcess = (pid) => new Promise((res) => execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 20000 }, (e) => res(!e)));

/** Does this ComfyUI know a start flag? One it does not know makes it quit. Yes when its list cannot be read. */
function knowsFlag(P, flag) {
  try { return fs.readFileSync(path.join(P.COMFY_ROOT, 'comfy', 'cli_args.py'), 'utf8').includes(`"${flag}"`); } catch { return true; }
}
/** The command that starts ComfyUI the way this app needs it. sage = the SageAttention add-on works here (sageReady), processor = no card it can use (local-models/slow-mode.cjs). */
function startCommand(P = require('./paths.cjs'), configDir = path.join(__dirname, 'config'), { sage = false, processor = false } = {}) {
  const comfy = P.COMFY_ROOT;
  const extra = [processor && '--cpu', sage && !processor && '--use-sage-attention', '--disable-fast-disk'].filter((f) => f && knowsFlag(P, f));
  return {
    noAssetsFlag: !knowsFlag(P, '--disable-assets'),
    python: require('./local-models/shared.cjs').PYTHON,
    args: ['-s', path.join(comfy, 'main.py'), '--windows-standalone-build', '--listen', HOST, '--port', String(PORT), '--disable-auto-launch', ...extra, '--extra-model-paths-config', P.comfyModelPathsFile(P, configDir)],
    cwd: path.dirname(comfy),
  };
}

/**
 * Can ComfyUI use SageAttention? It quits when it is told to and the add-on does not load, so the add-on is
 * loaded once in ComfyUI's own Python and the answer kept in comfy-sage.json until Python, torch or it changes.
 */
async function sageReady({ python = require('./local-models/shared.cjs').PYTHON, dataDir = require('./paths.cjs').DATA_DIR, run = execFile, fsImpl = fs } = {}) {
  const dir = path.dirname(String(python || ''));
  const site = [path.join(dir, 'Lib', 'site-packages'), path.join(dir, '..', 'Lib', 'site-packages')].find((d) => fsImpl.existsSync(path.join(d, 'sageattention', '__init__.py')));
  if (!site) return false;
  const at = (...f) => { try { return fsImpl.statSync(path.join(site, ...f)).mtimeMs; } catch { return 0; } };
  const key = [python, at('sageattention', '__init__.py'), at('torch', 'version.py'), at('triton', '__init__.py')].join('|');
  const file = path.join(dataDir, 'comfy-sage.json');
  try { const old = JSON.parse(fsImpl.readFileSync(file, 'utf8')); if (old.key === key) return old.ok === true; } catch { /* not checked yet */ }
  const err = await new Promise((res) => run(python, ['-s', '-c', 'from sageattention import sageattn'], { windowsHide: true, timeout: 60000 }, (e) => res(e || null)));
  // Too slow, or Python itself did not start: no answer, so ask again next time.
  if (err && (err.killed || err.signal || typeof err.code !== 'number')) return false;
  try { fsImpl.mkdirSync(dataDir, { recursive: true }); fsImpl.writeFileSync(file + '.tmp', JSON.stringify({ key, ok: !err, at: new Date().toISOString() })); fsImpl.renameSync(file + '.tmp', file); } catch { /* checked again next time */ }
  return !err;
}
const launchCommand = async ({ failed = false } = {}) => {
  const processor = await require('./local-models/slow-mode.cjs').processorOnly({ python: require('./local-models/shared.cjs').PYTHON, failed });
  return startCommand(undefined, undefined, { processor, sage: !processor && await sageReady() });
};

/** Is the program on our port certainly not ours? A busy one cannot say, so its process is looked up. */
async function portForeign(P = require('./paths.cjs'), { see = look, list = pythons } = {}) {
  const { state } = await see({ ms: 2000, P });
  if (state === 'ours' || state === 'foreign') return state === 'foreign';
  const holder = ((await list()) || []).find((p) => p.listens);
  return !!(holder && holder.line && !isOurProcess(holder.line, P));
}

/**
 * Only one copy of LimeSauce starts the engine at a time. The engine needs up to a minute before it holds its
 * port, so a second copy opened meanwhile saw a free port and started another one. The lock is a Windows named
 * pipe: one program can own the name, and Windows frees it when that program ends, even in a crash, so there is
 * never an old lock left to clean up. Resolves to a release function, or null when another copy has it.
 * Any other trouble must not keep the engine from starting, so it counts as having the lock.
 */
const startLock = (port = PORT) => new Promise((res) => {
  if (process.platform !== 'win32') return res(() => {});
  const s = net.createServer((c) => c.destroy());
  s.on('error', (e) => res(e && e.code === 'EADDRINUSE' ? null : () => {}));
  s.listen(`\\\\.\\pipe\\limesauce-comfy-start-${port}`, () => { s.unref(); res(() => { try { s.close(); } catch { /* closed */ } }); });
});

function createStarter({
  up = async (ms) => (await look({ ms })).state === 'ours', taken = portTaken, deaf = portDeaf, foreign = () => portForeign(),
  list = pythons, end = endProcess, lock = inTest ? async () => () => {} : startLock, P = null, launch = null, exists = fs.existsSync, command = launchCommand,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)), tries = 240,
} = {}) {
  let child = null, starting = null, answered = false, stops = 0;
  const spawnIt = launch || ((c) => { const p = spawn(c.python, c.args, { cwd: c.cwd, windowsHide: true, stdio: 'ignore' }); p.on('error', () => {}); return p; });
  /** Wait for our turn to start it, or for the copy of LimeSauce that has the turn to bring it up. */
  async function bring() {
    const mark = stops;
    let release = await lock();
    // A copy that hangs with the lock must not block the engine for good: after the full wait this one goes on without it.
    for (let i = 0; !release && i < tries; i++) {
      await sleep(1000);
      if (stops !== mark) throw new Error(STOPPED);
      if (await up(1500)) { if (stops !== mark) throw new Error(STOPPED); return true; }
      release = await lock();
    }
    try { return await bringUp(mark); } finally { if (release) release(); }
  }
  async function bringUp(mark) {
    const noDb = (c) => (c.noAssetsFlag ? c : { ...c, args: [...c.args, '--disable-assets'] });
    const stopped = () => { if (stops !== mark) throw new Error(STOPPED); };
    stopped();
    let alone = false;
    if (await taken()) { if (await foreign()) throw new Error(FOREIGN); } else {
      const c = await command();
      stopped();
      if (!exists(c.python)) throw new Error('ComfyUI is not on this PC yet, and this tool needs it. Set it up in Settings, then try again.');
      if (child && child.exitCode == null && answered) { try { child.kill(); } catch { /* gone */ } child = null; }
      if (!child || child.exitCode != null) { alone = await deaf(); stopped(); child = spawnIt(alone ? noDb(c) : c); answered = false; }
    }
    for (let i = 0; i < tries; i++) {
      await sleep(1000);
      stopped();
      if (await up(1500)) { stopped(); answered = true; return true; }
      stopped();
      if (child && child.exitCode != null) {
        if (await taken()) { if (await foreign()) throw new Error(FOREIGN); continue; }
        if (alone) break;
        alone = true;
        const again = noDb(await command({ failed: true }));
        stopped();
        child = spawnIt(again); i = 0;
      }
    }
    throw new Error('ComfyUI did not start. Close other heavy programs, then try again.');
  }
  /** Resolves when our ComfyUI answers, starting it when it is closed. */
  async function ensureComfy() {
    if (await up(2000)) return true;
    if (!starting) { const mine = bring().finally(() => { if (starting === mine) starting = null; }); starting = mine; }
    return starting;
  }
  /** Start it without waiting until it is ready: { ok, ready } or { ok:false, error } when it fails right away. onFail hears a later failure. */
  async function startComfy({ quickMs = 6000, onFail = () => {} } = {}) {
    const run = ensureComfy().then(() => ({ ok: true, ready: true }), (e) => { const r = { ok: false, error: String((e && e.message) || e) }; onFail(r); return r; });
    let t; const soon = new Promise((r) => { t = setTimeout(() => r({ ok: true, ready: false }), quickMs); });
    return Promise.race([run, soon]).finally(() => clearTimeout(t));
  }
  /** Stop our engine, and nothing else: only a process whose command line has our main.py and our port. */
  async function stopComfy() {
    const paths = P || require('./paths.cjs');
    // A start that is still getting ready has no process to find yet, so it is called off before the list is read.
    const pending = !!starting;
    if (pending) { stops++; starting = null; }
    const all = await list();
    if (!all) return { ok: false, error: 'Windows did not say which programs are running, so nothing was stopped. Try again.' };
    const ours = all.filter((p) => Number(p.pid) > 4 && isOurProcess(p.line, paths));
    if (!ours.length) return (await taken()) ? { ok: false, error: `A program LimeSauce did not start is using port ${PORT}, so it was left alone.` } : { ok: true, stopped: 0, ...(pending ? { cancelledStart: true } : {}) };
    stops++; starting = null;
    let stopped = 0;
    for (const p of ours) if (await end(p.pid)) stopped++;
    child = null; answered = false;
    for (let i = 0; i < 20 && await taken(); i++) await sleep(500);
    return stopped === ours.length ? { ok: true, stopped } : { ok: false, error: 'Windows did not let LimeSauce stop the picture engine. Try again.' };
  }
  /** Stop our engine and wait until it answers again. */
  async function restartComfy() {
    const s = await stopComfy();
    if (!s.ok) return s;
    try { await ensureComfy(); return { ok: true }; } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  }
  return { ensureComfy, startComfy, stopComfy, restartComfy, isUp: () => up(2000) };
}

// A test never starts the real ComfyUI, and never stops one.
const shared = createStarter(inTest ? { command: () => startCommand(), launch: () => { throw new Error('ComfyUI is not running.'); }, list: async () => [] } : {});

/** fetch for ComfyUI: sending work (a POST) starts ComfyUI first when it is closed. Reading never does. */
async function comfyFetch(url, opts = {}) {
  if (String((opts && opts.method) || 'GET').toUpperCase() === 'POST' && String(url).startsWith(BASE + '/') && !inTest) await shared.ensureComfy();
  return globalThis.fetch(url, opts);
}

module.exports = {
  ensureComfy: shared.ensureComfy, startComfy: shared.startComfy, stopComfy: shared.stopComfy, restartComfy: shared.restartComfy, isUp: shared.isUp,
  comfyFetch, look, isOurStats, isOurProcess, portForeign, deafIn, createStarter, startLock, startCommand, sageReady, BASE, FOREIGN,
};
