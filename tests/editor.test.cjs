'use strict';
// editor.test.cjs — offline tests for the video editor core + one real ffmpeg
// export proof (tiny synthetic clip, no GPU, no ComfyUI).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const E = require('../editor-core.cjs');

// --- project model ------------------------------------------------------------

test('createProject has a sane default shape', () => {
  const p = E.createProject();
  assert.equal(p.v, 1);
  assert.ok(p.id.startsWith('edp-'));
  assert.equal(p.width, 1920);
  assert.equal(p.height, 1080);
  assert.equal(p.fps, 30);
  assert.deepEqual(p.clips, []);
  assert.equal(E.timelineDuration(p), 0);
});

test('addClip appends and computes duration', () => {
  let p = E.createProject();
  p = E.addClip(p, { source: 'C:/x/a.mp4', durationSec: 10 });
  assert.equal(p.clips.length, 1);
  assert.equal(p.clips[0].inSec, 0);
  assert.equal(p.clips[0].outSec, 10);
  assert.equal(E.timelineDuration(p), 10);
  // the source project is not mutated
  assert.equal(E.createProject().clips.length, 0);
});

test('addClip honors explicit in/out', () => {
  const p = E.addClip(E.createProject(), { source: 'C:/x/a.mp4', inSec: 2, outSec: 5.5 });
  assert.equal(p.clips[0].inSec, 2);
  assert.equal(p.clips[0].outSec, 5.5);
  assert.equal(E.clipDuration(p.clips[0]), 3.5);
});

test('trimClip narrows the range and never inverts', () => {
  let p = E.addClip(E.createProject(), { source: 'C:/x/a.mp4', inSec: 0, outSec: 10 });
  p = E.trimClip(p, 0, 2, 6);
  assert.equal(p.clips[0].inSec, 2);
  assert.equal(p.clips[0].outSec, 6);
  p = E.trimClip(p, 0, 6, 3); // inverted -> out clamps to in
  assert.equal(p.clips[0].outSec, 6);
});

test('splitClip divides a clip at an interior point', () => {
  let p = E.addClip(E.createProject(), { source: 'C:/x/a.mp4', inSec: 0, outSec: 10 });
  p = E.splitClip(p, 0, 4);
  assert.equal(p.clips.length, 2);
  assert.deepEqual([p.clips[0].inSec, p.clips[0].outSec], [0, 4]);
  assert.deepEqual([p.clips[1].inSec, p.clips[1].outSec], [4, 10]);
  assert.notEqual(p.clips[0].id, p.clips[1].id);
  assert.equal(E.timelineDuration(p), 10);
  // splitting at the boundary is a no-op
  const q = E.splitClip(p, 0, 0);
  assert.equal(q.clips.length, 2);
});

test('removeClip and moveClip reorder the timeline', () => {
  let p = E.createProject();
  p = E.addClip(p, { source: 'a', durationSec: 1 });
  p = E.addClip(p, { source: 'b', durationSec: 1 });
  p = E.addClip(p, { source: 'c', durationSec: 1 });
  assert.deepEqual(p.clips.map(c => c.source), ['a', 'b', 'c']);
  p = E.moveClip(p, 0, 2);
  assert.deepEqual(p.clips.map(c => c.source), ['b', 'c', 'a']);
  p = E.removeClip(p, 1);
  assert.deepEqual(p.clips.map(c => c.source), ['b', 'a']);
  assert.equal(E.timelineDuration(p), 2);
});

test('locate maps timeline time to clip + offset', () => {
  let p = E.createProject();
  p = E.addClip(p, { source: 'a', inSec: 0, outSec: 2 });
  p = E.addClip(p, { source: 'b', inSec: 0, outSec: 5 });
  assert.deepEqual(E.locate(p, 0.5), { index: 0, offsetInClip: 0.5 });
  assert.deepEqual(E.locate(p, 3.25), { index: 1, offsetInClip: 1.25 });
  assert.equal(E.locate(p, 100), null);
});

// --- export plan ---------------------------------------------------------------

test('buildExportPlan emits one normalized segment per clip + a concat step', () => {
  let p = E.createProject({ width: 640, height: 360, fps: 30 });
  p = E.addClip(p, { source: 'C:/x/a.mp4', inSec: 1, outSec: 3 });
  p = E.addClip(p, { source: 'C:/x/b.mp4', inSec: 0, outSec: 2 });
  const plan = E.buildExportPlan(p, { outPath: 'C:/out/final.mp4', tmpDir: 'C:/tmp/x' });
  assert.equal(plan.segments.length, 2);
  const s0 = plan.segments[0];
  assert.ok(s0.args.includes('C:/x/a.mp4'));
  // normalization filter targets the project canvas
  const vf = s0.args[s0.args.indexOf('-vf') + 1];
  assert.ok(vf.includes('scale=640:360'));
  assert.ok(vf.includes('fps=30'));
  assert.ok(vf.includes('format=yuv420p'));
  // concat step copies (no re-encode) and writes the final file
  assert.ok(plan.concatArgs.includes('-c') && plan.concatArgs[plan.concatArgs.indexOf('-c') + 1] === 'copy');
  assert.ok(plan.concatArgs[plan.concatArgs.length - 1].endsWith('final.mp4'));
  assert.equal(plan.concatLines.length, 2);
  assert.ok(plan.concatLines[0].includes('seg-000.mp4'));
});

// --- real ffmpeg export proof (tiny synthetic source, no GPU) -------------------

const FFDIR = require('../paths.cjs').FFMPEG_DIR || '';
const FF = path.join(FFDIR, 'ffmpeg.exe'), FFP = path.join(FFDIR, 'ffprobe.exe');
const NO_FF = fs.existsSync(FF) && fs.existsSync(FFP) ? false : 'ffmpeg is not on this PC';

function probeDur(file) {
  const r = spawnSync(FFP, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  return Number(r.stdout.trim());
}

test('real export: two trimmed segments concat into one mp4 of the expected length', { timeout: 180000, skip: NO_FF }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-proof-'));
  const src = path.join(dir, 'src.mp4');
  // 4 s synthetic 320x240 clip with a tone track.
  let r = spawnSync(FF, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=4', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src], { encoding: 'utf8' });
  assert.equal(r.status, 0, 'source synth: ' + r.stderr);

  let p = E.createProject({ width: 480, height: 270, fps: 25 });
  p = E.addClip(p, { source: src, inSec: 0, outSec: 2 });
  p = E.addClip(p, { source: src, inSec: 2, outSec: 4 });
  const out = path.join(dir, 'final.mp4');
  const plan = E.buildExportPlan(p, { outPath: out, tmpDir: dir, preset: 'ultrafast', crf: 28 });

  for (const seg of plan.segments) {
    r = spawnSync(FF, seg.args, { encoding: 'utf8' });
    assert.equal(r.status, 0, 'segment ' + seg.index + ': ' + String(r.stderr).slice(-400));
  }
  fs.writeFileSync(plan.concatListPath, plan.concatLines.join('\n'), 'utf8');
  r = spawnSync(FF, plan.concatArgs, { encoding: 'utf8' });
  assert.equal(r.status, 0, 'concat: ' + String(r.stderr).slice(-400));

  assert.ok(fs.existsSync(out), 'final file exists');
  const dur = probeDur(out);
  // 2 s + 2 s of source -> ~4 s out (concat copy keeps segment duration).
  assert.ok(dur > 3.5 && dur < 4.6, 'expected ~4 s, got ' + dur);
  const size = fs.statSync(out).size;
  assert.ok(size > 20000, 'output has real size: ' + size);
  fs.rmSync(dir, { recursive: true, force: true });
});
