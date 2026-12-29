'use strict';
// Chat models that Ollama puts on the graphics card while LimeSauce makes pictures.
//
// Ollama's own list (/api/ps) leaves a model out until it has finished loading, although it already holds the card.
// A picture that starts then loads against it, and both crawl for minutes. So a model that is loading is read off the
// card itself: an Ollama llama-server that /api/ps does not list yet.
//   - a new picture waits for that load to finish, never longer than maxMs (a stuck load must not hold pictures up)
//   - "Pictures first" is the owner's button only: it stops Ollama's chat models until the pictures are done. Whoever
//     was asking (Hermes, another chat) gets an error. Only children of the Ollama on our own address are stopped,
//     never the Ollama program and never another llama-server.
const childProcess = require('node:child_process');

const OURS = /[\\/]ollama[\\/]llama-server(\.exe)?$/i;
const run = (exe, args, timeout) => new Promise((resolve) => childProcess.execFile(exe, args, { windowsHide: true, timeout }, (e, out) => resolve(e ? null : String(out))));

/** Process ids of Ollama's model runners that hold the card, or null when it cannot be read. */
async function runnersOnCard() {
  const out = await run('nvidia-smi', ['--query-compute-apps=pid,process_name', '--format=csv,noheader'], 8000);
  if (out == null) return null;
  return [...new Set(out.split(/\r?\n/).map((l) => l.trim().match(/^(\d+)\s*,\s*(.+)$/)).filter((m) => m && OURS.test(m[2].trim())).map((m) => Number(m[1])))]; // one line per card, so a model on two cards is listed twice
}

/** Stop the model runners started by the Ollama that listens on this port. -> how many, or null when it failed. */
async function stopRunners(port) {
  if (!Number.isInteger(port) || process.platform !== 'win32') return null;
  const ps = `$o=@(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique); $n=0; `
    + `foreach($p in @(Get-CimInstance Win32_Process -Filter "Name='llama-server.exe'")){ if($o -contains $p.ParentProcessId){ try { Stop-Process -Id $p.ProcessId -Force -ErrorAction Stop; $n++ } catch {} } }; $n`;
  const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], 20000);
  const n = out == null ? NaN : Number(out.trim());
  return Number.isInteger(n) ? n : null;
}

function createChatCard({ ollama = null, runners = runnersOnCard, stop = stopRunners, claim = require('./ollama.cjs').claim, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), cacheMs = 2000, pollMs = 2000, log = () => {} } = {}) {
  const oll = ollama || require('./ollama.cjs').createOllama();
  let port = null; try { port = Number(new URL(oll.base).port) || 11434; } catch { /* an address without http://: nothing to stop there */ }
  let cache = { at: -Infinity, p: null };
  let holding = false, pressing = null;

  async function read() {
    try {
      const pids = await runners();
      if (!pids || !pids.length) return null;
      const listed = await oll.loaded();
      return pids.length > listed.length ? 'loading' : 'loaded';
    } catch { return null; } // Ollama is off or busy: never hold a picture up on a guess
  }
  /** 'loading' | 'loaded' | null: what a chat model is doing on the card. Shared by everyone who asks at once. */
  function state({ fresh = false } = {}) {
    if (fresh || now() - cache.at >= cacheMs) cache = { at: now(), p: read() };
    return cache.p;
  }
  /** Before a picture is sent: let a chat model finish loading. -> true when it had to wait. */
  async function waitForRoom({ isCancelled = () => false, onWait = () => {}, maxMs = 90000 } = {}) {
    const t0 = now(); let waited = false;
    while (!holding && !isCancelled() && (await state()) === 'loading' && now() - t0 < maxMs) {
      if (!waited) { waited = true; onWait(true); }
      await sleep(pollMs);
    }
    if (waited) onWait(false);
    return waited;
  }
  /** The owner's button. Keeps chat models off the card while stillMaking() is true. */
  async function picturesFirst({ stillMaking = () => false, everyMs = 3000, maxMs = 30 * 60000 } = {}) {
    if (holding) return { ok: true, already: true };
    if (pressing) return pressing;
    pressing = start({ stillMaking, everyMs, maxMs });
    try { return await pressing; } finally { pressing = null; }
  }
  async function start({ stillMaking, everyMs, maxMs }) {
    const n = await stop(port).catch(() => null);
    // Nothing stopped and one is still there: it belongs to someone we may not touch, so do not claim it is off.
    if (!n && (n == null || (await state({ fresh: true })))) { return { ok: false, error: 'The chat model could not be stopped. Close the program that is using it, then try again.' }; }
    holding = true; const until = now() + maxMs, release = claim(); // LimeSauce's own chat waits its turn meanwhile
    cache = { at: -Infinity, p: null };
    log(`Pictures first: ${n} chat model(s) stopped`);
    const done = (async () => {
      try {
        while (stillMaking() && now() < until) {
          await sleep(everyMs);
          if (stillMaking() && (await state({ fresh: true })) && stillMaking()) await stop(port).catch(() => null);
        }
      } finally { holding = false; release(); cache = { at: -Infinity, p: null }; }
    })();
    return { ok: true, stopped: n, done };
  }
  return { state, waitForRoom, picturesFirst, first: () => holding };
}

module.exports = { createChatCard, runnersOnCard, stopRunners, OURS };
