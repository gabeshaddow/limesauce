'use strict';
// Studio generation Cancel against a mocked ComfyUI: only the job this
// generation queued is ever removed or interrupted.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createStudioJobs, cancelPrompt } = require('../studio-jobs.cjs');

function fakeComfy({ running = [], pending = [] } = {}) {
  const calls = [];
  const state = { running: [...running], pending: [...pending] };
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(url);
    const body = opts.body ? JSON.parse(opts.body) : null;
    calls.push({ method: opts.method || 'GET', path: u.pathname, body });
    if (u.pathname === '/queue' && !opts.method) {
      return { ok: true, status: 200, json: async () => ({ queue_running: state.running.map((id, i) => [i, id, {}, {}, []]), queue_pending: state.pending.map((id, i) => [i + 10, id, {}, {}, []]) }) };
    }
    if (u.pathname === '/queue' && opts.method === 'POST') {
      state.pending = state.pending.filter(id => !(body.delete || []).includes(id));
      return { ok: true, status: 200, json: async () => ({}) };
    }
    if (u.pathname === '/interrupt') return { ok: true, status: 200, json: async () => ({}) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return { fetchImpl, calls, state };
}
const posts = (calls) => calls.filter(c => c.method === 'POST');

test('a pending job of ours is removed from the queue, nothing else is touched', async () => {
  const c = fakeComfy({ running: ['my-render'], pending: ['my-next', 'ours'] });
  const jobs = createStudioJobs({ fetchImpl: c.fetchImpl, base: 'http://comfy' });
  const id = jobs.begin('job-1', { modelId: 'm', prompt: 'a room' });
  await jobs.queued(id, 'ours');
  const r = await jobs.cancel('job-1');
  assert.deepStrictEqual(r, { ok: true, state: 'removed' });
  assert.deepStrictEqual(posts(c.calls), [{ method: 'POST', path: '/queue', body: { delete: ['ours'] } }]);
  assert.deepStrictEqual(c.state.pending, ['my-next']);
  assert.strictEqual(jobs.isCancelled('job-1'), true);
});

test('our running job is interrupted with its prompt_id (targeted, never global)', async () => {
  const c = fakeComfy({ running: ['ours'], pending: ['my-next'] });
  const r = await cancelPrompt('ours', { fetchImpl: c.fetchImpl, base: 'http://comfy' });
  assert.deepStrictEqual(r, { ok: true, state: 'interrupted' });
  assert.deepStrictEqual(posts(c.calls), [{ method: 'POST', path: '/interrupt', body: { prompt_id: 'ours' } }]);
});

test('when our job is not in the queue (finished), the owner\'s running render is left alone', async () => {
  const c = fakeComfy({ running: ['my-render'], pending: ['my-next'] });
  const r = await cancelPrompt('ours', { fetchImpl: c.fetchImpl, base: 'http://comfy' });
  assert.deepStrictEqual(r, { ok: true, state: 'not-in-queue' });
  assert.deepStrictEqual(posts(c.calls), []);
});

test('cancel before ComfyUI accepted the prompt removes it the moment it is queued', async () => {
  const c = fakeComfy({ running: ['my-render'], pending: [] });
  const jobs = createStudioJobs({ fetchImpl: c.fetchImpl, base: 'http://comfy' });
  const id = jobs.begin(null, { modelId: 'm' });
  assert.match(id, /^studio-/);
  assert.deepStrictEqual(await jobs.cancel(id), { ok: true, state: 'before-queue' });
  assert.deepStrictEqual(posts(c.calls), []);
  c.state.pending.push('ours');
  assert.deepStrictEqual(await jobs.queued(id, 'ours'), { cancelled: true });
  assert.deepStrictEqual(posts(c.calls), [{ method: 'POST', path: '/queue', body: { delete: ['ours'] } }]);
});

test('unknown job ids and an offline ComfyUI give plain errors; list and end work', async () => {
  const jobs = createStudioJobs({ fetchImpl: async () => { throw new Error('ECONNREFUSED'); }, base: 'http://comfy' });
  assert.strictEqual((await jobs.cancel('nope')).ok, false);
  const id = jobs.begin('j', { modelId: 'm', modelTitle: 'Model', prompt: 'x' });
  await jobs.queued(id, 'p1');
  assert.strictEqual(jobs.list()[0].promptId, 'p1');
  const r = await jobs.cancel('j');
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /not answering/);
  assert.strictEqual(jobs.isCancelled('j'), false, 'a failed cancel keeps the job running');
  jobs.end('j');
  assert.deepStrictEqual(jobs.list(), []);
});

test('no global interrupt or queue clear anywhere in the studio cancel path', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'studio-jobs.cjs'), 'utf8');
  assert.ok(!/clear\s*:/.test(src), 'never sends {clear}');
  assert.ok(/prompt_id: promptId/.test(src));
  const lm = fs.readFileSync(path.join(__dirname, '..', 'local-models.cjs'), 'utf8');
  assert.ok(!/\/interrupt/.test(lm), 'local-models never interrupts directly');
  assert.ok(/studioJobs\.queued\(job, prompt_id\)/.test(lm), 'generate registers its prompt_id');
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.ok(/'cc:studio:cancel'/.test(main) && /'cc:studio:active'/.test(main));
});

test('a cancel pressed before the run really starts is kept when the run registers again', async () => {
  let t = 5;
  const jobs = createStudioJobs({ fetchImpl: async () => assert.fail('ComfyUI was asked'), base: 'http://comfy', now: () => t });
  const id = jobs.begin('early', { modelId: 'm' });
  assert.deepStrictEqual(await jobs.cancel(id), { ok: true, state: 'before-queue' });
  t = 9;
  jobs.begin('early', { modelId: 'm', modelTitle: 'Model', prompt: 'x' });
  assert.strictEqual(jobs.isCancelled('early'), true);
  assert.strictEqual(jobs.list()[0].startedAt, 5);
  jobs.end('early');
  jobs.begin('early');
  assert.strictEqual(jobs.isCancelled('early'), false, 'a finished run leaves nothing behind');
});

test('studioRun: Cancel while the chat model makes room stops the run, and nothing stays registered', async () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const src = main.match(/async function studioRun\([\s\S]*?\r?\n}/);
  assert.ok(src, 'main.js has studioRun');
  const studioJobs = createStudioJobs({ fetchImpl: async () => assert.fail('ComfyUI was asked'), base: 'http://comfy' });
  let free = async () => {}, ran = 0;
  const studioRun = new Function('modelBridge', 'freeChatModel', src[0] + '; return studioRun;')({ studioJobs }, () => free());
  free = () => studioJobs.cancel('j1');
  assert.deepStrictEqual(await studioRun({ jobId: 'j1' }, {}, () => { ran++; }), { ok: false, cancelled: true, error: 'Cancelled.' });
  assert.strictEqual(ran, 0);
  free = async () => {};
  assert.strictEqual(await studioRun({ jobId: 'j2' }, {}, async () => { ran++; return 'made'; }), 'made');
  assert.strictEqual(await studioRun(undefined, {}, async () => 'no id'), 'no id');
  await assert.rejects(studioRun({ jobId: 'j3' }, {}, async () => { throw new Error('bad words'); }), /bad words/);
  assert.deepStrictEqual(studioJobs.list(), []);
  for (const ch of ['cc:studio:generate', 'cc:studio:music', 'cc:studio:audio']) assert.match(main.split(/\r?\n/).find((l) => l.includes("ipcMain.handle('" + ch + "'")), /=> studioRun\(payload, /, ch);
});

test('a run keeps its whole prompt, and the second begin keeps what only the first knew', () => {
  const jobs = createStudioJobs({ base: 'http://comfy' }), prompt = 'x'.repeat(900);
  jobs.begin('a', { modelId: 'm', modelTitle: 'Model', prompt, kind: 'video', ratio: '9:16', duration: 5 });
  jobs.begin('a', { modelId: 'm', prompt, started: true });
  const { startedAt, ...j } = jobs.list()[0];
  assert.deepStrictEqual([j.prompt, j.modelTitle, j.kind, j.ratio, j.duration], [prompt, 'Model', 'video', '9:16', 5]);
  assert.strictEqual('onCancel' in j, false, 'only plain facts go to the pages');
});

test('a cancelled run the engine never took over is reported once; one it took over logs itself', async () => {
  const seen = []; let told = 0;
  const jobs = createStudioJobs({ base: 'http://comfy', fetchImpl: async () => assert.fail('ComfyUI was asked'), onUnstarted: (j) => seen.push(j.jobId) });
  for (const [id, started] of [['wait', false], ['engine', true], ['fine', false]]) {
    jobs.begin(id, { modelId: 'm', onCancel: () => { told++; } });
    if (started) jobs.begin(id, { modelId: 'm', started: true });
    if (id !== 'fine') await jobs.cancel(id);
    jobs.end(id); jobs.end(id);
  }
  assert.deepStrictEqual(seen, ['wait']);
  assert.strictEqual(told, 2, 'whoever started it hears about the cancel');
});
