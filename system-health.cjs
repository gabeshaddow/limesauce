'use strict';
// system-health.cjs: how this PC is doing (processor, memory, graphics card, disk, uptime) and a simple
// "is my computer doing good?" verdict in plain words. Everything but the graphics card comes from Node
// itself, so a reading starts no program and takes a few milliseconds. The graphics card is asked through
// nvidia-smi: once a minute while the card rests, every 15 s while it works, and every 5 s for a page that
// shows live dials ({ fast: true }). The last card reading is shown at once and renewed behind it.

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

function num(s) {
  const n = parseFloat(String(s).replace(/[^0-9.eE+-]/g, ''));
  return Number.isFinite(n) ? n : null;
}
const gb = (bytes) => Math.round(bytes / 1024 ** 3 * 10) / 10;

/** Processor time so far, added up over every core. */
function cpuTimes(cpus = os.cpus()) {
  let idle = 0, all = 0;
  for (const c of cpus) { idle += c.times.idle; for (const v of Object.values(c.times)) all += v; }
  return { idle, all };
}
/** Percent busy between two readings, or null when no time has passed. */
function cpuPct(a, b) {
  const all = b.all - a.all;
  return all > 0 ? Math.max(0, Math.min(100, Math.round((1 - (b.idle - a.idle) / all) * 1000) / 10)) : null;
}
let lastCpu = null;
async function readCpu() {
  // The load since the last reading (the page asks every few seconds); the first time, a short look.
  if (!lastCpu || Date.now() - lastCpu.at > 60000) { lastCpu = { at: Date.now(), t: cpuTimes() }; await new Promise((r) => setTimeout(r, 200)); }
  const now = { at: Date.now(), t: cpuTimes() };
  const pct = cpuPct(lastCpu.t, now.t);
  lastCpu = now;
  return pct;
}
/** The drive that holds the models is the one that fills up; the home drive when that one is not there. */
async function readDisk() {
  let root = null; try { root = require('./paths.cjs').MODELS_ROOT; } catch { /* fall back */ }
  for (const p of [root, os.homedir()]) {
    if (!p) continue;
    try { const d = await fs.promises.statfs(fs.realpathSync(p)); if (d.blocks) return { drive: path.parse(fs.realpathSync(p)).root.replace(/[\\/]+$/, ''), total: gb(d.blocks * d.bsize), free: gb(d.bavail * d.bsize) }; } catch { /* try the next one */ }
  }
  return null;
}

function runNvidia() {
  return new Promise((resolve) => {
    execFile('nvidia-smi',
      ['--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw',
        '--format=csv,noheader,nounits'],
      { timeout: 6000, windowsHide: true, maxBuffer: 1024 * 64 },
      (err, stdout, stderr) => resolve({ err, stdout: (stdout || '').trim(), stderr: stderr || '' }));
  });
}

// ---- plain-English ("for dummies") wording, centralized here so the UI just
// renders strings ----
function cpuText(pct) {
  if (pct == null) return 'no reading';
  if (pct < 20) return 'barely working';
  if (pct < 60) return 'working a little';
  if (pct < 85) return 'working hard';
  if (pct < 96) return 'nearly maxed out';
  return 'maxed out';
}
function ramText(pct, usedGB, totalGB) {
  if (pct == null) return 'no reading';
  const used = usedGB != null ? `${usedGB}` : '?';
  const total = totalGB != null ? `${totalGB}` : '?';
  if (pct < 50) return `plenty of room (${used} of ${total} GB in use)`;
  if (pct < 80) return `getting a bit full (${used} of ${total} GB)`;
  if (pct < 92) return `getting full, close a few heavy apps if things slow`;
  if (pct < 96) return `nearly full, apps may slow down`;
  return `almost out of memory`;
}
function diskText(pct, freeGB) {
  if (pct == null) return 'no reading';
  const free = freeGB != null ? `${Math.round(freeGB)} GB free` : '';
  if (pct < 70) return `plenty of space (${free})`;
  if (pct < 90) return `filling up (${free})`;
  if (pct < 95) return `getting low on space (${free})`;
  return `almost full, free up some space (${free})`;
}
function gpuText(g) {
  if (!g) return 'no GPU reading';
  const vram = g.vramPct != null ? `${g.vramPct}% of memory in use` : 'memory unknown';
  const busy = (g.usage != null && g.usage > 80);
  if (busy && g.vramPct != null && g.vramPct > 60)
    return `graphics card is busy, normal while making pictures, video or music (${vram})`;
  if (g.vramPct != null && g.vramPct > 60)
    return `a big model is loaded on the graphics card (${vram})`;
  return `resting (${vram})`;
}

function severity(pct) {
  if (pct == null) return 'na';
  if (pct >= 96) return 'red';
  if (pct >= 85) return 'amber';
  return 'green';
}

// The last graphics card reading. "There is no nvidia-smi here" is remembered for ten minutes. Any other failed ask (the
// card is slow to answer in the middle of a render) is asked again soon, and one miss keeps the last good reading.
let gpuLast = null, gpuAt = 0, gpuRun = null, gpuMissed = false;
const gpuTtl = (fast) => (gpuMissed || (gpuLast && gpuLast.err && gpuLast.err.code !== 'ENOENT') ? 15000 : gpuLast && !gpuLast.err ? (fast ? 4500 : num(gpuLast.stdout.split(',')[1]) >= 20 ? 15000 : 60000) : 600000);
function readGpu(fast, run = runNvidia) {
  if (gpuAt && Date.now() - gpuAt < gpuTtl(fast)) return gpuLast;
  if (!gpuRun) gpuRun = run().then((r) => {
    gpuMissed = !!(r.err && gpuLast && !gpuLast.err && !gpuMissed);
    if (!gpuMissed) gpuLast = r;
    gpuAt = Date.now();
    return gpuLast;
  }).finally(() => { gpuRun = null; });
  return gpuLast || gpuRun; // an old reading now, the new one next time; only the very first call waits
}

async function _collect(fast, deps = {}) {
  const [cpu, disk, nvRes] = await Promise.all([readCpu(), readDisk(), readGpu(fast, deps.runNvidia)]);
  const ramTotal = gb(os.totalmem());
  const ramFree = gb(os.freemem());
  const diskTotal = disk ? disk.total : null;
  const diskFree = disk ? disk.free : null;
  const uptimeH = Math.round(os.uptime() / 360) / 10;

  const ramUsed = (ramTotal != null && ramFree != null) ? Math.round((ramTotal - ramFree) * 10) / 10 : null;
  const ramPct = (ramTotal && ramUsed != null) ? Math.round(ramUsed / ramTotal * 100) : null;
  const diskUsed = (diskTotal != null && diskFree != null) ? Math.round((diskTotal - diskFree) * 10) / 10 : null;
  const diskPct = (diskTotal && diskUsed != null) ? Math.round(diskUsed / diskTotal * 100) : null;

  let gpu = null;
  if (!nvRes.err && nvRes.stdout) {
    const p = nvRes.stdout.split(',').map((s) => s.trim());
    if (p.length >= 6) {
      gpu = {
        name: p[0],
        usage: num(p[1]),
        vramUsedGB: num(p[2]) != null ? Math.round(num(p[2]) / 1024 * 10) / 10 : null,
        vramTotalGB: num(p[3]) != null ? Math.round(num(p[3]) / 1024 * 10) / 10 : null,
        tempC: num(p[4]),
        powerW: num(p[5]),
      };
      gpu.vramPct = (gpu.vramUsedGB != null && gpu.vramTotalGB) ? Math.round(gpu.vramUsedGB / gpu.vramTotalGB * 100) : null;
    }
  }

  // Composite "how hard is the machine working right now" (0-100). Disk is a
  // space concern, not live load, so it's excluded from this number.
  const acc = [];
  let w = 0;
  if (cpu != null) { acc.push(cpu * 0.4); w += 0.4; }
  if (ramPct != null) { acc.push(ramPct * 0.3); w += 0.3; }
  if (gpu && gpu.usage != null) { acc.push(gpu.usage * 0.3); w += 0.3; }
  const systemLoad = w > 0 ? Math.round(acc.reduce((a, b) => a + b, 0) / w) : null;

  let verdict = 'good'; // good | busy | strained
  if (systemLoad != null) {
    if (systemLoad >= 80) verdict = 'strained';
    else if (systemLoad >= 40) verdict = 'busy';
  }
  if (severity(ramPct) === 'red' || severity(cpu) === 'red' || (gpu && severity(gpu.vramPct) === 'red'))
    if (verdict === 'good') verdict = 'busy';
  if ((ramPct != null && ramPct >= 96) || (gpu && gpu.vramPct != null && gpu.vramPct >= 96) || (cpu != null && cpu >= 98))
    verdict = 'strained';

  const verdictText = {
    good: 'All good, your computer is cruising',
    busy: 'Busy, working hard but fine',
    strained: 'Strained, a heavy load, give it a breather',
  }[verdict];

  return {
    ok: true,
    verdict,
    verdictText,
    systemLoad,
    cpu: { usage: cpu, text: cpuText(cpu), severity: severity(cpu) },
    ram: { usedGB: ramUsed, totalGB: ramTotal, freeGB: ramFree, pct: ramPct, text: ramText(ramPct, ramUsed, ramTotal), severity: severity(ramPct) },
    gpu: gpu ? { ...gpu, text: gpuText(gpu), severity: severity(gpu.vramPct) } : { name: null, text: 'no GPU detected', severity: 'na' },
    disk: { drive: disk ? disk.drive : null, usedGB: diskUsed, totalGB: diskTotal, freeGB: diskFree, pct: diskPct, text: diskText(diskPct, diskFree), severity: severity(diskPct) },
    uptimeH,
    hostname: os.hostname(),
    timestamp: new Date().toISOString(),
  };
}

let _cache = null;
let _cacheAt = 0;
let _inflight = null;
const CACHE_MS = 2000; // two parts of a page asking at once share one reading

/** o.fast: a page with live dials is on screen, so the graphics card is asked more often. */
async function getHealth(o = {}) {
  if (_cache && Date.now() - _cacheAt < CACHE_MS) return _cache;
  if (_inflight) return _inflight;
  _inflight = (async () => {
    try {
      const r = await _collect(!!o.fast, o.deps);
      _cache = r; _cacheAt = Date.now();
      return r;
    } catch (err) {
      return {
        ok: false, verdict: 'unknown', verdictText: 'Could not read system status',
        systemLoad: null, error: String((err && err.message) || err),
        cpu: { usage: null, text: 'no reading', severity: 'na' },
        ram: { usedGB: null, totalGB: null, freeGB: null, pct: null, text: 'no reading', severity: 'na' },
        gpu: { name: null, text: 'no GPU reading', severity: 'na' },
        disk: { usedGB: null, totalGB: null, freeGB: null, pct: null, text: 'no reading', severity: 'na' },
        timestamp: new Date().toISOString(),
      };
    } finally { _inflight = null; }
  })();
  return _inflight;
}

module.exports = { getHealth, cpuPct, cpuTimes, readGpu, gpuTtl };

// tiny standalone test:  node system-health.cjs
if (require.main === module) {
  getHealth().then((r) => { console.log(JSON.stringify(r, null, 2)); process.exit(0); });
}
