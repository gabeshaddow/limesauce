'use strict';
// Leftovers (a): fixed deadlines replaced by heartbeat / progress stall detection, and the module GPU waits
// (Fireplace, Faceless, Hyperframes) moved into the Phase 6 priority and VRAM queue.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { watchChild } = require('../stall-watch.cjs');
const O = require('../media-kit.cjs');
const { createVision } = require('../post-vision.cjs');
const { createGpuScheduler, gpuGate, gpuParent, loadVramEstimates, createJobsCore } = require('../jobs-core.cjs');
const HF = require('../hyperframes-render.cjs');

const NODE = process.execPath;

test('stall-watch: a child that keeps printing is never stopped, a silent one is stopped and named stalled', async () => {
  // Generous windows: the full suite runs many files at once and a busy machine delays child output.
  const talk = spawn(NODE, ['-e', 'let n=0;const t=setInterval(()=>{process.stdout.write(".");if(++n>=12){clearInterval(t);}},100)']);
  const w1 = watchChild(talk, { idleMs: 2500, checkMs: 50 });
  const code1 = await new Promise((r) => talk.on('close', r));
  w1.stop();
  assert.equal(w1.stalled(), false); assert.equal(code1, 0);
  const quiet = spawn(NODE, ['-e', 'setTimeout(()=>{},20000)']);
  let msg = '';
  const w2 = watchChild(quiet, { idleMs: 1500, checkMs: 50, label: 'Inpaint', onStall: (m) => { msg = m; } });
  const t0 = Date.now();
  await new Promise((r) => quiet.on('close', r));
  assert.equal(w2.stalled(), true);
  assert.match(msg, /Inpaint stalled: no output and no progress/);
  assert.ok(Date.now() - t0 < 10000);
});

test('stall-watch: output file growth counts as progress', async () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sw-')), 'out.bin');
  const grow = spawn(NODE, ['-e', `const fs=require('fs');let n=0;const t=setInterval(()=>{fs.appendFileSync(${JSON.stringify(f)},'x');if(++n>=10)clearInterval(t)},100)`]);
  // stdout is never written: only the growing file keeps it alive (the child itself needs a moment to start).
  const w = watchChild(grow, { idleMs: 2500, checkMs: 40, files: [f] });
  await new Promise((r) => grow.on('close', r));
  w.stop();
  assert.equal(w.stalled(), false);
});

test('fireplace runProc: a long but talking process is not killed, a silent one is named stalled', async () => {
  const r = await O.runProc(NODE, ['-e', 'let n=0;const t=setInterval(()=>{console.log(n);if(++n>=8)clearInterval(t)},100)'], { idleMs: 2500 });
  assert.match(r.out, /7/);
  await assert.rejects(O.runProc(NODE, ['-e', 'setTimeout(()=>{},20000)'], { idleMs: 1500 }), /stalled: no output and no progress/);
});

/** A fake ComfyUI over fetch: a scripted sequence of states, one per poll. */
function fakeComfy(script) {
  let i = 0; const posted = [];
  const at = () => script[Math.min(i, script.length - 1)];
  const json = (v) => ({ ok: true, json: async () => v, text: async () => JSON.stringify(v) });
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith('/prompt') && init.method === 'POST') { posted.push(JSON.parse(init.body)); return json({ prompt_id: 'P1' }); }
    if (u.endsWith('/upload/image')) return json({ name: 'up.jpg' });
    if (u.includes('/history/')) { const s = at(); return json(s.done ? { P1: { status: { status_str: 'success', completed: true }, outputs: { 4: { text: ['A man by a fire.'] } } } } : {}); }
    if (u.endsWith('/queue')) { const s = at(); i++; return json({ queue_running: s.running ? [[0, s.running]] : [], queue_pending: (s.pending || []).map((p, k) => [k + 1, p]) }); }
    if (u.endsWith('/system_stats')) return json({ devices: [{ vram_total: 32 * 2 ** 30, vram_free: 2 * 2 ** 30 }] });
    return json({});
  };
  return { fetchImpl, posted, polls: () => i };
}

test('fireplace ComfyUI wait: hours in the queue never fail, a run with steps keeps going, a frozen run is called stalled', async () => {
  let t = 0; const now = () => t; const sleep = async (ms) => { t += ms; };
  // 3 hours queued behind someone else, then running with progress, then done: no deadline fires.
  const queued = Array.from({ length: 30 }, () => ({ running: 'OTHER', pending: ['P1'] }));
  const fc = fakeComfy([...queued, { running: 'P1' }, { running: 'P1' }, { done: true }]);
  let pct = 0; const progress = () => (fc.polls() > 30 ? { promptId: 'P1', phase: 'sampling', step: ++pct, max: 99, pct } : null);
  const c = O.createComfyClient({ fetchImpl: fc.fetchImpl, comfyRoot: os.tmpdir(), progress });
  const ticks = [];
  const out = await c.wait('P1', { sleep: async () => { t += 6 * 60000; }, now, stallMs: 20 * 60000, onTick: (x) => ticks.push(x.state) });
  assert.ok(out && out[4]);
  assert.ok(t >= 3 * 3600000, 'waited three simulated hours in the queue without failing');
  assert.ok(ticks.includes('queued'));
  // Running with no progress at all for longer than the stall window: stalled, nothing cancelled.
  t = 0;
  const frozen = fakeComfy(Array.from({ length: 50 }, () => ({ running: 'P1' })));
  const c2 = O.createComfyClient({ fetchImpl: frozen.fetchImpl, comfyRoot: os.tmpdir(), progress: () => ({ promptId: 'P1', phase: 'sampling', step: 3, max: 20, pct: 15 }) });
  await assert.rejects(c2.wait('P1', { sleep, now, stallMs: 20 * 60000, pollMs: 60000 }), /Stalled: no progress for 2\d minutes while running.*nothing was cancelled/);
});

test('Post vision: an hour of someone else\'s render is waited out (no 30 minute cap), then the frame is described', async () => {
  let t = 0;
  const busy = Array.from({ length: 50 }, () => ({ running: 'OTHER' }));
  const fc = fakeComfy([...busy, {}, { running: 'P1' }, { done: true }]);
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pv-')), 'f.jpg'); fs.writeFileSync(f, 'jpg');
  const v = createVision({ fetchImpl: fc.fetchImpl, sleep: async (ms) => { t += ms; }, now: () => t, pollMs: 15000 });
  const waits = [];
  const r = await v.describe(f, { onWait: (x) => waits.push(x) });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.text, 'A man by a fire.');
  assert.ok(t > 60 * 60000, 'waited over an hour of simulated time');
  assert.ok(waits.length >= 40);
  // A caller that sets its own queue cap (Studio IQ 'vision wait' minutes) still gets it.
  t = 0;
  const fc2 = fakeComfy(busy);
  const v2 = createVision({ fetchImpl: fc2.fetchImpl, sleep: async (ms) => { t += ms; }, now: () => t, maxWaitMs: 10 * 60000 });
  const r2 = await v2.describe(f);
  assert.equal(r2.ok, false); assert.match(r2.error, /stayed busy for 10 minutes/);
});

test('gpuGate: Fireplace and Hyperframes resolve their VRAM need from config/vram-estimates.json', () => {
  const est = loadVramEstimates();
  assert.deepEqual([est.resolve('fireplace', 'loop').gb, est.resolve('fireplace', 'loop').comfy], [20, true]);
  assert.equal(est.resolve('fireplace', 'loop-h3').engine, 'h3');
  assert.equal(est.resolve('fireplace', 'check').engine, 'qwen3vl-comfy');
  assert.equal(est.resolve('fireplace', 'stills').engine, 'image-sdxl');
  assert.equal(est.resolve('hyperframes', 'render').engine, 'hyperframes');
});

test('gpuGate: clicks go before agents, VRAM need is enforced, and the module\'s own adapter claim never blocks it', async () => {
  let free = 4 * 1024;
  const gpu = createGpuScheduler({ vram: { free: async () => free }, sleep: async () => new Promise((r) => setTimeout(r, 5)), pollMs: 5 });
  const gate = gpuGate(gpu, loadVramEstimates());
  gpu.claim('fireplace:J1', 'Fireplace: cabin'); // the jobs-core mirror claim of this same job
  const order = [];
  const agent = gate('faceless:A', 'faceless', 'visuals', { priority: 'low', label: 'agent run' }).then((rel) => { order.push('agent'); return rel; });
  await new Promise((r) => setTimeout(r, 20));
  const waits = [];
  const click = gate('fireplace:J1', 'fireplace', 'loop', { priority: 'high', label: 'Fireplace: loop', onWait: (w) => waits.push(w.text) }).then((rel) => { order.push('click'); return rel; });
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(waits.some((w) => /needs 20 GB, 4 GB free/.test(w)), waits.join(' | '));
  const st = gpu.state();
  assert.equal(st.queue[0].owner, 'fireplace:J1'); assert.equal(st.queue[0].needGb, 20);
  free = 30 * 1024;
  const relClick = await click;
  assert.deepEqual(order, ['click']);
  relClick();
  gpu.unclaim('fireplace:J1');
  (await agent)();
  assert.deepEqual(order, ['click', 'agent']);
});

test('gpuGate: work started inside a jobs-core GPU step runs under the parent slot instead of deadlocking behind it', async () => {
  const gpu = createGpuScheduler({ sleep: async () => new Promise((r) => setTimeout(r, 5)), pollMs: 5 });
  const gate = gpuGate(gpu, loadVramEstimates());
  const core = createJobsCore({ gpu, estimates: loadVramEstimates(), store: { load: () => ({ jobs: [], steps: [] }), apply: () => {} } });
  let seen = null;
  core.define('recipe:test-nested', { title: 'Nested', steps: [{ name: 'lyric', label: 'Lyric', gpu: true, async run() {
    const parent = gpuParent();
    const rel = await gate('hyperframes:h1', 'hyperframes', 'render', { parent });
    seen = parent; rel(); return { ok: true };
  } }] });
  const r = core.start('recipe:test-nested', {});
  await r.promise;
  assert.match(String(seen), /^recipe:test-nested:/);
});

test('Hyperframes renderer waits in the shared queue with its own owner and releases the slot when done', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-gq-'));
  const calls = []; let released = 0;
  const spawnFn = (exe, args) => {
    const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => {};
    setImmediate(() => { fs.writeFileSync(args[args.indexOf('-o') + 1], 'mp4'); c.emit('close', 0); });
    return c;
  };
  const gpuQueue = async (owner, kind, step, o) => { calls.push({ owner, kind, step, priority: o.priority }); o.onWait({ text: 'Queue position 2 of 2: Fireplace goes first.' }); return () => { released++; }; };
  const r = HF.createHyperframesRenderer({ dataDir, cli: { exe: 'hf', pre: [], via: 'test' }, spawn: spawnFn, gpuQueue, gpuBusy: async () => { throw new Error('old poll must not run'); } });
  const job = await r.render({ template: 'title-card', data: { title: 'Q' }, out: path.join(dataDir, 'q.mp4'), priority: 'low' });
  assert.equal(job.status, 'done', job.error);
  assert.equal(calls.length, 1);
  assert.match(calls[0].owner, /^hyperframes:hf-/); assert.equal(calls[0].kind, 'hyperframes'); assert.equal(calls[0].priority, 'low');
  assert.equal(released, 1);
});
