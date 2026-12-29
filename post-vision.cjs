'use strict';
// Key-frame descriptions for Post Studio with the local Qwen3-VL 4B inside ComfyUI (same model the
// Fireplace still check uses). GPU work waits politely: while ComfyUI is busy with someone else's
// render the job reports "waiting for GPU" and polls; it never cancels anything.
const fs = require('node:fs');
const path = require('node:path');
const { waitForPrompt } = require('./comfy-wait.cjs');
const { mins } = require('./stall-watch.cjs');

const QUESTION = 'Describe this video frame for a social media editor in one or two plain sentences: who or what is in it, the setting, the mood, and any readable text. No lists.';

function visionGraph(image, question = QUESTION) {
  return {
    '1': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen3vl_4b_fp8_scaled.safetensors', type: 'krea2', device: 'default' } },
    '2': { class_type: 'LoadImage', inputs: { image } },
    '3': { class_type: 'TextGenerate', inputs: { clip: ['1', 0], prompt: question, max_length: 160, sampling_mode: 'off', image: ['2', 0] } },
    '4': { class_type: 'PreviewAny', inputs: { source: ['3', 0] } },
  };
}

// No fixed deadline (Leftovers a): waiting for someone else's render never gives up on its own (it stops on
// cancel, or after queueWaitMs only when a caller sets one, e.g. Studio IQ's 'vision wait' minutes), and
// the run itself is watched by comfy-wait's heartbeat: only stallMs without progress while running fails it.
function createVision({ base = require('./comfy-address.cjs').BASE, fetchImpl = require('./comfy-start.cjs').comfyFetch, sleep = (ms) => new Promise(r => setTimeout(r, ms)), pollMs = 3000, maxWaitMs = null, queueWaitMs = maxWaitMs, stallMs = 5 * 60000, now = () => Date.now() } = {}) {
  const j = async (p, init) => { const r = await fetchImpl(base + p, { ...init, signal: AbortSignal.timeout(15000) }); if (!r.ok) throw new Error('ComfyUI ' + p + ' answered ' + r.status); return r.json(); };
  async function busy() {
    const q = await j('/queue');
    const own = (q.queue_running || []).length + (q.queue_pending || []).length;
    return own || (await require('./outside-gpu.cjs').outsideJobs({ fetchImpl })).count; // Comfy Desktop shares the card
  }
  /** describe(file, {onWait, cancelled}) -> { ok, text } ; waits while the GPU is busy. */
  async function describe(file, { onWait = () => {}, cancelled = () => false } = {}) {
    try { const CS = require('./comfy-start.cjs'); if (fetchImpl === CS.comfyFetch) await CS.ensureComfy(); await j('/queue'); } catch (e) { return { ok: false, error: 'ComfyUI is not running, so frames were not described.' }; }
    const t0 = now();
    for (;;) {
      let n = 0; try { n = await busy(); } catch { n = 0; }
      if (n <= 0) break;
      if (cancelled()) return { ok: false, error: 'Stopped.' };
      onWait('waiting for GPU');
      if (queueWaitMs && now() - t0 > queueWaitMs) return { ok: false, error: `The GPU stayed busy for ${mins(queueWaitMs)} (another render was running); frames not described yet.` };
      await sleep(pollMs * 5);
    }
    const form = new FormData();
    form.append('image', new Blob([fs.readFileSync(file)], { type: 'image/jpeg' }), 'post-' + path.basename(file));
    form.append('overwrite', 'true');
    const up = await (await fetchImpl(base + '/upload/image', { method: 'POST', body: form })).json();
    const sub = await j('/prompt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: visionGraph(up.name), client_id: 'commandcenter-post' }) });
    let rec;
    try {
      rec = await waitForPrompt(sub.prompt_id, { base, fetchImpl, sleep, now, pollMs, stallMs, shouldStop: cancelled, onState: (st) => { if (st.phase === 'queued') onWait('waiting for GPU'); } });
    } catch (e) {
      const kind = e && e.detail && e.detail.kind;
      if (kind === 'cancelled') return { ok: false, error: 'Stopped.' };
      if (kind === 'error') return { ok: false, error: 'The vision model failed in ComfyUI. ' + String(e.message).replace(/^Generation error: /, '') };
      return { ok: false, error: String((e && e.message) || e) };
    }
    const texts = [];
    for (const o of Object.values((rec && rec.outputs) || {})) for (const x of [].concat(o.text || [])) texts.push(String(x));
    if (texts.length) return { ok: true, text: texts.join(' ').replace(/\s+/g, ' ').replace(/\u2014/g, ',').trim().slice(0, 400) };
    return { ok: false, error: 'The vision model finished without any text.' };
  }
  return { describe, busy };
}

module.exports = { createVision, visionGraph, QUESTION };
