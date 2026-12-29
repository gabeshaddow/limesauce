// Clips on jobs-core + the control room IPC (gated, Restart = start-services.ps1, cron via hermes CLI).
// Run: "/c/Program Files/nodejs/node.exe" --test tests/jobs-adapters.test.cjs
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createJobsCore, createGpuScheduler } = require('../jobs-core.cjs');
const JA = require('../jobs-adapters.cjs');
const O = require('../media-kit.cjs');

test('Clips: OpenShorts stages become steps, the failed stage is marked, retry only from Send (honest note)', async () => {
  const retried = [];
  const clipsJobs = { list: () => jobs, retry: (id) => { retried.push(id); return { ok: true, id: 'new1' }; }, cancel: () => ({ ok: true }) };
  const jobs = [{ id: 'c1', status: 'processing', stage: 'Transcribing', detail: '40%', label: 'https://youtu.be/x', lastLines: ['Transcribing 40%'], createdAt: Date.now(), updatedAt: Date.now(), clips: [] }];
  const core = createJobsCore({});
  const push = JA.attach(core, 'clips', JA.clipsAdapter({ clipsJobs }), { list: () => jobs });
  let j = core.get('clips:c1');
  assert.deepEqual(j.steps.map((s) => s.state), ['done', 'done', 'done', 'running', 'pending', 'pending', 'pending']);
  assert.equal(j.steps[3].detail, '40%');
  assert.deepEqual(j.steps[3].log, ['Transcribing 40%']);
  jobs[0] = { ...jobs[0], status: 'failed', stage: 'Failed', error: 'CUDA out of memory' };
  push(jobs);
  j = core.get('clips:c1');
  assert.equal(j.status, 'error');
  assert.equal(j.steps[3].state, 'error');
  assert.equal(j.steps[3].detail, 'CUDA out of memory');
  assert.deepEqual(core.retryPoints('clips:c1'), ['send']);
  const r = await core.retryFrom('clips:c1', 'send');
  assert.match(r.note, /cannot pick up half way/);
  assert.deepEqual(retried, ['c1']);
});

test('control room IPC: locked replies, cron actions allowlisted, Restart starts our ComfyUI and lets start-services.ps1 start the rest', async () => {
  const handlers = {};
  const execCalls = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-ipc-'));
  const ps1 = path.join(dir, 'start-services.ps1'); fs.writeFileSync(ps1, '# stub');
  let locked = true;
  const actCalls = []; let started = 0;
  const { registerJobsIpc } = require('../jobs-ipc.cjs');
  const core = registerJobsIpc({
    ipcMain: { handle: (n, f) => { handlers[n] = f; } }, getWin: () => null, isLocked: () => locked, lockedReply: () => ({ ok: false, locked: true }),
    dataDir: dir, P: null, startServicesPs1: ps1,
    automations: { act: async (id, a) => { actCalls.push([id, a]); return { ok: true }; } },
    engine: { startComfy: async () => { started++; return { ok: true, ready: false }; }, restartComfy: async () => ({ ok: true }) },
    exec: async (file, args) => { execCalls.push([file, ...args]); return { code: 0, stdout: args.includes('wsl') ? 'wsl keepalive started (123)\r\n' : '', stderr: '' }; },
    fetchImpl: async () => { throw new Error('offline'); },
  });
  for (const n of ['cc:jobs', 'cc:control:cron', 'cc:control:health', 'cc:control:restart']) assert.deepEqual(await handlers[n]({}, 'list'), { ok: false, locked: true }, n + ' is gated');
  locked = false;
  assert.equal((await handlers['cc:jobs']({}, 'drop-table')).error, 'unknown op');
  await handlers['cc:control:cron']({}, 'abc123', 'pause');
  assert.deepEqual(actCalls, [['abc123', 'pause']]);
  const r = await handlers['cc:control:restart']({});
  assert.equal(r.ok, true);
  assert.deepEqual(r.lines, ['ComfyUI is starting', 'wsl keepalive started (123)']);
  assert.equal(started, 1);
  assert.deepEqual(execCalls.map((c) => c.slice(0, -1)), execCalls.map(() => ['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-Only']));
  assert.deepEqual(execCalls.map((c) => c.at(-1)), ['wsl'], 'never the script\'s own ComfyUI on the default port, and what rests is left to rest');
  assert.ok(!execCalls.some((c) => c.at(-1) === 'mc'), 'never opens the old CommandCenter app as a second studio');
  assert.ok(!execCalls.flat().some((a) => /RestartMC|18434|taskkill|Stop-Process/i.test(a)), 'Restart never stops the app, the router or a render');
  const h = await handlers['cc:control:health']({});
  assert.equal(h.ok, true);
  assert.ok(!h.services.some((s) => s.id === 'router'), 'the retired router is not a service'); assert.deepEqual([h.brain], [null]);
  assert.ok(h.services.every((s) => s.up === false), 'offline services read as down, not as an error');
  assert.ok(!JSON.stringify(h).includes('api_key'), 'no keys in the health reply');
  core.close();
});
