'use strict';
// upscaler.test.cjs: offline tests for the Upscale module (hardening Phase 3).
// No GPU and no ComfyUI: the comfy client is faked and writes real PNG frames with ffmpeg, so planning,
// workflow building, the shared jobs-core queue, chunk joins with crossfades, the ffmpeg encode and Cancel
// are exercised end to end.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const U = require('../upscaler.cjs');
const { createJobsCore, createGpuScheduler } = require('../jobs-core.cjs');
const { resolveMedia } = require('../upscaler-ipc.cjs');

const FF = path.join(require('../paths.cjs').HERMES_TOOLS, 'ffmpeg-9.0.1-win32-x64', 'bin');
const ffmpeg = path.join(FF, 'ffmpeg.exe'); const ffprobe = path.join(FF, 'ffprobe.exe');
const haveFf = fs.existsSync(ffmpeg) && fs.existsSync(ffprobe);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'upscaler-test-'));

test('planTarget: factor, short-edge target, video cap at 2160p, long-edge cap, even sizes', () => {
  assert.deepEqual(U.planTarget({ w: 512, h: 512, scale: 4 }), { outW: 2048, outH: 2048, shortEdge: 2048, factor: 4 });
  assert.equal(U.planTarget({ w: 1080, h: 1920, media: 'video', scale: 4 }).shortEdge, 2160);
  const r = U.planTarget({ w: 1280, h: 720, media: 'video', resolution: 2160 });
  assert.equal(r.outW, 3840); assert.equal(r.outH, 2160);
  const big = U.planTarget({ w: 3000, h: 1000, scale: 4 });
  assert.ok(big.outW <= 8192 && big.outW % 2 === 0 && big.outH % 2 === 0);
  assert.equal(U.planTarget({ w: 913, h: 511, scale: 2 }).outW % 2, 0);
});

test('planChunks: every frame covered once, overlaps only between neighbours', () => {
  const c = U.planChunks({ frames: 81, step: 9, overlap: 4 });
  assert.equal(c[0].start, 0); assert.equal(c[0].blend, 0); assert.equal(c[0].len, 9);
  assert.equal(c[1].start, 5); assert.equal(c[1].len, 13); assert.equal(c[1].blend, 4);
  const newFrames = c.reduce((a, x) => a + x.len - x.blend, 0);
  assert.equal(newFrames, 81);
  const last = c[c.length - 1]; assert.equal(last.start + last.len, 81);
  for (const x of c) assert.ok(U.batchOf(x.len) >= x.len && (U.batchOf(x.len) - 1) % 4 === 0);
  assert.equal(U.planChunks({ frames: 1, step: 24, overlap: 0 }).length, 1);
});

test('chunkRule: 4K quality chunks are small, draft chunks keep the 4x intermediate near 3 GB', () => {
  const q4k = U.chunkRule('quality', 3840, 2160, 1280, 720);
  assert.ok(q4k.step + q4k.overlap <= 13);
  const q1080 = U.chunkRule('quality', 1920, 1080, 960, 540);
  assert.ok(q1080.step > q4k.step);
  const d = U.chunkRule('draft', 3840, 2160, 1280, 720);
  assert.equal(d.overlap, 0); assert.ok(16 * 1280 * 720 * 12 * d.step <= 3.1e9);
});

test('buildWorkflow: draft uses core nodes only; quality uses SeedVR2 with tiled VAE and block swap for video', () => {
  const d = U.buildWorkflow({ model: 'esrgan', media: 'image', input: 'C:/x.png', outW: 1024, outH: 1024, prefix: 'p' });
  const types = Object.values(d).map((n) => n.class_type);
  assert.deepEqual(types, ['VHS_LoadImagePath', 'UpscaleModelLoader', 'ImageUpscaleWithModel', 'ImageScale', 'SaveImage']);
  assert.equal(d['2'].inputs.model_name, 'RealESRGAN_x4plus.pth');
  const v = U.buildWorkflow({ model: '7b', media: 'video', input: 'C:/v.mp4', start: 5, len: 13, outW: 3840, outH: 2160, seed: 7, prefix: 'p', vram: { freeMb: 30000 } });
  assert.equal(v['1'].class_type, 'VHS_LoadVideoPath'); assert.equal(v['1'].inputs.skip_first_frames, 5); assert.equal(v['1'].inputs.frame_load_cap, 13);
  assert.equal(v['2'].inputs.model, 'seedvr2_ema_7b_fp16.safetensors');
  assert.ok(v['2'].inputs.blocks_to_swap >= 30); assert.equal(v['2'].inputs.offload_device, 'cpu');
  assert.equal(v['3'].inputs.encode_tiled, true); assert.equal(v['3'].inputs.decode_tiled, true);
  assert.equal(v['4'].inputs.batch_size, 13); assert.equal(v['4'].inputs.resolution, 2160); assert.equal(v['4'].inputs.seed, 7);
  assert.equal(v['5'].inputs.width, 3840); assert.equal(v['9'].inputs.images[0], '5');
  const small = U.buildWorkflow({ model: '3b', media: 'image', input: 'C:/x.png', outW: 1024, outH: 1024, prefix: 'p', vram: { freeMb: 30000 } });
  assert.equal(small['2'].inputs.blocks_to_swap, 0); assert.equal(small['2'].inputs.model, 'seedvr2_ema_3b_fp16.safetensors');
  assert.equal(U.MODELS.esrgan.licence, 'BSD-3-Clause'); assert.equal(U.MODELS['7b'].licence, 'Apache-2.0');
});

test('vram-estimates.json maps every upscale kind to an engine', () => {
  const est = require('../jobs-core.cjs').loadVramEstimates();
  for (const k of U.KINDS) { const e = est.resolve(k, 'upscale'); assert.ok(e && e.gb > 0 && e.comfy, k); }
});

test('resolveMedia: file URLs and ComfyUI view URLs inside output, nothing outside', () => {
  const root = tmp(); fs.mkdirSync(path.join(root, 'output', 'sub'), { recursive: true });
  const f = path.join(root, 'output', 'sub', 'a.png'); fs.writeFileSync(f, 'x');
  assert.equal(resolveMedia('http://127.0.0.1:8188/view?filename=a.png&subfolder=sub&type=output', root), f);
  assert.equal(resolveMedia('http://127.0.0.1:8188/view?filename=..%2F..%2Fsecret.png&subfolder=..', root), null);
  const key = require('node:crypto').createHash('sha256').update(path.resolve(f).toLowerCase()).digest('hex').slice(0, 20);
  assert.equal(resolveMedia(`http://127.0.0.1:37840/output-${key}.png`, root), f);
  assert.equal(resolveMedia('file:///' + f.replace(/\\/g, '/'), root), f);
});

// A fake ComfyUI: on submit it renders the frames the prompt asks for (solid colour per chunk so a
// crossfade is measurable) into <comfyRoot>/output/<prefix>_NNNNN_.png.
function fakeComfy(comfyRoot, { gate = null } = {}) {
  const calls = []; let n = 0;
  return {
    calls,
    async submit(wf) {
      calls.push(wf); const id = 'p' + (++n);
      const save = Object.values(wf).find((x) => x.class_type === 'SaveImage');
      const load = wf['1'].inputs;
      const rife = Object.values(wf).find((x) => x.class_type === 'RIFE VFI');
      // RIFE over a frame folder: (n-1)*m+1 frames at the folder's own size.
      const len = rife ? (load.image_load_cap - 1) * rife.inputs.multiplier + 1 : load.frame_load_cap || 1;
      let scale;
      if (rife) { const first = fs.readdirSync(load.directory).filter((f) => f.endsWith('.png')).sort()[0]; const pr = U.probeMedia(ffprobe, path.join(load.directory, first)); scale = { width: pr.w, height: pr.h }; }
      else scale = Object.values(wf).find((x) => x.class_type === 'ImageScale').inputs;
      const out = path.join(comfyRoot, 'output', save.inputs.filename_prefix);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const shade = (n * 40) % 255;
      spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=0x${shade.toString(16).padStart(2, '0')}2040:s=${scale.width}x${scale.height}`, '-frames:v', String(len), out + '_%05d_.png']);
      this.last = { id, prefix: save.inputs.filename_prefix, len };
      return id;
    },
    async wait(id, { isCancelled = () => false } = {}) {
      if (gate) await gate(isCancelled);
      if (isCancelled()) throw Object.assign(new Error('Cancelled.'), { cancelled: true });
      const { prefix, len } = this.last;
      const images = []; for (let i = 1; i <= len; i++) images.push({ filename: `${path.basename(prefix)}_${String(i).padStart(5, '0')}_.png`, subfolder: path.dirname(prefix), type: 'output' });
      return { '9': { images } };
    },
  };
}
function env(opts = {}) {
  const dataDir = tmp(); const comfyRoot = tmp();
  for (const m of Object.values(U.MODELS)) { fs.mkdirSync(path.join(comfyRoot, 'models', m.dir), { recursive: true }); fs.writeFileSync(path.join(comfyRoot, 'models', m.dir, m.file), 'x'); }
  fs.writeFileSync(path.join(comfyRoot, 'models', 'SEEDVR2', U.VAE_FILE), 'x');
  const comfy = fakeComfy(comfyRoot, opts);
  const gpu = createGpuScheduler({ pollMs: 20, ...(opts.gpu || {}) });
  const core = createJobsCore({ gpu, estimates: require('../jobs-core.cjs').loadVramEstimates(), retryDelayMs: () => 1 });
  const up = U.createUpscaler({ dataDir, comfyRoot, ffmpeg, ffprobe, comfy, core, vramUsed: opts.vramUsed || (async () => 1000), vramTotal: opts.vramTotal || null });
  return { dataDir, comfyRoot, comfy, core, gpu, up };
}
const waitFor = async (fn, ms = 60000) => { const t0 = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 50)); } };

test('the memory saver follows the real card: off on a big one, on for a small or unknown one', { skip: !haveFf && 'ffmpeg missing' }, async () => {
  const swapFor = async (opts, model) => {
    const e = env(opts); const src = path.join(e.dataDir, 'in.png');
    spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=64x48', '-frames:v', '1', src]);
    const r = await e.up.start({ source: src, model, scale: 4 });
    const done = await waitFor(() => { const j = e.up.get(r.id); return ['done', 'error'].includes(j.status) && j; });
    assert.equal(done.status, 'done', done.error);
    const dit = e.comfy.calls[0]['2'].inputs; assert.equal(dit.offload_device, dit.blocks_to_swap ? 'cpu' : 'none');
    return dit.blocks_to_swap;
  };
  assert.equal(await swapFor({ vramTotal: async () => 32607 }, '7b'), 0);
  assert.equal(await swapFor({ vramTotal: async () => 24564 }, '7b'), 20);
  assert.equal(await swapFor({ vramTotal: async () => 8188 }, '7b'), 32);
  assert.equal(await swapFor({ vramTotal: async () => 8188 }, '3b'), 28);
  for (const opts of [{}, { vramTotal: async () => null }, { vramTotal: async () => { throw new Error('no card'); } }, { vramTotal: async () => 32607, vramUsed: async () => null }]) assert.equal(await swapFor(opts, '7b'), 32);
});

test('readVramTotal reads the first card, and says null when it cannot', async () => {
  assert.equal(await U.readVramTotal('no-such-nvidia-smi'), null);
  assert.equal(await U.readVramTotal(process.execPath), null); // answers, but not with a size
});

test('image draft: one prompt, PNG result, before/after files', { skip: !haveFf && 'ffmpeg missing' }, async () => {
  const e = env(); const src = path.join(e.dataDir, 'in.png');
  spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=64x48', '-frames:v', '1', src]);
  const r = await e.up.start({ source: src, model: 'esrgan', scale: 4 });
  assert.equal(r.outW, 256); assert.ok(r.engineJobId.startsWith('upscale:draft'));
  const done = await waitFor(() => { const j = e.up.get(r.id); return ['done', 'error'].includes(j.status) && j; });
  assert.equal(done.status, 'done', done.error); assert.equal(e.comfy.calls.length, 1);
  assert.equal(done.beforeFile, src); assert.ok(fs.existsSync(done.outFile)); assert.equal(done.outW, 256);
  assert.equal(e.core.get(r.engineJobId).status, 'done');
});

test('video quality: chunks join with crossfades, every frame kept, audio copied, compare stills', { skip: !haveFf && 'ffmpeg missing' }, async () => {
  const e = env(); const src = path.join(e.dataDir, 'in.mp4');
  spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=128x72:r=16:d=1.5', '-f', 'lavfi', '-i', 'sine=d=1.5', '-shortest', '-pix_fmt', 'yuv420p', '-c:a', 'aac', src]);
  const r = await e.up.start({ source: src, model: '7b', resolution: 2160 });
  const done = await waitFor(() => { const j = e.up.get(r.id); return ['done', 'error'].includes(j.status) && j; });
  assert.equal(done.status, 'done', done.error);
  const chunks = U.planChunks({ frames: 24, step: U.QUALITY_CHUNKS[2].step, overlap: 4 });
  assert.equal(e.comfy.calls.length, chunks.length);
  const p = U.probeMedia(ffprobe, done.outFile);
  assert.equal(p.w, 3840); assert.equal(p.h, 2160); assert.equal(p.frames, 24); assert.equal(p.audio, true);
  assert.ok(fs.existsSync(done.beforeFile) && fs.existsSync(done.afterFile));
  // the crossfade: a frame inside the first overlap sits between the two chunk colours
  const px = (n) => { const o = spawnSync(ffmpeg, ['-v', 'error', '-i', done.outFile, '-vf', `select=eq(n\\,${n}),scale=1:1`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1e6 }); return o.stdout[0]; };
  const a = px(4); const mid = px(chunks[1].start + 1); const b = px(chunks[1].start + chunks[1].blend + 1);
  assert.ok((mid > Math.min(a, b) - 3) && (mid < Math.max(a, b) + 3) && Math.abs(a - b) > 20, `crossfade ${a} ${mid} ${b}`);
  assert.ok(!fs.existsSync(path.join(e.up.outDir, '_work', r.id)), 'work folder removed');
});

test('batch: jobs wait in the shared queue one at a time; Cancel stops a waiting job without touching others', { skip: !haveFf && 'ffmpeg missing' }, async () => {
  let open = false;
  const e = env({ gate: async (isCancelled) => { while (!open && !isCancelled()) await new Promise((r) => setTimeout(r, 20)); } });
  const srcs = [1, 2, 3].map((i) => { const f = path.join(e.dataDir, `in${i}.png`); spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=32x32', '-frames:v', '1', f]); return f; });
  const res = await e.up.startBatch({ sources: srcs, model: 'esrgan-fast', scale: 2 });
  assert.equal(res.length, 3); assert.ok(res.every((x) => x.ok));
  await waitFor(() => e.gpu.state().holders.length === 1 && e.gpu.state().queue.length === 2);
  assert.equal(e.gpu.state().holders[0].comfy, true);
  const third = res[2].job.id;
  assert.equal((await e.up.cancel(third)).ok, true);
  await waitFor(() => e.core.get(e.up.get(third).engineJobId).status === 'cancelled');
  open = true;
  await waitFor(() => [res[0], res[1]].every((x) => e.up.get(x.job.id).status === 'done'));
  assert.equal(e.up.get(third).status, 'cancelled');
  assert.equal(e.comfy.calls.length, 2);
});

test('start refuses a size that is not bigger, and a missing model names the file', { skip: !haveFf && 'ffmpeg missing' }, async () => {
  const e = env(); const src = path.join(e.dataDir, 'in.png');
  spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=64x48', '-frames:v', '1', src]);
  await assert.rejects(e.up.start({ source: src, model: 'esrgan', resolution: 40 }), /not larger/);
  fs.unlinkSync(path.join(e.comfyRoot, 'models', 'SEEDVR2', U.MODELS['3b'].file));
  await assert.rejects(e.up.start({ source: src, model: '3b', scale: 2 }), /seedvr2_ema_3b_fp16/);
});

test('textureFilter: Keep skin texture swaps part of the high band for the source band, weights sum to 1', () => {
  const f = U.textureFilter({ outW: 1664, outH: 2496, factor: 2, amount: 0.4, sigmaSrc: 1 });
  assert.match(f, /gblur=sigma=2\.00\[ub\]/); assert.match(f, /scale=1664:2496:flags=lanczos/);
  const w = f.match(/weights='([^']+)'/)[1].split(' ').map(Number);
  assert.deepEqual(w, [0.6, 0.4, 0.4, -0.4]); assert.ok(Math.abs(w.reduce((a, b) => a + b, 0) - 1) < 1e-9);
  assert.ok(!/noise=/.test(f) && f.endsWith('[tex]'));
  assert.match(U.textureFilter({ outW: 8, outH: 8, factor: 4, grain: 4, video: true }), /noise=c0s=4:c0f=t\+u\[tex\]$/);
  assert.equal(U.textureOf(undefined), 'keep'); assert.equal(U.textureOf('max'), 'max'); assert.equal(U.textureOf('x'), 'keep');
  const wf = U.buildWorkflow({ model: '7b', media: 'image', input: 'C:/x.png', outW: 1024, outH: 1024, prefix: 'p', inputNoise: 3, latentNoise: -1 });
  assert.equal(wf['4'].inputs.input_noise_scale, 1); assert.equal(wf['4'].inputs.latent_noise_scale, 0);
  assert.equal(U.buildWorkflow({ model: '7b', media: 'image', input: 'C:/x.png', outW: 64, outH: 64, prefix: 'p' })['4'].inputs.latent_noise_scale, 0);
});

const rgbOf = (file, extra = []) => spawnSync(ffmpeg, ['-v', 'error', '-i', file, ...extra, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 64e6 }).stdout;
// largest difference of any pixel from the first pixel, per channel (0 = one flat colour)
const spread = (buf) => { let m = 0; for (let i = 0; i < buf.length; i++) m = Math.max(m, Math.abs(buf[i] - buf[i % 3])); return m; };

test('image: Keep skin texture (default) puts the source detail on the result; Max sharp keeps the raw model output', { skip: !haveFf && 'ffmpeg missing' }, async () => {
  const e = env(); const src = path.join(e.dataDir, 'in.png');
  spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=64x48', '-frames:v', '1', src]);
  const keep = await e.up.start({ source: src, model: '7b', scale: 2 });
  assert.equal(keep.texture, 'keep');
  const a = await waitFor(() => { const j = e.up.get(keep.id); return ['done', 'error'].includes(j.status) && j; });
  assert.equal(a.status, 'done', a.error); assert.equal(a.afterFile, a.outFile); assert.ok(!/maxsharp/.test(a.outFile));
  const max = await e.up.start({ source: src, model: '7b', scale: 2, texture: 'max' });
  const b = await waitFor(() => { const j = e.up.get(max.id); return ['done', 'error'].includes(j.status) && j; });
  assert.equal(b.status, 'done', b.error); assert.equal(b.texture, 'max'); assert.match(b.outFile, /maxsharp\.png$/);
  // the fake model output is one flat colour: Max sharp stays flat, Keep texture carries the test pattern's edges
  assert.ok(spread(rgbOf(b.outFile)) <= 2, 'max sharp is the raw output');
  assert.ok(spread(rgbOf(a.outFile)) > 40, 'keep texture added the source detail');
});

test('video: Keep skin texture runs in the encode and the slider after picture is read back from the exported file', { skip: !haveFf && 'ffmpeg missing' }, async () => {
  const e = env(); const src = path.join(e.dataDir, 'in.mp4');
  spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=64x36:r=16:d=1', '-pix_fmt', 'yuv420p', src]);
  const r = await e.up.start({ source: src, model: '7b', scale: 2 });
  const done = await waitFor(() => { const j = e.up.get(r.id); return ['done', 'error'].includes(j.status) && j; });
  assert.equal(done.status, 'done', done.error);
  assert.equal(U.probeMedia(ffprobe, done.outFile).frames, 16);
  const mid = rgbOf(done.outFile, ['-vf', 'select=eq(n\\,8)']); const after = rgbOf(done.afterFile);
  assert.equal(after.length, mid.length); assert.ok(after.equals(mid), 'after picture = frame 8 of the export');
  assert.ok(spread(after) > 40, 'source detail kept in the video');
});

test('comfyHeldMb counts ComfyUI idle cache the torch stats miss (dynamic VRAM loader)', async () => {
  const { comfyHeldMb } = require('../jobs-ipc.cjs'); // only our own engine's memory counts
  const fetchImpl = async () => ({ json: async () => ({ system: { argv: [require('../paths.cjs').COMFY_ROOT + '/main.py'] }, devices: [{ torch_vram_total: 96 * 1048576 }] }) });
  assert.equal(await comfyHeldMb(fetchImpl, { procMb: async () => 26368 })(), 26368);
  assert.equal(await comfyHeldMb(fetchImpl, { procMb: async () => 0 })(), 96);
  assert.equal(await comfyHeldMb(async () => { throw new Error('down'); }, { procMb: async () => 26368 })(), 0);
});

test('planRife: parts share one frame and add up to (n-1)*m+1', () => {
  for (const n of [2, 64, 65, 130, 1000]) {
    const parts = U.planRife(n, 2);
    assert.equal(parts.reduce((s, p) => s + p.expect - p.drop, 0), (n - 1) * 2 + 1, String(n));
    parts.slice(1).forEach((p, i) => assert.equal(p.start, parts[i].start + parts[i].len - 1));
  }
  assert.deepEqual(U.planRife(1), []);
  assert.equal(U.scaleRate('30000/1001', 2), '60000/1001'); assert.equal(U.scaleRate('16/1', 2), '32/1');
});

test('video + Smoother motion: RIFE runs after the upscale, doubles frames and frame rate, keeps the length', { skip: !haveFf && 'ffmpeg missing' }, async () => {
  const e = env(); const src = path.join(e.dataDir, 'in.mp4');
  spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=128x72:r=16:d=1.5', '-f', 'lavfi', '-i', 'sine=d=1.5', '-shortest', '-pix_fmt', 'yuv420p', '-c:a', 'aac', src]);
  const r = await e.up.start({ source: src, model: 'esrgan', scale: 2, rife: 2 });
  assert.equal(r.rife, 2);
  const done = await waitFor(() => { const j = e.up.get(r.id); return ['done', 'error'].includes(j.status) && j; });
  assert.equal(done.status, 'done', done.error);
  const rifeCalls = e.comfy.calls.filter((w) => Object.values(w).some((x) => x.class_type === 'RIFE VFI'));
  assert.equal(rifeCalls.length, 1);
  assert.equal(rifeCalls[0]['2'].inputs.ckpt_name, 'rife49.pth');
  const p = U.probeMedia(ffprobe, done.outFile);
  assert.equal(p.frames, 47); assert.equal(p.fps, 32); assert.ok(Math.abs(p.duration - 1.5) < 0.1, String(p.duration));
  assert.match(done.outFile, /-rife2x\.mp4$/);
  // an image ignores the option
  const img = path.join(e.dataDir, 'in.png');
  spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=64x48', '-frames:v', '1', img]);
  assert.equal((await e.up.start({ source: img, model: 'esrgan', scale: 2, rife: 2 })).rife, 0);
});

test('a finished picture is saved even while another render holds the GPU', { skip: !haveFf && 'ffmpeg missing' }, async () => {
  let ready; const gate = new Promise((r) => { ready = r; });
  const e = env({ gate: () => gate }); const src = path.join(e.dataDir, 'in.png');
  spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=64x48', '-frames:v', '1', src]);
  const r = await e.up.start({ source: src, model: 'esrgan', scale: 2 });
  await waitFor(() => e.comfy.calls.length === 1, 15000);
  // The next job lines up while the picture is upscaling, so it owns the GPU the moment the picture is ready.
  const next = e.gpu.acquire('other', { label: 'A long video', priority: 'high' });
  ready();
  const release = await next;
  try {
    const done = await waitFor(() => { const j = e.up.get(r.id); return ['done', 'error'].includes(j.status) && j; }, 15000);
    assert.equal(done.status, 'done', done.error);
  } finally { release(); }
});

test('Best quality asks for picture memory for a picture, not for a 4K video', { skip: !haveFf && 'ffmpeg missing' }, async () => {
  let ready; const gate = new Promise((r) => { ready = r; });
  const e = env({ gate: () => gate }); const src = path.join(e.dataDir, 'in.png');
  spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=64x48', '-frames:v', '1', src]);
  await e.up.start({ source: src, model: '7b', scale: 2 });
  await waitFor(() => e.gpu.state().holder, 15000);
  assert.equal(e.gpu.state().holder.needGb, 19);
  ready();
});

// ---- cards of every size, with the real GPU queue ----
/** A card of totalMb with 300 MB in use, as the queue and the upscaler read it. ComfyUI stands still until ready() is called. */
function cardEnv(totalMb, o = {}) {
  let ready; const gate = new Promise((r) => { ready = r; });
  const e = env({ gate: () => gate, vramTotal: async () => totalMb, vramUsed: async () => 300, gpu: { vram: { free: async () => totalMb - 300 } }, ...o });
  return { ...e, ready };
}
const clip = (e, name, args) => { const f = path.join(e.dataDir, name); const r = spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', ...args, f], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return f; };
const picture = (e) => clip(e, 'in.png', ['testsrc2=s=64x64', '-frames:v', '1']);
const video = (e, frames = 40) => clip(e, 'in.mp4', ['testsrc2=s=128x72:r=16', '-frames:v', String(frames), '-pix_fmt', 'yuv420p']);
/** Start one job: { gb } when the queue let it in, { error } when it was refused. Anything else is a job that waits for ever. */
async function goes(totalMb, make, o) {
  const e = cardEnv(totalMb); let r;
  try { r = await e.up.start({ source: make(e), ...o }); } catch (err) { assert.deepEqual(e.up.list(), [], 'a refused job leaves nothing behind'); assert.equal(e.gpu.idle(), true); return { error: err.message }; }
  try {
    await waitFor(() => e.comfy.calls.length || e.up.get(r.id).status === 'error', 8000);
    assert.notEqual(e.up.get(r.id).status, 'error', e.up.get(r.id).error);
    return { gb: e.gpu.state().holder.needGb, swap: e.comfy.calls[0]['2'].inputs.blocks_to_swap };
  } catch (err) { throw new Error(totalMb + ' MB, ' + JSON.stringify(o) + ': ' + e.up.get(r.id).phase + ' (' + err.message + ')'); } finally { await e.up.cancel(r.id); e.ready(); await waitFor(() => e.gpu.idle(), 8000); } // a job left waiting would keep this test run open
}
const CARDS = { 8: 8188, 12: 12282, 16: 16376, 24: 24564, 32: 32607 };
const WORK = {
  'Best quality, small picture': [picture, { model: '7b', resolution: 2048 }], 'Best quality, big picture': [picture, { model: '7b', resolution: 4096 }],
  'Faster model, small picture': [picture, { model: '3b', resolution: 2048 }], 'Best quality, 1080p video': [video, { model: '7b', resolution: 1080 }],
  'Best quality, 4K video': [video, { model: '7b', resolution: 2160 }], 'Quick, 4K video': [video, { model: 'esrgan', resolution: 2160 }],
};
// GB the queue is asked for, and SeedVR2 blocks kept in RAM; null = refused at once.
const WANT = {
  8: [[5, 32], null, [5, 28], null, null, [5]], 12: [[5, 32], null, [5, 28], null, null, [5]],
  16: [[10, 20], null, [7.4, 16], null, null, [5]], 24: [[10, 20], [14.3, 32], [7.4, 16], [14.2, 32], null, [5]],
  32: [[19, 0], [25, 32], [12, 0], [25, 32], [25, 32], [5]], // as it always was
};
for (const [gb, mb] of Object.entries(CARDS)) test('a ' + gb + ' GB card: every upscale starts or is refused at once, none waits for ever', { skip: !haveFf && 'ffmpeg missing' }, async () => {
  for (const [i, [name, [make, o]]] of Object.entries(WORK).entries()) {
    const r = await goes(mb, make, o), want = WANT[gb][i];
    if (want) assert.deepEqual([r.gb, r.swap], [want[0], want[1]], name + ': ' + (r.error || ''));
    else { assert.match(r.error || '', new RegExp('^Your graphics card is too small for this\\. It has ' + gb + ' GB of memory, and this needs a card with about \\d+ GB\\. Choose Quick, or a smaller size\\.$'), name); }
  }
});

test('a card that could not be read at first: the job is refused when its turn comes, not left waiting', { skip: !haveFf && 'ffmpeg missing' }, async () => {
  let known = false; const e = cardEnv(8188, { vramTotal: async () => (known ? 8188 : null) });
  const r = await e.up.start({ source: picture(e), model: '7b', resolution: 4096 }); known = true;
  const j = await waitFor(() => { const x = e.up.get(r.id); return x.status === 'error' && x; }, 8000);
  assert.match(j.error, /^Your graphics card is too small for this\./); assert.equal(e.core.get(r.engineJobId).steps.find((s) => s.name === 'upscale').attempts, 1, 'no second try'); assert.equal(e.gpu.idle(), true);
});

test('Smoother motion after a video on a 24 GB card gets its turn too', { skip: !haveFf && 'ffmpeg missing' }, async () => {
  const e = cardEnv(CARDS[24]); e.ready();
  const r = await e.up.start({ source: video(e, 6), model: '7b', resolution: 720, rife: 2 });
  const j = await waitFor(() => { const x = e.up.get(r.id); return ['done', 'error'].includes(x.status) && x; }, 30000);
  assert.equal(j.status, 'done', j.error); assert.equal(j.outFrames, 11);
});

test('the numbers for small cards follow the measured ones, and never ask for more', () => {
  const est = require('../jobs-core.cjs').loadVramEstimates(); const per = (id) => est.engines[id];
  // The rule gives back what was measured on the 32 GB card, within 10 percent (config/vram-estimates.json, source).
  for (const [id, swap, mp, packed, real] of [['seedvr2-7b', 0, 4.19, 1, 18.4], ['seedvr2-7b', 32, 7.47, 1, 7.0], ['seedvr2-7b', 32, 8.29, 4, 24.8], ['seedvr2-3b', 0, 4.19, 1, 10.4]]) {
    const p = per(id), gb = p.weightsGb * (1 - swap / p.blocks) + p.perMpGb * mp * packed; assert.ok(gb >= real - 0.1 && gb < real * 1.1, id + ' ' + gb.toFixed(1) + ' for ' + real);
  }
  const flash = (outW, outH, totalMb) => U.needFor({ model: 'flashvsr', media: 'video', outW, outH, len: 33, totalMb, estimates: est });
  assert.deepEqual([flash(1920, 1080, CARDS[32]), flash(1920, 1080, CARDS[24]), flash(1920, 1080, CARDS[16]), flash(3840, 2160, CARDS[16])], [16, 16, 13, 16]);
  assert.equal(U.tooBig(13, CARDS[16], est), null); assert.match(U.tooBig(16, CARDS[16], est), /about 18 GB/); assert.equal(U.tooBig(25, null, est), null);
  for (const model of Object.keys(U.MODELS)) for (const totalMb of Object.values(CARDS)) assert.ok(U.needFor({ model, media: 'video', outW: 7680, outH: 4320, len: 129, totalMb, estimates: est }) <= est.resolve(U.MODELS[model].kind, 'upscale').gb);
});

/** The same JPG with an EXIF note that says "turn me" (6 = a quarter turn), the way phones store photos. */
const withOrientation = (jpg, n) => Buffer.concat([jpg.subarray(0, 2), Buffer.from([0xff, 0xe1, 0, 34]), Buffer.from('Exif\0\0', 'latin1'),
  Buffer.from([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, n, 0, 0, 0, 0, 0, 0]), jpg.subarray(2)]);

test('a phone video or photo stored turned keeps its upright shape', { skip: !haveFf && 'ffmpeg missing' }, async () => {
  const e = env(); const f = (n) => path.join(e.dataDir, n);
  spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=10:d=0.5', '-pix_fmt', 'yuv420p', f('flat.mp4')]);
  spawnSync(ffmpeg, ['-y', '-v', 'error', '-display_rotation', '90', '-i', f('flat.mp4'), '-c', 'copy', f('phone.mp4')]);
  spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360', '-frames:v', '1', f('flat.jpg')]);
  fs.writeFileSync(f('phone.jpg'), withOrientation(fs.readFileSync(f('flat.jpg')), 6));
  for (const n of ['phone.mp4', 'phone.jpg']) {
    const x = e.up.estimate({ source: f(n), model: 'esrgan', scale: 2 });
    assert.deepEqual([x.probe.w, x.probe.h, x.outW, x.outH], [360, 640, 720, 1280], n);
  }
  assert.equal(U.probeMedia(ffprobe, f('flat.jpg')).w, 640);
  let sent = null; const submit = e.comfy.submit;
  e.comfy.submit = (wf) => { const im = wf['1'].inputs.image; sent = { im, probe: U.probeMedia(ffprobe, im) }; return submit.call(e.comfy, wf); };
  const r = await e.up.start({ source: f('phone.jpg'), model: 'esrgan', scale: 2 });
  const done = await waitFor(() => { const j = e.up.get(r.id); return ['done', 'error'].includes(j.status) && j; });
  assert.equal(done.status, 'done', done.error); assert.deepEqual([done.outW, done.outH], [720, 1280]);
  assert.notEqual(sent.im, f('phone.jpg')); assert.deepEqual([sent.probe.w, sent.probe.h, sent.probe.turned], [360, 640, false], 'ComfyUI gets an upright copy');
});
