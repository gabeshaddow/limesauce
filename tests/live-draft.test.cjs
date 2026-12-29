'use strict';
// Leftovers (c): live draft previews. Creative Studio drafts wait in the shared GPU queue at the lowest
// priority, are cancellable and superseded by a newer swap; Fireplace tune draft frames come from the same
// ffmpeg chain as the final file (real ffmpeg).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createStudioDraft } = require('../studio-draft.cjs');
const { createGpuScheduler, gpuGate, loadVramEstimates } = require('../jobs-core.cjs');
const { createVideoTune, tuneChain, cleanEdits } = require('../video-tune.cjs');
const P = require('../paths.cjs');
const FFDIR = path.join(P.HERMES_TOOLS, 'ffmpeg-9.0.1-win32-x64', 'bin');
const FF = path.join(FFDIR, 'ffmpeg.exe'), FP = path.join(FFDIR, 'ffprobe.exe');
const HAVE_FF = fs.existsSync(FF);
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

function fakeGenerate(calls, { ms = 30 } = {}) {
  return async (o) => {
    calls.push(o);
    await tick(ms);
    if (o.draft.isCancelled()) return { ok: false, cancelled: true, error: 'Cancelled.' };
    return { ok: true, record: { id: 'p' + calls.length, media: [{ url: 'http://x/' + calls.length + '.png', filename: calls.length + '.png' }], settings: { steps: 7 }, draft: { steps: 7, fullSteps: 20, width: 512, height: 512 } } };
  };
}

test('studio draft: lowest priority, a real job queued after it still starts first, the draft runs after', async () => {
  const gpu = createGpuScheduler({ sleep: () => tick(5), pollMs: 5 });
  const gate = gpuGate(gpu, loadVramEstimates());
  const calls = [];
  const d = createStudioDraft({ generate: fakeGenerate(calls), gate });
  const busy = await gpu.acquire('studio:render-1', { label: 'A real render', priority: 'high' });
  const p = d.draft({ id: 'm1', prompt: 'a cabin' });
  await tick(30);
  const real = gpu.acquire('fireplace:J', { label: 'Fireplace: loop', priority: 'high' });
  await tick(30);
  const q = gpu.state().queue;
  assert.deepEqual(q.map((x) => [x.owner, x.priority]), [['fireplace:J', 'high'], ['preview:studio', 'lowest']], 'the real job is ahead of the draft');
  busy();
  const relReal = await real;
  assert.equal(calls.length, 0, 'the draft has not run while the real job holds the GPU');
  relReal();
  const r = await p;
  assert.equal(r.ok, true, r.error);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].draft && typeof calls[0].draft.isCancelled, 'function', 'generate gets the draft option');
  assert.equal(calls[0].settings.seed, 424242, 'a fixed seed keeps drafts comparable across swaps');
  assert.ok(r.timing.gpuWaitMs >= 50);
});

test('studio draft: a newer swap supersedes the waiting one, Cancel drops the one in flight, a repeat is cached', async () => {
  const gpu = createGpuScheduler({ sleep: () => tick(5), pollMs: 5 });
  const gate = gpuGate(gpu, loadVramEstimates());
  const calls = [];
  const d = createStudioDraft({ generate: fakeGenerate(calls, { ms: 60 }), gate });
  const hold = await gpu.acquire('x', { priority: 'high' });
  const a = d.draft({ id: 'm1', prompt: 'a cabin' });
  await tick(20);
  const b = d.draft({ id: 'm2', prompt: 'a cabin' });
  hold();
  const ra = await a, rb = await b;
  assert.equal(ra.cancelled, true); assert.equal(rb.ok, true); assert.equal(calls.length, 1); assert.equal(calls[0].id, 'm2');
  const c = d.draft({ id: 'm3', prompt: 'a cabin' });
  await tick(20);
  assert.deepEqual(d.cancel(), { ok: true, cancelled: true });
  const rc = await c;
  assert.equal(rc.cancelled, true, 'cancelled while rendering: the result is dropped');
  const again = await d.draft({ id: 'm2', prompt: 'a cabin' });
  assert.equal(again.cached, true); assert.equal(calls.length, 2);
  assert.equal(gpu.state().holders.length, 0, 'every slot was released');
  assert.match((await d.draft({ id: 'm1', prompt: ' ' })).error, /Type a prompt/);
});

function synth(dir) {
  const f = path.join(dir, 'loop.mp4');
  const r = spawnSync(FF, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=4', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', '-pix_fmt', 'yuv420p', f], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return f;
}
const gray = (file) => { const r = spawnSync(FF, ['-v', 'error', '-i', file, '-vf', 'scale=64:36,format=gray', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 24 }); return r.stdout; };
const psnr = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; } const mse = s / a.length; return mse === 0 ? 99 : 10 * Math.log10(255 * 255 / mse); };
const mean = (b) => b.reduce((x, y) => x + y, 0) / b.length;

test('Fireplace tune: the draft frame and the final file come from the same chain (draft matches the final frame)', { skip: !HAVE_FF, timeout: 120000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tune-draft-'));
  const src = synth(dir);
  const tune = createVideoTune({ ffmpeg: FF, ffprobe: FP, chat: null });
  const edits = [{ op: 'brightness', value: 0.1 }, { op: 'temperature', value: 4500 }, { op: 'zoom', value: 1.2 }, { op: 'contrast', value: 1 }];
  assert.deepEqual(cleanEdits(edits).map((e) => e.op), ['brightness', 'temperature', 'zoom'], 'neutral values are dropped');
  const t0 = Date.now();
  const d0 = await tune.draftFrame(src, [], { at: 2, height: 360 });
  const d1 = await tune.draftFrame(src, edits, { at: 2, height: 360 });
  const draftMs = Date.now() - t0;
  assert.equal(d1.ok, true); assert.ok(d1.ms < 3000, `a draft frame in ${d1.ms} ms`);
  const p = await tune.probe(src);
  assert.deepEqual(d1.chain, tuneChain(p, cleanEdits(edits)).vf, 'the draft uses the final chain');
  const fin = await tune.tune(src, '', { edits, out: path.join(dir, 'tuned.mp4') });
  assert.equal(fin.ok, true, fin.error); assert.equal(fin.changed, true);
  const w = (n, buf) => { const f = path.join(dir, n); fs.writeFileSync(f, Buffer.from(buf.split(',')[1], 'base64')); return f; };
  const draftJpg = w('draft.jpg', d1.dataUrl), plainJpg = w('plain.jpg', d0.dataUrl);
  const finalJpg = path.join(dir, 'final.jpg');
  assert.equal(spawnSync(FF, ['-y', '-v', 'error', '-ss', '2', '-i', fin.file, '-frames:v', '1', '-vf', 'scale=-2:360', finalJpg]).status, 0);
  const g = { draft: gray(draftJpg), final: gray(finalJpg), plain: gray(plainJpg) };
  const same = psnr(g.draft, g.final), diff = psnr(g.plain, g.final);
  assert.ok(same > 30, `draft vs final frame PSNR ${same.toFixed(1)} dB`);
  assert.ok(same > diff + 8, `the draft shows the edit: draft ${same.toFixed(1)} dB vs untouched ${diff.toFixed(1)} dB`);
  assert.ok(mean(g.draft) > mean(g.plain), 'brighter');
  fs.writeFileSync(path.join(dir, 'm.json'), JSON.stringify({ draftMs, same, diff }));
  fs.rmSync(dir, { recursive: true, force: true });
});
