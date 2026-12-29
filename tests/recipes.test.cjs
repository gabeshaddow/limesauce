'use strict';
// Recipes on jobs-core with stubbed tools (the real-material runs are in tests/recipe-proof.cjs).
const test = require('node:test');
// Recipe defaults come from the owner profile (owner.json is per machine, so tests set it).
require('../owner-core.cjs').useForThisProcess({ artist: 'Sam Rivera', mainAccount: 'samrivera' });
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const { createJobsCore, createGpuScheduler } = require('../jobs-core.cjs');
const { createRecipes } = require('../recipes.cjs');
const { createAssets } = require('../assets-core.cjs');
const P = require('../paths.cjs');

const FFDIR = path.join(P.HERMES_TOOLS, 'ffmpeg-9.0.1-win32-x64', 'bin');
const FFMPEG = path.join(FFDIR, 'ffmpeg.exe');
const FFPROBE = path.join(FFDIR, 'ffprobe.exe');
const haveFf = fs.existsSync(FFMPEG);
const tiny = (out, size = '108x192') => { fs.mkdirSync(path.dirname(out), { recursive: true }); childProcess.execFileSync(FFMPEG, ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=navy:s=${size}:d=1`, '-pix_fmt', 'yuv420p', out]); return out; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t0 = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timeout'); await sleep(20); } };

function stubs(root, { finishClips = true } = {}) {
  const calls = { clipsStart: 0, viral: 0, post: [], approve: 0 };
  const clipsJobsList = [];
  const clipsJobs = {
    list: () => clipsJobsList,
    start: ({ url, settings }) => {
      calls.clipsStart += 1;
      const j = { id: 'cj' + calls.clipsStart, status: 'running', stage: 'Transcribing', progress: 10, clips: [], settings, label: url, sourceTitle: 'Talk' };
      clipsJobsList.push(j);
      if (finishClips) setTimeout(() => finish(j), 30);
      return { ok: true, job: { ...j } };
    },
    startFile: (o) => clipsJobs.start({ url: o.path, settings: o.settings }),
    viralClip: async (id, idx, o) => {
      calls.viral += 1;
      const j = clipsJobsList.find((x) => x.id === id); const c = j.clips.find((x) => x.index === idx);
      const out = tiny(path.join(root, 'clips', `viral_${idx}.mp4`));
      fs.mkdirSync(path.join(root, 'clips', '.live-captions'), { recursive: true });
      fs.writeFileSync(path.join(root, 'clips', '.live-captions', `viral_${idx}.captions.json`), '{}');
      c.file = out; c.viral = { styleId: o.styleId, score: 77 };
      return { ok: true, clip: { ...c }, score: { total: 77 } };
    },
  };
  function finish(j) {
    j.clips = [0, 1, 2, 3].map((i) => ({ index: i, file: tiny(path.join(root, 'clips', `clip_${i}.mp4`)), title: 'Moment ' + i, score: 50 + i * 10, hook: 'Hook ' + i }));
    j.status = 'completed';
  }
  const postJobs = new Map();
  const postStudio = {
    start: ({ item, accountIds, aiVisuals }) => { const id = 'post' + (postJobs.size + 1); calls.post.push({ item, accountIds, aiVisuals }); postJobs.set(id, { id, status: 'running', versions: [] }); setTimeout(() => Object.assign(postJobs.get(id), { status: 'review', versions: [{ id: 'v1' }, { id: 'v2' }] }), 20); return { ok: true, id }; },
    job: (id) => (postJobs.has(id) ? { ok: true, job: { ...postJobs.get(id) } } : { ok: false }),
    approve: () => { calls.approve += 1; },
  };
  const lyric = {
    analyse: async () => ({ duration: 120, words: Array.from({ length: 60 }, (_, i) => ({ w: 'la' + i, s: i * 2, e: i * 2 + 0.5 })), tempo: 90 }),
    start: async ({ formats, outDir }) => { const outs = formats.map((f) => tiny(path.join(outDir, f === '16:9' ? 'wide.mp4' : 'tall.mp4'), f === '16:9' ? '192x108' : '108x192')); return { ok: true, outputs: outs, promise: Promise.resolve() }; },
  };
  return { calls, clipsJobs, postStudio, lyric, clipsJobsList, finish };
}

function setup(root, s, store = null) {
  const core = createJobsCore({ store, gpu: createGpuScheduler({}), retryDelayMs: () => 1 });
  const assets = createAssets({ dataDir: path.join(root, 'data'), sources: {}, ffprobe: FFPROBE });
  const recipes = createRecipes({ core, dataDir: path.join(root, 'data'), outRoot: path.join(root, 'out'), assets, clipsJobs: s.clipsJobs, clipMaker: s.clipMaker || null, postStudio: s.postStudio, lyric: s.lyric, ffmpeg: FFMPEG, accounts: () => ({ viralStyle: 'podcast-clip' }), pollMs: 15, packTitles: async () => ({ titles: ['Song Title (Lyric Video)', 'Another title here'] }), gpuProbe: async () => ({ busy: true, reasons: ['ComfyUI has 1 job queued'] }) });
  return { core, recipes, assets };
}

test('Long video to Shorts: estimate, one start, runs to one review with drafts and nothing posted', { skip: !haveFf }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recipe-'));
  const s = stubs(root); const { core, recipes } = setup(root, s);
  const est = await recipes.estimate('long-to-shorts', { video: 'https://youtu.be/abc', count: 2 });
  assert.equal(est.ok, true); assert.equal(est.input.style, 'podcast-clip'); assert.equal(est.input.account, 'samrivera');
  assert.equal(est.steps.length, 5); assert.ok(est.minutes >= 1); assert.match(est.gpuNote, /Waits for the GPU/);
  const r = recipes.start('long-to-shorts', { video: 'https://youtu.be/abc', count: 2 });
  assert.equal(r.ok, true); await r.promise;
  const j = core.get(r.id);
  assert.equal(j.status, 'done', JSON.stringify(j.steps.map((x) => [x.name, x.state, x.detail])));
  const rev = j.result.review;
  assert.deepEqual(rev.items.map((i) => i.score), [80, 70], 'top-scored moments first');
  assert.ok(rev.items.every((i) => i.captions && i.probe && i.probe.width === 108 && i.postJobId));
  assert.equal(s.calls.viral, 2); assert.equal(s.calls.post.length, 2);
  assert.ok(s.calls.post.every((p) => p.aiVisuals === false && p.accountIds[0] === 'samrivera'));
  assert.equal(s.calls.approve, 0, 'never approves or schedules');
  assert.equal(recipes.reviews().filter((x) => !x.reviewed).length, 1);
  assert.equal(recipes.markReviewed(r.id).ok, true); assert.equal(recipes.reviews()[0].reviewed, true);
  assert.equal(recipes.defaultsFor('long-to-shorts').count, 2, 'remembers the last choice');
});

test('Long video to Shorts resumes after a restart and picks up the same Clips job', { skip: !haveFf }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recipe-'));
  const db = path.join(root, 'jobs.db');
  const s = stubs(root, { finishClips: false });
  // A store that goes deaf when the "process" dies, like a killed Mission Control.
  const { openStore } = require('../jobs-core.cjs');
  const real1 = openStore(db); let dead = false;
  const a = setup(root, s, { kind: 'sqlite', load: () => real1.load(), apply: (op) => { if (!dead) real1.apply(op); }, close: () => {} });
  const r = a.recipes.start('long-to-shorts', { video: 'https://youtu.be/xyz', count: 1 });
  await until(() => s.clipsJobsList.length === 1);
  await sleep(50);
  dead = true; a.core.cancel(r.id); real1.close();
  // "Restart": a new engine on the same SQLite file.
  const real2 = openStore(db);
  const b = setup(root, s, real2);
  const j0 = b.core.get(r.id);
  assert.equal(j0.status, 'interrupted');
  s.finish(s.clipsJobsList[0]);
  const res = b.core.resume(r.id); assert.equal(res.ok, true); await res.promise;
  const j = b.core.get(r.id);
  assert.equal(j.status, 'done', JSON.stringify(j.steps.map((x) => [x.name, x.state, x.detail])));
  assert.equal(s.calls.clipsStart, 1, 'no second OpenShorts run after the restart');
  real2.close();
});

/** The Clips page's maker, with stand-in files. */
function clipMakerStub(root, { hold = false } = {}) {
  const calls = { find: [], save: [] };
  return { calls, captionsFor: (s) => (s === 'podcast-clip' ? 'pop' : null),
    find: async (o) => { calls.find.push(o); o.onStart('proj1'); if (hold && calls.find.length === 1) await new Promise((_, no) => o.signal.addEventListener('abort', () => no(Object.assign(new Error('Cancelled.'), { cancelled: true })))); return { id: 'proj1', name: 'Talk', clips: [{ id: 'a', title: 'Best', score: 90 }, { id: 'b', title: 'Next', score: 70 }].slice(0, o.count) }; },
    save: async (o) => { calls.save.push(o); return o.clipIds.map((id) => ({ clipId: id, file: tiny(path.join(root, 'saved', id + '.mp4')) })); } };
}
test('Long video to Shorts uses the Clips page maker: saved clips, drafts, one review, nothing posted', { skip: !haveFf }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recipe-'));
  const s = stubs(root); s.clipMaker = clipMakerStub(root); const { core, recipes } = setup(root, s);
  const r = recipes.start('long-to-shorts', { video: 'https://youtu.be/abc', count: 2 }); await r.promise;
  const j = core.get(r.id); assert.equal(j.status, 'done', JSON.stringify(j.steps.map((x) => [x.name, x.state, x.detail])));
  assert.deepEqual([s.calls.clipsStart, s.calls.viral, s.calls.approve], [0, 0, 0], 'the older link maker is not asked');
  assert.equal(s.clipMaker.calls.find[0].count, 2); assert.equal(s.clipMaker.calls.save[0].captions, 'pop');
  assert.deepEqual(j.result.review.items.map((i) => [i.title, i.score]), [['Best', 90], ['Next', 70]]);
  assert.ok(j.result.review.items.every((i) => i.postJobId && i.probe.width === 108)); assert.equal(s.calls.post.length, 2);
});
test('Long video to Shorts after a restart goes on with the same video; a run from the older maker finishes there', { skip: !haveFf }, async () => {
  const { openStore } = require('../jobs-core.cjs');
  for (const old of [false, true]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recipe-')), db = path.join(root, 'jobs.db');
    const s = stubs(root, { finishClips: false }); if (!old) s.clipMaker = clipMakerStub(root, { hold: true });
    const real1 = openStore(db); let dead = false;
    const a = setup(root, s, { kind: 'sqlite', load: () => real1.load(), apply: (op) => { if (!dead) real1.apply(op); }, close: () => {} });
    const r = a.recipes.start('long-to-shorts', { video: 'https://youtu.be/xyz', count: 1 });
    await until(() => (old ? s.clipsJobsList.length === 1 : s.clipMaker.calls.find.length === 1)); await sleep(50);
    dead = true; a.core.cancel(r.id); real1.close();
    if (old) { s.finish(s.clipsJobsList[0]); s.clipMaker = clipMakerStub(root); }
    const real2 = openStore(db), b = setup(root, s, real2), res = b.core.resume(r.id); assert.equal(res.ok, true); await res.promise;
    const j = b.core.get(r.id); assert.equal(j.status, 'done', JSON.stringify(j.steps.map((x) => [x.name, x.state, x.detail])));
    if (old) { assert.equal(s.calls.clipsStart, 1); assert.equal(s.clipMaker.calls.find.length, 0); assert.equal(s.calls.viral, 1); }
    else assert.equal(s.clipMaker.calls.find[1].known, 'proj1');
    real2.close();
  }
});

test('Release a song: lyric video wide + vertical, more clips, package, drafts, one review', { skip: !haveFf }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recipe-'));
  const s = stubs(root); const { core, recipes } = setup(root, s);
  const song = path.join(root, 'MusicStudio_00009.mp3'); fs.writeFileSync(song, 'x');
  const est = await recipes.estimate('release-song', { song, count: 3 });
  assert.equal(est.ok, true); assert.match(est.input.title, /^Song from /, 'a counter is not a name'); assert.equal(est.input.artist, 'Sam Rivera');
  const r = recipes.start('release-song', { song, title: 'Night Drive', count: 3 }); await r.promise;
  const j = core.get(r.id);
  assert.equal(j.status, 'done', JSON.stringify(j.steps.map((x) => [x.name, x.state, x.detail])));
  const rev = j.result.review;
  assert.deepEqual(rev.items.map((i) => i.kind), ['lyric video', 'clip', 'clip', 'clip']);
  assert.equal(rev.items[0].probe.width, 192);
  assert.deepEqual(rev.package.titles.slice(0, 1), ['Song Title (Lyric Video)']);
  assert.ok(fs.existsSync(rev.package.thumbnail)); assert.match(rev.package.description, /Sam Rivera/);
  assert.equal(s.calls.post.length, 3); assert.equal(s.calls.approve, 0);
  assert.equal(recipes.defaultsFor('release-song', 'Sam Rivera').count, 3);
});

test('inputs are checked before anything runs; the module has no path that posts', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recipe-'));
  const s = stubs(root); const { recipes } = setup(root, s);
  assert.match((await recipes.estimate('long-to-shorts', {})).error, /Paste a link/);
  assert.match(recipes.start('release-song', { song: 'C:/nope.mp3' }).error, /Pick a song/);
  assert.match(recipes.start('nope', {}).error, /Unknown recipe/);
  const src = fs.readFileSync(path.join(__dirname, '..', 'recipes.cjs'), 'utf8');
  assert.ok(!/\.approve\(|postiz|schedule\(/i.test(src.replace(/\/\/.*$/gm, '')), 'recipes never approve, schedule or call Postiz');
});

test('pickWindows gives non-overlapping parts, best first', () => {
  const { pickWindows, pickWindow } = require('../lyrics-promo.cjs');
  const a = { duration: 180, words: Array.from({ length: 80 }, (_, i) => ({ w: 'w', s: 20 + i, e: 20.5 + i })), rms: { hop: 0.1, db: [] } };
  const w = pickWindows(a, 20, 3);
  assert.equal(w.length, 3);
  assert.deepEqual([w[0].start, w[0].end], [pickWindow(a, 20).start, pickWindow(a, 20).end]);
  for (let i = 0; i < w.length; i++) for (let k = i + 1; k < w.length; k++) assert.ok(w[i].end <= w[k].start || w[k].end <= w[i].start, 'no overlap');
  assert.equal(pickWindows({ duration: 15, words: [] }, 20, 3).length, 1, 'a short track is one part');
});

test('a failed Clips job is not re-attached: Retry from this step starts a fresh one', { skip: !haveFf }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recipe-'));
  const s = stubs(root, { finishClips: false }); const { core, recipes } = setup(root, s);
  const r = recipes.start('long-to-shorts', { video: 'https://youtu.be/f', count: 1 });
  await until(() => s.clipsJobsList.length === 1);
  s.clipsJobsList[0].status = 'failed'; s.clipsJobsList[0].error = 'ffmpeg is not installed';
  await until(() => s.clipsJobsList.length === 2);
  assert.equal(s.calls.clipsStart, 2, 'the automatic step retry started a fresh Clips job instead of re-reading the failed one');
  s.clipsJobsList[1].status = 'failed';
  await r.promise;
  assert.equal(core.get(r.id).status, 'error');
  const again = await core.retryFrom(r.id, 'find');
  await until(() => s.clipsJobsList.length === 3); s.finish(s.clipsJobsList[2]);
  await again.promise;
  assert.equal(core.get(r.id).status, 'done');
});

test('Release a song never calls an instrumental a lyric video', { skip: !haveFf }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recipe-'));
  const s = stubs(root);
  s.lyric.analyse = async () => ({ duration: 60, words: [{ w: 'oh', s: 3, e: 3.4 }], tempo: 140 });
  const core = createJobsCore({ gpu: createGpuScheduler({}), retryDelayMs: () => 1 });
  const briefs = [];
  const recipes = createRecipes({ core, dataDir: path.join(root, 'data'), outRoot: path.join(root, 'out'), clipsJobs: s.clipsJobs, postStudio: s.postStudio, lyric: s.lyric, ffmpeg: FFMPEG, pollMs: 15, packTitles: async ({ brief }) => { briefs.push(brief); return { titles: ['Trap Beat (Lyric Video)', 'Trap Beat For a Rainy Day, Late Night Visualizer'] }; } });
  const song = path.join(root, 'beat.mp3'); fs.writeFileSync(song, 'x');
  const r = recipes.start('release-song', { song, title: 'Trap Beat', count: 1 }); await r.promise;
  const pk = core.get(r.id).result.review.package;
  assert.equal(pk.instrumental, true);
  assert.deepEqual(pk.titles, ['Trap Beat For a Rainy Day, Late Night Visualizer']);
  assert.match(briefs[0], /no lyrics/);
});
