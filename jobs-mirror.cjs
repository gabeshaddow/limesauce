// The remaining long jobs on jobs-core (DIRECTIVE-NEXT-EVOLUTION Phase 2.1): Hyperframes
// renders, Post Studio jobs, Evolve runs, Studio IQ crawls and downloads. Each module keeps its own runner,
// state file and IPC; an adapter maps its jobs to steps so they show in Activity and Agents with one status
// vocabulary, Cancel goes back to the module, Retry from this step goes where the module can really pick up,
// and GPU steps claim the shared GPU scheduler while they run (so recipes and the one-shot wait for them).
'use strict';

const S = (m) => (st) => m[st] || st || 'queued';
const iso = (t) => (t == null ? undefined : typeof t === 'number' ? new Date(t).toISOString() : String(t));
const strip = (r) => { if (r && r.promise) { r.promise.catch(() => {}); const { promise, ...rest } = r; return rest; } return r; };

/** Hyperframes renders: queue, render (GPU, waits for ComfyUI), save. Resume renders again from the saved scenes. */
function hyperframesAdapter({ renderer }) {
  const status = S({ queued: 'queued', building: 'running', 'waiting-gpu': 'waiting-gpu', running: 'running', done: 'done', error: 'error', cancelled: 'cancelled', interrupted: 'interrupted' });
  return {
    autoResume: true, // after a restart it renders again from the saved scenes (hardening Phase 6)
    gpuSteps: new Set(['render']),
    map(j) {
      const st = status(j.status); const pct = j.pct == null ? null : Number(j.pct);
      const render = st === 'done' ? 'done' : ['error', 'cancelled', 'interrupted'].includes(st) ? st : j.status === 'queued' ? 'pending' : st === 'waiting-gpu' ? 'waiting-gpu' : 'running';
      const steps = [
        { name: 'queue', label: 'In the render queue', state: j.status === 'queued' ? 'running' : 'done', detail: j.status === 'queued' ? String(j.stage || '') : '' },
        { name: 'render', label: 'Render the video', state: render, detail: render === 'done' ? '' : String(j.error || j.stage || '').slice(0, 400), pct: render === 'running' ? pct : null, gpu: true },
        { name: 'save', label: 'Save the file', state: st === 'done' ? 'done' : 'pending', detail: st === 'done' ? String(j.out || '') : '' },
      ];
      return { job: { id: j.id, title: 'Render: ' + String(j.label || j.template || 'video').slice(0, 80), status: st, stage: j.stage || '', error: j.error || null, note: j.note || null, createdAt: j.createdAt, updatedAt: j.updatedAt || j.endedAt, page: null, result: j.status === 'done' ? { video: j.out } : null }, steps };
    },
    retryFrom: (id) => strip(renderer.resume(id)),
    resume: (id) => strip(renderer.resume(id)),
    cancel: (id) => renderer.cancel(id),
    retryPoints: (job) => (['error', 'cancelled', 'interrupted'].includes(job.status) ? ['render'] : []),
  };
}

/** Post Studio: understand, make a version per platform, write captions, then the owner's review. Never approves. */
function postAdapter({ studio }) {
  const status = S({ queued: 'queued', running: 'running', 'waiting-gpu': 'waiting-gpu', review: 'done', scheduled: 'done', done: 'done', skipped: 'done', error: 'error', cancelled: 'cancelled', interrupted: 'interrupted' });
  return {
    gpuSteps: new Set(['understand']),
    map(j) {
      const st = status(j.status); const d = j.done || {};
      const stepText = String(j.step || '');
      const at = !d.understand ? 'understand' : !d.render ? 'render' : 'write';
      const live = (name) => (name !== at ? (['understand', 'render', 'write'].indexOf(name) < ['understand', 'render', 'write'].indexOf(at) ? 'done' : 'pending') : st === 'done' ? 'done' : ['error', 'cancelled', 'interrupted'].includes(st) ? st : j.status === 'waiting-gpu' ? 'waiting-gpu' : j.status === 'queued' ? 'pending' : 'running');
      const steps = [
        { name: 'understand', label: 'Understand the content', state: d.understand ? 'done' : live('understand'), detail: at === 'understand' ? stepText : '' },
        { name: 'render', label: 'A version per platform', state: d.render ? 'done' : live('render'), detail: at === 'render' ? stepText : '' },
        { name: 'write', label: 'Captions and titles', state: st === 'done' ? 'done' : live('write'), detail: at === 'write' ? stepText : '' },
        { name: 'review', label: 'Waiting for your review', state: j.status === 'review' ? 'running' : ['scheduled', 'done', 'skipped'].includes(j.status) ? 'done' : 'pending', detail: j.status === 'review' ? 'Approve in Schedule post. Nothing is sent before that.' : '' },
      ];
      const title = (j.content && j.content.title) || 'post';
      return { job: { id: j.id, title: 'Post: ' + String(title).slice(0, 80), status: st, stage: j.status === 'review' ? 'Ready for your review' : stepText, error: j.error || null, note: null, createdAt: j.createdAt, updatedAt: j.updatedAt, page: 'post', waitingForOwner: j.status === 'review', result: (j.versions || []).length ? { versions: j.versions.length } : null }, steps };
    },
    retryFrom: (id) => studio.retry(id),
    resume: (id) => studio.retry(id),
    cancel: (id) => studio.cancel(id),
    retryPoints: (job) => (['error', 'cancelled', 'interrupted'].includes(job.status) ? [(job.steps.find((s) => s.state !== 'done') || {}).name].filter(Boolean) : []),
  };
}

/** Evolve (GEPA) runs: wait for the GPU, evolve, pick the winner. Started again from the Library, not resumed. */
function evolveAdapter({ evolve }) {
  const status = S({ queued: 'queued', waiting: 'waiting-gpu', running: 'running', done: 'done', error: 'error', cancelled: 'cancelled', interrupted: 'interrupted' });
  return {
    gpuSteps: new Set(['run']),
    map(j) {
      const st = status(j.status);
      const run = st === 'done' ? 'done' : ['error', 'cancelled', 'interrupted'].includes(st) ? st : st === 'waiting-gpu' ? 'waiting-gpu' : st === 'queued' ? 'pending' : 'running';
      const steps = [
        { name: 'run', label: 'Try new prompt versions', state: run, detail: String(j.error || j.stage || '').slice(0, 400), gpu: true },
        { name: 'approve', label: 'Approve the winner', state: st === 'done' ? (j.approved != null ? 'done' : 'running') : 'pending', detail: st === 'done' && j.approved == null ? 'Approve or skip in the Prompt Library.' : '' },
      ];
      return { job: { id: j.id, title: 'Evolve: ' + String(j.promptId || j.target || 'prompt').slice(0, 80), status: st, stage: j.stage || '', error: j.error || null, note: j.note || null, createdAt: j.createdAt, updatedAt: j.updatedAt || j.endedAt, page: 'knowledge', result: j.best ? { best: j.best.score != null ? j.best.score : null } : null }, steps };
    },
    cancel: (id) => evolve.cancel(id),
    retryPoints: () => [],
  };
}

/** What a YouTube job is called in Activity. `say` ones also show what was asked; the others only carry ids. */
const SIQ_WORDS = { ideas: 'Make video ideas', coach: 'Ask the coach', draftseo: 'Draft a title and description', translate: 'Translate', format: 'Copy how a video is built', tagranks: 'Check tags in search', ranks: 'Check search rank', inspect: 'Look up a keyword',
  social: 'Read a channel on another site', indexVideo: 'Read one video', comments: 'Read the comments', replies: 'Draft replies', commentread: 'Read new comments', searchmock: 'Show it in search', live: 'Live numbers', interest: 'Search interest', watch: 'Check the first 60 seconds', brolldescribe: 'Describe your pictures and videos' };
const SIQ_SAY = new Set(['coach', 'draftseo', 'inspect', 'interest', 'translate']);
const CRAWL_WORDS = { nightly: 'full update', light: 'quick update', dense: 'view counts', 'enrich-own': 'your videos', rescore: 'new scores' };
function siqTitle(j) {
  const label = String(j.label || '').trim();
  if (j.kind === 'crawl') return 'Reading YouTube: ' + (CRAWL_WORDS[label] || label || 'update');
  return 'YouTube: ' + (SIQ_WORDS[j.kind] || String(j.kind || 'job')) + (SIQ_SAY.has(j.kind) && label ? ', "' + label + '"' : '');
}

/** Studio IQ crawls and jobs (they run in the Studio IQ server). Cancel goes to the server. */
function siqAdapter({ call }) {
  const status = S({ running: 'running', done: 'done', error: 'error', cancelled: 'cancelled' });
  return {
    map(j) {
      const st = status(j.status);
      return { job: { id: j.id, title: siqTitle(j).slice(0, 90), status: st, stage: j.step || '', error: j.error || null, createdAt: j.startedAt, updatedAt: j.endedAt || j.startedAt, page: 'studioiq', result: null },
        steps: [{ name: 'run', label: j.kind === 'crawl' ? 'Read public YouTube pages, one a second' : (SIQ_WORDS[j.kind] || String(j.kind || 'Run')), state: st === 'done' ? 'done' : st, detail: String(j.error || j.step || '').slice(0, 400) }] };
    },
    cancel: (id) => call('cancel', { id }),
    retryPoints: () => [],
  };
}

/** Downloads (yt-dlp and gallery-dl). One step with the real percent. Try again queues the same link again. */
function downloadsAdapter({ downloader }) {
  const status = S({ queued: 'queued', running: 'running', paused: 'paused', done: 'done', failed: 'error', cancelled: 'cancelled' });
  const speed = (b) => (typeof b === 'number' && b > 0 ? (b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB a second' : Math.max(1, Math.round(b / 1024)) + ' KB a second') : typeof b === 'string' ? b : '');
  return {
    limit: 120,
    map(j) {
      const st = status(j.status);
      const name = j.title || (j.file ? String(j.file).split(/[\\/]/).pop() : j.url);
      const what = j.kind === 'images' ? 'images' : j.kind === 'audio' || j.kind === 'mp3' ? String(j.choiceLabel || 'MP3') : 'video';
      const eta = typeof j.eta === 'number' ? j.eta + ' s left' : j.eta ? 'ETA ' + j.eta : '';
      return { job: { id: j.id, title: `Download (${what}): ` + String(name || '').slice(0, 80), status: st, stage: j.stage || '', error: j.error || null, note: j.note || null, createdAt: iso(j.addedAt || j.startedAt), updatedAt: iso(j.finishedAt || j.startedAt || j.addedAt), page: 'tools?tool=downloader', result: j.status === 'done' && j.file ? { file: j.file } : null },
        steps: [{ name: 'download', label: 'Download', state: st === 'done' ? 'done' : st === 'queued' || st === 'paused' ? 'pending' : st, detail: st === 'running' ? [j.stage, speed(j.speed), eta].filter(Boolean).join(', ') : String(j.error || j.note || ''), pct: j.percent == null ? null : Number(j.percent) }] };
    },
    retryFrom: (id) => downloader.retry(id),
    // Resume in Activity carries a paused download on, the same as Resume on its own page. Only ever on a click (no autoResume).
    resume: (id) => downloader.resume(id),
    cancel: (id) => downloader.cancel(id),
    retryPoints: (job) => (['error', 'cancelled'].includes(job.status) ? ['download'] : []),
  };
}

/** File shrinker (ffmpeg). One step with ffmpeg's own percent. Try again runs the same file with the same settings. */
function shrinkAdapter({ shrinker }) {
  // A skipped file ended well: the original was kept on purpose, and the row says why.
  const status = S({ queued: 'queued', running: 'running', done: 'done', skipped: 'done', failed: 'error', cancelled: 'cancelled' });
  const base = (f) => String(f || '').split(/[\\/]/).pop();
  return {
    limit: 120, // the shrinker keeps up to 60 finished rows plus everything still waiting
    map(j) {
      const st = status(j.status);
      const name = j.status === 'done' && j.out ? base(j.out) : j.name || base(j.file);
      const live = st === 'running' ? [j.fps ? Math.round(j.fps) + ' fps' : '', j.eta != null && j.percent > 0 ? j.eta + ' s left' : '', j.passes > 1 ? `pass ${j.pass || 1} of ${j.passes}` : ''].filter(Boolean).join(', ') : '';
      return { job: { id: j.id, title: 'Shrink: ' + String(name || 'file').slice(0, 80), status: st, stage: st === 'running' ? 'Shrinking' : '', error: st === 'error' ? j.error || null : null, note: st === 'cancelled' ? j.error || null : j.status === 'skipped' ? 'Kept the original' : null, createdAt: iso(j.addedAt), updatedAt: iso(j.endedAt || j.startedAt || j.addedAt), page: 'tools?tool=shrink', result: j.status === 'done' && j.out ? { file: j.out } : null },
        steps: [{ name: 'shrink', label: 'Shrink', state: st === 'done' ? 'done' : st === 'queued' ? 'pending' : st, detail: st === 'running' ? live : String(j.error || ''), pct: st === 'running' && j.percent != null ? Number(j.percent) : null }] };
    },
    retryFrom: (id) => shrinker.retry(id),
    cancel: (id) => shrinker.cancel(id),
    retryPoints: (job) => (['error', 'cancelled'].includes(job.status) ? ['shrink'] : []),
  };
}

/** Easy video (FreeVideo). One step with FreeVideo's own percent. It holds the graphics card through the shared queue itself. */
function easyVideoAdapter({ easyVideo }) {
  const status = S({ queued: 'queued', running: 'running', done: 'done', failed: 'error', cancelled: 'cancelled' });
  return {
    limit: 120, // the list keeps up to 60 rows plus everything still waiting
    map(j) {
      const st = status(j.status);
      const left = j.eta > 0 ? (j.eta < 60 ? 'less than a minute left' : `about ${Math.round(j.eta / 60)} min left`) : '';
      return { job: { id: j.id, title: 'Video: ' + String(j.prompt || '').replace(/\s+/g, ' ').slice(0, 80), status: st, stage: st === 'running' ? j.stage || 'Making your video' : '', error: st === 'error' ? j.error || null : null, note: null, createdAt: iso(j.createdAt), updatedAt: iso(j.endedAt || j.startedAt || j.createdAt), page: 'freevideo', result: j.status === 'done' && j.file ? { file: j.file } : null },
        steps: [{ name: 'make', label: 'Make the video', state: st === 'done' ? 'done' : st === 'queued' ? 'pending' : st, detail: st === 'running' ? [j.stage, left].filter(Boolean).join(', ') : String(j.error || ''), pct: st === 'running' && j.percent != null ? Number(j.percent) : null }] };
    },
    retryFrom: (id) => easyVideo.retry(id),
    cancel: (id) => easyVideo.cancel(id),
    retryPoints: (job) => (['error', 'cancelled'].includes(job.status) ? ['make'] : []),
  };
}

/** Clipper: one flat list for Activity, a video being read and every export. */
function clipperRows(state) {
  const st = state || {};
  return [
    ...(st.projects || []).filter((p) => ['queued', 'working', 'failed', 'cancelled'].includes(p.status)).map((p) => ({ ...p, row: 'read' })),
    ...(st.exports || []).map((e) => ({ ...e, row: 'export' })),
  ];
}
/** Clipper (ffmpeg and the speech model). One step with the real percent. Cancel stops the program that is running. */
function clipperAdapter({ clipper }) {
  const status = S({ queued: 'queued', working: 'running', running: 'running', done: 'done', failed: 'error', cancelled: 'cancelled' });
  return {
    limit: 120,
    map(j) {
      const st = status(j.status);
      const read = j.row === 'read';
      const title = read ? 'Find clips: ' + String(j.name || 'video').slice(0, 80) : 'Export clip: ' + String(j.title || j.name || 'clip').slice(0, 80);
      const live = read ? [j.stage, j.detail].filter(Boolean).join(', ') : [j.fps ? Math.round(j.fps) + ' fps' : '', j.eta != null && j.percent > 0 ? j.eta + ' s left' : ''].filter(Boolean).join(', ');
      return { job: { id: j.id, title, status: st, stage: st === 'running' ? (read ? j.stage || 'Reading' : 'Exporting') : '', error: st === 'error' ? j.error || null : null, note: st === 'cancelled' ? j.error || null : j.note || null, createdAt: iso(j.addedAt), updatedAt: iso(j.endedAt || j.startedAt || j.addedAt), page: 'clips', result: !read && j.status === 'done' && j.out ? { file: j.out } : null },
        steps: [{ name: read ? 'read' : 'export', label: read ? 'Find clips' : 'Export', state: st === 'done' ? 'done' : st === 'queued' ? 'pending' : st, detail: st === 'running' ? live : String(j.error || ''), pct: st === 'running' && j.percent != null ? Number(j.percent) : null }] };
    },
    retryFrom: (id) => (clipper.state().exports.some((e) => e.id === id) ? clipper.retryExport(id) : clipper.retry(id)),
    cancel: (id) => (clipper.state().exports.some((e) => e.id === id) ? clipper.cancelExport(id) : clipper.cancel(id)),
    retryPoints: (job) => (['error', 'cancelled'].includes(job.status) ? [job.steps && job.steps[0] ? job.steps[0].name : 'export'] : []),
  };
}

/** Creative Studio generations (Create, Effects, Music) while they run, so Cancel is always one click away in Activity. */
function studioGenAdapter({ bridge }) {
  return {
    gpuSteps: new Set(['generate']),
    map(j) {
      const what = String(j.modelTitle || j.modelId || 'Creative Studio').slice(0, 60);
      // Work still in line holds no place on the graphics card: the job it waits for may need that place.
      const line = !!j.wait && j.wait.phase === 'line';
      const detail = j.cancelling ? 'Cancelling...' : line ? 'Waiting for its turn' : j.wait && j.wait.phase === 'room' ? 'Waiting for the graphics card' : (j.wait && j.wait.phase === 'chat' ? 'Waiting for the chat model to load' : !j.promptId ? 'Getting ready' : j.wait && j.wait.phase === 'queued' ? (j.wait.ahead ? `Waiting in line: ${j.wait.ahead} ahead` : 'Next in line') : 'Rendering in ComfyUI');
      return { job: { id: j.jobId, title: 'Creative Studio: ' + what, status: line ? 'queued' : 'running', stage: detail, error: null, createdAt: iso(j.startedAt), updatedAt: iso(j.startedAt), page: /^music-/.test(j.modelId || '') ? 'music' : 'studio', result: null },
        steps: [{ name: 'generate', label: String(j.prompt || 'Generate').slice(0, 80), state: line ? 'pending' : 'running', detail, gpu: true, ...(j.wait && j.wait.phase === 'running' && j.wait.max > 0 && j.wait.step != null ? { pct: Math.min(100, Math.round((j.wait.step / j.wait.max) * 100)) } : {}) }] };
    },
    cancel: (id) => bridge.cancelJob(String(id)),
    retryPoints: () => [],
  };
}

/**
 * Connect sources to jobs-core. Each source: { kind, adapter, list() | listAsync(), subscribe?(fn), everyMs? }.
 * Sources without a change stream are polled (cheap: mirror only writes what changed).
 */
function startMirrors(core, sources, { setIntervalImpl = setInterval, defaultEveryMs = 3000 } = {}) {
  const timers = [];
  for (const src of sources) {
    core.registerAdapter(src.kind, src.adapter);
    const limit = src.adapter.limit || 40;
    const at = (x) => String((x && (x.updatedAt || x.endedAt || x.finishedAt || x.createdAt || x.startedAt)) || '');
    const when = (x) => { const v = at(x); return /^\d+$/.test(v) ? new Date(Number(v)).toISOString() : v; };
    const push = (l) => { try { core.mirror(src.kind, [...(l || [])].sort((a, b) => when(b).localeCompare(when(a))).slice(0, limit)); } catch { /* never break the module */ } };
    const pull = async () => { try { const l = src.listAsync ? await src.listAsync() : src.list(); if (Array.isArray(l)) push(l); } catch { /* keep the last list */ } };
    pull();
    if (src.subscribe) src.subscribe(push);
    else { const t = setIntervalImpl(pull, src.everyMs || defaultEveryMs); if (t && t.unref) t.unref(); timers.push(t); }
  }
  return { stop: () => timers.forEach((t) => clearInterval(t)) };
}

/** A stopped render whose file a later render finished is history, not something waiting for the owner. */
function supersede(list) {
  const done = new Set((list || []).filter((j) => j.status === 'done' && j.out).map((j) => j.out));
  return (list || []).filter((j) => !(['interrupted', 'error', 'cancelled'].includes(j.status) && j.out && done.has(j.out)));
}

/** main.js wiring: every module that exists gets its adapter. Studio IQ is polled over its local server. */
function attachAll({ core, renderer = null, post = null, evolve = null, siq = null, downloader = null, studio = null }) {
  const src = [];
  if (studio && studio.activeJobs && studio.cancelJob) src.push({ kind: 'studio-gen', adapter: studioGenAdapter({ bridge: studio }), everyMs: 1500, list: () => studio.activeJobs() });
  if (renderer) src.push({ kind: 'hyperframes', adapter: hyperframesAdapter({ renderer }), list: () => supersede(renderer.list()) });
  if (post && post._jobs) src.push({ kind: 'post', adapter: postAdapter({ studio: post }), list: () => post._jobs() });
  if (evolve) src.push({ kind: 'evolve', adapter: evolveAdapter({ evolve }), list: () => evolve.list() });
  if (siq) src.push({ kind: 'siq', adapter: siqAdapter({ call: siq.call }), everyMs: 10000, listAsync: async () => { const r = await siq.call('jobs', {}); return r && r.ok ? r.jobs : null; } });
  if (downloader) src.push({ kind: 'download', adapter: downloadsAdapter({ downloader }), list: () => downloader.list(), subscribe: (fn) => downloader.onChange(fn) });
  return startMirrors(core, src);
}

module.exports = { supersede, attachAll, studioGenAdapter, hyperframesAdapter, postAdapter, evolveAdapter, siqAdapter, downloadsAdapter, shrinkAdapter, easyVideoAdapter, clipperAdapter, clipperRows, startMirrors };
