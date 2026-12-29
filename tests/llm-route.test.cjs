'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLlmRoute, decide, BACKUP_LABEL } = require('../llm-route.cjs');

test('decide: 27B loaded and no render -> primary', () => {
  assert.strictEqual(decide({ primary: { up: true, status: 'loaded' }, renderRunning: false, backupUp: true }).target, 'primary');
});
test('decide: guard unloaded the 27B -> backup', () => {
  const d = decide({ primary: { up: true, status: 'unloaded' }, renderRunning: false, backupUp: true });
  assert.strictEqual(d.target, 'backup'); assert.match(d.reason, /unloaded/);
});
test('decide: render holds the card -> backup', () => {
  assert.strictEqual(decide({ primary: { up: true, status: 'loaded' }, renderRunning: true, backupUp: true }).target, 'backup');
});
test('decide: router down -> backup; backup down -> primary (old behaviour)', () => {
  assert.strictEqual(decide({ primary: { up: false }, renderRunning: null, backupUp: true }).target, 'backup');
  const d = decide({ primary: { up: true, status: 'unloaded' }, renderRunning: true, backupUp: false });
  assert.strictEqual(d.target, 'primary'); assert.match(d.reason, /not answering/);
});
test('decide: CC_LLM_ROUTE force', () => {
  assert.strictEqual(decide({ primary: { up: true, status: 'loaded' }, renderRunning: false, backupUp: true, force: 'backup' }).target, 'backup');
  assert.strictEqual(decide({ primary: { up: true, status: 'unloaded' }, renderRunning: true, backupUp: true, force: 'primary' }).target, 'primary');
});

function fakeFetch(state) {
  return async (url) => {
    const ok = (j) => ({ ok: true, status: 200, json: async () => j });
    if (url.includes(':18434') && url.endsWith('/models')) { if (!state.routerUp) throw new Error('ECONNREFUSED'); return ok({ data: [{ id: 'Big-27B', status: { value: state.status } }] }); }
    if (url.endsWith('/queue')) return ok({ queue_running: state.render ? [[1, 'p']] : [], queue_pending: [] });
    if (url.endsWith('/health')) { if (!state.backupUp) throw new Error('ECONNREFUSED'); return ok({ status: 'ok' }); }
    throw new Error('unexpected ' + url);
  };
}
function tmpServerJson() {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'route-')), 'server.json');
  fs.writeFileSync(f, JSON.stringify({ base_url: 'http://127.0.0.1:18434/v1', api_key: 'k' }));
  return f;
}

test('pick: probes and labels the backup, caches, never sends the router key to the backup', async () => {
  const state = { routerUp: true, status: 'loaded', render: true, backupUp: true };
  let t = 0;
  const r = createLlmRoute({ serverJson: tmpServerJson(), fetchImpl: fakeFetch(state), now: () => t, env: {} });
  const a = await r.pick();
  assert.strictEqual(a.backup, true); assert.strictEqual(a.label, BACKUP_LABEL); assert.match(a.label, /backup model/);
  assert.strictEqual(a.key, ''); assert.match(a.base, /:18435\/v1$/);
  state.render = false;
  assert.strictEqual((await r.pick()).backup, true, 'cached within cacheMs');
  t = 10000;
  const b = await r.pick();
  assert.strictEqual(b.backup, false); assert.strictEqual(b.model, 'Big-27B'); assert.strictEqual(b.key, 'k');
});

test('local-llm chat through an injected route labels the answer backup model', async () => {
  const { createLocalLlm } = require('../local-llm.cjs');
  const { EventEmitter } = require('node:events');
  let seen = null;
  const request = (opts, cb) => {
    seen = opts;
    const req = new EventEmitter();
    req.write = () => {}; req.destroy = () => {};
    req.end = () => {
      const res = new EventEmitter(); res.statusCode = 200; res.setEncoding = () => {};
      cb(res);
      res.emit('data', 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'hi there' } }] }) + '\n\ndata: [DONE]\n\n');
      res.emit('end'); req.emit('close');
    };
    return req;
  };
  const route = { pick: async () => ({ target: 'backup', backup: true, base: 'http://127.0.0.1:18435/v1', key: '', model: 'Qwen3.5-4B-Q4_K_M', label: BACKUP_LABEL, reason: 'test' }) };
  const llm = createLocalLlm({ serverJson: tmpServerJson(), request, route });
  const out = await llm.chat([{ role: 'user', content: 'hello' }]);
  assert.strictEqual(out.ok, true); assert.strictEqual(out.content, 'hi there');
  assert.strictEqual(out.backup, true); assert.match(out.providerModel, /backup model/);
  assert.strictEqual(String(seen.port), '18435'); assert.strictEqual(seen.headers.authorization, undefined);
});


test('answeringModel names the Ollama model that would answer, and asks the router only when Ollama has none', async () => {
  const { createLocalLlm } = require('../local-llm.cjs');
  const { DEFAULT_LOCAL, localLabel } = require('../chat-models.cjs');
  const old = { dir: process.env.CC_DATA_DIR, route: process.env.CC_LLM_ROUTE };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'answering-'));
  process.env.CC_DATA_DIR = dir; delete process.env.CC_LLM_ROUTE;
  try {
    let list = [{ name: 'small:4b', tools: false }, { name: 'helper:9b', tools: true }, { name: DEFAULT_LOCAL, tools: true }];
    let asked = 0;
    const request = () => { asked++; throw new Error('the router is off'); };
    const llm = createLocalLlm({ serverJson: tmpServerJson(), request, route: {}, ollama: { models: async () => list } });
    assert.strictEqual(await llm.answeringModel(), localLabel(DEFAULT_LOCAL));
    fs.writeFileSync(path.join(dir, 'chat-model.json'), JSON.stringify({ local: 'small:4b' }));
    assert.strictEqual(await llm.answeringModel(), localLabel('small:4b'), 'the picked model wins');
    list = list.slice(0, 2); fs.writeFileSync(path.join(dir, 'chat-model.json'), JSON.stringify({ local: 'gone:1b' }));
    assert.strictEqual(await llm.answeringModel(), localLabel('helper:9b'));
    assert.strictEqual(asked, 0);
    list = null;
    await assert.rejects(llm.answeringModel(), /router is off/);
    assert.strictEqual(asked, 1);
  } finally {
    for (const [k, v] of [['CC_DATA_DIR', old.dir], ['CC_LLM_ROUTE', old.route]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
