'use strict';
// The GPU probe every jobs-core GPU step waits on: ComfyUI's queue, and the card itself when ComfyUI does not answer.
const test = require('node:test');
const assert = require('node:assert/strict');
const { comfyProbe } = require('../jobs-ipc.cjs');
const down = async () => { throw new Error('ECONNREFUSED'); };
const q = (running, pending) => async () => ({ json: async () => ({ queue_running: Array(running).fill([0]), queue_pending: Array(pending).fill([0]) }) });

test('queued ComfyUI work is busy, an empty queue is free', async () => {
  assert.deepEqual(await comfyProbe(q(1, 2), { smi: async () => 0 })(), { busy: true, reasons: ['ComfyUI has 3 jobs queued'] });
  assert.equal((await comfyProbe(q(0, 0), { smi: async () => 99 })()).busy, false);
});

test('ComfyUI not answering: busy when the card is loaded, free when it is idle or unknown', async () => {
  assert.equal((await comfyProbe(down, { smi: async () => 97, owners: async () => [{ owner: 'ComfyUI', kind: 'comfyui' }] })()).busy, true);
  assert.match((await comfyProbe(down, { smi: async () => 97, owners: async () => [{ owner: 'ComfyUI', kind: 'comfyui' }] })()).reasons[0], /not answering and the GPU is 97% busy, used by ComfyUI/);
  assert.equal((await comfyProbe(down, { smi: async () => 3 })()).busy, false);
  assert.equal((await comfyProbe(down, { smi: async () => null })()).busy, false);
});
