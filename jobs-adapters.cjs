// Adapters that put existing job modules on jobs-core (behind their current IPC, nothing else changes):
// - Clips (OpenShorts): stages parsed from its log become steps. OpenShorts cannot resume mid-way, so the only
//   retry point is "Send" (starts the same link or file again with the same settings) and the UI says so.
'use strict';

const CLIP_STEPS = [
  ['send', 'Send'], ['line', 'Wait in line'], ['download', 'Download'], ['transcribe', 'Transcribe'],
  ['pick', 'Pick moments'], ['render', 'Render clips'], ['finish', 'Finish'],
];
const STAGE_TO_STEP = { 'In your queue': 'send', Sending: 'send', Uploading: 'send', 'Waiting in line': 'line', Starting: 'download', Downloading: 'download', Transcribing: 'transcribe', 'Picking moments': 'pick', Rendering: 'render', Finishing: 'finish' };
const CLIP_STATUS = { waiting: 'queued', submitting: 'running', queued: 'running', processing: 'running', finishing: 'running', completed: 'done', failed: 'error', cancelled: 'cancelled' };

function clipsAdapter({ clipsJobs, limit = 40 }) {
  const lastStep = new Map(); // job id -> last active step seen (to place a later failure)
  return {
    gpuSteps: new Set(['transcribe']),
    limit,
    map(j) {
      const status = CLIP_STATUS[j.status] || 'running';
      let cur = STAGE_TO_STEP[j.stage];
      if (cur) lastStep.set(j.id, cur);
      if (!cur && (status === 'error' || status === 'cancelled')) cur = lastStep.get(j.id) || ((j.clips || []).length ? 'finish' : 'send');
      const ci = cur ? CLIP_STEPS.findIndex(([n]) => n === cur) : -1;
      const steps = CLIP_STEPS.map(([name, label], i) => {
        let state = 'pending';
        if (status === 'done') state = 'done';
        else if (ci >= 0 && i < ci) state = 'done';
        else if (i === ci) state = status === 'error' ? 'error' : status === 'cancelled' ? 'cancelled' : status === 'queued' ? 'pending' : 'running';
        const detail = i === ci ? String((status === 'error' ? j.error : j.detail) || j.note || '').slice(0, 400) : '';
        return { name, label, state, detail, log: i === ci ? (j.lastLines || []).slice(-20).map(String) : [] };
      });
      const title = 'Clips: ' + String(j.sourceTitle || j.label || 'video').slice(0, 80);
      return { job: { id: j.id, title, status, stage: j.stage || '', error: j.error || null, note: j.note || null, createdAt: j.createdAt ? new Date(j.createdAt).toISOString() : undefined, updatedAt: j.updatedAt ? new Date(j.updatedAt).toISOString() : undefined, page: 'clips', result: (j.clips || []).length ? { clips: j.clips.length } : null }, steps };
    },
    retryFrom(id) {
      const r = clipsJobs.retry(id);
      if (r && r.promise) r.promise.catch(() => {});
      const { promise, ...rest } = r || {};
      return { ...rest, note: 'OpenShorts cannot pick up half way, so this sends the same video again with the same settings as a new job.' };
    },
    cancel: (id) => clipsJobs.cancel(id),
    retryPoints: () => ['send'],
  };
}

/** Connect a module's change stream to jobs-core. `list()` gives the current jobs; `subscribe(fn)` pushes lists. */
function attach(core, kind, adapter, { list, subscribe }) {
  core.registerAdapter(kind, adapter);
  const push = (l) => { try { core.mirror(kind, (l || []).slice(0, adapter.limit || 40)); } catch { /* never break the module */ } };
  push(list());
  if (subscribe) subscribe(push);
  return push;
}

module.exports = { clipsAdapter, attach, CLIP_STEPS, STAGE_TO_STEP };
