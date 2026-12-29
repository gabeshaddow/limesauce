'use strict';
// FreeVideo (MiniMax H3 text-to-video) bridge for the FreeVideo tab.
//
// FreeVideo is a ComfyUI custom node (installed at <COMFY_ROOT>/custom_nodes/FreeVideo)
// that serves its full creative workspace on the ComfyUI page at
//   <our engine, comfy-address.cjs>/?freevideo=launch
// The engine (models, CUDA environment) is set up through FreeVideo's own
// /freevideo/setup routes; this module only reports that state and can start
// ComfyUI when it is down (comfy-start.cjs, the app's one starter). No CORS exists on those routes, so the renderer
// asks here instead of fetching 127.0.0.1 directly.

const { BASE } = require('./comfy-address.cjs');
const engine = require('./comfy-start.cjs');

const WORKSPACE_URL = BASE + '/?freevideo=launch';

const versionOf = (seen) => (seen.stats && seen.stats.system && seen.stats.system.comfyui_version) || null;

/**
 * The FreeVideo tab's one status call: ComfyUI health plus FreeVideo's engine
 * readiness and any setup task in flight (install/repair progress).
 */
async function status() {
  const seen = await engine.look();
  const comfy = seen.state === 'ours';
  const out = { ok: true, comfy, comfyVersion: comfy ? versionOf(seen) : null, workspaceUrl: WORKSPACE_URL, engine: null };
  if (seen.state === 'foreign') out.error = seen.error;
  if (!comfy) return out;
  try {
    const r = await fetch(BASE + '/freevideo/setup', { signal: AbortSignal.timeout(8000) });
    if (!r.ok) { out.engine = { ready: false, detail: 'The FreeVideo node is not loaded. Restart ComfyUI.' }; return out; }
    const d = await r.json();
    const disc = d.discovery || {};
    const task = d.task || {};
    const progress = task.progress || {};
    const group = (Array.isArray(task.model_groups) ? task.model_groups : []).find(g => g && (g.state === 'downloading' || g.downloaded_bytes > 0)) || null;
    out.engine = {
      ready: !!disc.ready,
      detail: typeof disc.detail === 'string' ? disc.detail : '',
      task: {
        status: task.status || 'idle',
        action: task.action || null,
        fraction: typeof progress.fraction === 'number' ? progress.fraction : null,
        remainingSeconds: typeof progress.remaining_seconds === 'number' ? progress.remaining_seconds : null,
        group: group ? { id: group.id, done: group.downloaded_bytes, total: group.total_bytes } : null,
      },
    };
  } catch (e) {
    out.engine = { ready: false, detail: 'Could not read the FreeVideo setup state: ' + (e && e.message || e) };
  }
  return out;
}

/** Start our ComfyUI when it is closed and wait until it answers. A live one is a no-op. */
async function start() {
  try {
    await engine.ensureComfy();
    return { ok: true, version: versionOf(await engine.look()) };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

/** Open the workspace in the default browser; only the local ComfyUI URL is ever passed. */
function openWorkspace() {
  const { shell } = require('electron');
  return shell.openExternal(WORKSPACE_URL).then(() => ({ ok: true, url: WORKSPACE_URL }), (e) => ({ ok: false, error: (e && e.message) || String(e) }));
}

module.exports = { status, start, openWorkspace, WORKSPACE_URL };
