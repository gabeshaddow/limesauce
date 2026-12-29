'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createComfyHygiene } = require('../comfy-hygiene.cjs');
const { createGpuScheduler } = require('../jobs-core.cjs');

// A fake ComfyUI: records /free calls, reports its queue.
function fakeComfy({ queue = { queue_running: [], queue_pending: [] } } = {}) {
  const calls = [];
  const fetchImpl = async (url, o = {}) => {
    calls.push([new URL(url).pathname, o.method || 'GET']);
    if (url.endsWith('/queue')) return { ok: true, json: async () => queue };
    return { ok: true, json: async () => ({}) };
  };
  return { calls, fetchImpl, frees: () => calls.filter(([p]) => p === '/free').length };
}

test('frees VRAM only when switching to or from a heavy engine', async () => {
  const c = fakeComfy();
  const h = createComfyHygiene({ fetchImpl: c.fetchImpl, settings: { heavyGb: 16 } });
  await h.beforeComfy({ engine: 'wan14b', gb: 20 });
  assert.equal(c.frees(), 0, 'first job: nothing to free');
  await h.beforeComfy({ engine: 'wan14b', gb: 20 });
  assert.equal(c.frees(), 0, 'same engine keeps its models');
  await h.beforeComfy({ engine: 'esrgan-4x', gb: 5 });
  assert.equal(c.frees(), 1, 'heavy -> light frees');
  await h.beforeComfy({ engine: 'image-sdxl', gb: 9 });
  assert.equal(c.frees(), 1, 'light -> light does not');
  await h.beforeComfy({ engine: 'h3', gb: 30 });
  assert.equal(c.frees(), 2, 'light -> heavy frees');
});

test('restarts a bloated ComfyUI only after N jobs and only when everything is idle', async () => {
  const c = fakeComfy();
  let idle = false, restarts = 0, held = 12 * 1024;
  const h = createComfyHygiene({ fetchImpl: c.fetchImpl, settings: { restartAfterJobs: 3, bloatGb: 8 }, heldMb: async () => held, gpuIdle: async () => idle, restart: async () => { restarts++; return { ok: true }; } });
  await h.afterComfy(); await h.afterComfy();
  assert.equal(restarts, 0, 'not before 3 jobs');
  await h.afterComfy();
  assert.equal(restarts, 0, 'our queue is busy: no restart');
  idle = true;
  await h.afterComfy();
  assert.equal(restarts, 1, 'idle and 12 GB held after /free: restart');
  assert.equal(h.state().jobsSinceClean, 0);
  assert.equal(h.state().history.at(-1).what, 'restart');
});

test('never restarts while ComfyUI has its own queue, and a clean card resets the count', async () => {
  const busyComfy = fakeComfy({ queue: { queue_running: [['x']], queue_pending: [] } });
  let restarts = 0;
  const h = createComfyHygiene({ fetchImpl: busyComfy.fetchImpl, settings: { restartAfterJobs: 1 }, heldMb: async () => 20 * 1024, gpuIdle: async () => true, restart: async () => { restarts++; return { ok: true }; } });
  await h.afterComfy();
  assert.equal(restarts, 0, "the owner's own ComfyUI prompt is running");

  const c = fakeComfy();
  const clean = createComfyHygiene({ fetchImpl: c.fetchImpl, settings: { restartAfterJobs: 1, bloatGb: 8 }, heldMb: async () => 2 * 1024, gpuIdle: async () => true, restart: async () => { restarts++; return { ok: true }; } });
  await clean.afterComfy();
  assert.equal(restarts, 0);
  assert.equal(clean.state().history.at(-1).what, 'clean');
  assert.equal(clean.state().jobsSinceClean, 0);
});

test('disabled hygiene does nothing', async () => {
  const c = fakeComfy();
  const h = createComfyHygiene({ fetchImpl: c.fetchImpl, settings: { enabled: false, restartAfterJobs: 1 }, gpuIdle: async () => true, restart: async () => { throw new Error('must not run'); } });
  await h.beforeComfy({ engine: 'a', gb: 30 }); await h.beforeComfy({ engine: 'b', gb: 30 }); await h.afterComfy();
  assert.equal(c.calls.length, 0);
});

test('scheduler: hygiene runs inside the ComfyUI slot and after release; non-ComfyUI work skips it', async () => {
  const seen = [];
  const hygiene = { beforeComfy: async (o) => { seen.push(['before', o.engine]); }, afterComfy: async () => { seen.push(['after']); } };
  const gpu = createGpuScheduler({ hygiene, sleep: async () => {} });
  const r1 = await gpu.acquire('a', { comfy: true, vramGb: 20, engine: 'wan14b' });
  assert.deepEqual(gpu.state().holders.map((x) => x.owner), ['a'], 'slot held while hygiene ran');
  r1();
  const r2 = await gpu.acquire('b', { comfy: false, vramGb: 5, engine: 'whisperx' });
  r2();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(seen, [['before', 'wan14b'], ['after']]);
  assert.equal(gpu.idle(), true);
});
