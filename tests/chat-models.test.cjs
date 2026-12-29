'use strict';
const test = require('node:test'), assert = require('node:assert'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createChatModels, localLabel, DEFAULT_LOCAL } = require('../chat-models.cjs');
const { createOllama } = require('../ollama.cjs');
const { createLlmRoute } = require('../llm-route.cjs');
const { createSharedGuard } = require('../llm-guard.cjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cm-'));
const oll = (names = ['a:1', DEFAULT_LOCAL], inMem = []) => ({ base: 'http://o', models: async () => names && names.map((name) => ({ name, bytes: 1e9, params: '26B', tools: name !== 'a:1', vision: false })), loaded: async () => inMem.map((name) => ({ name, vramMb: 20000 })) });

test('the choice is kept, tells the pages, and the last local model stays for tools that never go online', async () => {
  const file = path.join(tmp(), 'chat-model.json'), seen = [];
  const m = createChatModels({ file, ollama: oll(), codexReady: () => true, claudeKey: () => false }); m.onChange((c) => seen.push(c.id));
  assert.equal(m.get().id, 'local:' + DEFAULT_LOCAL); assert.equal(m.get().online, false);
  assert.equal((await m.set('local:a:1')).ok, true);
  assert.equal((await m.set('claude:claude-haiku-5-5')).ok, true);
  assert.deepEqual(seen, ['local:a:1', 'claude:claude-haiku-5-5']);
  const again = createChatModels({ file, ollama: oll() });
  assert.deepEqual([again.get().id, again.localModel(), again.cloudModel('claude'), again.get().online], ['claude:claude-haiku-5-5', 'a:1', 'claude-haiku-5-5', true]);
  for (const bad of ['local:nope', 'claude:made-up', 'grok:x', '', null]) assert.equal((await m.set(bad)).ok, false, String(bad));
});
test('the list says what each choice costs, needs and sends', async () => {
  const g = (await createChatModels({ file: path.join(tmp(), 'c.json'), ollama: oll(undefined, [DEFAULT_LOCAL]), codexReady: () => false, claudeKey: () => true }).list()).groups;
  assert.deepEqual(g[0].models.map((x) => x.state), ['ready', 'loaded']); assert.match(g[0].note, /Nothing leaves this PC/);
  assert.equal(g[1].ready, false); assert.match(g[1].note, /your own OpenAI key, paid per message/); assert.match(g[2].note, /paid per message/);
  assert.deepEqual([g[3].id, g[3].ready, g[3].models[0].state], ['gemini', false, 'off']); assert.match(g[3].note, /your own Google key/);
  assert.equal(localLabel(DEFAULT_LOCAL), 'Qwen4 35B A3B'); assert.equal(localLabel('gemma4:26b'), 'Gemma 4 26B');
});
test('with a key of their own, Gemini and ChatGPT can be picked, and their lists come from the makers', async () => {
  const asked = [], cloud = { models: (w) => (w === 'gemini' ? ['gemini-9-flash'] : ['gpt-9-sol']), refresh: async (w) => { asked.push(w); return { ok: true }; } };
  const c = createChatModels({ file: path.join(tmp(), 'c.json'), ollama: oll(undefined, []), geminiKey: () => true, openaiKey: () => true, cloud });
  const g = (await c.list()).groups; assert.deepEqual(asked.sort(), ['gemini', 'openai']); assert.deepEqual([g[1].models[0].id, g[1].paid, g[3].models[0].label], ['chatgpt:gpt-9-sol', true, 'Gemini 9 Flash']);
  assert.equal((await c.set('gemini:gemini-9-flash')).ok, true); assert.deepEqual([(await c.now()).kind, (await c.now()).ready, c.get().online], ['gemini', true, true]);
  assert.equal((await c.set('gemini:made-up')).ok, false);
});
test('a local question goes to the picked model, and waits for a render instead of loading on top of it', async () => {
  let busy = 2; const waits = [], freed = [];
  const fetchImpl = async (u) => { if (/\/queue$/.test(u)) return { ok: true, json: async () => ({ queue_running: busy-- > 0 ? [1] : [], queue_pending: [] }) }; if (/\/free$/.test(u)) { freed.push(u); return { ok: true }; } throw new Error('ECONNREFUSED ' + u); };
  const mk = (over) => createLlmRoute({ serverJson: 'none', fetchImpl, env: {}, picked: () => 'a:1', sleep: async () => {}, freeMb: async () => 8000, ollama: oll(), ...over });
  const r = await mk().pick({ onWait: (t) => waits.push(t) });
  assert.deepEqual([r.model, r.target, r.extra.reasoning_effort], ['a:1', 'ollama', 'none']);
  assert.deepEqual(waits, ['Waiting for the render to finish', '']); assert.equal(freed.length, 1, 'an idle ComfyUI gives its memory back');
  busy = 99; assert.equal((await mk({ ollama: oll(undefined, ['a:1']) }).pick()).model, 'a:1', 'already in memory: answers at once');
  await assert.rejects(mk().pick({ signal: { aborted: true } }), /Stopped/);
  await assert.rejects(mk().pick({ model: 'gone:1' }), /not on this PC any more/);
  await assert.rejects(mk({ ollama: { ...oll(), models: async () => null } }).pick({ fresh: true }), /No chat model is running/);
});
test('the picture maker can take an idle chat model out of the card, never one that is answering', async () => {
  let mem = [{ name: 'q', size_vram: 22e9 }], gpu = 3; const un = [];
  const fetchImpl = async (u, o) => { if (u.endsWith('/api/ps')) return { ok: true, json: async () => ({ models: mem }) }; if (u.endsWith('/api/generate')) { un.push(JSON.parse(o.body)); mem = []; return { ok: true, json: async () => ({}) }; } throw new Error(u); };
  let open = 1; const ollama = createOllama({ base: 'http://o', fetchImpl, use: async () => gpu, waiting: () => open });
  const router = { status: async () => { throw new Error('off'); }, busy: async () => ({ busy: true }), unload: async () => ({ ok: true }), restore: async () => ({}) };
  let t = 0; const g = createSharedGuard({ router, ollama, vramFree: async () => (mem.length ? 6000 : 28000), sleep: async (ms) => { t += ms; }, now: () => t });
  assert.equal(await g.status(), 'loaded'); assert.ok(g.residentMb > 20000);
  assert.equal((await g.busy()).busy, true); open = 0; gpu = 90; assert.equal((await g.busy()).busy, true); gpu = 3;
  const r = await g.freeFor(20000, { maxWaitMs: 60000 }); assert.deepEqual(un, [{ model: 'q', keep_alive: 0 }]); assert.equal(await g.status(), 'unloaded'); assert.ok(r);
});

test('the top bar names only a model that can answer', async () => {
  const mk = (names, over = {}) => createChatModels({ file: path.join(tmp(), 'c.json'), ollama: oll(names), pc: async () => ({ card: 24e9, ram: 64e9 }), ...over });
  let n = await mk(null).now(); assert.deepEqual([n.ready, n.label, n.missing], [false, '', 'off'], 'Ollama is not running');
  n = await mk([]).now(); assert.deepEqual([n.ready, n.label, n.missing], [false, '', 'none']);
  const m = mk(['only:1']); n = await m.now(); assert.deepEqual([n.ready, n.model, n.label], [true, 'only:1', 'Only 1'], 'nothing picked: what is here');
  assert.equal(m.localModel(), 'only:1', 'the tools that write words use the same one'); assert.equal((await m.list()).current.model, 'only:1');
  assert.equal((await mk(['a:1', DEFAULT_LOCAL]).now()).model, DEFAULT_LOCAL);
  const file = path.join(tmp(), 'c.json'); await createChatModels({ file, ollama: oll(['a:1', 'b:1']) }).set('local:b:1');
  assert.equal((await createChatModels({ file, ollama: oll(['a:1', 'b:1']) }).now()).model, 'b:1', 'a pick is kept');
  assert.equal((await createChatModels({ file, ollama: oll(['a:1']) }).now()).model, 'a:1', 'a pick that was deleted gives way');
  await createChatModels({ file, ollama: oll(), claudeKey: () => true }).set('claude:claude-haiku-5-5');
  n = await createChatModels({ file, ollama: oll() }).now(); assert.deepEqual([n.ready, n.missing, n.label], [false, 'signin', ''], 'never switched by itself');
});
