'use strict';
// The remaining long jobs on jobs-core: every adapter maps its module's real job shape, Cancel and Retry go
// back to the module, GPU steps claim the shared scheduler, and polling mirrors without breaking modules.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createJobsCore } = require('../jobs-core.cjs');
const M = require('../jobs-mirror.cjs');

const calls = [];
const STEPS = ['idea', 'script', 'voice', 'visuals', 'edit'];
const pipeline = (jobs) => ({ list: () => jobs, resume: (id) => { calls.push(['resume', id]); return { ok: true, id, promise: Promise.resolve() }; }, cancel: (id) => { calls.push(['cancel', id]); return { ok: true }; } });
const longAdapter = (p) => ({
  gpuSteps: new Set(['visuals']),
  map: (j) => ({ job: { id: j.id, title: 'Long job: ' + j.input.title, status: j.status, createdAt: j.createdAt }, steps: STEPS.map((name) => ({ name, state: (j.steps[name] && j.steps[name].state) || 'pending' })) }),
  retryFrom: (id, step) => (step === 'visuals' ? p.resume(id) : { ok: false }), cancel: (id) => p.cancel(id),
  retryPoints: (job) => (job.status === 'error' ? [job.steps.find((s) => s.state !== 'done').name] : []),
});

test('a long stepped job: its GPU step claims the GPU, retry only from the first unfinished step', async () => {
  const core = createJobsCore({});
  const jobs = [{ id: 'fl-1', status: 'running', input: { title: 'Rain beats' }, createdAt: '2026-10-19T10:00:00Z', steps: { idea: { state: 'done' }, script: { state: 'done' }, voice: { state: 'done' }, visuals: { state: 'running', detail: 'Picture 2 of 6' } } }];
  const fl = pipeline(jobs);
  const h = M.startMirrors(core, [{ kind: 'long', adapter: longAdapter(fl), list: () => fl.list() }], { setIntervalImpl: () => null });
  const j = core.get('long:fl-1');
  assert.equal(j.title, 'Long job: Rain beats'); assert.equal(j.steps.length, 5); assert.equal(j.steps[3].state, 'running');
  assert.equal(core.gpu.busyFor('recipe'), 'Long job: Rain beats');
  assert.equal(core.gpu.busyFor('long'), null, 'its own claim never blocks itself');
  jobs[0].status = 'error'; jobs[0].steps.visuals.state = 'error';
  core.mirror('long', jobs);
  assert.equal(core.gpu.busyFor('recipe'), null);
  assert.deepEqual(core.retryPoints('long:fl-1'), ['visuals']);
  assert.equal((await core.retryFrom('long:fl-1', 'idea')).ok, false);
  assert.equal((await core.retryFrom('long:fl-1', 'visuals')).ok, true);
  core.cancel('long:fl-1');
  assert.deepEqual(calls.slice(-2), [['resume', 'fl-1'], ['cancel', 'fl-1']]);
  h.stop();
});

test('Hyperframes, Post, Evolve, Studio IQ and downloads map to one status vocabulary', async () => {
  const core = createJobsCore({});
  const rcalls = [];
  const renderer = { list: () => [{ id: 'hf1', status: 'waiting-gpu', stage: 'Waiting for the GPU', label: 'Lyric video', pct: 0, createdAt: '2026-10-19T10:00:00Z' }], resume: (id) => { rcalls.push(['hf', id]); return { ok: true }; }, cancel: () => ({ ok: true }) };
  const post = { _jobs: () => [{ id: 'p1', status: 'review', step: 'Ready', done: { understand: true, render: true }, content: { title: 'Teaser' }, versions: [{}, {}], createdAt: '2026-10-19T09:00:00Z' }], retry: (id) => { rcalls.push(['post', id]); return { ok: true }; }, cancel: () => ({ ok: true }) };
  const evolve = { list: () => [{ id: 'ev1', status: 'waiting', stage: 'Waiting for the GPU', promptId: 'fireplace-room', createdAt: '2026-10-19T08:00:00Z' }], cancel: () => ({ ok: true }) };
  const siqJobs = [{ id: 'crawl-1', kind: 'crawl', label: 'daily', status: 'running', step: 'Crawling (daily, up to 10 min, 1 request a second)', startedAt: '2026-10-19T07:00:00Z' }];
  const siq = { call: async (n, a) => { rcalls.push(['siq', n, a && a.id]); return n === 'jobs' ? { ok: true, jobs: siqJobs } : { ok: true }; } };
  const listeners = [];
  const downloader = { list: () => [{ id: 'd1', kind: 'mp3', status: 'failed', error: 'IP address is blocked', url: 'https://x', startedAt: 1760860800000 }], onChange: (fn) => listeners.push(fn), retry: (id) => { rcalls.push(['dl', id]); return { ok: true }; }, resume: (id) => { rcalls.push(['dl-resume', id]); return { ok: true }; }, cancel: () => ({ ok: true }) };
  const h = M.attachAll({ core, renderer, post, evolve, siq, downloader });
  await new Promise((r) => setTimeout(r, 30));
  const by = Object.fromEntries(core.list({ limit: 50 }).map((j) => [j.kind, j]));
  assert.equal(by.hyperframes.status, 'waiting-gpu'); assert.equal(by.hyperframes.steps[1].state, 'waiting-gpu');
  assert.equal(by.post.status, 'done'); assert.equal(by.post.steps[3].state, 'running'); assert.equal(by.post.waitingForOwner, true);
  assert.equal(by.evolve.status, 'waiting-gpu');
  assert.equal(by.siq.title, 'Reading YouTube: daily'); assert.equal(by.siq.status, 'running');
  const siqMap = M.siqAdapter({ call: async () => ({}) }).map;
  assert.equal(siqMap({ id: 'a', kind: 'crawl', label: 'nightly', status: 'error' }).job.title, 'Reading YouTube: full update');
  const idea = siqMap({ id: 'b', kind: 'ideas', label: 'faceless', status: 'error', error: 'x' });
  assert.equal(idea.job.title, 'YouTube: Make video ideas'); assert.equal(idea.steps[0].label, 'Make video ideas');
  assert.equal(siqMap({ id: 'c', kind: 'coach', label: 'What next?', status: 'done' }).job.title, 'YouTube: Ask the coach, "What next?"');
  assert.equal(by.download.status, 'error'); assert.deepEqual(core.retryPoints(by.download.id), ['download']);
  assert.equal(by.download.page, 'tools?tool=downloader', 'a download opens the Downloader, not the tool used last');
  await core.retryFrom(by.download.id, 'download');
  await core.cancel(by.siq.id);
  assert.deepEqual(rcalls.filter((c) => c[0] !== 'siq' || c[1] !== 'jobs'), [['dl', 'd1'], ['siq', 'cancel', 'crawl-1']]);
  // Downloads push their own changes.
  listeners[0]([{ id: 'd2', kind: 'video', status: 'running', percent: 40, stage: 'Downloading', url: 'https://y', startedAt: 1760860900000 }]);
  assert.ok(core.get('download:d2')); assert.equal(core.get('download:d1'), null);
  // A paused download can be carried on from Activity (its Resume button is not a dead end), and only by that click.
  listeners[0]([{ id: 'd3', kind: 'video', status: 'paused', percent: 40, stage: 'Paused', url: 'https://y', startedAt: 1760860900000 }]);
  assert.equal(core.get('download:d3').status, 'paused');
  assert.deepEqual(await core.resume('download:d3'), { ok: true }); assert.deepEqual(rcalls[rcalls.length - 1], ['dl-resume', 'd3']);
  core.autoResume(); assert.equal(rcalls.filter((c) => c[0] === 'dl-resume').length, 1, 'nothing resumes by itself');
  h.stop();
});

test('a module whose list throws never breaks the mirror', () => {
  const core = createJobsCore({});
  M.startMirrors(core, [{ kind: 'x', adapter: { map: () => { throw new Error('bad'); } }, list: () => { throw new Error('boom'); } }], { setIntervalImpl: () => null });
  assert.equal(core.list().length, 0);
});

test('a stopped render replaced by a finished one of the same file is not listed', () => {
  assert.deepEqual(M.supersede([{ id: 'a', status: 'interrupted', out: 'x.mp4' }, { id: 'b', status: 'done', out: 'x.mp4' }, { id: 'c', status: 'error', out: 'y.mp4' }]).map((j) => j.id), ['b', 'c']);
});

test('File shrinker: shows in Activity with the real percent, opens its own tool, Cancel and Try again go back to it', async () => {
  const core = createJobsCore({});
  const seen = []; const subs = [];
  const jobs = [
    { id: 's1', file: 'C:/v/in.mp4', name: 'in.mp4', status: 'running', percent: 42.5, fps: 61.2, eta: 19, pass: 1, passes: 2, addedAt: '2026-12-19T08:00:00Z', startedAt: '2026-12-19T08:00:01Z' },
    { id: 's2', file: 'C:/v/b.mp4', name: 'b.mp4', status: 'queued', percent: 0, addedAt: '2026-12-19T08:00:00Z' },
    { id: 's3', file: 'C:/v/c.mp4', name: 'c.mp4', status: 'failed', error: 'ffmpeg could not shrink this file: Invalid data', addedAt: '2026-12-19T07:00:00Z', endedAt: '2026-12-19T07:00:05Z' },
    { id: 's4', file: 'C:/v/d.mp4', name: 'd.mp4', status: 'done', out: 'C:\\out\\d small.mp4', percent: 100, addedAt: '2026-12-19T06:00:00Z', endedAt: '2026-12-19T06:00:09Z' },
    { id: 's5', file: 'C:/v/e.mp4', name: 'e.mp4', status: 'skipped', skip: 'bigger', percent: 100, addedAt: '2026-12-19T05:00:00Z', endedAt: '2026-12-19T05:00:03Z' },
  ];
  const shrinker = { list: () => jobs, onChange: (fn) => subs.push(fn), retry: (id) => { seen.push(['retry', id]); return { ok: true }; }, cancel: (id) => { seen.push(['cancel', id]); return { ok: true }; } };
  const h = M.startMirrors(core, [{ kind: 'shrink', adapter: M.shrinkAdapter({ shrinker }), list: () => shrinker.list(), subscribe: (fn) => shrinker.onChange(fn) }], { setIntervalImpl: () => null });
  const run = core.get('shrink:s1');
  assert.equal(run.title, 'Shrink: in.mp4'); assert.equal(run.status, 'running'); assert.equal(run.page, 'tools?tool=shrink');
  assert.equal(run.steps[0].pct, 42.5, 'the percent is ffmpeg\'s own');
  assert.equal(run.steps[0].detail, '61 fps, 19 s left, pass 1 of 2');
  assert.equal(core.get('shrink:s2').status, 'queued');
  assert.equal(core.get('shrink:s3').status, 'error'); assert.match(core.get('shrink:s3').error, /Invalid data/);
  assert.equal(core.get('shrink:s4').title, 'Shrink: d small.mp4', 'a finished row is named after the copy');
  assert.equal(core.get('shrink:s5').status, 'done', 'a skipped file ended well'); assert.equal(core.get('shrink:s5').note, 'Kept the original');
  assert.equal(core.summary().running >= 1, true, 'the top bar counts it as running');
  assert.deepEqual(core.retryPoints('shrink:s3'), ['shrink']); assert.deepEqual(core.retryPoints('shrink:s1'), []);
  await core.retryFrom('shrink:s3', 'shrink'); core.cancel('shrink:s1');
  assert.deepEqual(seen, [['retry', 's3'], ['cancel', 's1']]);
  subs[0]([jobs[0]]);
  assert.equal(core.get('shrink:s4'), null, 'a row cleared in the shrinker leaves Activity too');
  h.stop();
});

test('Easy video: shows in Activity with the real percent, opens the video page, Stop and Try again go back to it', async () => {
  const core = createJobsCore({}), seen = [];
  const jobs = [
    { id: 'e1', prompt: 'A puppy\nruns', status: 'running', stage: 'Making your video, step 5 of 11', percent: 40, eta: 90, createdAt: '2026-12-23T09:00:00Z' },
    { id: 'e2', prompt: 'two', status: 'failed', error: 'Try again.', createdAt: '2026-12-23T08:00:00Z' },
    { id: 'e3', prompt: 'three', status: 'done', file: 'C:/v/three.mp4', createdAt: '2026-12-23T07:00:00Z' },
  ];
  const easyVideo = { list: () => jobs, retry: (id) => { seen.push(['retry', id]); return { ok: true }; }, cancel: (id) => { seen.push(['cancel', id]); return { ok: true }; } };
  const h = M.startMirrors(core, [{ kind: 'easy-video', adapter: M.easyVideoAdapter({ easyVideo }), list: () => easyVideo.list(), subscribe: () => {} }]);
  await new Promise((r) => setImmediate(r));
  const run = core.get('easy-video:e1');
  assert.equal(run.title, 'Video: A puppy runs'); assert.equal(run.page, 'freevideo'); assert.equal(run.steps[0].pct, 40); assert.match(run.steps[0].detail, /step 5 of 11, about 2 min left/);
  assert.equal(core.get('easy-video:e2').error, 'Try again.'); assert.deepEqual(core.get('easy-video:e3').result, { file: 'C:/v/three.mp4' });
  assert.deepEqual(core.retryPoints('easy-video:e2'), ['make']);
  await core.retryFrom('easy-video:e2', 'make'); core.cancel('easy-video:e1');
  assert.deepEqual(seen, [['retry', 'e2'], ['cancel', 'e1']]);
  h.stop();
});
