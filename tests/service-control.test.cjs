'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createServiceControl, stopScript } = require('../service-control.cjs');

const okRun = (log) => async (cmd, args) => { log.push(args); return { code: 0, stdout: 'done\n', stderr: '' }; };

test('decorate: Live / Off / Starting, and controls only where they are safe', async () => {
  const log = []; let t = 0;
  let fail = null;
  const engine = { startComfy: async ({ onFail }) => { fail = onFail; return { ok: true, ready: false }; } };
  const s = createServiceControl({ ps1: 'x.ps1', run: okRun(log), now: () => t, engine });
  const list = [{ id: 'comfyui', up: false }, { id: 'router', up: true }, { id: 'openshorts', up: true }];
  const d0 = s.decorate(list);
  assert.deepEqual(d0.map(x => x.state), ['off', 'live', 'live']);
  assert.deepEqual(d0[0].can, { start: true, stop: false, restart: false });
  assert.deepEqual(d0[1].can, { start: false, stop: false, restart: false });
  assert.deepEqual(d0[2].can, { start: false, stop: true, restart: true });
  assert.equal((await s.start('comfyui')).ok, true);
  assert.equal(log.length, 0, 'ComfyUI starts through the app, not start-services.ps1');
  assert.equal(s.decorate(list)[0].state, 'starting');
  assert.equal(s.decorate(list)[0].can.start, false);
  t = 4 * 60 * 1000; // gave up waiting: back to Off so Start shows again
  assert.equal(s.decorate(list)[0].state, 'off');
  assert.equal((await s.start('router')).ok, false);
  await s.start('comfyui'); fail({ ok: false, error: 'x' });
  assert.equal(s.decorate(list)[0].state, 'off', 'a start that failed later does not stay on Starting');
  await s.start('openshorts');
  assert.deepEqual(log[0].slice(-3), ['x.ps1', '-Only', 'openshorts']);
});

test('stop is refused while a job runs and only touches the service ports', async () => {
  const log = []; let busy = true, stops = 0;
  const s = createServiceControl({ ps1: 'x.ps1', run: okRun(log), busy: () => busy, engine: { stopComfy: async () => { stops++; return { ok: true, stopped: 1 }; } } });
  assert.match((await s.stop('comfyui')).error, /job is running/);
  assert.deepEqual([log.length, stops], [0, 0]);
  busy = false;
  assert.deepEqual((await s.stop('comfyui')).lines, ['ComfyUI stopped']);
  assert.deepEqual([log.length, stops], [0, 1], 'ComfyUI is never stopped by its port');
  assert.equal((await s.stop('openshorts')).ok, true);
  assert.match(log[0].join(' '), /@\(18744,18745\)/);
  assert.equal((await s.stop('postiz')).ok, false);
  assert.match(stopScript([18435, 'x', -1]), /@\(18435\)/);
});

test('stopping an engine that was only getting ready says the start was cancelled', async () => {
  const s = createServiceControl({ ps1: 'x.ps1', run: okRun([]), engine: { stopComfy: async () => ({ ok: true, stopped: 0, cancelledStart: true }) } });
  assert.deepEqual((await s.stop('comfyui')).lines, ['ComfyUI start was cancelled']);
});
