'use strict';
// Live draft previews in Creative Studio (Leftovers c). Picking a different model, preset or LoRA asks for a
// fast draft of the current prompt: the SAME generate() graph as a real run (local-models.cjs) with fewer
// steps and a 512 px canvas. Drafts wait in the shared GPU queue at the lowest ('preview') priority, so a
// real job always starts first; one lane: a newer draft cancels the older one (while it waits in the queue
// it is dropped; once in ComfyUI its result is discarded, nothing in ComfyUI is ever cancelled). Same
// model, settings and prompt again = the cached draft, instantly.
const crypto = require('node:crypto');

function createStudioDraft({ generate, gate = null, now = () => Date.now(), cacheMax = 40, seed = 424242 }) {
  let lane = null;
  let seq = 0;
  const cache = new Map();
  const last = [];
  async function draft(payload = {}) {
    if (lane) lane.cancelled = true;
    const me = { id: 'draft-' + now().toString(36) + '-' + (++seq), cancelled: false, t0: now() };
    lane = me;
    const settings = { ...(payload.settings || {}) };
    if (!Number.isInteger(settings.seed)) settings.seed = seed; // comparable drafts across swaps
    const req = { id: String(payload.id || ''), prompt: String(payload.prompt || ''), aspectRatio: payload.aspectRatio || undefined, settings };
    if (!req.id) return { ok: false, error: 'Pick a model first.' };
    if (!req.prompt.trim()) return { ok: false, error: 'Type a prompt to see a draft.' };
    const key = crypto.createHash('sha1').update(JSON.stringify([req, payload.draft || null])).digest('hex');
    if (cache.has(key)) { if (lane === me) lane = null; return { ...cache.get(key), cached: true, timing: { totalMs: now() - me.t0, gpuWaitMs: 0 } }; }
    const timing = { requestedAt: new Date(me.t0).toISOString() };
    let release = () => {};
    try {
      if (gate) release = await gate('preview:studio', 'studio:image', 'draft', { label: 'Draft preview', priority: 'lowest', isCancelled: () => me.cancelled });
      timing.gpuWaitMs = now() - me.t0;
      if (me.cancelled) return { ok: false, cancelled: true, error: 'A newer draft replaced this one.' };
      const t1 = now();
      const r = await generate({ ...req, jobId: me.id, draft: { ...(payload.draft || {}), isCancelled: () => me.cancelled } });
      timing.renderMs = now() - t1; timing.totalMs = now() - me.t0;
      if (me.cancelled) return { ok: false, cancelled: true, error: 'A newer draft replaced this one.' };
      if (!r || !r.ok || !r.record) return { ok: false, error: (r && r.error) || 'The draft did not render.', timing };
      const m = (r.record.media || [])[0] || null;
      const out = { ok: true, id: me.id, modelId: req.id, image: m ? m.url : null, filename: m ? m.filename : null, promptId: r.record.id, settings: r.record.settings, draft: r.record.draft, timing };
      cache.set(key, out); while (cache.size > cacheMax) cache.delete(cache.keys().next().value);
      last.unshift({ at: new Date().toISOString(), modelId: req.id, totalMs: timing.totalMs, gpuWaitMs: timing.gpuWaitMs, renderMs: timing.renderMs, steps: r.record.draft && r.record.draft.steps });
      last.length = Math.min(last.length, 20);
      return out;
    } catch (e) {
      if (me.cancelled || (e && e.cancelled)) return { ok: false, cancelled: true, error: 'A newer draft replaced this one.' };
      return { ok: false, error: String((e && e.message) || e), timing };
    } finally { try { release(); } catch { /* ignore */ } if (lane === me) lane = null; }
  }
  function cancel() { if (!lane) return { ok: true, cancelled: false }; lane.cancelled = true; return { ok: true, cancelled: true }; }
  return { draft, cancel, recent: () => last.slice() };
}

function registerStudioDraftIpc({ ipcMain, isLocked, lockedReply, modelBridge, jobsCore = null }) {
  const gate = jobsCore && jobsCore.gpu ? require('./jobs-core.cjs').gpuGate(jobsCore.gpu) : null;
  const d = createStudioDraft({ generate: (o) => modelBridge.generate(o), gate });
  const g = (fn) => async (e, ...a) => { if (isLocked()) return lockedReply(); try { return await fn(...a); } catch (err) { return { ok: false, error: String((err && err.message) || err) }; } };
  ipcMain.handle('cc:studio:draft', g((o) => d.draft(o || {})));
  ipcMain.handle('cc:studio:draftCancel', g(() => d.cancel()));
  return d;
}

module.exports = { createStudioDraft, registerStudioDraftIpc };
