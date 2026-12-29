'use strict';
// "Is it working?": what rests is not a fault, the chat line names what really answers, Fix it for me waits for real
// answers, and the post scheduler starts by itself. Everything here is fake: no service is started or stopped.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const H = require('../health-check.cjs');
const SC = require('../service-control.cjs');
const { createLlmRoute } = require('../llm-route.cjs');
const { createClipsJobs } = require('../clips-jobs.cjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hfix-'));
const refused = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
const json = (status, j) => ({ ok: status < 400, status, json: async () => j });

/** A PC in a box: `up` holds the ports that answer; start-services brings its own port up after `boot` looks. */
function pc({ up = new Set(), boot = 2, services = ['router', 'llm', 'gateway', 'postiz'], models = [{ name: 'helper:9b', tools: true }], starts = true, ...more } = {}) {
  const dir = tmp(), ps1 = path.join(dir, 'start-services.ps1'); fs.writeFileSync(ps1, '#');
  fs.mkdirSync(path.join(dir, 'apps', 'openshorts'), { recursive: true }); fs.writeFileSync(path.join(dir, 'apps', 'openshorts', 'launch-local.py'), '');
  const calls = [], soon = new Map(), sent = [], PORT = { wsl: 4007, openshorts: 18744, backup: 18435 };
  const fetchImpl = async (u) => { const p = Number(new URL(u).port); if (soon.has(p)) { const n = soon.get(p) - 1; if (n <= 0) { soon.delete(p); up.add(p); } else soon.set(p, n); } if (!up.has(p)) throw refused(); return json(200, {}); };
  const exec = async (file, args) => { calls.push([path.basename(file), ...args]); if (args.includes('-Only')) { const o = args.at(-1); if (starts) soon.set(PORT[o], boot); return { code: 0, stdout: o + ' started (1)', stderr: '' }; } return { code: 0, stdout: 'Gateway process running (PID: 7)', stderr: '' }; };
  const hc = H.createHealthCheck({ P: { MODELS_ROOT: tmp(), COMFY_ROOT: tmp(), AGENT_APPS: path.join(dir, 'apps') }, configDir: tmp(), rendererDir: tmp(), fetchImpl, exec, startServicesPs1: ps1, services, sleep: async () => {},
    ollama: { base: 'http://127.0.0.1:11434', models: async () => models, loaded: async () => [] }, ollamaExe: path.join(dir, 'none.exe'), nvidiaImpl: async () => ({ totalMb: 32000, freeMb: 20000, util: 1 }), diskImpl: () => 300, drives: ['C:/'],
    engine: { look: async () => ({ state: 'ours' }), startComfy: async () => ({ ok: true }) }, onChange: (v) => sent.push(v), ...more });
  const by = async () => Object.fromEntries((await hc.run()).items.map((i) => [i.id, i]));
  return { hc, by, calls, sent, up, ps1, fetchImpl, exec, only: () => calls.filter((c) => c.includes('-Only')).map((c) => c.at(-1)) };
}

test('the retired router is never a fault: the chat line names the Ollama model, and nobody asks :18434', async () => {
  const p = pc({ up: new Set([4007, 37831]) }); const by = await p.by();
  assert.equal(by.chat.status, 'ok'); assert.match(by.chat.text, /^Ready\. Helper 9B/i); assert.match(by.chat.tech, /11434, helper:9b/);
  assert.equal(by.router, undefined); assert.equal(by.llm, undefined);
  assert.equal(Object.values(by).some((i) => /18434/.test(JSON.stringify(i))), false);
  // An empty router that still listens has no model, so it does not answer for the chat.
  const empty = pc({ up: new Set([18434]), models: null }); const e = await empty.by();
  assert.equal(e.chat.state, 'missing'); assert.deepEqual(e.chat.fix, { kind: 'chat-setup', label: 'Set up chat' });
});

test('a router that really serves a model counts only when Ollama has none', async () => {
  const route = (by) => ({ answering: async () => ({ up: true, by, id: 'Big-27B', label: 'Big-27B', inMemory: true, ollamaUp: false }) });
  assert.match((await pc({ route: route('router') }).by()).chat.tech, /18434, Big-27B/);
  assert.equal((await pc({ route: route('router') }).by()).chat.status, 'ok');
});

test('Ollama installed but off is broken and can be fixed; an online model is fine', async () => {
  const exe = path.join(tmp(), 'ollama.exe'); fs.writeFileSync(exe, '');
  let models = null; const started = [];
  const p = pc({ ollama: { base: 'http://127.0.0.1:11434', models: async () => models, loaded: async () => [] }, ollamaExe: exe, startOllama: async (f) => { started.push(f); models = [{ name: 'a:1b', tools: true }]; } });
  assert.equal((await p.by()).chat.status, 'bad');
  assert.equal((await p.hc.fix('chat')).ok, true); assert.deepEqual(started, [exe]); assert.equal(p.hc.last().items.find((i) => i.id === 'chat').status, 'ok');
  const online = await pc({ models: null, chatNow: async () => ({ ready: true, online: true, label: 'GPT 6 Sol', model: 'gpt-6-sol' }) }).by();
  assert.equal(online.chat.status, 'ok'); assert.match(online.chat.text, /GPT 6 Sol answers online/);
});

test('the chat line names the model in the top bar, and a fix that only went half way is not called done', async () => {
  const two = [{ name: 'first:1b', tools: true }, { name: 'second:2b', tools: true }];
  const p = pc({ models: two, chatNow: async () => ({ ready: true, online: false, label: 'Second 2B', model: 'second:2b' }) });
  assert.match((await p.by()).chat.tech, /second:2b/);
  // Ollama starts but has no model yet.
  const exe = path.join(tmp(), 'ollama.exe'); fs.writeFileSync(exe, ''); let models = null;
  const e = pc({ up: new Set([4007, 37831]), ollama: { base: 'http://127.0.0.1:11434', models: async () => models, loaded: async () => [] }, ollamaExe: exe, startOllama: async () => { models = []; } });
  await e.hc.run(); const r = await e.hc.fixAll();
  assert.deepEqual([r.ok, r.fixed, r.failed.map((f) => f.name)], [false, [], ['Chat']]); assert.equal(e.hc.last().items.find((i) => i.id === 'chat').state, 'missing');
});

test('resting helpers are fine and not started by Fix it for me; without a starter the line does not promise one', async () => {
  const p = pc({ up: new Set([4007, 37831]) }); const by = await p.by();
  for (const id of ['openshorts', 'backup-llm']) { assert.deepEqual([by[id].status, by[id].state], ['ok', 'resting'], id); assert.match(by[id].text, /Starts by itself/); assert.doesNotMatch(by[id].text, /\d{4}/); }
  assert.deepEqual(await p.hc.fixAll(), { ok: true, fixed: [], failed: [] }); assert.deepEqual(p.only(), []);
  const none = await pc({ up: new Set([4007]), startServicesPs1: path.join(tmp(), 'none.ps1') }).by();
  assert.equal(none.openshorts.state, 'missing'); assert.doesNotMatch(none.openshorts.text, /Starts by itself/); assert.equal(none.openshorts.fix, null);
});

test('Fix it for me does every fix at once, waits for a real answer and shows each step', async () => {
  let siqUp = false; const p = pc({ boot: 4, siq: { ensure: async () => { siqUp = true; p.up.add(37831); } } });
  await p.hc.run();
  const [a, b] = await Promise.all([p.hc.fixAll(), p.hc.fixAll()]);
  assert.deepEqual(a, b, 'pressed twice is one run'); assert.equal(siqUp, true);
  assert.deepEqual(a, { ok: true, fixed: ['YouTube helper', 'Post scheduler'], failed: [] });
  assert.deepEqual(p.only(), ['wsl']);
  const mid = p.sent.find((v) => v.work.postiz && v.work.postiz.state === 'working');
  assert.equal(mid.items.find((i) => i.id === 'postiz').state, 'starting');
  const end = p.hc.last(); assert.equal(end.work.postiz.state, 'done'); assert.equal(end.items.find((i) => i.id === 'postiz').status, 'ok');
  assert.equal(p.calls.some((c) => c.some((x) => /stop|kill|delete/i.test(String(x)))), false);
});

test('a fix that did not work says so and keeps the line broken', async () => {
  const p = pc({ up: new Set([37831]), starts: false }); await p.hc.run();
  const r = await p.hc.fixAll();
  assert.equal(r.ok, false); assert.equal(r.failed[0].name, 'Post scheduler'); assert.match(r.failed[0].error, /does not answer yet/);
  const v = p.hc.last(); assert.equal(v.work.postiz.state, 'failed'); assert.equal(v.items.find((i) => i.id === 'postiz').status, 'bad');
});

test('Discord refusing the bot: plain words, the steps, and no promise that the app can fix it', async () => {
  const p = pc({ up: new Set([4007, 37831]), phoneTrouble: () => ({ text: 'Discord does not let the bot post in the channel for Failed updates.', channels: ['the channel for Failed updates'], how: 'x' }) });
  const g = (await p.by()).gateway;
  assert.equal(g.status, 'warn'); assert.match(g.text, /Only you can change that, in Discord\./); assert.equal(g.steps.length, 4); assert.match(g.steps[2], /View Channel, Send Messages and Attach Files/);
  assert.equal(g.fix.page, 'settings:notifications'); assert.match(g.tech, /process 7/); assert.doesNotMatch(g.text, /process/);
  assert.deepEqual((await p.hc.fixAll()).fixed, []);
});

test('post scheduler: started after launch when it is down, at most three tries, never without the pack', async () => {
  const p = pc(); await p.hc.run(); assert.deepEqual(await p.hc.keepScheduler(), { ok: true, tries: 1 }); assert.deepEqual(p.only(), ['wsl']);
  assert.deepEqual(await p.hc.keepScheduler(), { ok: true, tries: 0 }); assert.deepEqual(p.only(), ['wsl'], 'already on: nothing is started');
  const dead = pc({ starts: false }); assert.deepEqual(await dead.hc.keepScheduler(), { ok: false, tries: 3 }); assert.deepEqual(dead.only(), ['wsl', 'wsl', 'wsl']);
  let seen = null; const slow = pc({ starts: false, sleep: async (ms) => { if (ms === 60000) seen = slow.hc.last().items.find((i) => i.id === 'postiz'); } }); await slow.hc.run(); await slow.hc.keepScheduler();
  assert.deepEqual([seen.status, !!seen.fix], ['bad', true], 'between tries it is shown as off, with its button');
  const other = pc({ services: [] }); assert.equal((await other.hc.keepScheduler()).skipped, true); assert.deepEqual(other.only(), []);
  assert.equal((await other.by()).postiz, undefined);
});

test('registerHealthIpc starts the scheduler only when autoStart is on; tests and --fresh copies never do', async () => {
  for (const autoStart of [true, false]) {
    const p = pc({ up: new Set([37831]) }); let handler;
    H.registerHealthIpc({ ipcMain: { handle: (_n, f) => { handler = f; } }, isLocked: () => false, lockedReply: () => ({ ok: false }), delayMs: 1, autoStart, P: { MODELS_ROOT: tmp(), COMFY_ROOT: tmp() }, configDir: tmp(), rendererDir: tmp(), fetchImpl: p.fetchImpl, exec: p.exec, startServicesPs1: p.ps1, services: ['postiz'], sleep: async () => {}, ollama: { base: '', models: async () => null, loaded: async () => [] }, ollamaExe: 'none', engine: { look: async () => ({ state: 'ours' }) }, nvidiaImpl: async () => null, diskImpl: () => 100, drives: ['C:/'] });
    await new Promise((r) => setTimeout(r, 120));
    assert.deepEqual(p.only(), autoStart ? ['wsl'] : []);
    assert.equal((await handler({}, 'last')).ok, true); assert.equal((await handler({}, 'fixAll')).ok, true);
  }
  assert.equal(SC.quietStarts({}, ['app']), true);
  for (const [env, argv] of [[{ CC_NO_FIND: '1' }, []], [{ CC_NOTIFY: 'off' }, []], [{ CC_PROOF: '1' }, []], [{ NODE_TEST_CONTEXT: 'x' }, []], [{}, ['app', '--fresh=C:/t']]]) assert.equal(SC.quietStarts(env, argv), false);
});

test('on demand: one start for all callers, waits for the answer, rests after a failure, never doubles a busy one', async () => {
  const p = pc({ boot: 3 }); const mk = (o = {}) => SC.createOnDemand({ ps1: p.ps1, run: p.exec, fetchImpl: p.fetchImpl, sleep: async () => {}, ...o });
  const od = mk(); const r = await Promise.all([od.ensure('openshorts'), od.ensure('openshorts')]);
  assert.deepEqual(r, [{ ok: true, started: true }, { ok: true, started: true }]); assert.deepEqual(p.only(), ['openshorts']);
  assert.deepEqual(await od.ensure('openshorts'), { ok: true });
  let runs = 0, t = 0; const bad = SC.createOnDemand({ ps1: p.ps1, run: async () => { runs++; return { code: 0, stdout: 'backup llm: llama-server or model file missing' }; }, fetchImpl: async () => { throw refused(); }, sleep: async () => {}, now: () => t });
  assert.equal((await bad.ensure('backup')).ok, false); assert.equal((await bad.ensure('backup')).ok, false); assert.equal(runs, 1); t = 61000; await bad.ensure('backup'); assert.equal(runs, 2);
  let n = 0; const loading = mk({ run: async () => { throw new Error('must not start a second one'); }, fetchImpl: async () => json(++n < 3 ? 503 : 200, {}) }); assert.equal((await loading.ensure('backup')).ok, true);
  assert.equal((await mk({ ps1: 'none.ps1', fetchImpl: async () => { throw refused(); } }).ensure('backup')).ok, false);
});

test('chat: the backup starts only when Ollama cannot answer', async () => {
  let up = false; const asked = [], said = [];
  const starter = { ensure: async (id) => { asked.push(id); up = true; return { ok: true }; } };
  const fetchImpl = async (u) => { if (/18435/.test(u) && up) return json(200, {}); throw refused(); };
  const make = (models) => createLlmRoute({ serverJson: path.join(tmp(), 'none.json'), fetchImpl, env: {}, starter, picked: () => null, freeMb: async () => null, ollama: { base: 'http://o', models: async () => models, loaded: async () => [{ name: 'a:1b' }] } });
  assert.equal((await make([{ name: 'a:1b', tools: true }]).pick()).target, 'ollama'); assert.deepEqual(asked, []);
  const a = await make(null).answering(); assert.deepEqual([a.up, a.by], [false, null]); assert.deepEqual(asked, [], 'looking starts nothing');
  assert.equal((await make(null).pick({ onWait: (t) => said.push(t) })).backup, true); assert.deepEqual(asked, ['backup']); assert.equal(said[0], 'Starting the backup chat model');
  up = false; await assert.rejects(createLlmRoute({ serverJson: 'none', fetchImpl, env: {}, starter: { ensure: async () => ({ ok: false }) }, ollama: { models: async () => null } }).pick(), /No chat model is running/);
});

test('old clips: OpenShorts starts when a job needs it, then the job is sent once', async () => {
  let up = false; const posts = [], woke = [];
  const fetchImpl = async (u, o) => { if (!up) throw refused(); posts.push([o.method, u]); return json(200, { job_id: 'J1' }); };
  const jobs = createClipsJobs({ dataDir: tmp(), outputRoot: tmp(), fetchImpl, intervalMs: 1e6, starter: { ensure: async (id) => { woke.push(id); up = true; return { ok: true }; } } });
  const r = jobs.start({ url: 'https://youtu.be/a' }); await r.done;
  assert.deepEqual(woke, ['openshorts']); assert.equal(posts.length, 1); assert.equal(jobs.list()[0].status, 'queued');
  up = false; jobs.stop(); jobs.resume(); await jobs.pollOnce(); assert.deepEqual(woke, ['openshorts', 'openshorts'], 'an old job that is watched wakes it too'); jobs.stop();
  const off = createClipsJobs({ dataDir: tmp(), outputRoot: tmp(), fetchImpl: async () => { throw refused(); }, starter: { ensure: async () => ({ ok: false }) } });
  const o = off.start({ url: 'https://youtu.be/a' }); await o.done; assert.match(off.list()[0].error, /not answering/);
  // An old job that is only watched gives up after 3 failed starts; the same failure told twice is one try.
  up = true; let tries = 0, told = null; const w = createClipsJobs({ dataDir: tmp(), outputRoot: tmp(), fetchImpl, intervalMs: 1e6, starter: { ensure: async () => { tries++; return tries % 2 ? (told = { ok: false }) : told; } } });
  await w.start({ url: 'https://youtu.be/a' }).done; up = false; for (let i = 0; i < 12; i++) await w.pollOnce(); w.stop(); assert.equal(tries, 5);
  let calls = 0; const slow = createClipsJobs({ dataDir: tmp(), outputRoot: tmp(), fetchImpl: async () => { calls++; throw new TypeError('fetch failed'); }, starter: { ensure: async () => { throw new Error('must not start'); } } });
  await slow.start({ url: 'https://youtu.be/a' }).done; assert.equal(calls, 1, 'a request that broke half way is never sent twice');
});
