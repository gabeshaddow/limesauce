// Loop seam verification and the seal chain (hardening Phase 2). Run: node --test tests/loop-seal.test.cjs
// Pure parts (verdict, ssim parsing, join plan, VACE graph against the object_info fixture, export builders) always
// run; the real ffmpeg + OpenCV parts run when ffmpeg and the viral-edit venv are on this machine.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const S = require('../loop-seal.cjs');
const O = require('../media-kit.cjs');
const F = require('../media-kit/video-helpers.cjs');

const BIN = require('../paths.cjs').FFMPEG_DIR || '';
const FFMPEG = path.join(BIN, 'ffmpeg.exe'), FFPROBE = path.join(BIN, 'ffprobe.exe');
const PY = path.join(require('../paths.cjs').AGENT_APPS, 'viral-edit', '.venv', 'Scripts', 'python.exe');
const HAVE = [FFMPEG, FFPROBE, PY].every((f) => fs.existsSync(f));

test('verdict: SSIM >= 0.97 and seam flow <= 2x the clip median', () => {
  const flow = (r) => ({ ok: true, seamWorst: { ratio: r } });
  assert.deepEqual(S.verdict({ ssim: 0.98, flow: flow(1.4) }), { pass: true, reasons: [] });
  assert.equal(S.verdict({ ssim: 0.97, flow: flow(2) }).pass, true, 'both limits are inclusive');
  const a = S.verdict({ ssim: 0.9612, flow: flow(1.1) });
  assert.equal(a.pass, false); assert.match(a.reasons[0], /SSIM last to first 0\.9612 is under 0\.97/);
  const b = S.verdict({ ssim: 0.99, flow: flow(3.2) });
  assert.equal(b.pass, false); assert.match(b.reasons[0], /flow spike at the seam: 3\.2x/);
  assert.equal(S.verdict({ ssim: 0.99, flow: { ok: false } }).pass, false, 'no flow measurement is a fail, never a pass');
  assert.equal(S.verdict({ ssim: null, flow: flow(1) }).pass, false);
});

test('ssim parsing: stats lines and the stderr summary', () => {
  assert.deepEqual(S.parseSsimStats('n:1 Y:0.991 U:0.99 V:0.99 All:0.990 (20.0)\nn:2 Y:1 U:1 V:1 All:inf (inf)\n'), [0.99, 1]);
  assert.equal(S.parseSsimSummary('[Parsed_ssim_4 @ 0] SSIM Y:0.98 (17) U:0.99 (20) V:0.99 (20) All:0.985123 (18.3)'), 0.985123);
  assert.equal(S.parseSsimSummary('nothing'), null);
});

test('join plan: 4k+1 join clip, generated middle maps back onto both sides of the wrap', () => {
  const p = S.joinPlan(81);
  assert.equal(p.L, 17); assert.equal((p.L - 1) % 4, 0);
  assert.deepEqual([p.genFrom, p.genTo], [4, 12]);
  // generated head frames cover loop frames 0..4, generated tail frames cover 77..80, the middle keeps 5..76
  assert.deepEqual([p.head.loopFrom, p.head.loopTo, p.tail.loopFrom, p.tail.loopTo, p.mid.from, p.mid.to], [0, 4, 77, 80, 5, 76]);
  const count = (p.head.to - p.head.from + 1) + (p.mid.to - p.mid.from + 1) + (p.tail.to - p.tail.from + 1);
  assert.equal(count, 81, 'the spliced loop keeps every frame');
  assert.equal(S.joinPlan(140, { K: 12, ctx: 4 }).L, 25);
  assert.throws(() => S.joinPlan(20), /too short/);
  assert.deepEqual(S.vaceSize(1920, 1080), { w: 1280, h: 720 });
  assert.deepEqual(S.vaceSize(1024, 576), { w: 1024, h: 576 });
});

test('VACE join graph validates against the ComfyUI object_info fixture', () => {
  const info = require('./fixtures/comfy-object-info-fireplace.json');
  const wf = S.vaceJoinWorkflow({ control: 'c.mp4', mask: 'm.mp4', width: 1280, height: 720, length: 17, prompt: 'fire' });
  assert.deepEqual(O.checkWorkflow(wf, info).filter((x) => !/VHS_LoadVideoPath\): video=/.test(x)), []);
  assert.deepEqual(wf['20'].inputs.control_masks, ['13', 0]);
  assert.equal(wf['21'].inputs.steps, 20);
});

test('long exports: GOP = loop length, stream copy with loop label, loop-ready audio beds', () => {
  const e = O.A.encodeLoop({ input: 'a', out: 'b', w: 1920, h: 1080, fps: 30, bitrate: 12, maxrate: 16, gop: 140 });
  assert.equal(e[e.indexOf('-g') + 1], '140');
  assert.match(O.A.encodeLoop({ input: 'a', out: 'b', w: 1920, h: 1080, fps: 30, bitrate: 12, maxrate: 16, encoder: 'libx265', gop: 140 }).join(' '), /keyint=140:min-keyint=140:no-open-gop=1/);
  const m = O.A.mux({ loop: 'l.mp4', audio: 'a.m4a', targetSec: 3600, out: 'o.mp4', metadata: { comment: 'loop: verified', loop_status: 'verified' } });
  assert.ok(m.includes('-stream_loop') && m[m.indexOf('-c') + 1] === 'copy');
  assert.ok(m.includes('comment=loop: verified') && m.includes('loop_status=verified'));
  assert.equal(m[m.indexOf('-movflags') + 1], '+faststart+use_metadata_tags');
  assert.equal(O.A.mux({ loop: 'l', audio: 'a', targetSec: 1, out: 'o' }).includes('-metadata'), false);
  for (const a of [O.A.crackleBed({ out: 'x.flac', seconds: 600 }), O.A.rainBed({ out: 'x.flac', seconds: 600 }), O.A.recordedBed({ input: 'a.mp3', out: 'b.flac' })]) {
    assert.match(a.join(' '), /acrossfade=d=3:c1=qsin:c2=qsin/, 'every bed is crossfaded at its own loop point');
  }
  assert.match(O.A.crackleBed({ out: 'x.flac', seconds: 600 }).join(' '), /duration=603/, 'rendered fade seconds longer, so the loop-ready bed is the asked length');
  assert.doesNotMatch(O.A.crackleBed({ out: 'x.flac', seconds: 30, loopReady: false }).join(' '), /acrossfade/);
  const n = F.args.normalize({ input: 'i', output: 'o', w: 1920, h: 1080, fps: 30, gop: 450 });
  assert.equal(n[n.indexOf('-g') + 1], '450'); assert.equal(n[n.indexOf('-sc_threshold') + 1], '0');
});

test('audit: the Phase 2 verdict decides the seam line and shows the label', () => {
  const se = { pass: true, ratio: 1.2, method: 'masked + blend' };
  const d = { pass: false, ratio: 2.3 };
  const ok = O.seamForAudit(se, d, { status: 'verified', label: 'loop: verified', verification: { pass: true, ssim: 0.99, flowRatio: 1.3 } });
  assert.equal(ok.pass, true); assert.match(ok.detail, /loop: verified \(passes: SSIM 0\.99, seam flow 1\.3x/);
  assert.equal(O.seamForAudit(se, { pass: true, ratio: 1 }, { status: 'crossfaded', label: 'loop: crossfaded', verification: { pass: false, ssim: 0.9, flowRatio: 3 } }).pass, false);
  assert.equal(O.seamForAudit(se, d).pass, false, 'without a verification the old delivered seam rule stays');
});

test('real ffmpeg + OpenCV: verify catches a bad wrap, crossfade fixes it, the label lands in the file', { timeout: 240000 }, async (t) => {
  if (!HAVE) return t.skip('ffmpeg or the viral-edit venv is missing');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-seal-'));
  // A slow pan across a still pattern: every step is the same small motion, the wrap jumps back across the pan.
  const clip = path.join(dir, 'pan.mp4');
  await O.runProc(FFMPEG, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'mandelbrot=s=640x360:rate=16:start_scale=3:end_scale=2.6', '-t', '4', '-vf', 'format=yuv420p', '-c:v', 'libx264', '-crf', '14', clip], {});
  const V = S.createLoopVerify({ ffmpeg: FFMPEG, ffprobe: FFPROBE, python: PY, workDir: dir });
  const bad = await V.verify(clip);
  assert.equal(bad.ok, true, JSON.stringify(bad.reasons));
  assert.equal(bad.pass, false, 'a visible wrap fails: ' + S.summary(bad));
  assert.ok(bad.flow.wrap > bad.flow.median, 'the wrap moves more than a normal step');
  const sealed = await V.seal(clip, { repair: async () => null, fadeFrames: 16 });
  assert.equal(sealed.status, 'crossfaded');
  assert.equal(sealed.label, 'loop: crossfaded');
  assert.ok(sealed.reports.some((r) => r.stage === 'repair' && r.error === 'repair not available'), 'repair was offered before the crossfade');
  assert.ok(sealed.final.ssim > bad.ssim, `crossfade raises the wrap SSIM (${bad.ssim} -> ${sealed.final.ssim})`);
  const lab = await V.label(sealed.file, sealed.status, { loop_ssim: String(sealed.final.ssim) });
  assert.deepEqual(lab, { comment: 'loop: crossfaded', loop_status: 'crossfaded' });
  // A verified loop needs no repair: a loop made of one still frame repeated with grain-free motion-free content.
  const calls = [];
  const still = path.join(dir, 'pingpong.mp4');
  await O.runProc(FFMPEG, ['-y', '-v', 'error', '-i', clip, '-filter_complex', '[0:v]split[a][b];[b]reverse[r];[a][r]concat=n=2:v=1:a=0[v]', '-map', '[v]', '-c:v', 'libx264', '-crf', '14', '-pix_fmt', 'yuv420p', still], {});
  const ok = await V.seal(still, { repair: async () => { calls.push(1); return null; } });
  assert.equal(ok.status, 'verified', S.summary(ok.final) + ' ' + (ok.final.reasons || []).join('; '));
  assert.equal(calls.length, 0, 'no repair for a verified loop');
});
