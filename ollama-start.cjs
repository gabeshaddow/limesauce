'use strict';
// Is Ollama on this PC, and starting it when it is installed but off. Never installs or downloads anything.
const childProcess = require('node:child_process'), fs = require('node:fs'), path = require('node:path');
const { BASE } = require('./ollama.cjs');

const ollamaExe = (env = process.env) => [
  env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama.exe'),
  env.ProgramFiles && path.join(env.ProgramFiles, 'Ollama', 'ollama.exe'),
  ...String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean).map((d) => path.join(d.replace(/"/g, ''), 'ollama.exe')),
].filter(Boolean).find((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } }) || '';

/** The person's own Ollama settings (OLLAMA_MODELS says where the models are), read fresh: this app may have been opened before they were set. */
const userSettings = () => new Promise((resolve) => childProcess.execFile('reg.exe', ['query', 'HKCU\\Environment'], { windowsHide: true, timeout: 5000 }, (e, so) => {
  const out = {};
  for (const l of String(e ? '' : so).split(/\r?\n/)) { const m = /^\s+(OLLAMA_\w+)\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/.exec(l); if (m) out[m[1]] = m[2].replace(/%([^%]+)%/g, (a, k) => process.env[k] || a); }
  resolve(out);
}));

async function spawnOllama(exe, { settings = userSettings, spawn = childProcess.spawn } = {}) {
  const env = { ...process.env, ...(await settings()) };
  return new Promise((resolve, reject) => {
    const c = spawn(exe, ['serve'], { detached: true, stdio: 'ignore', windowsHide: true, env });
    c.once('error', reject); c.once('spawn', () => { c.unref(); resolve(); });
  });
}

function createStarter({ exe = ollamaExe, launch = spawnOllama, base = BASE, fetchImpl = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), tries = 30 } = {}) {
  let going = null;
  const up = async () => { try { return (await fetchImpl(base + '/api/version', { signal: AbortSignal.timeout(3000) })).ok; } catch { return false; } };
  async function run() {
    if (await up()) return { ok: true };
    const file = exe();
    if (!file) return { ok: false, error: 'Ollama was not found on this PC.' };
    try { await launch(file); } catch { return { ok: false, error: 'Ollama did not start. Open it from the Start menu, then press Check again.' }; }
    for (let n = 0; n < tries; n++) { if (await up()) return { ok: true }; await sleep(1000); }
    return { ok: false, error: 'Ollama is slow to start. Wait a moment, then press Check again.' };
  }
  /** Two clicks are one start. */
  const start = () => (going ||= run().finally(() => { going = null; }));
  return { start, installed: () => !!exe() };
}
module.exports = { createStarter, spawnOllama, ollamaExe };
