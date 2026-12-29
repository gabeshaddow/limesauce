'use strict';
// ComfyUI HTTP helpers: combo lookup, /object_info cache, image upload and the heartbeat wait.
const comfyHeartbeat = require('../comfy-wait.cjs');
const { BASE } = require('../comfy-address.cjs');
// Resolve a wanted filename against a registered ComfyUI combo list (exact or path-suffixed).
// Checks required AND optional input sections (file loaders register some
// fields as optional with the file list as their default).
async function resolveCombo(endpoint, field, want) {
  try {
    const info = await (await fetch(BASE + '/object_info/' + endpoint, { signal: AbortSignal.timeout(15000) })).json();
    let list = null;
    const inp = (info?.[endpoint] || {}).input || {};
    for (const section of ['required', 'optional']) {
      const spec = (inp[section] || {})[field];
      if (spec !== undefined) { list = Array.isArray(spec) ? spec[0] : spec; break; }
    }
    const arr = Array.isArray(list) ? list : [];
    return arr.find(n => n === want || n.replace(/\\/g, '/').endsWith('/' + String(want).replace(/\\/g, '/'))) || null;
  } catch { return null; }
}
// /object_info entries for the classes in a graph (cached 60 s), for validateWorkflow before queueing:
// ComfyUI's 400 reply says only 'Prompt outputs failed validation', the node-level reason is in its log.
const objectInfoCache = new Map();
async function objectInfoFor(classes) {
  const out = {};
  for (const cls of new Set(classes)) {
    const hit = objectInfoCache.get(cls);
    if (hit && Date.now() - hit.at < 60000) { out[cls] = hit.info; continue; }
    try {
      const j = await (await fetch(BASE + '/object_info/' + encodeURIComponent(cls), { signal: AbortSignal.timeout(15000) })).json();
      if (j && j[cls]) { out[cls] = j[cls]; objectInfoCache.set(cls, { at: Date.now(), info: j[cls] }); }
    } catch {}
  }
  return out;
}
// Upload a buffer to ComfyUI's input folder; returns { name, subfolder, type }.
async function comfyUploadImage(buffer, name) {
  const form = new FormData();
  form.append('image', new Blob([buffer]), name);
  form.append('overwrite', 'true');
  form.append('subfolder', '');
  form.append('type', 'input');
  const r = await fetch(BASE + '/upload/image', { method: 'POST', body: form, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error('Photo upload to ComfyUI failed (HTTP ' + r.status + ').');
  return r.json();
}
const liveProgress = () => { try { return require('../comfy-progress-bridge.cjs').getProgress(); } catch { return null; } };
async function comfyWait(promptId, stallMs = 900000, shouldStop = null, o = {}) {
  return comfyHeartbeat.waitForPrompt(promptId, { stallMs, shouldStop, progress: liveProgress, ...o });
}

module.exports = { resolveCombo, objectInfoCache, objectInfoFor, comfyUploadImage, liveProgress, comfyWait };
