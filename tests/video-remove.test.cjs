'use strict';
// Shared video text/object removal (video-remove.cjs): intent parsing, region cleaning, never overwriting the
// original, Fireplace tune hand-off, and the jobs-core job (progress + cooperative Cancel) with a fake worker.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const VR = require('../video-remove.cjs');
const { createJobsCore } = require('../jobs-core.cjs');
const { createVideoTune } = require('../video-tune.cjs');

test('intent: text, logo, watermark, object; adjustments are not removals', () => {
  assert.deepStrictEqual(VR.intent('remove the text'), { what: 'text', auto: true, mode: 'static' });
  assert.strictEqual(VR.intent('please remove the logo in the corner').what, 'logo');
  assert.strictEqual(VR.intent('get rid of the watermark').what, 'watermark');
  assert.strictEqual(VR.intent('erase the captions').what, 'text');
  const o = VR.intent('remove the bird');
  assert.strictEqual(o.what, 'object'); assert.strictEqual(o.auto, false); assert.strictEqual(o.mode, 'track');
  assert.strictEqual(VR.intent('make the fire warmer'), null);
  assert.strictEqual(VR.intent('trim it to 10 seconds'), null);
});

test('cleanRegions clamps, orders corners and drops specks', () => {
  const r = VR.cleanRegions([{ x1: 0.9, y1: 0.2, x2: 0.1, y2: -1 }, { x1: 0.5, y1: 0.5, x2: 0.501, y2: 0.6 }, null, { x1: 'a' }]);
  assert.deepStrictEqual(r, [{ x1: 0.1, y1: 0, x2: 0.9, y2: 0.2 }]);
});

test('the result is always a new file next to the source', () => {
  assert.strictEqual(path.basename(VR.outPathFor('C:/v/loop.mp4')), 'removed_loop.mp4');
});

test('Fireplace tune hands "remove the logo" to the removal step without asking the model', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-tune-'));
  const f = path.join(tmp, 'a.mp4'); fs.writeFileSync(f, 'x');
  let asked = false;
  const t = createVideoTune({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', chat: async () => { asked = true; return '{}'; } });
  const r = await t.tune(f, 'remove the logo');
  assert.strictEqual(r.ok, true); assert.strictEqual(r.changed, false);
  assert.strictEqual(r.removal.what, 'logo'); assert.strictEqual(asked, false);
});

// A fake worker in place of ComfyUI python + lama-remove.py: prints progress, writes the output, or hangs.
function fakeTool(dir) {
  const f = path.join(dir, 'fake-remove.cjs');
  fs.writeFileSync(f, `
const a = process.argv.slice(2); const out = a[a.indexOf('--out') + 1]; const wait = Number(process.env.FAKE_SLOW) || 5;
let i = 0; const total = 20;
const tick = () => { i += 5; console.log('REMOVE_PROGRESS ' + i + '/' + total + ' 0');
  if (i >= total) { require('fs').writeFileSync(out, 'video'); console.log('REMOVE_DONE ' + JSON.stringify({ out, frames: total, seconds: 0.1, mode: 'static', device: 'cuda' })); process.exit(0); }
  setTimeout(tick, wait); };
tick();`);
  return f;
}

test('render through jobs-core: progress reaches the step, result file, original untouched', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-job-'));
  const video = path.join(tmp, 'in.mp4'); fs.writeFileSync(video, 'orig');
  const core = createJobsCore({ file: path.join(tmp, 'jobs.db') });
  const vr = VR.createVideoRemove({ jobsCore: core, py: process.execPath, tool: fakeTool(tmp), scratch: path.join(tmp, 's') });
  const pcts = [];
  process.env.FAKE_SLOW = '400'; // jobs-core change events are debounced (150 ms)
  const r = await vr.run({ video, regions: [{ x1: 0.1, y1: 0.1, x2: 0.3, y2: 0.2 }] }, { onProgress: (d, p) => pcts.push(p) });
  delete process.env.FAKE_SLOW;
  assert.ok(fs.existsSync(r.file)); assert.strictEqual(path.basename(r.file), 'removed_in.mp4');
  assert.strictEqual(fs.readFileSync(video, 'utf8'), 'orig');
  assert.ok(pcts.length >= 1);
  const j = core.list({ kind: VR.KIND })[0];
  assert.strictEqual(j.status, 'done');
  core.close();
});

test('Cancel stops only this job, kills the worker and leaves no partial file', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-cancel-'));
  const video = path.join(tmp, 'in.mp4'); fs.writeFileSync(video, 'orig');
  process.env.FAKE_SLOW = '5000'; // far longer than a slow taskkill on a busy PC, so the worker cannot finish first
  const core = createJobsCore({ file: path.join(tmp, 'jobs.db') });
  const vr = VR.createVideoRemove({ jobsCore: core, py: process.execPath, tool: fakeTool(tmp), scratch: path.join(tmp, 's') });
  const s = vr.start({ video, regions: [{ x1: 0.1, y1: 0.1, x2: 0.3, y2: 0.2 }] });
  assert.ok(s.ok && s.id);
  await new Promise((res) => setTimeout(res, 300));
  core.cancel(s.id);
  const j = await s.promise;
  delete process.env.FAKE_SLOW;
  assert.strictEqual(j.status, 'cancelled');
  assert.ok(!fs.existsSync(s.out));
  core.close();
});

test('start refuses without regions or a missing video', () => {
  const vr = VR.createVideoRemove({ scratch: fs.mkdtempSync(path.join(os.tmpdir(), 'vr-x-')) });
  assert.strictEqual(vr.start({ video: 'C:/nope.mp4', regions: [{ x1: 0, y1: 0, x2: 0.5, y2: 0.5 }] }).ok, false);
  assert.strictEqual(vr.start({ video: __filename, regions: [] }).ok, false);
});

test('higher-quality tier is reported, not wired', () => {
  const h = VR.hqStatus(path.join(os.tmpdir(), 'no-models-here'));
  assert.strictEqual(h.wired, false); assert.deepStrictEqual(h.vace, []);
});

test('text finder parses Qwen grounding boxes (0-1000) and the older {boxes} shape', () => {
  const { parseDetect } = require('../source-clean.cjs');
  const g = parseDetect('```json\n[{"bbox_2d": [31, 50, 208, 146], "label": "logo"}, {"bbox_2d": [254, 870, 740, 925], "label": "subtitle"}]\n```');
  assert.strictEqual(g.length, 2);
  assert.deepStrictEqual([g[0].x1, g[0].y1, g[0].x2, g[0].y2], [0.031, 0.05, 0.208, 0.146]);
  assert.strictEqual(parseDetect('{"boxes":[{"label":"x","x1":0.1,"y1":0.2,"x2":0.3,"y2":0.4}]}')[0].x2, 0.3);
  assert.deepStrictEqual(parseDetect('[]'), []);
  assert.deepStrictEqual(parseDetect('no json here'), []);
});
