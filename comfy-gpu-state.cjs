'use strict';
// ComfyUI queue snapshot (running/pending/model) used to keep the LLM and GPU jobs from colliding.
// Moved out of pipeline-ipc.cjs when the Money pipeline was cut (v3 Phase 1).
async function comfyGpuState(fetchImpl = globalThis.fetch) {
  const own = await ownState(fetchImpl);
  // Comfy Desktop, or another ComfyUI on the default port, renders on the same card.
  return own.busy || !(await require('./outside-gpu.cjs').outsideBusy({ fetchImpl })) ? own : { ...own, busy: true, outside: true };
}
async function ownState(fetchImpl) {
  try {
    const r = await fetchImpl(require('./comfy-address.cjs').BASE + '/queue', { signal: AbortSignal.timeout(2000) });
    if (!r.ok) return { reachable: false, busy: false, running: 0, pending: 0 };
    const d = await r.json();
    const running = Array.isArray(d && d.queue_running) ? d.queue_running.length : 0;
    const pending = Array.isArray(d && d.queue_pending) ? d.queue_pending.length : 0;
    let model = null;
    const graph = running && d.queue_running[0] && d.queue_running[0][2];
    if (graph && typeof graph === 'object') for (const n of Object.values(graph)) { const i = n && n.inputs; const m = i && (i.unet_name || i.ckpt_name || i.model_name); if (typeof m === 'string') { model = m; break; } }
    return { reachable: true, busy: running + pending > 0, running, pending, model };
  } catch { return { reachable: false, busy: false, running: 0, pending: 0 }; }
}

module.exports = { comfyGpuState };
