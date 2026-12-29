'use strict';
// Clips on Mission Control's own engine (next-5 #4): a clip keeps a recipe (source, in/out, hook, title, style,
// words, crop) from creation, and once OpenShorts' 24 h folder is gone re-cut / restyle / rewrite / re-render
// run here (source cache + cut + viral engine) through jobs-core, with no OpenShorts call. Fakes only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const CO = require('../clips-own.cjs');
const { createClipsJobs } = require('../clips-jobs.cjs');
const { createStyles } = require('../viral-styles.cjs');
const { createJobsCore } = require('../jobs-core.cjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'clipsown-'));
const json = (status, body) => ({ ok: true, status, json: async () => body });
const settle = (ms = 20) => new Promise(r => setTimeout(r, ms));
const CONFIG = path.join(__dirname, '..', 'config', 'viral-styles');

test('recipe, source keys and ffmpeg / yt-dlp args', () => {
  assert.strictEqual(CO.youtubeId('https://youtu.be/aaaaBBBB_01?si=x'), 'aaaaBBBB_01');
  assert.strictEqual(CO.youtubeId('https://www.youtube.com/watch?v=cJw03Txch5A&t=3'), 'cJw03Txch5A');
  assert.strictEqual(CO.sourceKey({ kind: 'url', url: 'https://youtu.be/aaaaBBBB_01?si=a' }), CO.sourceKey({ kind: 'url', url: 'https://www.youtube.com/watch?v=aaaaBBBB_01' }));
  const job = { source: { kind: 'url', url: 'https://youtu.be/aaaaBBBB_01' }, sourceTitle: 'T', settings: { viralStyle: 'podcast-clip' } };
  const clip = { index: 1, start: 10, end: 34.5, hook: 'Hook line', title: 'Title' };
  const r = CO.recipeFrom(job, clip, { words: [{ w: 'a', s: 5, e: 5.2 }, { w: 'far', s: 400, e: 401 }], crop: { openshorts: { mode: 'track' } } }, 1);
  assert.deepStrictEqual([r.in, r.out, r.hook, r.title, r.styleId, r.source.url, r.source.key], [10, 34.5, 'Hook line', 'Title', 'podcast-clip', 'https://youtu.be/aaaaBBBB_01', 'yt-aaaaBBBB_01']);
  assert.deepStrictEqual(r.segments, [{ start: 10, end: 34.5 }]);
  assert.strictEqual(r.words.length, 1, 'only words near the clip are kept');
  assert.deepStrictEqual(r.crop, { openshorts: { mode: 'track' } });
  const a = CO.cutArgs({ input: 'S.mp4', start: 10, end: 34.5, output: 'O.mp4' });
  assert.deepStrictEqual([a[a.indexOf('-ss') + 1], a[a.indexOf('-t') + 1], a[a.length - 1]], ['10', '24.5', 'O.mp4']);
  assert.ok(a.indexOf('-ss') < a.indexOf('-i'), 'fast seek before the input, re-encoded so the cut is frame accurate');
  const y = CO.ytdlpArgs('https://youtu.be/x', 'C:/c/yt-x.mp4', 'C:/ff');
  assert.ok(y.includes('--merge-output-format') && y.includes('C:/c/yt-x.mp4') && y.includes('--ffmpeg-location'));
  assert.strictEqual(CO.ytdlpPct('[download]  42.5% of 500MiB'), 42.5);
});

test('adoptSource keeps the OpenShorts source in MC cache (renders and clips skipped)', () => {
  const data = tmp(), osd = tmp();
  fs.writeFileSync(path.join(osd, 'Show.mp4'), Buffer.alloc(4096));
  fs.writeFileSync(path.join(osd, 'Show_clip_1.mp4'), Buffer.alloc(9000));
  fs.writeFileSync(path.join(osd, 'subtitled_1_Show_clip_1.mp4'), Buffer.alloc(9000));
  const own = CO.createClipsOwn({ dataDir: data });
  const recipe = CO.recipeFrom({ source: { kind: 'url', url: 'https://youtu.be/aaaaBBBB_01' }, settings: {} }, { index: 0, start: 0, end: 5 });
  const f = own.adoptSource(recipe, osd);
  assert.ok(f && f.endsWith('yt-aaaaBBBB_01.mp4'));
  assert.strictEqual(fs.statSync(f).size, 4096);
  fs.rmSync(osd, { recursive: true, force: true });
  assert.strictEqual(own.localSource(recipe), f, 'still there after OpenShorts sweeps its folder');
});

/** OpenShorts that finished a job; every later call is recorded so the test can assert none happen. */
function fakeOs(out, jobId, calls) {
  fs.mkdirSync(path.join(out, jobId), { recursive: true });
  for (const n of ['Show.mp4', 'Show_clip_1.mp4', 'subtitled_9_Show_clip_1.mp4']) fs.writeFileSync(path.join(out, jobId, n), Buffer.alloc(4096));
  fs.writeFileSync(path.join(out, jobId, 'Show_clip_1.mp4.layout.json'), JSON.stringify({ mode: 'track' }));
  return async (url) => {
    const p = url.replace(/^https?:\/\/[^/]+/, '');
    calls.push(p);
    if (p === '/api/process') return json(200, { job_id: jobId });
    if (p.startsWith('/api/status/')) return json(200, { status: 'completed', result: { clips: [{ start: 100, end: 125, predicted_score: 80, video_url: `/videos/${jobId}/subtitled_9_Show_clip_1.mp4`, video_title_for_youtube_short: 'Title one', viral_hook_text: 'Hook one' }] } });
    if (/\/edl$/.test(p)) return json(200, { segments: [{ start: 100, end: 125 }], framing: 'auto', words: [{ w: 'hello', s: 101, e: 101.5 }, { w: 'there', s: 101.5, e: 102 }], source: { available: true, duration: 600 } });
    return json(200, {});
  };
}
/** Own engine with a fake source + cut (no yt-dlp, no ffmpeg). */
function fakeOwn(data, log) {
  const real = CO.createClipsOwn({ dataDir: data });
  return {
    ...real,
    ensureSource: async (recipe, { onProgress }) => { log.push('source'); onProgress(50); const f = path.join(data, 'src.mp4'); fs.writeFileSync(f, Buffer.alloc(4096)); return { file: f, downloaded: true }; },
    cutBase: async ({ start, end, output, signal }) => { log.push(`cut ${start}-${end}`); await settle(30); if (signal && signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true }); fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, Buffer.alloc(4096)); return output; },
  };
}
function fakeEngine(log) {
  return {
    edit: async (input, style, o) => {
      log.push({ input: path.basename(input), style: style.id, captions: style.render.captions && style.render.captions.style, title: o.layers && o.layers.title && o.layers.title.text });
      o.onStep('Rendering'); await settle(20); o.onStep('Burning the captions');
      fs.writeFileSync(o.output, 'v');
      return { ok: true, output: o.output, plan: { segments: 1, cropPath: [{ t0: 0, t1: 5, cx: 0.4 }], speakers: { switches: 1 } }, probe: { w: 1080, h: 1920, fps: 30, duration: 20 }, sfxLicences: [] };
    },
    analyse: async () => ({ words: [{ w: 'fresh', s: 0, e: 0.5 }, { w: 'words', s: 0.5, e: 1 }] }),
  };
}

async function madeJob() {
  const data = tmp(), out = tmp(), lib = tmp(), calls = [], log = [], rewrites = [];
  const core = createJobsCore({});
  const llm = { rewrite: async (a) => { rewrites.push(a); return { title: 'New title', hook: 'New hook line', tiktok: 't', instagram: 'i' }; } };
  const jobs = createClipsJobs({ dataDir: data, outputRoot: out, libraryRoot: lib, downloadsDir: tmp(), fetchImpl: fakeOs(out, 'JOWN', calls), intervalMs: 999999, llm,
    viral: fakeEngine(log), styles: createStyles({ configDir: CONFIG, dataDir: data }), own: fakeOwn(data, log), jobsCore: core });
  jobs.start({ url: 'https://youtu.be/aaaaBBBB_01' });
  await settle(); await jobs.pollOnce(); await settle(80); await jobs.idle();
  return { data, out, lib, calls, log, core, jobs, rewrites };
}

test('recipe is stored at creation: in/out, hook, title, words and crop from OpenShorts, source kept in MC cache', async () => {
  const { jobs, data } = await madeJob();
  const j = jobs.list()[0];
  const r = j.clips[0].recipe;
  assert.ok(r, 'clip has a recipe');
  assert.deepStrictEqual([r.in, r.out, r.hook, r.title, r.from], [100, 125, 'Hook one', 'Title one', 'openshorts']);
  assert.deepStrictEqual(r.words.map(w => w.w), ['hello', 'there']);
  assert.deepStrictEqual(r.crop, { openshorts: { mode: 'track' } });
  assert.ok(r.source.file && r.source.file.startsWith(data.replace(/\\/g, '/')), 'source adopted into MC cache');
  assert.ok(j.recipesCapturedAt);
});

test('folder gone: re-cut, restyle, rewrite and re-render run on MC engine through jobs-core, no OpenShorts call', async () => {
  const { jobs, out, calls, log, core, rewrites } = await madeJob();
  const id = jobs.list()[0].id;
  fs.rmSync(path.join(out, 'JOWN'), { recursive: true, force: true }); // OpenShorts' 24 h sweep
  const before = calls.length;
  const e = await jobs.edl(id, 0);
  assert.strictEqual(e.engine, 'mission-control');
  assert.ok(e.source.available && e.window.from < 100 && e.window.to > 125, 'the cut can grow past the original');

  const rc = await jobs.recutClip(id, 0, { start: 95, end: 130 });
  assert.ok(rc.ok, rc.error); assert.strictEqual(rc.engine, 'mission-control');
  let c = jobs.list()[0].clips[0];
  assert.deepStrictEqual([c.start, c.end, c.recipe.in, c.recipe.out], [95, 130, 95, 130]);
  assert.ok(/^mcsrc_9500-13000_clip_1\.mp4$/.test(path.basename(c.ownBase)));
  assert.ok(log.includes('cut 95-130'));
  const ed = log.filter(x => typeof x === 'object');
  assert.strictEqual(ed[0].input, path.basename(c.ownBase));
  assert.strictEqual(ed[0].title, 'Hook one', 'the stored hook is burned as the title card');
  assert.ok(c.viral.engine === 'mission-control' && c.recipe.crop.engine.cropPath.length === 1, 'engine crop plan saved on the recipe');
  const cj = core.get(rc.ownJob);
  assert.strictEqual(cj.status, 'done');
  assert.deepStrictEqual(cj.steps.map(s => s.name + ':' + s.state), ['cut:done', 'render:done']);

  const rs = await jobs.restyleClip(id, 0, { captionStyle: 'box' });
  assert.ok(rs.ok, rs.error);
  c = jobs.list()[0].clips[0];
  assert.strictEqual(c.viral.captionStyle, 'box'); assert.strictEqual(c.recipe.captionStyle, 'box');
  assert.strictEqual(log.filter(x => typeof x === 'string' && x.startsWith('cut')).length, 1, 'restyle reuses the cut');

  const rr = await jobs.viralClip(id, 0, { styleId: 'podcast-clip' });
  assert.ok(rr.ok, rr.error);
  assert.strictEqual(jobs.list()[0].clips[0].recipe.styleId, 'podcast-clip');
  const rw = await jobs.rewriteClip(id, 0, { burnHook: true });
  assert.ok(rw.ok, rw.error); assert.strictEqual(rw.engine, 'mission-control');
  assert.match(rewrites[0].transcript, /fresh words|hello there/, 'transcript from the recipe or the engine analysis');
  assert.strictEqual(log.filter(x => typeof x === 'object').pop().title, 'New hook line', 'the new hook is burned');
  assert.strictEqual(jobs.list()[0].clips[0].recipe.hook, 'New hook line');
  assert.strictEqual(calls.length, before, 'no OpenShorts call after its folder is gone');
});

test('own-engine Cancel goes through jobs-core and the clip keeps its previous cut', async () => {
  const { jobs, out, core } = await madeJob();
  const id = jobs.list()[0].id;
  fs.rmSync(path.join(out, 'JOWN'), { recursive: true, force: true });
  const p = jobs.recutClip(id, 0, { start: 90, end: 120 });
  await settle(5);
  const running = core.list({ kind: 'clips:own' })[0];
  assert.ok(running, 'shows on jobs-core');
  assert.ok(jobs.cancelClip(id, 0).ok);
  const r = await p;
  assert.strictEqual(r.ok, false); assert.ok(r.cancelled);
  assert.strictEqual(core.get(running.id).status, 'cancelled');
  const c = jobs.list()[0].clips[0];
  assert.deepStrictEqual([c.start, c.end], [100, 125]);
});

test('backfill: an old job with no recipe gets one from its record (source link, in/out, hook)', () => {
  const data = tmp();
  fs.writeFileSync(path.join(data, 'clips-jobs.json'), JSON.stringify({ v: 2, jobs: [{ id: 'old1', jobId: 'GONE', status: 'completed', source: { kind: 'url', url: 'https://youtu.be/aaaaBBBB_01' }, settings: {}, clips: [{ index: 0, start: 7, end: 30, hook: 'Old hook', title: 'Old' }] }] }));
  const jobs = createClipsJobs({ dataDir: data, outputRoot: tmp(), libraryRoot: tmp(), downloadsDir: tmp(), fetchImpl: async () => { throw new Error('no OpenShorts'); }, intervalMs: 999999, viral: null, styles: null });
  const s = jobs.reconcile();
  assert.strictEqual(s.recipes, 1);
  const r = jobs.list()[0].clips[0].recipe;
  assert.deepStrictEqual([r.in, r.out, r.hook, r.source.key, r.from], [7, 30, 'Old hook', 'yt-aaaaBBBB_01', 'backfill']);
});
