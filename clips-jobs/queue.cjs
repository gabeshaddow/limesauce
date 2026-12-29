'use strict';
// Clips jobs: the OpenShorts side. API client, status polling, the local queue (one video goes to
// OpenShorts at a time) and the job-level actions (start, retry, remake, safe titles, cancel, remove).
const fs = require('node:fs');
const path = require('node:path');
const S = require('../clips-settings.cjs');
const {
  VIDEO_EXT, BUSY, ACTIVE, platformOf, validUrl, parseLinks, meaningful, stageOf, failureReason, slash, mapClip, sortByScore,
} = require('./helpers.cjs');
const { normalizeSettings, processFields, buildBody } = S;

module.exports = function installQueue(X) {
  const { outputRoot, apiBase, fetchImpl, intervalMs, now, openAsBlob, captureRecipes, CO } = X;

  async function apiError(r) {
    let detail = '';
    try { const b = await r.json(); detail = typeof b.detail === 'string' ? b.detail : (b.detail ? JSON.stringify(b.detail) : (b.message || b.error || '')); } catch { /* not json */ }
    return detail || ('OpenShorts answered ' + r.status);
  }
  /** Nothing is listening: the request never arrived, so it is safe to send it again. */
  const isOff = (e) => /ECONNREFUSED/.test(String((e && e.cause && e.cause.code) || '') + ' ' + String((e && e.message) || ''));
  /** Ask OpenShorts. When it is off, start it, wait until it answers and ask once more. */
  let pollFails = 0, lastFail = null;
  async function reach(ask, { onWake = null, still = () => true, poll = false } = {}) {
    try { return await ask(); } catch (e) {
      if (!X.wake || !isOff(e)) throw e;
      // Watching an old job gives up after 3 starts that failed. A click always tries again.
      if (poll && pollFails >= 3) throw e;
      if (onWake) onWake();
      const w = await X.wake();
      if (w.ok) pollFails = 0; else if (w !== lastFail) { lastFail = w; pollFails++; } // the same answer again is not a new try
      if (!w.ok || !still()) throw e;
      return ask();
    }
  }
  async function api(method, p, body, timeoutMs = 15 * 60000) {
    let r;
    try {
      r = await reach(() => fetchImpl(apiBase + p, {
        method, headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs),
      }));
    } catch (e) {
      const m = String((e && e.message) || e);
      throw new Error(/fetch failed|ECONNREFUSED|aborted|timeout/i.test(m) ? 'The old clip helper is not answering. Wait a minute and try again.' : m);
    }
    if (!r.ok) throw new Error(await apiError(r));
    return r.json();
  }

  function schedule() {
    if (X.stopped || X.timer) return;
    if (!X.jobs.some(j => j.status === 'queued' || j.status === 'processing')) return;
    X.timer = setTimeout(async () => { X.timer = null; await pollOnce(); schedule(); }, intervalMs);
    if (X.timer.unref) X.timer.unref();
  }

  function applyStatus(job, body) {
    const st = String(body.status || '');
    const logs = Array.isArray(body.logs) ? body.logs : [];
    job.offline = false;
    job.lastLines = meaningful(logs).slice(-3);
    if (st === 'queued' || st === 'processing') {
      job.status = st;
      const s = stageOf(st, logs);
      job.stage = s.stage; job.detail = s.detail;
      job.progress = s.total ? { ready: s.ready, total: s.total } : null;
      job.queue = body.queue ? { position: Number(body.queue.position) || null, etaSeconds: Number(body.queue.eta_seconds) || null } : null;
    } else if (st === 'completed') {
      const raw = (body.result && Array.isArray(body.result.clips)) ? body.result.clips : [];
      job.queue = null; job.progress = null; job.detail = '';
      job.clips = sortByScore(raw.map((c, i) => mapClip(c, i, X.ctx(job))));
      job.sourceTitle = job.sourceTitle || titleFromDisk(job.jobId);
      X.keepJob(job);
      // the clip recipe: source, in/out, hook, title, style (words + crop come from captureJobRecipes)
      for (const c of job.clips) c.recipe = CO.recipeFrom(job, c, { from: 'openshorts' }, now());
      if (captureRecipes && job.clips.length) job.recipePending = true;
      if (!job.clips.length) job.note = 'OpenShorts finished but found no clips worth cutting in this video.';
      const plan = S.finishPlan(job.settings);
      if (job.clips.length && !S.planIsEmpty(plan)) {
        job.status = 'finishing'; job.stage = 'Finishing'; job.detail = `0 of ${job.clips.length} clips finished`;
      } else {
        for (const c of job.clips) c.finished = true;
        job.status = 'completed'; job.stage = 'Done'; job.finishedAt = now();
      }
    } else if (st === 'failed') {
      job.status = 'failed'; job.stage = 'Failed'; job.queue = null;
      job.error = failureReason(logs); job.finishedAt = now();
    }
  }

  function titleFromDisk(jobId) {
    try {
      const f = fs.readdirSync(path.join(outputRoot, jobId)).find(n => n.endsWith('_metadata.json'));
      return f ? f.replace(/_metadata\.json$/, '').replace(/_+/g, ' ').trim() : null;
    } catch { return null; }
  }

  async function pollOnce() {
    if (X.polling) return;
    X.polling = true;
    try {
      const active = X.jobs.filter(j => (j.status === 'queued' || j.status === 'processing') && j.jobId);
      let any = false;
      for (const job of active) {
        const { updatedAt: _u, ...beforeRest } = job;
        const before = JSON.stringify(beforeRest);
        try {
          const r = await reach(() => fetchImpl(`${apiBase}/api/status/${encodeURIComponent(job.jobId)}`, { signal: AbortSignal.timeout(8000) }), { poll: true, still: () => X.find(job.id) === job && job.status !== 'cancelled' && !X.stopped });
          if (X.find(job.id) !== job || job.status === 'cancelled') continue;
          if (r.status === 404) {
            job.status = 'failed'; job.stage = 'Failed'; job.finishedAt = now();
            job.error = 'OpenShorts no longer knows this job. It was probably restarted before the job finished. Press Try again.';
          } else if (!r.ok) {
            job.offline = true; job.note = await apiError(r);
          } else {
            applyStatus(job, await r.json());
          }
        } catch {
          if (!job.offline) { job.offline = true; any = true; }
          continue;
        }
        const { updatedAt: _u2, ...afterRest } = job;
        // Only push to the renderer when something the user can see changed.
        if (JSON.stringify(afterRest) !== before) { job.updatedAt = now(); any = true; }
        if (job.status === 'finishing') X.runFinish(job);
        if (job.recipePending) X.captureJobRecipes(job);
      }
      if (any) X.changed();
      pump();
    } finally { X.polling = false; }
  }

  // ---------- local queue: one video goes to OpenShorts at a time ----------
  function pump() {
    if (X.stopped) return;
    if (X.jobs.some(j => BUSY.has(j.status))) return;
    const next = [...X.jobs].reverse().find(j => j.status === 'waiting');
    if (next) submitJob(next);
  }

  function makeJob(source, settings, presetName) {
    const s = normalizeSettings(settings);
    const job = {
      id: X.newId(), jobId: null, source, platform: source.kind === 'file' ? 'File' : platformOf(source.url),
      label: source.kind === 'file' ? source.name : source.url, sourceTitle: null, presetName: presetName ? String(presetName).slice(0, 60) : null,
      settings: s, status: 'waiting', stage: 'In your queue', detail: '',
      queue: null, progress: null, clips: [], error: null, note: null,
      offline: false, lastLines: [], createdAt: now(), updatedAt: now(), finishedAt: null,
    };
    X.jobs.unshift(job);
    return job;
  }

  function submitJob(job) {
    job.status = 'submitting'; job.stage = job.source.kind === 'file' ? 'Uploading' : 'Sending'; job.updatedAt = now();
    X.changed();
    const doFetch = job.source.kind === 'file'
      ? async () => {
        const p = job.source.path;
        const form = new FormData();
        const blob = openAsBlob ? await openAsBlob(p) : new Blob([fs.readFileSync(p)]);
        form.append('file', blob, path.basename(p));
        for (const [k, v] of Object.entries(processFields(job.settings))) form.append(k, v);
        return fetchImpl(`${apiBase}/api/process`, { method: 'POST', body: form, signal: AbortSignal.timeout(30 * 60000) });
      }
      : () => fetchImpl(`${apiBase}/api/process`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(buildBody(job.source.url, job.settings)), signal: AbortSignal.timeout(180000),
      });
    job.done = submit(job, doFetch);
  }

  async function submit(job, doFetch) {
    try {
      if (job.source.kind === 'file' && !fs.existsSync(job.source.path)) throw new Error('That file is not there any more.');
      const mine = () => X.find(job.id) === job && job.status !== 'cancelled';
      const r = await reach(doFetch, { still: mine, onWake: () => { if (mine()) { job.stage = 'Starting the old clip helper'; X.changed(); } } });
      if (X.find(job.id) !== job || job.status === 'cancelled') return;
      if (!r.ok) throw new Error(await apiError(r));
      const body = await r.json();
      if (!body || !body.job_id) throw new Error((body && (body.detail || body.message)) || 'OpenShorts did not start a job for this video.');
      job.jobId = String(body.job_id);
      job.status = 'queued'; job.stage = 'Waiting in line';
      job.updatedAt = now();
    } catch (e) {
      if (X.find(job.id) !== job || job.status === 'cancelled') return; // cancelled while the helper was starting
      const msg = String((e && e.message) || e);
      job.status = 'failed'; job.stage = 'Failed'; job.finishedAt = now();
      job.error = /fetch failed|ECONNREFUSED|aborted|timeout/i.test(msg) ? 'The old clip helper is not answering. Wait a minute, then press Try again.' : msg;
    }
    delete job.done;
    X.changed();
    schedule();
    pump();
  }

  function enqueue(source, settings, presetName) {
    const job = makeJob(source, settings, presetName);
    X.changed();
    pump();
    return job;
  }

  function start({ url, settings, presetName } = {}) {
    if (!validUrl(url)) return { ok: false, error: 'Paste a full link that starts with https://' };
    const job = enqueue({ kind: 'url', url: String(url).trim() }, settings, presetName);
    return { ok: true, job: X.publicJob({ ...job }), done: job.done };
  }

  function startMany({ text, urls, settings, presetName } = {}) {
    const { ok, bad } = parseLinks(Array.isArray(urls) ? urls.join('\n') : text);
    if (!ok.length) return { ok: false, error: bad.length ? 'None of those lines is a full https:// link.' : 'Paste at least one link.', invalid: bad };
    const added = ok.slice(0, 50).map(u => X.publicJob({ ...enqueue({ kind: 'url', url: u }, settings, presetName) }));
    return { ok: true, added: added.length, jobs: added, invalid: bad };
  }

  function startFile({ path: file, settings, presetName } = {}) {
    const p = String(file || '');
    if (!p || !fs.existsSync(p)) return { ok: false, error: 'That file is not there any more.' };
    if (!VIDEO_EXT.test(p)) return { ok: false, error: 'Pick a video file (mp4, mov, mkv, webm).' };
    const job = enqueue({ kind: 'file', path: slash(p), name: path.basename(p) }, settings, presetName);
    return { ok: true, job: X.publicJob({ ...job }), done: job.done };
  }

  function retry(id) {
    const job = X.find(id);
    if (!job) return { ok: false, error: 'No such job.' };
    if (ACTIVE.has(job.status)) return { ok: false, error: 'That job is still running.' };
    return job.source.kind === 'file'
      ? startFile({ path: job.source.path, settings: job.settings, presetName: job.presetName })
      : start({ url: job.source.url, settings: job.settings, presetName: job.presetName });
  }

  /**
   * Make the clips again from the same link or file with the same settings (for a job whose files are
   * gone). The old job stays in the list with a note; nothing is deleted.
   */
  function remake(id) {
    const job = X.find(id);
    if (!job) return { ok: false, error: 'No such job.' };
    if (ACTIVE.has(job.status)) return { ok: false, error: 'That job is still running.' };
    const prev = job.remadeAs && X.find(job.remadeAs);
    if (prev && (ACTIVE.has(prev.status) || prev.status === 'completed')) return { ok: false, error: 'These clips are already being made again. See the newer job in the list.' };
    const src = job.source || {};
    if (src.kind === 'file' && !(src.path && fs.existsSync(src.path))) return { ok: false, error: 'The source file is not there any more, so the clips cannot be made again.' };
    if (src.kind !== 'file' && !validUrl(src.url)) return { ok: false, error: 'This job has no source link to make it again from.' };
    const r = retry(id);
    if (!r.ok) return r;
    const nj = X.find(r.job.id);
    nj.remakeOf = job.id; job.remadeAs = nj.id;
    job.note = 'Making these clips again from the source. The new job is at the top of the list.';
    X.changed();
    return { ok: true, job: X.publicJob({ ...nj }), done: r.done };
  }

  /**
   * Re-run the title safety pass on a job's stored copy (no model call): clips made before the safety pass
   * get a safe title and hook. A hook the owner overrode with "use it anyway" is left as he chose.
   * -> { ok, rows: [{ index, before: {title, hook}, after: {title, hook}, changed }] }
   */
  function safeTitles(id) {
    const job = X.find(id);
    if (!job) return { ok: false, error: 'No such job.' };
    const TS = require('../title-safety.cjs');
    const rows = (job.clips || []).map((clip) => {
      const before = { title: clip.title || '', hook: clip.hook || '' };
      const prior = clip.titleSafety && clip.titleSafety.original;
      const safe = TS.safeClipCopy({ title: clip.title, hook: clip.hook, tiktok: clip.tiktok, instagram: clip.instagram, why: clip.why }, { at: new Date(now()).toISOString() });
      clip.title = safe.title; clip.hook = safe.hook;
      clip.titleSafety = { ...safe.safety, ...(prior && !safe.safety.original ? { original: prior, changed: true } : {}), ...(clip.titleSafety && clip.titleSafety.override ? { override: clip.titleSafety.override } : {}) };
      return { index: clip.index, before, after: { title: clip.title, hook: clip.hook }, changed: safe.safety.changed };
    });
    X.changed();
    return { ok: true, rows };
  }

  function cancel(id) {
    const job = X.find(id);
    if (!job) return { ok: false, error: 'No such job.' };
    if (!ACTIVE.has(job.status)) return { ok: false, error: 'That job is not running.' };
    const was = job.status;
    job.status = 'cancelled'; job.stage = 'Cancelled'; job.queue = null; job.finishedAt = now();
    job.note = was === 'waiting' ? 'Removed from your queue before it was sent.'
      : was === 'finishing' ? 'Stopped the finishing pass. Clips already finished keep their changes.'
        : job.jobId
          ? 'Stopped watching this job. OpenShorts has no cancel switch, so it may keep working in the background and its files can still appear in its output folder.'
          : 'Cancelled before OpenShorts started it.';
    X.changed();
    pump();
    return { ok: true, note: job.note };
  }

  function remove(id) {
    const job = X.find(id);
    if (!job) return { ok: false, error: 'No such job.' };
    if (ACTIVE.has(job.status)) return { ok: false, error: 'Cancel it first.' };
    X.jobs = X.jobs.filter(j => j !== job);
    X.changed();
    return { ok: true };
  }

  Object.assign(X, {
    apiError, api, schedule, applyStatus, titleFromDisk, pollOnce, pump, makeJob, submitJob, submit, enqueue,
    start, startMany, startFile, retry, remake, safeTitles, cancel, remove,
  });
};
