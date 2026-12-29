// Text-driven video adjustments (video-tune.cjs). Run: node --test tests/video-tune.test.cjs
//
// The LLM step is injected (a fake chat), so the ffmpeg side is tested deterministically:
//   - the planner output is parsed tolerantly, unknown ops dropped, values clamped.
//   - an adjustment produces a NEW valid file; the original is never modified.
//   - a trim actually shortens the output.
//   - an unsupported request (empty edits) changes nothing.
//   - a dead model fails with a plain message.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const O = require('../media-kit.cjs');
const { createVideoTune, parseTuneJson, buildTunePrompt } = require('../video-tune.cjs');

const BIN = require('../paths.cjs').FFMPEG_DIR || '';
const FFMPEG = path.join(BIN, 'ffmpeg.exe'), FFPROBE = path.join(BIN, 'ffprobe.exe');
const HAVE_FF = fs.existsSync(FFMPEG) && fs.existsSync(FFPROBE);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'video-tune-'));

async function makeClip(dir) {
  const out = path.join(dir, 'clip.mp4');
  await O.runProc(FFMPEG, ['-y', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x180:rate=30', '-t', '2', '-r', '30', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out], { onLine: () => {} });
  if (!fs.existsSync(out)) throw new Error('test clip generation failed');
  return out;
}

test('planner: tolerant JSON, clamped values, unknown ops dropped, trim no-ops dropped', () => {
  const r = parseTuneJson('Here you go:\n```json\n{"summary":"brighter, warmer","edits":[{"op":"brightness","value":0.05},{"op":"temperature","value":5000},{"op":"brightness","value":99},{"op":"fly_the_room","value":1}]}\n```', 2);
  assert.equal(r.ok, true);
  assert.equal(r.summary, 'brighter, warmer');
  assert.deepEqual(r.edits, [
    { op: 'brightness', value: 0.05 },
    { op: 'temperature', value: 5000 },
    { op: 'brightness', value: 0.15 }, // 99 clamped to the max
  ]);
  // a trim to about the current length is a no-op and must be dropped
  const t = parseTuneJson('{"summary":"trim","edits":[{"op":"trim","value":2.01}]}', 2);
  assert.equal(t.ok, true);
  assert.deepEqual(t.edits, []);
  // a trim beyond the current length is a no-op once capped, so it is dropped too
  const t2 = parseTuneJson('{"summary":"shorter","edits":[{"op":"trim","value":5}]}', 2);
  assert.equal(t2.ok, true);
  assert.deepEqual(t2.edits, []);
});

test('planner: invalid or missing JSON is rejected with a plain error', () => {
  assert.equal(parseTuneJson('no json here', 2).ok, false);
  assert.equal(parseTuneJson('{"summary": 123', 2).ok, false);
  const badTrim = parseTuneJson('{"summary":"x","edits":[{"op":"trim","value":1.5}]}', 2);
  assert.equal(badTrim.ok, true);
  assert.deepEqual(badTrim.edits, [{ op: 'trim', value: 1.5 }]);
});

test('prompt carries the file facts and the request, and lists the ops', () => {
  const msgs = buildTunePrompt({ w: 1920, h: 1080, duration: 5, fps: 30, hasAudio: false, text: 'make it warmer' });
  const user = msgs.find((m) => m.role === 'user').content;
  assert.match(user, /1920x1080/);
  assert.match(user, /5 s/);
  assert.match(user, /no audio/);
  assert.match(user, /make it warmer/);
  assert.match(user, /temperature/);
  assert.match(user, /zoom/);
  assert.match(msgs.find((m) => m.role === 'system').content, /regeneration/);
});

test('tune: applies edits to a NEW file, trims shorten the output, unsupported requests change nothing', { timeout: 300000 }, async (t) => {
  if (!HAVE_FF) return t.skip('ffmpeg not found at ' + FFMPEG);
  const dir = tmp();
  const clip = await makeClip(dir);
  const before = fs.readFileSync(clip);
  const fake = (plan) => async () => JSON.stringify(plan);

  await t.test('brightness + warm tone produces a new valid file; original untouched', async () => {
    const vt = createVideoTune({ ffmpeg: FFMPEG, ffprobe: FFPROBE, chat: fake({ summary: 'A little brighter and warmer.', edits: [{ op: 'brightness', value: 0.05 }, { op: 'temperature', value: 5000 }] }), onStep: () => {} });
    const r = await vt.tune(clip, 'make the fire a little brighter and warmer');
    assert.equal(r.ok, true);
    assert.equal(r.changed, true);
    assert.ok(r.file !== clip, 'the result is a new file');
    assert.ok(fs.existsSync(r.file), 'output exists');
    assert.ok(fs.readFileSync(clip).equals(before), 'the original file is byte-identical');
    assert.equal(r.after.width, 320);
    assert.ok(Math.abs(r.after.duration - 2) < 0.2, `duration about the same (${r.after.duration}s)`);
  });

  await t.test('a trim actually shortens the output', async () => {
    const vt = createVideoTune({ ffmpeg: FFMPEG, ffprobe: FFPROBE, chat: fake({ summary: 'Trimmed to 1 second.', edits: [{ op: 'trim', value: 1 }] }), onStep: () => {} });
    const r = await vt.tune(clip, 'trim it to 1 second');
    assert.equal(r.ok, true);
    assert.equal(r.changed, true);
    assert.ok(r.after.duration < 1.15, `the output is shorter (${r.after.duration}s)`);
  });

  await t.test('an unsupported request returns no edits and changes nothing', async () => {
    const vt = createVideoTune({ ffmpeg: FFMPEG, ffprobe: FFPROBE, chat: fake({ summary: 'Removing the clock needs a regeneration, not an adjustment.', edits: [] }), onStep: () => {} });
    const r = await vt.tune(clip, 'remove the clock from the corner');
    assert.equal(r.ok, true);
    assert.equal(r.changed, false);
    assert.equal(r.reason, 'outside the supported adjustments');
    assert.ok(!r.file, 'no new file was made');
  });

  await t.test('a dead model fails with a plain message', async () => {
    const vt = createVideoTune({ ffmpeg: FFMPEG, ffprobe: FFPROBE, chat: async () => { throw new Error('The local model answered 503. It may be busy with a GPU render.'); }, onStep: () => {} });
    const r = await vt.tune(clip, 'brighter');
    assert.equal(r.ok, false);
    assert.match(r.error, /did not answer/);
    assert.match(r.error, /busy/);
  });

  await t.test('empty request and missing file are rejected before any model call', async () => {
    const vt = createVideoTune({ ffmpeg: FFMPEG, ffprobe: FFPROBE, chat: fake({ summary: '', edits: [] }), onStep: () => {} });
    assert.equal((await vt.tune(clip, '   ')).ok, false);
    assert.equal((await vt.tune(path.join(dir, 'nope.mp4'), 'brighter')).ok, false);
  });
});
