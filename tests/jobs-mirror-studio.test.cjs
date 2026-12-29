'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { studioGenAdapter } = require('../jobs-mirror.cjs');

test('running Creative Studio generation maps to a cancellable Activity job', async () => {
  const calls = [];
  const ad = studioGenAdapter({ bridge: { cancelJob: (id) => { calls.push(id); return { ok: true }; } } });
  const m = ad.map({ jobId: 'studio-abc', promptId: 'p1', modelTitle: 'Wan 2.2 Animate', prompt: 'Replace the person', startedAt: 1760000000000, cancelling: false });
  assert.equal(m.job.id, 'studio-abc');
  assert.equal(m.job.status, 'running');
  assert.match(m.job.title, /Wan 2.2 Animate/);
  assert.equal(m.steps[0].state, 'running');
  assert.equal(m.job.stage, 'Rendering in ComfyUI');
  assert.deepEqual(await ad.cancel('studio-abc'), { ok: true });
  assert.deepEqual(calls, ['studio-abc']);
  assert.equal(ad.map({ jobId: 'x', cancelling: true, startedAt: 1 }).job.stage, 'Cancelling...');
});
