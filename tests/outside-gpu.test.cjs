'use strict';
// Another ComfyUI on this PC (Comfy Desktop on 8188) shares the graphics card: its renders make ours wait, and it is only read.
const test = require('node:test');
const assert = require('node:assert/strict');
const { outsideJobs, outsideBusy } = require('../outside-gpu.cjs');
const { BASE } = require('../comfy-address.cjs');

const queue = (n) => ({ ok: true, json: async () => ({ queue_running: Array(n).fill([1, 'x', {}]), queue_pending: [] }) });
/** own = jobs in our engine, other = jobs in the other one (null = closed, 'silent' = open without answering). */
function net(own, other) {
  const asked = [];
  const f = async (url, o = {}) => {
    asked.push((o.method || 'GET') + ' ' + url);
    const v = String(url).startsWith(BASE + '/') ? own : other;
    if (v === 'silent') throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
    if (v == null) throw new TypeError('fetch failed');
    return queue(v);
  };
  return Object.assign(f, { asked });
}

test('another ComfyUI: busy, idle, closed and silent are told apart, and it is only ever read', async () => {
  const f = net(0, 2);
  assert.deepEqual(await outsideJobs({ fetchImpl: f, ownPort: 8288 }), { count: 2, silent: false });
  assert.deepEqual(f.asked, ['GET http://127.0.0.1:8188/queue']);
  assert.equal(await outsideBusy({ fetchImpl: net(0, 0), ownPort: 8288 }), false);
  assert.deepEqual(await outsideJobs({ fetchImpl: net(0, null), ownPort: 8288 }), { count: 0, silent: false });
  assert.deepEqual(await outsideJobs({ fetchImpl: net(0, 'silent'), ownPort: 8288 }), { count: 0, silent: true });
  const own = net(0, 3); assert.equal((await outsideJobs({ fetchImpl: own, ownPort: 8188 })).count, 0); assert.deepEqual(own.asked, []);
});

test('the queue probe waits for a render in Comfy Desktop, also when our own engine is off', async () => {
  const { comfyProbe } = require('../jobs-ipc.cjs'), smi = async () => 99, owners = async () => [];
  for (const own of [0, null]) {
    const r = await comfyProbe(net(own, 1), { smi: async () => 5, owners })();
    assert.equal(r.busy, true); assert.match(r.reasons[0], /^Another ComfyUI on this PC has 1 job running/);
  }
  assert.equal((await comfyProbe(net(0, 0), { smi, owners })()).busy, false);
  assert.equal((await comfyProbe(net(0, 'silent'), { smi, owners })()).busy, true, 'it does not answer and the card is busy');
  assert.equal((await comfyProbe(net(0, 'silent'), { smi: async () => 4, owners })()).busy, false);
});

test('the other places that wait for a render see it too', async () => {
  assert.equal(await require('../hyperframes-render.cjs').comfyQueueBusy({ fetchImpl: net(0, 1) }), true);
  assert.equal(await require('../hyperframes-render.cjs').comfyQueueBusy({ fetchImpl: net(0, 0) }), false);
  const g = await require('../comfy-gpu-state.cjs').comfyGpuState(net(0, 1)); assert.deepEqual([g.busy, g.outside, g.running], [true, true, 0]);
  assert.equal((await require('../comfy-gpu-state.cjs').comfyGpuState(net(1, 1))).outside, undefined);
  const w = await require('../script-library.cjs').waitForGpu({ fetchImpl: net(0, 1), maxWaitMs: 0 }); assert.equal(w.busy, true);
});

test('easy video waits for room on the card and never shares it', async () => {
  const { createGpuScheduler, gpuGate, loadVramEstimates } = require('../jobs-core.cjs');
  const est = loadVramEstimates(); assert.deepEqual([est.resolve('easy-video', 'make').engine, est.resolve('easy-video', 'make').alone], ['freevideo', true]);
  let free = 2000;
  const gpu = createGpuScheduler({ vram: { free: async () => free }, pollMs: 5 }), gate = gpuGate(gpu, est);
  const why = []; const p = gate('easy-video:1', 'easy-video', 'make', { onWait: (w) => { why.push(w.reason); free = 30000; } });
  const release = await p; assert.match(why[0], /^needs 8 GB, 2 GB free/);
  // A small render has plenty of room, and still waits its turn.
  let small = false; const q = gate('hf:1', 'hyperframes', 'render').then((r) => { small = true; return r; });
  await new Promise((r) => setTimeout(r, 40)); assert.equal(small, false);
  release(); (await q)();
});

test('a model LimeSauce cannot run is not offered for one click', () => {
  const { dropDeadEnds, NO_RUNNER } = require('../local-models/routing.cjs');
  const image = (name, base = '') => ({ name, base, compatible: true, action: 'generate' });
  for (const m of [image('sample_photo_z_fp8.safetensors'), image('sample_unknown_image.safetensors'), { name: 'sample_toy_ltx25.safetensors', base: 'LTXV 2.5', compatible: true, action: 'lora-load', baseCkpt: 'ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors' }]) {
    const r = dropDeadEnds(m); assert.deepEqual([r.compatible, r.action, r.blocker], [false, undefined, NO_RUNNER], m.name);
  }
  for (const m of [image('sample_mix_krea2_int8.safetensors', 'Krea 2'), image('sample_photo_sd15.safetensors', 'SD 1.5'), { name: 'sample_fashion_krea2.safetensors', base: 'Krea 2', compatible: true, action: 'lora', baseCkpt: 'krea2_turbo_fp8_scaled.safetensors' }]) assert.equal(dropDeadEnds(m), m, m.name);
});

test('sample fashion style starts with the settings that came out clean', () => {
  const r = require('../model-presets.cjs').resolve({ lora: 'sample_fashion_krea2.safetensors', base: 'sample_mix_krea2_int8.safetensors' }, require('./fixtures/own-models.cjs').mergedDoc());
  assert.deepEqual([r.steps, r.cfg], [8, 1]);
});

test('frame descriptions and character sheets wait for Comfy Desktop, and send nothing meanwhile', async () => {
  const f = net(0, 1); let t = 0; const waits = [];
  const v = require('../post-vision.cjs').createVision({ fetchImpl: f, sleep: async (ms) => { t += ms; }, now: () => t, maxWaitMs: 60000 });
  const r = await v.describe(__filename, { onWait: (x) => waits.push(x) });
  assert.equal(r.ok, false); assert.match(r.error, /stayed busy for 1 minute/); assert.ok(waits.length);
  const { waitForEmptyQueue } = require('../character-sheet.cjs'), g = net(0, 1); t = 0;
  await assert.rejects(waitForEmptyQueue({ base: BASE, fetchImpl: g, maxMs: 60000, now: () => t, sleep: async (ms) => { t += ms; } }), (e) => e.skipped && /another ComfyUI on this PC/.test(e.message));
  assert.ok([...f.asked, ...g.asked].every((x) => /^GET .*\/queue$/.test(x)), 'only reads the queues');
  assert.equal(await require('../post-vision.cjs').createVision({ fetchImpl: net(0, 0) }).busy(), 0);
});
