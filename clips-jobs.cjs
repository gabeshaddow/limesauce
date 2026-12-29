'use strict';
// Clips studio jobs: submit long videos to the local OpenShorts API (http://127.0.0.1:18744),
// poll their status in the MAIN process (so jobs survive tab switches and app restarts),
// persist jobs and results to <dataDir>/clips-jobs.json, and push changes to the renderer.
//
// Jobs go through a local queue: one video is sent to OpenShorts at a time, the rest wait
// ('waiting', persisted, resumed after a restart). When OpenShorts finishes, a finishing pass
// applies the settings OpenShorts has no job field for (caption style, hook placement,
// blurred background, silence/filler trims, profanity filter) through its per-clip endpoints,
// then the Mission Control ffmpeg post-step (4:5, logo, outro, music, loudness, 720p).
// Per-clip editing (re-cut, restyle, new copy from the local 27B, thumbnail) lives here too.
// OpenShorts has no cancel endpoint for /api/process jobs, so Cancel stops watching locally.
//
// The work is split into feature modules under clips-jobs/ (helpers, queue, library, own-engine, finishing,
// styling, captions, clip-edits, ipc). This file builds the shared state they work on and keeps the
// public exports.
const fs = require('node:fs');
const path = require('node:path');
const S = require('./clips-settings.cjs');
const {
  API_BASE, layoutsFor, platformOf, validUrl, parseLinks, stageOf, failureReason, mapClip, sortByScore,
} = require('./clips-jobs/helpers.cjs');
const { registerClipsJobsIpc } = require('./clips-jobs/ipc.cjs');

const { normalizeSettings, processFields, buildBody, safeName } = S;

function createClipsJobs({
  dataDir, outputRoot, downloadsDir, apiBase = API_BASE, fetchImpl = globalThis.fetch,
  intervalMs = 4000, now = () => Date.now(), openAsBlob = fs.openAsBlob, post = null, llm = null,
  viral = undefined, styles = undefined, libraryRoot = null, jobsCore = null, own = undefined, captureRecipes = true, starter = null,
} = {}) {
  // Mission Control's own engine (clips-own.cjs): source cache + cut; used when OpenShorts' job folder is gone.
  const CO = require('./clips-own.cjs');
  const OWN = own !== undefined ? own : CO.createClipsOwn({ dataDir });
  // Viral edit engine + styles (built lazily so tests and older callers need nothing new)
  const V = viral !== undefined ? viral : require('./viral-engine.cjs').defaultEngine({ dataDir, llm: llm && llm.complete ? llm : null });
  const ST = styles !== undefined ? styles : require('./viral-styles.cjs').createStyles({ configDir: path.join(__dirname, 'config', 'viral-styles'), dataDir });
  const HFR = () => require('./hyperframes-render.cjs').sharedRenderer({ dataDir });
  const store = path.join(dataDir, 'clips-jobs.json');
  let jobs = [];
  try { jobs = JSON.parse(fs.readFileSync(store, 'utf8')).jobs || []; } catch { jobs = []; }
  for (const j of jobs) {
    j.settings = normalizeSettings(j.settings || {});
    if (j.status === 'submitting') {
      j.status = 'failed'; j.stage = 'Failed';
      j.error = 'LimeSauce closed before OpenShorts accepted this job. Press Try again.';
    }
    for (const c of j.clips || []) {
      c.busy = null;
      // Clips stored before the title safety pass get it once (no model call); the original stays on record.
      if (!c.titleSafety && (c.title || c.hook)) { const s = require('./title-safety.cjs').safeClipCopy(c); c.title = s.title; c.hook = s.hook; c.titleSafety = s.safety; }
    }
    if (Array.isArray(j.viralQueue) && j.viralQueue.length) j.viralResume = true;
  }
  const listeners = new Set();
  const finishing = new Set();
  const locks = new Map();

  // Shared state for the feature modules in clips-jobs/. jobs, timer, polling and stopped change over time,
  // so every module reads them from X when it runs; calls between modules go through X as well.
  const X = {
    dataDir, outputRoot, downloadsDir, apiBase, fetchImpl, intervalMs, now, openAsBlob, post, llm, libraryRoot, jobsCore, captureRecipes,
    CO, OWN, V, ST, HFR, store, listeners, finishing, locks,
    jobs, timer: null, polling: false, stopped: false,
    // OpenShorts rests until an old clip needs it (service-control.cjs onDemand).
    wake: starter ? () => starter.ensure('openshorts') : null,
  };

  const save = () => {
    try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(store, JSON.stringify({ v: 2, jobs: X.jobs.slice(0, 150).map(publicJob) }, null, 1)); } catch { /* best effort */ }
  };
  const publicJob = (job) => { const { done: _d, viralRunning: _vr, recipeCapturing: _rc, ...rest } = job; return rest; };
  // Clip files can vanish after a job finished (OpenShorts prunes its output
  // folders), so existence is re-checked on every read instead of trusting the
  // saved flag: a missing file shows the 'file is missing' tile, not a dead video.
  const seen = new Map();
  const there = (f) => {
    const hit = seen.get(f), t = now();
    if (hit && t - hit.at < 5000) return hit.ok;
    let ok = false; try { ok = fs.existsSync(f); } catch { ok = false; }
    seen.set(f, { ok, at: t });
    return ok;
  };
  const liveClip = (c) => {
    const out = { ...c };
    if (!out.file || !there(out.file)) { out.exists = false; out.missing = true; out.fileUrl = null; out.videoUrl = null; }
    else { out.exists = true; out.missing = false; }
    if (out.thumb && !there(out.thumb)) { out.thumbUrl = null; }
    return out;
  };
  const list = () => X.jobs.map(j => ({ ...publicJob(j), clips: j.clips ? j.clips.map(liveClip) : [] }));
  const emit = () => { const l = list(); for (const fn of listeners) { try { fn(l); } catch { /* ignore */ } } };
  const changed = () => { save(); emit(); };
  const find = (id) => X.jobs.find(j => j.id === String(id));
  const newId = () => 'c' + now().toString(36) + Math.random().toString(36).slice(2, 6);
  const ctx = (job) => ({ outputRoot, jobId: job.jobId, apiBase });
  Object.assign(X, { save, publicJob, there, liveClip, list, emit, changed, find, newId, ctx });
  X.SC = require('./source-clean.cjs');
  X.FF_TOOLS = require('./paths.cjs').FFMPEG_DIR;

  require('./clips-jobs/library.cjs')(X);
  require('./clips-jobs/own-engine.cjs')(X);
  require('./clips-jobs/queue.cjs')(X);
  require('./clips-jobs/finishing.cjs')(X);
  require('./clips-jobs/styling.cjs')(X);
  require('./clips-jobs/captions.cjs')(X);
  require('./clips-jobs/clip-edits.cjs')(X);
  const { SC } = X;

  function resume() {
    X.stopped = false;
    try { X.reconcile(); } catch { /* a bad record must not stop the app */ }
    for (const j of X.jobs) if (j.status === 'finishing') X.runFinish(j);
    for (const j of X.jobs) if (j.viralResume && j.status === 'completed' && V) X.runViralQueue(j);
    X.schedule(); X.pump();
    return X.jobs.filter(j => j.status === 'queued' || j.status === 'processing' || j.status === 'waiting').length;
  }
  function stop() { X.stopped = true; if (X.timer) { clearTimeout(X.timer); X.timer = null; } }
  /** Is any of the owner's Clips work running (background previews wait for this)? */
  function busy() {
    return X.jobs.some(j => ['submitting', 'queued', 'processing', 'waiting', 'finishing'].includes(j.status) || (Array.isArray(j.viralQueue) && j.viralQueue.length) || (j.clips || []).some(c => c.busy));
  }

  const {
    start, startMany, startFile, retry, remake, safeTitles, reconcile, cancel, remove, locate, saveAll, saveSelected, pollOnce,
    edl, recutClip, restyleClip, rewriteClip, thumbnailClip, viralClip, setClipLayers, stylePreview, cleanPreview, cancelPreview,
    findClipText, cleanClipText, clearClipText, viralScoreBefore, viralUndo, viralBatch, viralCancel, cancelClip,
    backfillCaptions, captionsSaved, captionsVideo,
  } = X;
  return {
    list, start, startMany, startFile, retry, remake, safeTitles, reconcile, libraryRoot, cancel, remove, locate, saveAll, saveSelected, pollOnce, resume, stop, busy,
    edl, recutClip, restyleClip, rewriteClip, thumbnailClip, viralClip, setClipLayers, stylePreview, cleanPreview, cancelPreview, findClipText, cleanClipText, clearClipText, inpaintInfo: () => SC.inpaintAvailable(), viralScoreBefore, viralUndo, viralBatch, viralCancel, cancelClip, backfillCaptions, captionsSaved, captionsVideo, styles: ST, idle: () => Promise.all([...locks.values()]),
    onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    store,
  };
}

module.exports = {
  createClipsJobs, registerClipsJobsIpc, normalizeSettings, layoutsFor, processFields, buildBody, parseLinks,
  stageOf, failureReason, mapClip, sortByScore, platformOf, validUrl, safeName, API_BASE,
};
