'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createClipsJobs, registerClipsJobsIpc, normalizeSettings, layoutsFor, buildBody, processFields,
  stageOf, failureReason, mapClip, sortByScore, platformOf, safeName,
} = require('../clips-jobs.cjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'clipsjobs-'));
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test('settings normalise to OpenShorts ranges with the studio defaults', () => {
  const d = normalizeSettings({});
  assert.deepEqual([d.clips, d.minSeconds, d.maxSeconds, d.captions, d.hook, d.layout, d.aspect], [6, 15, 60, true, true, 'auto', '9:16']);
  const s = normalizeSettings({ clips: 99, minSeconds: 1, maxSeconds: 3, captions: false, hook: false, layout: 'split' });
  assert.equal(s.clips, 15); assert.equal(s.minSeconds, 5); assert.equal(s.maxSeconds, 10);
  assert.equal(s.captions, false); assert.equal(s.hook, false); assert.equal(s.layout, 'split');
  const t = normalizeSettings({ minSeconds: 175, maxSeconds: 170 });
  assert.ok(t.maxSeconds >= t.minSeconds + 5 && t.maxSeconds <= 180);
  assert.equal(normalizeSettings({ layout: 'weird' }).layout, 'auto');
});

test('layouts and the process body', () => {
  assert.deepEqual(layoutsFor('auto'), ['auto']);
  assert.deepEqual(layoutsFor('face'), ['none']);
  assert.deepEqual(layoutsFor('split'), ['split']);
  assert.deepEqual(layoutsFor('blur'), ['none'], 'blur is a plain crop, then a full-frame re-render per clip');
  const b = buildBody(' https://youtu.be/x ', { clips: 2, maxMinutes: 4, captions: false });
  assert.equal(b.url, 'https://youtu.be/x');
  assert.equal(b.target_clips, '2'); assert.equal(b.max_minutes, '4');
  assert.equal(b.captions, 'false'); assert.equal(b.auto_hook, 'true'); assert.equal(b.acknowledged, 'true');
  assert.deepEqual(b.layouts, ['auto']); assert.equal(b.output_format, 'vertical');
  assert.equal(processFields({ layout: 'split' }).layouts, 'split');
});

test('stage detection from real OpenShorts log lines', () => {
  assert.equal(stageOf('queued', []).stage, 'Waiting in line');
  assert.equal(stageOf('processing', ['Job started by worker.']).stage, 'Starting');
  assert.equal(stageOf('processing', ['📥 Downloading video from YouTube...', '[download]  42.0% of 10MiB']).detail, '42%');
  assert.equal(stageOf('processing', ['📥 Downloading video from YouTube...', '🎙️ Transcribing… 50% (9s)']).stage, 'Transcribing');
  assert.equal(stageOf('processing', ['🎙️ Transcribing… 100% (15s)', '🤖  Analyzing with local LLM at http://x (2-pass)']).stage, 'Picking moments');
  const r = stageOf('processing', ['🔥 Found 3 clips!', '🎬 Processing Clip 1: 1s - 20s', '✅ Clip 1 ready: out.mp4']);
  assert.equal(r.stage, 'Rendering'); assert.equal(r.detail, '1 of 3 clips ready');
  assert.equal(stageOf('completed', []).stage, 'Done');
});

test('failure reason skips debug noise and emoji', () => {
  assert.equal(failureReason(['[debug] x', '❌ Error: video unavailable', 'W0000 noise']), 'Error: video unavailable');
  assert.match(failureReason([]), /without a reason/);
});

test('clip mapping finds the local file and sorts by score', () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'J1'));
  fs.writeFileSync(path.join(root, 'J1', 'subtitled_a_clip_1.mp4'), 'x');
  const raw = { start: 10, end: 32.5, predicted_score: 71.6, video_title_for_youtube_short: 'T', viral_hook_text: 'H', why: 'W',
    video_description_for_tiktok: 'TT', video_description_for_instagram: 'IG', video_url: '/videos/J1/subtitled_a_clip_1.mp4' };
  const c = mapClip(raw, 0, { outputRoot: root, jobId: 'J1' });
  assert.equal(c.score, 72); assert.equal(c.duration, 22.5); assert.ok(c.exists);
  assert.equal(c.videoUrl, 'http://127.0.0.1:18744/videos/J1/subtitled_a_clip_1.mp4');
  assert.match(c.fileUrl, /^file:\/\/\/.+subtitled_a_clip_1\.mp4\?v=\d+$/);
  const missing = mapClip({ ...raw, video_url: '/videos/J1/nope.mp4' }, 1, { outputRoot: root, jobId: 'J1' });
  assert.equal(missing.exists, false); assert.equal(missing.fileUrl, null);
  const sorted = sortByScore([{ index: 0, score: 40 }, { index: 1, score: null }, { index: 2, score: 90 }]);
  assert.deepEqual(sorted.map(x => x.index), [2, 0, 1]);
});

test('platform and safe names', () => {
  assert.equal(platformOf('https://youtu.be/x'), 'YouTube');
  assert.equal(platformOf('https://www.instagram.com/reel/x'), 'Instagram');
  assert.equal(safeName('a/b:c?'), 'a b c');
});

function fakeApi({ statuses }) {
  const calls = [];
  let n = 0;
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, opts });
    if (url.endsWith('/api/process')) return json(200, { job_id: 'JOB1', status: 'queued' });
    if (url.includes('/api/status/')) return statuses[Math.min(n++, statuses.length - 1)];
    return json(404, {});
  };
  return { fetchImpl, calls };
}

test('link job: submit, poll through stages, complete, persist', async () => {
  const data = tmp(), out = tmp();
  fs.mkdirSync(path.join(out, 'JOB1'));
  fs.writeFileSync(path.join(out, 'JOB1', 'c1.mp4'), 'x');
  fs.writeFileSync(path.join(out, 'JOB1', 'My_Talk_metadata.json'), '{}');
  const api = fakeApi({ statuses: [
    json(200, { status: 'queued', logs: [], queue: { position: 2, eta_seconds: 300 } }),
    json(200, { status: 'processing', logs: ['🎙️ Transcribing… 25% (5s)'] }),
    json(200, { status: 'completed', logs: [], result: { clips: [
      { start: 0, end: 20, predicted_score: 50, video_url: '/videos/JOB1/c1.mp4', video_title_for_youtube_short: 'Low' },
      { start: 30, end: 50, predicted_score: 88, video_url: '/videos/JOB1/c2.mp4', video_title_for_youtube_short: 'High' },
    ] } }),
  ] });
  const jobs = createClipsJobs({ dataDir: data, outputRoot: out, downloadsDir: tmp(), fetchImpl: api.fetchImpl, intervalMs: 999999 });
  const events = [];
  jobs.onChange(l => events.push(l[0].status));
  assert.equal(jobs.start({ url: 'not a link' }).ok, false);
  const r = jobs.start({ url: 'https://youtu.be/abc', settings: { clips: 2 } });
  assert.ok(r.ok); assert.equal(r.job.status, 'submitting');
  await r.done;
  const sent = JSON.parse(api.calls[0].opts.body);
  assert.equal(sent.target_clips, '2'); assert.equal(sent.acknowledged, 'true');
  assert.equal(jobs.list()[0].status, 'queued');
  await jobs.pollOnce();
  assert.deepEqual(jobs.list()[0].queue, { position: 2, etaSeconds: 300 });
  await jobs.pollOnce();
  assert.equal(jobs.list()[0].stage, 'Transcribing');
  await jobs.pollOnce();
  const done = jobs.list()[0];
  assert.equal(done.status, 'completed');
  assert.deepEqual(done.clips.map(c => c.title), ['High', 'Low']);
  assert.equal(done.sourceTitle, 'My Talk');
  assert.ok(events.includes('completed'));
  jobs.stop();
  // Persisted and reloaded.
  const saved = JSON.parse(fs.readFileSync(path.join(data, 'clips-jobs.json'), 'utf8'));
  assert.equal(saved.jobs[0].jobId, 'JOB1');
  const again = createClipsJobs({ dataDir: data, outputRoot: out, downloadsDir: tmp(), fetchImpl: api.fetchImpl });
  assert.equal(again.list()[0].clips.length, 2);
  again.stop();
});

test('resume on start polls jobs still queued or processing; submitting ones fail honestly', async () => {
  const data = tmp();
  fs.writeFileSync(path.join(data, 'clips-jobs.json'), JSON.stringify({ jobs: [
    { id: 'a', jobId: 'J', status: 'processing', source: { kind: 'url', url: 'https://x.y' }, settings: {}, clips: [] },
    { id: 'b', jobId: null, status: 'submitting', source: { kind: 'url', url: 'https://x.y' }, settings: {}, clips: [] },
  ] }));
  let polled = 0;
  const jobs = createClipsJobs({ dataDir: data, outputRoot: tmp(), fetchImpl: async () => { polled++; return json(200, { status: 'processing', logs: ['🔥 Found 2 clips!'] }); }, intervalMs: 5 });
  assert.equal(jobs.list().find(j => j.id === 'b').status, 'failed');
  assert.equal(jobs.resume(), 1);
  await new Promise(r => setTimeout(r, 60));
  jobs.stop();
  assert.ok(polled >= 1);
  assert.equal(jobs.list().find(j => j.id === 'a').stage, 'Rendering');
});

test('cancel is local and honest; remove needs a stopped job; 404 and offline handling', async () => {
  const data = tmp();
  let mode = 'down';
  const fetchImpl = async (url) => {
    if (url.endsWith('/api/process')) return json(200, { job_id: 'J2' });
    if (mode === 'down') throw new Error('fetch failed');
    return json(404, { detail: 'Job not found' });
  };
  const jobs = createClipsJobs({ dataDir: data, outputRoot: tmp(), fetchImpl, intervalMs: 999999 });
  const a = jobs.start({ url: 'https://youtu.be/a' }); await a.done;
  const b = jobs.start({ url: 'https://youtu.be/b' });
  assert.equal(b.job.status, 'waiting', 'one video goes to OpenShorts at a time');
  await jobs.pollOnce();
  assert.ok(jobs.list().find(j => j.id === a.job.id).offline);
  assert.equal(jobs.remove(a.job.id).ok, false);
  const c = jobs.cancel(a.job.id);
  assert.ok(c.ok); assert.match(c.note, /no cancel switch/);
  assert.equal(jobs.cancel(a.job.id).ok, false);
  assert.ok(jobs.remove(a.job.id).ok);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(jobs.list().find(j => j.id === b.job.id).status, 'queued', 'the next queued link was sent after the cancel');
  mode = '404';
  await jobs.pollOnce();
  const gone = jobs.list().find(j => j.id === b.job.id);
  assert.equal(gone.status, 'failed'); assert.match(gone.error, /no longer knows/);
  jobs.stop();
});

test('submit errors surface the OpenShorts detail or a plain offline message', async () => {
  const jobs = createClipsJobs({ dataDir: tmp(), outputRoot: tmp(), fetchImpl: async () => json(400, { detail: 'clip_max_seconds must be at least 5s above clip_min_seconds' }) });
  const r = jobs.start({ url: 'https://youtu.be/a' }); await r.done;
  assert.match(jobs.list()[0].error, /clip_max_seconds/);
  const off = createClipsJobs({ dataDir: tmp(), outputRoot: tmp(), fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  const o = off.start({ url: 'https://youtu.be/a' }); await o.done;
  assert.match(off.list()[0].error, /not answering/);
});

test('file job uploads multipart with the settings', async () => {
  const dir = tmp();
  const f = path.join(dir, 'talk.mp4'); fs.writeFileSync(f, 'video-bytes');
  let form = null;
  const jobs = createClipsJobs({ dataDir: tmp(), outputRoot: tmp(), fetchImpl: async (u, o) => { form = o.body; return json(200, { job_id: 'F1' }); } });
  assert.equal(jobs.startFile({ path: path.join(dir, 'missing.mp4') }).ok, false);
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
  assert.equal(jobs.startFile({ path: path.join(dir, 'notes.txt') }).ok, false);
  const r = jobs.startFile({ path: f, settings: { layout: 'blur', clips: 3 } });
  await r.done;
  assert.ok(form instanceof FormData);
  assert.equal(form.get('target_clips'), '3');
  assert.equal(form.get('layouts'), 'none');
  assert.equal(form.get('file').name, 'talk.mp4');
  const j = jobs.list()[0];
  assert.equal(j.status, 'queued'); assert.equal(j.platform, 'File'); assert.equal(j.settings.layout, 'blur');
  jobs.stop();
});

test('saveAll copies ranked clips into Downloads; locate stays inside the output root', async () => {
  const out = tmp(), dl = tmp();
  fs.mkdirSync(path.join(out, 'J3'));
  fs.writeFileSync(path.join(out, 'J3', 'a.mp4'), 'a'); fs.writeFileSync(path.join(out, 'J3', 'b.mp4'), 'b');
  const jobs = createClipsJobs({ dataDir: tmp(), outputRoot: out, downloadsDir: dl, fetchImpl: async (u) => u.endsWith('/api/process')
    ? json(200, { job_id: 'J3' })
    : json(200, { status: 'completed', result: { clips: [
      { predicted_score: 10, video_url: '/videos/J3/a.mp4', video_title_for_youtube_short: 'Low one' },
      { predicted_score: 90, video_url: '/videos/J3/b.mp4', video_title_for_youtube_short: 'Best: one?' }] } }) });
  const r = jobs.start({ url: 'https://youtu.be/z' }); await r.done; await jobs.pollOnce();
  const s = jobs.saveAll(r.job.id);
  assert.ok(s.ok); assert.equal(s.count, 2);
  assert.deepEqual(fs.readdirSync(s.dir).sort(), ['01 (90) Best one.mp4', '02 (10) Low one.mp4']);
  const loc = jobs.locate(r.job.id, 0);
  assert.ok(loc.file.endsWith('a.mp4'));
  assert.equal(jobs.locate('nope'), null);
  jobs.stop();
});

test('IPC: old clips can be listed and shown in their folder, both gated, and nothing can change or delete them', async () => {
  const handlers = {}; let locked = true;
  const jobs = createClipsJobs({ dataDir: tmp(), outputRoot: tmp(), fetchImpl: async () => json(200, { job_id: 'X' }), intervalMs: 999999 });
  registerClipsJobsIpc({ ipcMain: { handle: (n, fn) => { handlers[n] = fn; } }, shell: { showItemInFolder() {}, openPath() {} }, isLocked: () => locked, lockedReply: () => ({ ok: false, locked: true }), clipsJobs: jobs });
  assert.deepEqual(Object.keys(handlers).sort(), ['cc:clipsjobs:list', 'cc:clipsjobs:reveal', 'cc:viralstyles:list']);
  for (const n of Object.keys(handlers)) assert.deepEqual(await handlers[n]({}, {}), { ok: false, locked: true }, n);
  locked = false;
  assert.ok((await handlers['cc:clipsjobs:list']({})).ok);
  assert.match((await handlers['cc:clipsjobs:reveal']({}, 'nope')).error, /not on disk/);
  jobs.stop();
});

test('polls that change nothing do not push events', async () => {
  const jobs = createClipsJobs({ dataDir: tmp(), outputRoot: tmp(), intervalMs: 999999,
    fetchImpl: async (u) => u.endsWith('/api/process') ? json(200, { job_id: 'S' }) : json(200, { status: 'processing', logs: ['Transcribing 50% (3s)'] }) });
  const r = jobs.start({ url: 'https://youtu.be/s' }); await r.done;
  let n = 0; jobs.onChange(() => n++);
  await jobs.pollOnce(); assert.equal(n, 1);
  await jobs.pollOnce(); await jobs.pollOnce(); assert.equal(n, 1);
  jobs.stop();
});
test('clips are copied into the Mission Control library and survive the OpenShorts 24 h sweep', async () => {
  const data = tmp(), out = tmp(), lib = tmp();
  fs.mkdirSync(path.join(out, 'JOB1'));
  fs.writeFileSync(path.join(out, 'JOB1', 'My_Talk_clip_1.mp4'), 'clean1');
  fs.writeFileSync(path.join(out, 'JOB1', 'subtitled_My_Talk_clip_1.mp4'), 'sub1');
  fs.writeFileSync(path.join(out, 'JOB1', 'My_Talk_clip_2.mp4'), 'clean2');
  fs.writeFileSync(path.join(out, 'JOB1', 'My_Talk_metadata.json'), '{}');
  const api = fakeApi({ statuses: [json(200, { status: 'completed', logs: [], result: { clips: [
    { start: 0, end: 20, predicted_score: 50, video_url: '/videos/JOB1/subtitled_My_Talk_clip_1.mp4', video_title_for_youtube_short: 'One' },
    { start: 30, end: 50, predicted_score: 88, video_url: '/videos/JOB1/My_Talk_clip_2.mp4', video_title_for_youtube_short: 'Two' },
  ] } })] });
  const jobs = createClipsJobs({ dataDir: data, outputRoot: out, libraryRoot: lib, downloadsDir: tmp(), fetchImpl: api.fetchImpl, intervalMs: 999999 });
  const r = jobs.start({ url: 'https://youtu.be/abc', settings: { clips: 3, captions: false, hook: false } });
  await r.done; await jobs.pollOnce();
  const done = jobs.list()[0];
  assert.equal(done.status, 'completed');
  assert.ok(done.libDir.startsWith(lib.replace(/\\/g, '/')), done.libDir);
  for (const c of done.clips) { assert.ok(c.file.startsWith(done.libDir), c.file); assert.ok(c.exists); }
  // the clean base of clip 1 came along, so style renders start from the library folder
  assert.ok(fs.existsSync(path.join(done.libDir, 'My_Talk_clip_1.mp4')));
  jobs.stop();
  // OpenShorts' retention sweep deletes its job folder.
  fs.rmSync(path.join(out, 'JOB1'), { recursive: true, force: true });
  const again = createClipsJobs({ dataDir: data, outputRoot: out, libraryRoot: lib, downloadsDir: tmp(), fetchImpl: api.fetchImpl, intervalMs: 999999 });
  const sum = again.reconcile();
  assert.deepEqual([sum.clips, sum.onDisk, sum.missing], [2, 2, 0]);
  assert.equal(again.list()[0].clips.filter(c => c.exists).length, 2);
  const loc = again.locate(again.list()[0].id, 0);
  assert.ok(loc && loc.file.replace(/\\/g, '/').includes(path.basename(lib)), 'Show file points into the library');
  again.stop();
});

test('startup reconciler saves missing files, gates downloads and offers Re-render from the source', async () => {
  const data = tmp(), out = tmp(), lib = tmp();
  fs.mkdirSync(path.join(lib, 'Kept'), { recursive: true });
  fs.writeFileSync(path.join(lib, 'Kept', 'a.mp4'), 'x');
  fs.writeFileSync(path.join(data, 'clips-jobs.json'), JSON.stringify({ v: 2, jobs: [
    { id: 'old', jobId: 'GONE', status: 'completed', source: { kind: 'url', url: 'https://youtu.be/src' }, settings: { clips: 3 }, clips: [
      { index: 0, score: 80, file: path.join(out, 'GONE', 'x_clip_1.mp4').replace(/\\/g, '/'), exists: true },
      { index: 1, score: 70, file: path.join(lib, 'Kept', 'a.mp4').replace(/\\/g, '/'), exists: true },
    ] },
  ] }));
  const api = fakeApi({ statuses: [json(200, { status: 'queued', logs: [] })] });
  const jobs = createClipsJobs({ dataDir: data, outputRoot: out, libraryRoot: lib, downloadsDir: tmp(), fetchImpl: api.fetchImpl, intervalMs: 999999 });
  const sum = jobs.reconcile();
  assert.deepEqual([sum.clips, sum.onDisk, sum.missing], [2, 1, 1]);
  const saved = JSON.parse(fs.readFileSync(path.join(data, 'clips-jobs.json'), 'utf8')).jobs[0];
  assert.equal(saved.clips[0].exists, false); assert.equal(saved.clips[0].missing, true); assert.ok(saved.clips[0].missingSince);
  assert.equal(saved.clips[1].exists, true);
  assert.deepEqual([saved.files.onDisk, saved.files.missing], [1, 1]);
  const view = jobs.list()[0];
  assert.equal(view.clips[0].fileUrl, null); assert.equal(view.clips[0].missing, true);
  // Download all copies only files that exist; Show file refuses the missing one.
  const dl = jobs.saveAll('old');
  assert.ok(dl.ok); assert.equal(dl.count, 1);
  assert.equal(jobs.locate('old', 0) && jobs.locate('old', 0).file, null);
  // Re-render from the source: same link and settings, the old job is kept and linked.
  const rr = jobs.remake('old');
  assert.ok(rr.ok, rr.error); await rr.done;
  const sent = JSON.parse(api.calls.find(c => c.url.endsWith('/api/process')).opts.body);
  assert.equal(sent.target_clips, '3');
  const list = jobs.list();
  assert.equal(list.length, 2);
  assert.equal(list.find(j => j.id === 'old').remadeAs, list[0].id);
  assert.equal(list[0].remakeOf, 'old');
  assert.equal(jobs.remake('old').ok, false, 'a second press does not start a second run');
  jobs.stop();
});
