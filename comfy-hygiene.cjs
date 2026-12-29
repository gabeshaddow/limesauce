'use strict';
// v3 Phase 2: ComfyUI VRAM hygiene for the one GPU queue (jobs-core createGpuScheduler).
//
// The owner's renders crawled when ComfyUI kept models from earlier jobs in VRAM. Two rules, both off the hot path:
// 1. Before a ComfyUI job whose engine differs from the last ComfyUI job's, and either of them is heavy
//    (>= heavyGb), POST /free so the new family loads into a clean card.
// 2. After every restartAfterJobs ComfyUI jobs, when nothing else is on the GPU and ComfyUI's own queue is
//    empty: /free, then read what an idle ComfyUI still holds. If it is still >= bloatGb, restart ComfyUI.
//    The restart never runs while anything is queued or running, ours or the owner's.
//
// Engine ids and sizes come from config/vram-estimates.json; settings from its "hygiene" block.

const DEFAULTS = { enabled: true, heavyGb: 16, restartAfterJobs: 8, bloatGb: 8 };

function createComfyHygiene({
  base = require('./comfy-address.cjs').BASE, fetchImpl = globalThis.fetch, settings = {},
  heldMb = async () => 0,            // VRAM an idle ComfyUI holds (jobs-ipc comfyHeldMb)
  gpuIdle = async () => true,        // nothing of ours holds or waits for the GPU
  restart = null,                    // async () => ({ ok, error? }) stops and starts ComfyUI
  log = () => {},
} = {}) {
  const cfg = { ...DEFAULTS, ...(settings || {}) };
  let last = null;                   // { engine, gb } of the previous ComfyUI job
  let jobsSinceClean = 0;
  let busy = null;                   // a running free/restart, so two releases never race
  const history = [];
  const note = (what, detail = {}) => { const e = { at: new Date().toISOString(), what, ...detail }; history.push(e); if (history.length > 20) history.shift(); log(e); return e; };

  async function free(why) {
    try {
      const r = await fetchImpl(base + '/free', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(10000) });
      note('free', { why, ok: !!(r && r.ok) });
      return !!(r && r.ok);
    } catch (e) { note('free', { why, ok: false, error: String(e && e.message || e) }); return false; }
  }

  async function comfyQueueEmpty() {
    try {
      const q = await (await fetchImpl(base + '/queue', { signal: AbortSignal.timeout(3000) })).json();
      return !(q.queue_running || []).length && !(q.queue_pending || []).length;
    } catch { return false; } // cannot read it: treat as busy, never restart blind
  }

  /** Awaited before a ComfyUI job starts. */
  async function beforeComfy({ engine = null, gb = null } = {}) {
    if (!cfg.enabled) return;
    if (busy) await busy.catch(() => {});
    const heavy = (g) => Number(g) >= cfg.heavyGb;
    const switching = last && engine && last.engine && engine !== last.engine && (heavy(gb) || heavy(last.gb));
    if (switching) await free(`${last.engine} -> ${engine}`);
    if (engine) last = { engine, gb };
  }

  /** Called (not awaited by the job) after a ComfyUI job releases the GPU. */
  function afterComfy() {
    if (!cfg.enabled) return Promise.resolve(null);
    jobsSinceClean++;
    if (jobsSinceClean < cfg.restartAfterJobs || busy) return Promise.resolve(null);
    busy = (async () => {
      if (!(await gpuIdle()) || !(await comfyQueueEmpty())) return null;   // try again after the next job
      await free('check after ' + jobsSinceClean + ' jobs');
      const held = Number(await heldMb()) || 0;
      const heldGb = Math.round(held / 102.4) / 10;
      if (heldGb < cfg.bloatGb) { jobsSinceClean = 0; last = null; return note('clean', { heldGb }); }
      if (!restart) return note('bloated', { heldGb, restarted: false, why: 'no restart command' });
      // Look once more right before acting: work may have arrived while /free ran.
      if (!(await gpuIdle()) || !(await comfyQueueEmpty())) return null;
      const r = await restart();
      jobsSinceClean = 0; last = null;
      return note('restart', { heldGb, ok: !!(r && r.ok), error: r && r.error ? String(r.error).slice(0, 200) : undefined });
    })().finally(() => { busy = null; });
    return busy;
  }

  return { beforeComfy, afterComfy, free, settings: cfg, state: () => ({ last, jobsSinceClean, history: history.slice() }) };
}

module.exports = { createComfyHygiene, DEFAULTS };
