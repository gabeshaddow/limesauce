// jobs-core: durable steps, retries, retry from a step, resume after restart, cancel, GPU scheduler, adapters.
// Run: "/c/Program Files/nodejs/node.exe" --test tests/jobs-core.test.cjs
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createJobsCore, createGpuScheduler } = require('../jobs-core.cjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-core-'));
const fast = { retryDelayMs: () => 5, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 10))) };

test('steps run in order, outputs flow to later steps, result is the last output', async () => {
  const core = createJobsCore({ file: path.join(tmp(), 'jobs.db'), ...fast });
  core.define('demo', { steps: [
    { name: 'a', label: 'First', run: () => 2 },
    { name: 'b', deps: ['a'], run: (c) => c.out('a') * 10 },
  ] });
  const r = core.start('demo', {}, { title: 'Demo' });
  await r.promise;
  const j = core.get(r.id);
  assert.equal(j.status, 'done');
  assert.equal(j.result, 20);
  assert.deepEqual(j.steps.map((s) => s.state), ['done', 'done']);
  core.close();
});

test('a step that fails is retried with backoff and then succeeds', async () => {
  const core = createJobsCore({ ...fast });
  let n = 0;
  core.define('flaky', { steps: [{ name: 'x', retries: 2, run: () => { n++; if (n < 3) throw new Error('boom ' + n); return 'ok'; } }] });
  const r = core.start('flaky'); await r.promise;
  const j = core.get(r.id);
  assert.equal(j.status, 'done');
  assert.equal(j.steps[0].attempts, 3);
  assert.ok(j.steps[0].log.some((l) => /boom 1/.test(l)), 'failed attempts are in the step log');
});

test('Retry from this step re-runs that step and later ones, never the earlier ones', async () => {
  const core = createJobsCore({ ...fast });
  const runs = { a: 0, b: 0, c: 0 };
  let failB = true;
  core.define('three', { steps: [
    { name: 'a', run: () => { runs.a++; return 'A'; } },
    { name: 'b', deps: ['a'], run: (c) => { runs.b++; if (failB) throw Object.assign(new Error('render failed'), { noRetry: true }); return c.out('a') + 'B'; } },
    { name: 'c', deps: ['b'], run: (c) => { runs.c++; return c.out('b') + 'C'; } },
  ] });
  const r = core.start('three'); await r.promise;
  let j = core.get(r.id);
  assert.equal(j.status, 'error');
  assert.equal(j.failedStep, 'b');
  assert.deepEqual(j.steps.map((s) => s.state), ['done', 'error', 'pending']);
  assert.ok(core.retryPoints(r.id).includes('b'));
  failB = false;
  const rr = await core.retryFrom(r.id, 'b'); await rr.promise;
  j = core.get(r.id);
  assert.equal(j.status, 'done');
  assert.equal(j.result, 'ABC');
  assert.deepEqual(runs, { a: 1, b: 2, c: 1 });
});

test('jobs survive a restart: running steps become interrupted, Resume keeps finished steps', async () => {
  const file = path.join(tmp(), 'jobs.db');
  const core1 = createJobsCore({ file, ...fast });
  let aRuns = 0;
  const def = (hang) => ({ steps: [
    { name: 'a', run: () => { aRuns++; return 'still.png'; } },
    { name: 'b', deps: ['a'], run: (c) => (hang ? new Promise(() => {}) : c.out('a') + ' -> loop.mp4') },
  ] });
  core1.define('long', def(true));
  const r = core1.start('long', { scene: 'cabin' });
  await new Promise((res) => setTimeout(res, 50));
  assert.equal(core1.get(r.id).steps[1].state, 'running');
  core1.close();
  // "Mission Control restarts"
  const core2 = createJobsCore({ file, ...fast });
  core2.define('long', def(false));
  let j = core2.get(r.id);
  assert.equal(j.status, 'interrupted');
  assert.deepEqual(j.steps.map((s) => s.state), ['done', 'interrupted']);
  assert.deepEqual(j.input, { scene: 'cabin' });
  const rs = core2.resume(r.id); await rs.promise;
  j = core2.get(r.id);
  assert.equal(j.status, 'done');
  assert.equal(j.result, 'still.png -> loop.mp4');
  assert.equal(aRuns, 1, 'the finished step was not run again');
  core2.close();
});

test('Cancel stops only its own job', async () => {
  const core = createJobsCore({ ...fast });
  core.define('wait', { steps: [{ name: 'w', run: (c) => new Promise((res, rej) => { const t = setTimeout(() => res('fin'), 80); c.signal.addEventListener('abort', () => { clearTimeout(t); rej(new Error('aborted')); }); }) }] });
  const a = core.start('wait'); const b = core.start('wait');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(core.cancel(a.id).ok, true);
  await Promise.all([a.promise, b.promise]);
  assert.equal(core.get(a.id).status, 'cancelled');
  assert.equal(core.get(b.id).status, 'done');
});

test('GPU scheduler: gpu steps never overlap, and they wait while the GPU is busy outside the app', async () => {
  let extBusy = true;
  const gpu = createGpuScheduler({ probe: async () => ({ busy: extBusy, reasons: ['ComfyUI has 1 job queued'] }), pollMs: 5, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))) });
  const core = createJobsCore({ gpu, ...fast });
  let live = 0, peak = 0;
  const waits = [];
  core.define('render', { steps: [{ name: 'r', gpu: true, run: async () => { live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 20)); live--; return 1; } }] });
  const a = core.start('render'); const b = core.start('render');
  await new Promise((r) => setTimeout(r, 30));
  waits.push(core.get(a.id).steps[0].state, core.get(a.id).steps[0].detail);
  assert.equal(waits[0], 'waiting-gpu');
  assert.match(waits[1], /Waiting for GPU: ComfyUI has 1 job queued/);
  extBusy = false;
  await Promise.all([a.promise, b.promise]);
  assert.equal(peak, 1);
  assert.equal(core.get(a.id).status, 'done');
  assert.equal(core.get(b.id).status, 'done');
});

test('GPU scheduler: a claim from an adapted module (Fireplace render) holds engine GPU steps back', async () => {
  const gpu = createGpuScheduler({ pollMs: 5, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))) });
  gpu.claim('fireplace:1', 'Fireplace: Loop');
  assert.equal(gpu.busyFor('hyperframes'), 'Fireplace: Loop');
  let started = false;
  const p = gpu.acquire('clips:2', { label: 'Clips' }).then((rel) => { started = true; rel(); });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(started, false);
  gpu.unclaim('fireplace:1');
  await p;
  assert.equal(started, true);
});

test('adapters: mirrored jobs show steps; Retry from this step and Cancel go back to the owning module', async () => {
  const gpu = createGpuScheduler({});
  const core = createJobsCore({ gpu });
  const calls = [];
  core.registerAdapter('fireplace', {
    gpuSteps: new Set(['loop']),
    map: (e) => ({ job: { id: e.id, title: e.title, status: e.status }, steps: [{ name: 'stills', label: 'Stills', state: 'done' }, { name: 'loop', label: 'Loop', state: e.status === 'running' ? 'running' : 'error', detail: e.err || '' }] }),
    retryFrom: (id, step) => { calls.push(['retry', id, step]); return { ok: true }; },
    cancel: (id) => { calls.push(['cancel', id]); return { ok: true }; },
    retryPoints: (j) => j.steps.map((s) => s.name),
  });
  core.mirror('fireplace', [{ id: 'f1', title: 'Cabin', status: 'running' }]);
  assert.equal(core.list()[0].id, 'fireplace:f1');
  assert.ok(gpu.state().claims.some((c) => c.owner === 'fireplace:f1'), 'a running GPU step claims the GPU');
  core.mirror('fireplace', [{ id: 'f1', title: 'Cabin', status: 'error', err: 'seam check failed' }]);
  assert.equal(gpu.state().claims.length, 0);
  assert.equal(core.get('fireplace:f1').steps[1].detail, 'seam check failed');
  assert.deepEqual(await core.retryFrom('fireplace:f1', 'loop'), { ok: true });
  core.cancel('fireplace:f1');
  assert.deepEqual(calls, [['retry', 'f1', 'loop'], ['cancel', 'f1']]);
  core.mirror('fireplace', []);
  assert.equal(core.list().length, 0, 'jobs removed in the owning module disappear here too');
});

test('child-process store (the Electron path, no node:sqlite in Electron 31) persists to the same SQLite file', async () => {
  const file = path.join(tmp(), 'jobs.db');
  const core = createJobsCore({ file, forceChild: true, ...fast });
  assert.equal(core.storeKind, 'sqlite-child');
  core.define('k', { steps: [{ name: 's', run: () => 'saved' }] });
  const r = core.start('k', {}, { title: 'Child store' }); await r.promise;
  core.close();
  let found = null;
  for (let i = 0; i < 40 && !found; i++) {
    await new Promise((res) => setTimeout(res, 100));
    const again = createJobsCore({ file, ...fast });
    found = again.get(r.id); again.close();
  }
  assert.ok(found, 'job readable after reopening');
  assert.equal(found.status, 'done');
  assert.equal(found.steps[0].out, 'saved');
});

test('define rejects unknown dependencies', () => {
  const core = createJobsCore({});
  assert.throws(() => core.define('bad', { steps: [{ name: 'a', deps: ['nope'], run: () => 1 }] }), /unknown nope/);
});

test('thermal gate: a hot GPU holds the job until it cools, then admits it', async () => {
  let temp = 88;
  const gpu = createGpuScheduler({ pollMs: 5, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))), thermal: { gateC: 80, waitS: 300, read: async () => temp } });
  const waits = [];
  const release = gpu.acquire('hot:1', { label: 'Hot render', onWait: (w) => waits.push(w.text) });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(gpu.state().holders.length, 0, 'a hot GPU does not start the job');
  assert.match(gpu.state().queue[0].text, /GPU is hot: 88 C/);
  temp = 74;
  const rel = await release;
  assert.equal(gpu.state().holders[0].owner, 'hot:1');
  assert.ok(waits.some((t) => /GPU is hot/.test(t)), 'the queue text explains the cooling wait');
  rel();
});

test('thermal gate: a GPU that stays hot starts the job after the wait timeout, flagged hot', async () => {
  const gpu = createGpuScheduler({ pollMs: 5, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))), thermal: { gateC: 80, waitS: 0.15, read: async () => 88 } });
  const rel = await gpu.acquire('hot:2', { label: 'Still hot' });
  const h = gpu.state().holders[0];
  assert.equal(h.owner, 'hot:2');
  assert.equal(h.hot, true, 'the holder is flagged hot after the wait timeout');
  rel();
});

test('loadVramEstimates exposes the thermal gate from the config', () => {
  const { loadVramEstimates } = require('../jobs-core.cjs');
  const e = loadVramEstimates();
  assert.equal(e.thermal.gateC, 80);
  assert.equal(e.thermal.waitS, 300);
});

test('a GPU step with nothing to do finishes while the GPU is held by another job', async () => {
  const sched = createGpuScheduler({ probe: async () => ({ busy: false }) });
  const hold = await sched.acquire('other', { label: 'A long render' });
  const core = createJobsCore({ gpu: sched, ...fast });
  core.define('up', { steps: [{ name: 'smooth', gpu: true, needsGpu: (c) => c.input.video, run: () => 'skipped' }, { name: 'save', run: () => 'saved' }] });
  const r = core.start('up', { video: false });
  await r.promise;
  assert.equal(core.get(r.id).status, 'done');
  assert.equal(core.get(r.id).result, 'saved');
  hold();
});
