'use strict';
const test = require('node:test'), assert = require('node:assert');
const { createChatCard, OURS } = require('../chat-card.cjs');
const { createLlmRoute } = require('../llm-route.cjs');
const { createOllama } = require('../ollama.cjs');

function world({ runners = [], listed = [] } = {}) {
  const w = { t: 0, runners, listed, stops: 0, at: [] };
  w.card = createChatCard({ ollama: { base: 'http://127.0.0.1:11434', loaded: async () => w.listed }, runners: async () => w.runners, now: () => w.t, claim: () => { w.claims = (w.claims || 0) + 1; return () => { w.claims--; }; },
    stop: async (port) => { assert.equal(port, 11434); w.stops++; const n = w.runners.length; w.runners = []; w.listed = []; return n; },
    sleep: async (ms) => { w.t += ms; for (const [when, fn] of w.at) if (when <= w.t) fn(); w.at = w.at.filter(([when]) => when > w.t); } });
  return w;
}

test('a chat model that Ollama does not list yet is seen as loading', async () => {
  assert.equal(await world().card.state(), null);
  assert.equal(await world({ runners: [5] }).card.state(), 'loading');
  assert.equal(await world({ runners: [5], listed: [{ name: 'q' }] }).card.state(), 'loaded');
  assert.equal(await world({ runners: [5, 6], listed: [{ name: 'q' }] }).card.state(), 'loading');
  const off = createChatCard({ ollama: { base: 'http://127.0.0.1:11434', loaded: async () => { throw new Error('off'); } }, runners: async () => [5] });
  assert.equal(await off.state(), null, 'an Ollama that does not answer never holds a picture up');
  assert.equal(await createChatCard({ ollama: { base: 'http://127.0.0.1:11434', loaded: async () => [] }, runners: async () => null }).state(), null);
});
test('only Ollama runners count, not the other llama-servers on this PC', () => {
  assert.ok(OURS.test('C:\\Users\\x\\AppData\\Local\\Programs\\Ollama\\lib\\ollama\\llama-server.exe'));
  assert.ok(!OURS.test('C:\\Users\\x\\AppData\\Local\\hermes\\tools\\llamacpp-cuda\\llama-server.exe'));
});
test('a picture waits for the load to finish, and says so', async () => {
  const w = world({ runners: [5] }), said = []; w.at.push([16000, () => { w.listed = [{ name: 'q' }]; }]);
  assert.equal(await w.card.waitForRoom({ onWait: (v) => said.push(v) }), true);
  assert.deepEqual(said, [true, false]); assert.ok(w.t >= 16000 && w.t <= 20000, String(w.t));
  const idle = world({ runners: [5], listed: [{ name: 'q' }] });
  assert.equal(await idle.card.waitForRoom({ onWait: () => assert.fail('no wait') }), false);
});
test('a stuck load holds a picture up for 90 seconds at most, and Cancel ends the wait', async () => {
  const w = world({ runners: [5] }); await w.card.waitForRoom(); assert.ok(w.t >= 90000 && w.t < 95000, String(w.t));
  const c = world({ runners: [5] }); let off = false; c.at.push([4000, () => { off = true; }]);
  await c.card.waitForRoom({ isCancelled: () => off }); assert.ok(c.t <= 6000, String(c.t));
});
test('pictures first stops the chat model, keeps it off while pictures run, then lets it back', async () => {
  const w = world({ runners: [5] }); let making = true;
  w.at.push([5000, () => { w.runners = [9]; }], [20000, () => { making = false; }], [24000, () => { w.runners = [11]; }]);
  const r = await w.card.picturesFirst({ stillMaking: () => making });
  assert.equal(r.ok, true); assert.equal(r.stopped, 1);
  assert.equal(w.claims, 1, 'LimeSauce chat waits its turn'); await r.done; assert.equal(w.claims, 0); assert.equal(w.stops, 2, 'the one that came back was stopped too'); assert.equal(w.card.first(), false);
  await w.card.waitForRoom({ maxMs: 6000 }); assert.equal(w.stops, 2, 'nothing is stopped after the pictures are done');
});
test('pictures first says so when it could not stop the chat model', async () => {
  const c = createChatCard({ ollama: { base: 'http://127.0.0.1:11434', loaded: async () => [] }, runners: async () => [5], stop: async () => null });
  const r = await c.picturesFirst({ stillMaking: () => true }); assert.equal(r.ok, false); assert.match(r.error, /could not be stopped/); assert.equal(c.first(), false);
});

test('pictures first is honest when nothing could be stopped, and leaves the wait on', async () => {
  let claims = 0; const c = createChatCard({ ollama: { base: 'http://127.0.0.1:11434', loaded: async () => [] }, runners: async () => [5], stop: async () => 0, claim: () => { claims++; return () => {}; } });
  assert.equal((await c.picturesFirst({ stillMaking: () => true })).ok, false); assert.equal(c.first(), false); assert.equal(claims, 0);
});
test('a chat model that starts as the last picture ends is left alone', async () => {
  const w = world({ runners: [5] }); let asks = 0;
  const r = await w.card.picturesFirst({ stillMaking: () => ++asks < 3 }); w.runners = [9];
  await r.done; assert.equal(w.stops, 1);
});
test('an Ollama address without http:// does not stop the app from starting', () => {
  assert.doesNotThrow(() => createChatCard({ ollama: { base: '127.0.0.1:11434', loaded: async () => [] } }));
});

const SHOW = { small: 'FROM C:\\b\\sha256-aa\nPARAMETER stop x', big: '# note\nFROM C:\\b\\sha256-aa\nPARAMETER num_ctx 131072\nPARAMETER stop x', short: 'FROM C:\\b\\sha256-aa\nPARAMETER num_ctx 4096\nPARAMETER stop x', tuned: 'FROM C:\\b\\sha256-aa\nADAPTER C:\\b\\sha256-dd\nPARAMETER stop x', other: 'FROM C:\\b\\sha256-cc' };
function route(inMemory, picked = 'small') {
  const fetchImpl = async (u, o) => {
    const body = o && o.body ? JSON.parse(o.body) : null, ok = (v) => ({ ok: true, json: async () => v });
    if (u.endsWith('/api/tags')) return ok({ models: Object.keys(SHOW).map((name) => ({ name, digest: 'd-' + name, size: 1 })) });
    if (u.endsWith('/api/show')) return ok({ capabilities: ['completion', 'tools'], modelfile: SHOW[body.model] });
    if (u.endsWith('/api/ps')) return ok({ models: inMemory.map((name) => ({ name, size_vram: 22e9 })) });
    if (u.endsWith('/queue')) return ok({ queue_running: [], queue_pending: [] });
    if (u.endsWith('/free')) return ok({});
    throw new Error('ECONNREFUSED ' + u);
  };
  return createLlmRoute({ serverJson: 'none', fetchImpl, env: {}, picked: () => picked, sleep: async () => {}, freeMb: async () => 30000, ollama: createOllama({ base: 'http://o', fetchImpl }) });
}
test('the same chat model already in memory under another name answers, so it is not loaded twice', async () => {
  assert.equal((await route(['big']).pick()).model, 'big');
  assert.equal((await route(['small', 'big']).pick()).model, 'small', 'the picked one wins when it is there');
  assert.equal((await route(['other']).pick()).model, 'small', 'a different model never stands in');
  assert.equal((await route([]).pick()).model, 'small');
  assert.equal((await route(['small'], 'big').pick()).model, 'big', 'a shorter memory never stands in for a longer one');
  assert.equal((await route(['short']).pick()).model, 'small');
  assert.equal((await route(['tuned']).pick()).model, 'small', 'a tuned version is a different model');
});
