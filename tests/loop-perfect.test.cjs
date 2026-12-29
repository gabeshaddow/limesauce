// Verified perfect-loop engine (loop-perfect.cjs, hardening Phase 2). Run: node --test tests/loop-perfect.test.cjs
//
// Contract: verify (SSIM last to first >= 0.97, no optical-flow spike above 2x the clip median at the seam) ->
// standard fix for fireplace / first=last loops -> VACE join repair (injected here, no GPU in tests) -> short
// crossfade. The result carries status + label + verification, and the label is written into the file metadata.
// Fixture: a mandelbrot zoom (every step the same small motion, the wrap jumps back: a visible seam).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const O = require('../media-kit.cjs');
const { createPerfectLoop } = require('../loop-perfect.cjs');

const BIN = require('../paths.cjs').FFMPEG_DIR || '';
const FFMPEG = path.join(BIN, 'ffmpeg.exe'), FFPROBE = path.join(BIN, 'ffprobe.exe');
const PY = path.join(require('../paths.cjs').AGENT_APPS, 'viral-edit', '.venv', 'Scripts', 'python.exe');
const HAVE = [FFMPEG, FFPROBE, PY].every((f) => fs.existsSync(f));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'loop-perfect-'));
const tags = async (f) => JSON.parse((await O.runProc(FFPROBE, ['-v', 'error', '-show_entries', 'format_tags', '-of', 'json', f], { capture: true })).out).format.tags || {};

async function zoom(dir) {
  const out = path.join(dir, 'zoom.mp4');
  await O.runProc(FFMPEG, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'mandelbrot=s=640x360:rate=16:start_scale=3:end_scale=2.6', '-t', '4', '-vf', 'format=yuv420p', '-c:v', 'libx264', '-crf', '14', out], {});
  return out;
}
async function palindrome(src, out) {
  await O.runProc(FFMPEG, ['-y', '-v', 'error', '-i', src, '-filter_complex', '[0:v]split[a][b];[b]reverse[r];[a][r]concat=n=2:v=1:a=0[v]', '-map', '[v]', '-c:v', 'libx264', '-crf', '14', '-pix_fmt', 'yuv420p', out], {});
  return out;
}

test('perfect loop: verify, repair or crossfade, label in the result and the file', { timeout: 300000 }, async (t) => {
  if (!HAVE) return t.skip('ffmpeg or the viral-edit venv is missing');
  const dir = tmp();
  const lp = createPerfectLoop({ ffmpeg: FFMPEG, ffprobe: FFPROBE, python: PY, workDir: path.join(dir, 'work'), comfy: null, allowGpu: false });
  const clip = await zoom(dir);

  await t.test('measureLoop sees the visible seam (old ratio and the Phase 2 verification)', async () => {
    const m = await lp.measureLoop(clip);
    assert.equal(m.ok, true);
    assert.ok(m.seam.ratio > 2, 'old seam ratio ' + m.seam.ratio);
    assert.equal(m.verification.pass, false);
  });

  await t.test('a loop that verifies is left alone and labelled verified', async () => {
    const pal = await palindrome(clip, path.join(dir, 'pal.mp4'));
    const r = await lp.perfectLoop(pal);
    assert.equal(r.ok, true);
    assert.equal(r.status, 'verified'); assert.equal(r.label, 'loop: verified');
    assert.equal(r.method, 'none'); assert.equal(r.changed, false);
    assert.equal(r.verification.pass, true);
    assert.equal((await tags(r.file)).loop_status, 'verified');
  });

  await t.test('no repair available: short crossfade, labelled crossfaded', async () => {
    const r = await lp.perfectLoop(clip, { out: path.join(dir, 'xf.mp4') });
    assert.equal(r.ok, true);
    assert.equal(r.status, 'crossfaded'); assert.equal(r.label, 'loop: crossfaded');
    assert.match(r.method, /crossfade/);
    assert.ok(r.verification && r.verification.ssim != null && r.verification.flowRatio != null, 'the result was verified');
    const tg = await tags(r.file);
    assert.equal(tg.comment, 'loop: crossfaded'); assert.equal(tg.loop_status, 'crossfaded');
    assert.ok(r.after.ratio < r.before.ratio, `old seam ratio improved (${r.before.ratio} -> ${r.after.ratio})`);
  });

  await t.test('a clip with sound keeps it, in time with the picture; one without stays without', async () => {
    // A white flash and a beep at the same moment, 2 seconds in.
    const src = path.join(dir, 'beep.mp4');
    await O.runProc(FFMPEG, ['-y', '-v', 'error', '-i', clip, '-f', 'lavfi', '-i', "aevalsrc='if(between(t,2,2.125),0.8*sin(2*PI*880*t),0)':s=48000:d=4", '-vf', "drawbox=c=white:t=fill:enable='between(t,1.99,2.12)'", '-c:v', 'libx264', '-crf', '14', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src], {});
    const r = await lp.perfectLoop(src, { out: path.join(dir, 'beep-loop.mp4') });
    assert.equal(r.changed, true); assert.equal(r.sound, 'kept');
    const grey = (await O.runProc(FFMPEG, O.A.frames({ input: r.file, w: 16, h: 9 }), { capture: true })).out;
    // The still room is frozen around a fire, so what is left of the flash is the brightest frame.
    const light = Array.from({ length: grey.length / 144 }, (_, i) => grey.subarray(i * 144, (i + 1) * 144).reduce((s, v) => s + v, 0));
    const flash = light.indexOf(Math.max(...light)) / 16;
    const pcm = (await O.runProc(FFMPEG, ['-v', 'error', '-i', r.file, '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1'], { capture: true })).out;
    let beep = -1; for (let i = 0; i < pcm.length / 2 && beep < 0; i++) if (Math.abs(pcm.readInt16LE(i * 2)) > 6000) beep = i / 8000;
    assert.ok(flash > 0 && Math.abs(flash - beep) < 0.07, `flash at ${flash}, beep at ${beep}`);
    assert.ok(Math.abs(pcm.length / 16000 - r.frames / 16) < 0.1, 'as long as the picture');
    assert.equal((await lp.perfectLoop(clip, { out: path.join(dir, 'quiet.mp4') })).sound, 'none');
  });

  await t.test('a repair that passes is labelled repaired; it is tried at most twice', async () => {
    let calls = 0;
    const r = await lp.perfectLoop(clip, { out: path.join(dir, 'rep.mp4'), repairImpl: async (src, attempt) => { calls++; return attempt === 1 ? src : palindrome(src, path.join(dir, `rep-a${attempt}.mp4`)); } });
    assert.equal(calls, 2, 'first repair fails verification, the retry passes');
    assert.equal(r.status, 'repaired'); assert.equal(r.verification.pass, true);
    assert.equal((await tags(r.file)).loop_status, 'repaired');
  });
});
