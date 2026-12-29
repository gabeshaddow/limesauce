'use strict';
// Source-text removal: burned-in text/logos in the source footage are found by the local vision
// model and removed with ffmpeg delogo. Here: the pure helpers (region merge, delogo filter)
// and the pipeline (remembered on the clip, restart-safe, feeds the render base).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sc = require('../source-clean.cjs');

test('delogoFilter: fractions become pixels with padding, clamped to the frame', () => {
  const f = sc.delogoFilter([{ x1: 0.1, y1: 0.1, x2: 0.2, y2: 0.15 }], 1000, 2000);
  // pad 0.012: x from (0.1-0.012)*1000=88, w=(0.1+0.024)*1000=124; y from (0.1-0.012)*2000=176, h=(0.05+0.024)*2000=148
  assert.strictEqual(f, 'delogo=x=88:y=176:w=124:h=148');
  // a region pinned to the corner must not run off the frame
  const corner = sc.delogoFilter([{ x1: 0, y1: 0, x2: 0.01, y2: 0.01 }], 1000, 1000);
  const m = /delogo=x=(\d+):y=(\d+):w=(\d+):h=(\d+)/.exec(corner);
  assert.ok(m, corner);
  assert.ok(Number(m[1]) >= 0 && Number(m[2]) >= 0);
  assert.ok(Number(m[1]) + Number(m[3]) <= 1000 && Number(m[2]) + Number(m[4]) <= 1000);
  // several regions chain
  const two = sc.delogoFilter([{ x1: 0, y1: 0, x2: 0.1, y2: 0.1 }, { x1: 0.9, y1: 0.9, x2: 1, y2: 1 }], 1000, 1000);
  assert.strictEqual(two.split(',').length, 2);
});

test('mergeRegions: nearby boxes in different frames become one padded region; one-offs drop', () => {
  // a glitchy logo jumps a few pixels frame to frame -> one region
  const glitch = [
    { x1: 0.4, y1: 0.3, x2: 0.6, y2: 0.4 },
    { x1: 0.42, y1: 0.31, x2: 0.61, y2: 0.41 },
    { x1: 0.39, y1: 0.29, x2: 0.6, y2: 0.4 },
  ];
  const merged = sc.mergeRegions(glitch);
  assert.strictEqual(merged.length, 1);
  assert.strictEqual(merged[0].frames, 3);
  assert.strictEqual(merged[0].x1, 0.39);
  assert.strictEqual(merged[0].x2, 0.61);
  // a box seen in a single frame is a misread, not an overlay
  const oneOff = [...glitch, { x1: 0.9, y1: 0.8, x2: 0.95, y2: 0.9 }];
  const m2 = sc.mergeRegions(oneOff);
  assert.strictEqual(m2.length, 1, 'the one-off is dropped, the stable region remains');
  // two far-apart overlays stay separate
  const apart = sc.mergeRegions([
    { x1: 0, y1: 0, x2: 0.1, y2: 0.05 }, { x1: 0, y1: 0, x2: 0.1, y2: 0.05 },
    { x1: 0.8, y1: 0.9, x2: 0.95, y2: 0.98 }, { x1: 0.81, y1: 0.9, x2: 0.95, y2: 0.98 },
  ]);
  assert.strictEqual(apart.length, 2);
  assert.deepStrictEqual(apart.map((r) => r.frames), [2, 2]);
  assert.deepStrictEqual(sc.mergeRegions([]), []);
});

// Pipeline level: the module is stubbed in the require cache before clips-jobs loads it.
const scPath = require.resolve('../source-clean.cjs');
const removeCalls = [];
const inpaintCalls = [];
const inpaintStub = { ok: false }; // availability toggle: the default keeps the delogo path under test
require.cache[scPath] = {
  id: scPath, filename: scPath, loaded: true,
  exports: {
    findSourceText: async ({ workDir, framePrefix }) => {
      fs.writeFileSync(path.join(workDir, `ft_${framePrefix}_0.jpg`), 'x');
      fs.writeFileSync(path.join(workDir, `ft_${framePrefix}_1.jpg`), 'x');
      return {
        regions: [{ x1: 0.4, y1: 0.3, x2: 0.6, y2: 0.4, frames: 2 }],
        perFrame: [
          { t: 1.5, boxes: [{ x1: 0.4, y1: 0.3, x2: 0.6, y2: 0.4 }], file: path.join(workDir, `ft_${framePrefix}_0.jpg`) },
          { t: 2.5, boxes: [], file: path.join(workDir, `ft_${framePrefix}_1.jpg`) },
        ],
        frames: 2,
      };
    },
    removeRegions: async ({ video, regions, outDir }) => {
      removeCalls.push({ video, regions });
      const out = path.join(outDir, 'cleantext_' + path.basename(video).replace(/\.[^.]+$/, '') + '.mp4');
      fs.writeFileSync(out, 'cleaned');
      return out;
    },
    removeRegionsInpaint: async ({ video, regions, outDir }) => {
      inpaintCalls.push({ video, regions });
      const out = path.join(outDir, 'cleantext_' + path.basename(video).replace(/\.[^.]+$/, '') + '.mp4');
      fs.writeFileSync(out, 'inpaint-cleaned');
      return out;
    },
    inpaintAvailable: () => ({ ok: inpaintStub.ok, model: inpaintStub.ok, python: inpaintStub.ok, tool: inpaintStub.ok }),
  },
};

const { createClipsJobs, registerClipsJobsIpc } = require('../clips-jobs.cjs');
const { createStyles } = require('../viral-styles.cjs');
const STYLES = path.join(__dirname, '..', 'config', 'viral-styles');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'srctext-'));
const json = (status, body) => ({ ok: true, status, json: async () => body });
const settle = () => new Promise(r => setTimeout(r, 30));

function fakeApi(out, jobId = 'JT') {
  fs.mkdirSync(path.join(out, jobId), { recursive: true });
  for (const n of ['a_clip_1.mp4', 'subtitled_a_clip_1.mp4']) fs.writeFileSync(path.join(out, jobId, n), n);
  return async (url) => {
    const p = url.replace(/^https?:\/\/[^/]+/, '');
    if (p === '/api/process') return json(200, { job_id: jobId });
    if (p.startsWith('/api/status/')) return json(200, { status: 'completed', result: { clips: [
      { start: 1, end: 20, predicted_score: 70, video_url: `/videos/${jobId}/subtitled_a_clip_1.mp4`, video_title_for_youtube_short: 'One' }] } });
    return json(200, {});
  };
}
function fakeEngine() {
  const calls = [];
  return {
    calls,
    edit: async (input, style, o) => { calls.push({ input, style: style.id }); o.onStep && o.onStep('Rendering'); fs.writeFileSync(o.output, 'v'); await settle(); return { ok: true, output: o.output, plan: { segments: 3, zooms: [] }, probe: { w: 1080, h: 1920, fps: 30, duration: 20 }, sfxLicences: [] }; },
    scoreFile: async () => ({ score: { score: 50, off: [] }, metrics: {} }),
  };
}

test('pipeline: find + clean are remembered on the clip, restart-safe, and feed the render base', async () => {
  const out = tmp(), data = tmp();
  const engine = fakeEngine();
  const jobs = createClipsJobs({ dataDir: data, outputRoot: out, downloadsDir: tmp(), fetchImpl: fakeApi(out), intervalMs: 999999, viral: engine, styles: createStyles({ configDir: STYLES, dataDir: data }) });
  const r = jobs.start({ url: 'https://youtu.be/v', settings: { captions: false, hook: false, viralStyle: 'podcast-clip' } });
  await r.done; await jobs.pollOnce(); await jobs.idle(); await settle();
  const j = jobs.list()[0];
  assert.equal(j.status, 'completed', j.note || '');

  // find: regions and frame stills come back (file URLs are real, so the renderer can show them)
  const f = await jobs.findClipText(j.id, 0);
  assert.ok(f.ok, f.error);
  assert.strictEqual(f.regions.length, 1);
  assert.strictEqual(f.frames.length, 2);
  assert.ok(f.frames[0].url, 'frame stills get a servable url');

  // the finishing pass already ran the configured viral style (original base)
  assert.strictEqual(engine.calls.length, 1);
  assert.match(engine.calls[0].input, /a_clip_1\.mp4$/);

  // clean: the delogo call gets the captionless base and the checked regions
  const c = await jobs.cleanClipText(j.id, 0, [{ x1: 0.4, y1: 0.3, x2: 0.6, y2: 0.4, on: true }]);
  assert.ok(c.ok, c.error);
  assert.match(c.file, /cleantext_a_clip_1\.mp4$/);
  assert.ok(fs.existsSync(c.file), 'the cleaned file exists');
  assert.match(removeCalls[0].video, /a_clip_1\.mp4$/);
  assert.doesNotMatch(removeCalls[0].video, /subtitled_/, 'delogo runs on the captionless base, not our burned captions');
  const clip = jobs.list()[0].clips.find(x => x.index === 0);
  assert.ok(clip.sourceClean && clip.sourceClean.file === c.file, 'the cleaned base is remembered on the clip');
  assert.strictEqual(c.reRendered, true, 'the existing viral edit re-renders from the cleaned base');
  assert.match(engine.calls[1].input, /cleantext_a_clip_1\.mp4$/, 'the auto re-render uses the cleaned base');

  // an explicit re-render keeps using the cleaned file as its base
  const one = await jobs.viralClip(j.id, 0, { styleId: 'podcast-clip' });
  assert.ok(one.ok, one.error);
  assert.match(engine.calls[2].input, /cleantext_a_clip_1\.mp4$/, 'the engine renders from the cleaned base');

  // restart-safe
  jobs.stop();
  const engine2 = fakeEngine();
  const again = createClipsJobs({ dataDir: data, outputRoot: out, downloadsDir: tmp(), fetchImpl: fakeApi(out), intervalMs: 999999, viral: engine2, styles: createStyles({ configDir: STYLES, dataDir: data }) });
  const j2 = again.list()[0];
  const clip2 = j2.clips.find(x => x.index === 0);
  assert.ok(clip2.sourceClean && clip2.sourceClean.file === c.file, 'sourceClean survives a restart');
  const two = await again.viralClip(j2.id, 0, { styleId: 'podcast-clip' });
  assert.ok(two.ok, two.error);
  assert.match(engine2.calls[0].input, /cleantext_a_clip_1\.mp4$/);

  // clear: renders go back to the original base
  const cl = await again.clearClipText(j2.id, 0);
  assert.ok(cl.ok);
  assert.strictEqual(again.list()[0].clips.find(x => x.index === 0).sourceClean, null);
  const three = await again.viralClip(j2.id, 0, { styleId: 'podcast-clip' });
  assert.ok(three.ok, three.error);
  assert.match(engine2.calls[1].input, /a_clip_1\.mp4$/);
  assert.doesNotMatch(engine2.calls[1].input, /cleantext_/, 'after undo the original base is used again');
  again.stop();
});

test('pipeline: the inpaint tier routes to LaMa when available, defaults to it, and falls back to fast when missing', async () => {
  const out = tmp(), data = tmp();
  const jobs = createClipsJobs({ dataDir: data, outputRoot: out, downloadsDir: tmp(), fetchImpl: fakeApi(out), intervalMs: 999999, viral: fakeEngine(), styles: createStyles({ configDir: STYLES, dataDir: data }) });
  const r = jobs.start({ url: 'https://youtu.be/v', settings: { captions: false, hook: false, viralStyle: 'podcast-clip' } });
  await r.done; await jobs.pollOnce(); await jobs.idle(); await settle();
  const j = jobs.list()[0];
  const regions = [{ x1: 0.4, y1: 0.3, x2: 0.6, y2: 0.4, on: true }];
  const clip0 = () => jobs.list()[0].clips.find(x => x.index === 0);

  // model available: an explicit 'inpaint' request goes to the LaMa runner on the captionless base
  inpaintStub.ok = true;
  const a = await jobs.cleanClipText(j.id, 0, regions, 'inpaint');
  assert.ok(a.ok, a.error);
  assert.strictEqual(inpaintCalls.length, 1);
  assert.match(inpaintCalls[0].video, /a_clip_1\.mp4$/);
  assert.doesNotMatch(inpaintCalls[0].video, /subtitled_/, 'inpaint runs on the captionless base too');
  assert.deepStrictEqual(inpaintCalls[0].regions, [{ x1: 0.4, y1: 0.3, x2: 0.6, y2: 0.4 }]);
  assert.strictEqual(clip0().sourceClean.method, 'inpaint');

  // model available: no tier requested defaults to inpaint
  await jobs.clearClipText(j.id, 0);
  const b = await jobs.cleanClipText(j.id, 0, regions);
  assert.ok(b.ok, b.error);
  assert.strictEqual(inpaintCalls.length, 2, 'the default tier is inpaint when the model is installed');
  assert.strictEqual(clip0().sourceClean.method, 'inpaint');

  // model missing: an inpaint request falls back to fast removal with a note
  inpaintStub.ok = false;
  await jobs.clearClipText(j.id, 0);
  const c = await jobs.cleanClipText(j.id, 0, regions, 'inpaint');
  assert.ok(c.ok, c.error);
  assert.strictEqual(inpaintCalls.length, 2, 'no LaMa call when the model is missing');
  assert.strictEqual(clip0().sourceClean.method, 'delogo');
  assert.match(clip0().sourceClean.note, /fast removal/);
  jobs.stop();
});

test('pipeline: clean rejects empty or degenerate region lists', async () => {
  const out = tmp(), data = tmp();
  const jobs = createClipsJobs({ dataDir: data, outputRoot: out, downloadsDir: tmp(), fetchImpl: fakeApi(out), intervalMs: 999999, viral: fakeEngine(), styles: createStyles({ configDir: STYLES, dataDir: data }) });
  const r = jobs.start({ url: 'https://youtu.be/v', settings: { captions: false, hook: false, viralStyle: 'podcast-clip' } });
  await r.done; await jobs.pollOnce(); await jobs.idle(); await settle();
  const j = jobs.list()[0];
  const bad = await jobs.cleanClipText(j.id, 0, [{ x1: 0.4, y1: 0.3, x2: 0.4, y2: 0.3 }]);
  assert.ok(!bad.ok, 'a zero-size region is rejected');
  const none = await jobs.cleanClipText(j.id, 0, []);
  assert.ok(!none.ok, 'no regions is rejected');
  jobs.stop();
});

