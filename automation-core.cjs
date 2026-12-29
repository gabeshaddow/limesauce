// One-click automation (hardening Phase 6): 'Run again' and 'Save as preset' for every panel and every
// finished job card. A successful run is reproduced in one click with the identical input and seed:
//
//   ref = { panel, id } where panel is studio | music | clips-run | fireplace |
//         upscale | editor | recipe | job, and id is that panel's own record or job id; or { jobId } for
//         any job in the job engine (Agents > Live), which is mapped to its panel here.
//
// Each panel registers a runner: inputOf(id) -> { ok, input, seed, title } (the exact stored input) and
// run(input, { rerunOf }) -> { ok, id?, note? } (starts it again the way the panel itself would).
// Presets are the same inputs under a name in the shared store (presets-store.cjs).
'use strict';
const { PANEL_LABEL } = require('./presets-store.cjs');

/** Which panel owns a job-engine job (by kind). */
function panelOfJob(job) {
  const k = String((job && job.kind) || '');
  if (k === 'clips') return 'clips-run';
  if (k === 'fireplace') return 'fireplace';
  if (k === 'editor:export') return 'editor';
  if (k.startsWith('recipe:')) return 'recipe';
  if (k === 'studio-gen') return 'studio';
  if (job && job.source === 'engine') return 'job';
  return null;
}
const extId = (job) => (job && job.extId) || String((job && job.id) || '').replace(/^[^:]+:/, '');

function createAutomation({ store, core = null, runners = {}, log = () => {} } = {}) {
  const R = { ...runners };
  // Any engine job (editor captions, character sheets, style copy, research): same kind, same input.
  if (core && !R.job) R.job = {
    inputOf: (id) => { const j = core.get(id); return j ? { ok: true, input: { kind: j.kind, input: j.input || {} }, title: j.title } : { ok: false, error: 'That job is no longer in the job list.' }; },
    run: (input) => { const r = core.start(String(input.kind || ''), JSON.parse(JSON.stringify(input.input || {})), { priority: 'high' }); if (r && r.promise) r.promise.catch(() => {}); return r && r.ok ? { ok: true, id: r.id } : r; },
  };
  if (core && !R.editor) R.editor = {
    inputOf: (id) => { const j = core.get(id); return j ? { ok: true, input: j.input || {}, title: j.title } : { ok: false, error: 'That export is no longer in the job list.' }; },
    run: (input, o = {}) => { const r = core.start('editor:export', JSON.parse(JSON.stringify(input || {})), { title: 'Export: ' + ((input && input.project && input.project.name) || 'edit'), priority: 'high', rerunOf: o.rerunOf || null }); if (r && r.promise) r.promise.catch(() => {}); return r && r.ok ? { ok: true, id: r.id } : r; },
  };

  /** { jobId } -> { panel, id } (job-engine ids carry the kind; adapted jobs keep their module id). */
  function resolve(ref = {}) {
    if (ref.panel && ref.id) return { ok: true, panel: String(ref.panel), id: String(ref.id) };
    if (ref.jobId && core) {
      const j = core.get(String(ref.jobId));
      if (!j) return { ok: false, error: 'That job is no longer in the job list.' };
      const panel = panelOfJob(j);
      if (!panel || !R[panel]) return { ok: false, error: 'This kind of job is run again from the page that made it.' };
      const id = j.source === 'adapter' ? extId(j) : j.id;
      return { ok: true, panel, id, job: j };
    }
    return { ok: false, error: 'Nothing to run again.' };
  }
  function inputOf(ref) {
    const r = resolve(ref); if (!r.ok) return r;
    const run = R[r.panel]; if (!run || !run.inputOf) return { ok: false, error: `${PANEL_LABEL[r.panel] || r.panel} cannot run things again yet.` };
    const x = run.inputOf(r.id);
    return x && x.ok ? { ...x, panel: r.panel, id: r.id } : x || { ok: false, error: 'No stored settings for that run.' };
  }
  async function rerun(ref) {
    const x = inputOf(ref); if (!x.ok) return x;
    const out = await R[x.panel].run(JSON.parse(JSON.stringify(x.input)), { rerunOf: x.id, seed: x.seed });
    log(`run again ${x.panel} ${x.id} -> ${(out && (out.id || out.error)) || ''}`);
    return out && out.ok ? { ...out, panel: x.panel, from: x.id, seed: x.seed ?? null, note: out.note || 'Started again with the same settings' + (x.seed != null ? ` and seed ${x.seed}.` : '.') } : out;
  }
  function saveFrom(ref, name) {
    const x = inputOf(ref); if (!x.ok) return x;
    return store.view(x.panel).save({ name: String(name || x.title || 'Preset'), input: x.input, seed: x.seed ?? null, fromJob: x.id });
  }
  const presets = (panel) => ({ ok: true, presets: store.view(String(panel)).list() });
  const savePreset = (panel, p = {}) => store.view(String(panel)).save({ name: p.name, input: p.input, seed: p.seed ?? null });
  const removePreset = (panel, id) => store.view(String(panel)).remove(String(id));
  async function runPreset(panel, id) {
    const pr = store.view(String(panel)).get(String(id));
    if (!pr) return { ok: false, error: 'No such preset.' };
    const run = R[pr.panel]; if (!run) return { ok: false, error: `${PANEL_LABEL[pr.panel] || pr.panel} presets open on their page.` };
    const out = await run.run(JSON.parse(JSON.stringify(pr.input)), { preset: pr.id, seed: pr.seed });
    return out && out.ok ? { ...out, note: out.note || `Started "${pr.name}".` } : out;
  }
  /** Which panels can run again (the renderer hides the button where a panel has no runner). */
  const panels = () => Object.keys(R);
  return { resolve, inputOf, rerun, saveFrom, presets, savePreset, removePreset, runPreset, panels, info: () => store.info() };
}

/** IPC: cc:automation (allowlisted ops). Every handler is behind the security lock. */
function registerAutomationIpc({ ipcMain, isLocked, lockedReply, automation }) {
  const gate = (fn) => async (e, ...a) => { if (isLocked()) return lockedReply(); try { return await fn(...a); } catch (err) { return { ok: false, error: String((err && err.message) || err) }; } };
  const OPS = {
    inputOf: (ref) => automation.inputOf(ref || {}),
    rerun: (ref) => automation.rerun(ref || {}),
    saveFrom: (ref, name) => automation.saveFrom(ref || {}, name),
    presets: (panel) => automation.presets(panel),
    savePreset: (panel, p) => automation.savePreset(panel, p || {}),
    removePreset: (panel, id) => automation.removePreset(panel, id),
    runPreset: (panel, id) => automation.runPreset(panel, id),
    panels: () => ({ ok: true, panels: automation.panels() }),
    info: () => ({ ok: true, ...automation.info() }),
  };
  ipcMain.handle('cc:automation', gate((op, ...args) => (OPS[String(op || '')] ? OPS[String(op)](...args) : { ok: false, error: 'unknown op' })));
}

module.exports = { createAutomation, registerAutomationIpc, panelOfJob };
