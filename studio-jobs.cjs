'use strict';
// Running Studio generations and their Cancel.
//
// Each generation is tracked by a job id (the renderer sends `jobId`; a random
// one is made otherwise) together with the ComfyUI prompt_id it queued. Cancel
// only ever touches THAT prompt_id: it is removed from the pending queue, or, if
// it is the one running right now, interrupted with ComfyUI's targeted
// `POST /interrupt {prompt_id}` (the server checks the id again before it stops
// anything). Other people's renders in the queue are never touched, and there is
// no global interrupt or queue clear in this file.

const COMFY = require('./comfy-address.cjs').BASE;

function idsOf(list) {
  // ComfyUI queue items are [number, prompt_id, prompt, extra_data, outputs].
  return (Array.isArray(list) ? list : []).map(item => (Array.isArray(item) ? item[1] : item && item.prompt_id)).filter(Boolean);
}

// Remove or interrupt one prompt. Returns { ok, state } where state is
// 'removed' | 'interrupted' | 'not-in-queue' (already finished or never queued).
async function cancelPrompt(promptId, { fetchImpl = fetch, base = COMFY } = {}) {
  if (!promptId) return { ok: false, error: 'No ComfyUI job id to cancel.' };
  let q;
  try {
    const r = await fetchImpl(base + '/queue', { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return { ok: false, error: 'ComfyUI queue answered ' + r.status };
    q = await r.json();
  } catch (e) { return { ok: false, error: 'ComfyUI is not answering: ' + (e && e.message || e) }; }
  const post = (p, body) => fetchImpl(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
  try {
    if (idsOf(q.queue_pending).includes(promptId)) {
      const r = await post('/queue', { delete: [promptId] });
      if (!r.ok) return { ok: false, error: 'ComfyUI refused to remove the job (' + r.status + ')' };
      return { ok: true, state: 'removed' };
    }
    if (idsOf(q.queue_running).includes(promptId)) {
      const r = await post('/interrupt', { prompt_id: promptId });
      if (!r.ok) return { ok: false, error: 'ComfyUI refused to stop the job (' + r.status + ')' };
      return { ok: true, state: 'interrupted' };
    }
  } catch (e) { return { ok: false, error: 'ComfyUI is not answering: ' + (e && e.message || e) }; }
  return { ok: true, state: 'not-in-queue' };
}

function createStudioJobs({ fetchImpl = (...a) => fetch(...a), base = COMFY, now = () => Date.now(), onUnstarted = null } = {}) {
  const jobs = new Map();
  const newId = () => 'studio-' + now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);

  function begin(jobId, info = {}) {
    const id = String(jobId || newId());
    // A run is registered before it really starts, so a Cancel pressed in between must survive the second begin.
    // What the first one knew (kind, shape, title) stays unless the second says better. The prompt is kept whole: the
    // tile a page makes from this list is saved with it.
    const old = jobs.get(id) || {}, keep = (k, none) => info[k] || old[k] || none;
    jobs.set(id, { jobId: id, promptId: null, cancelled: !!old.cancelled, startedAt: old.startedAt || now(), modelId: keep('modelId', ''), modelTitle: keep('modelTitle', ''), prompt: String(keep('prompt', '')),
      kind: keep('kind', null), ratio: keep('ratio', null), duration: keep('duration', null), onCancel: keep('onCancel', null), started: !!info.started });
    return id;
  }
  function update(jobId, patch) { const j = jobs.get(jobId); if (j) Object.assign(j, patch); }
  // Called right after ComfyUI accepted the prompt. If Cancel was pressed while
  // the job was still being prepared, the fresh prompt is removed at once.
  async function queued(jobId, promptId) {
    const j = jobs.get(jobId);
    if (!j) return { cancelled: false };
    j.promptId = promptId;
    if (j.cancelled) { await cancelPrompt(promptId, { fetchImpl, base }); return { cancelled: true }; }
    return { cancelled: false };
  }
  function isCancelled(jobId) { return !!(jobs.get(jobId) && jobs.get(jobId).cancelled); }
  /** A run cancelled before the engine took it over has no record of its own, so the bridge writes one (onUnstarted). */
  function end(jobId) {
    const j = jobs.get(jobId);
    jobs.delete(jobId);
    if (j && j.cancelled && !j.started && onUnstarted) onUnstarted(j);
  }
  function list() { return [...jobs.values()].map(j => ({ jobId: j.jobId, promptId: j.promptId, modelId: j.modelId, modelTitle: j.modelTitle, prompt: j.prompt, kind: j.kind, ratio: j.ratio, duration: j.duration, startedAt: j.startedAt, cancelling: j.cancelled, wait: j.wait || null })); }

  async function cancel(jobId) {
    const j = jobs.get(String(jobId || ''));
    if (!j) return { ok: false, error: 'That generation is not running any more.' };
    j.cancelled = true;
    const told = () => { try { if (j.onCancel) j.onCancel(); } catch { /* the starter's own trouble */ } };
    if (!j.promptId) { told(); return { ok: true, state: 'before-queue' }; }
    const r = await cancelPrompt(j.promptId, { fetchImpl, base });
    if (r.ok) told(); else j.cancelled = false; // nothing changed in ComfyUI, keep waiting for it
    return r;
  }

  return { begin, update, queued, isCancelled, end, list, cancel };
}

module.exports = { createStudioJobs, cancelPrompt, idsOf };
