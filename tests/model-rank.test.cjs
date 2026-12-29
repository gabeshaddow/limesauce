'use strict';
const test = require('node:test'), assert = require('node:assert'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { bestToGet, bestHere, rankOf, RANK } = require('../model-rank.cjs');
const { createPuller, PICKS } = require('../ollama-pull.cjs');
const { createChatModels } = require('../chat-models.cjs');
const GB = 1e9, GiB = 1073741824, Q = 'hf.co/dealignai/Qwen4-35B-A3B-UNCENSORED-GGUF:Q4_K_M';
const pc = (card, ram = 64) => ({ card: card && card * GiB, ram: ram * GiB });
const mine = [{ name: Q, bytes: 38.4 * GB }, { name: 'gemma4:26b', bytes: 18.7 * GB }];

test('each size of computer gets the strongest model that fits it', () => {
  const got = (c, r) => bestToGet(pc(c, r))?.name;
  assert.deepEqual([32, 24, 16, 12, 8, 6].map((c) => got(c)), ['muse-glimmer-1.5:30b', 'muse-glimmer-1.5:30b', 'gpt-oss:20b', 'gemma4:12b', 'bonsai-2:9b', 'bonsai-2:9b']);
  assert.deepEqual([[null, 64], [null, 32], [null, 16], [null, 8]].map(([c, r]) => got(c, r)), ['gemma4:12b', 'gemma4:12b', 'bonsai-2:9b', undefined]);
  assert.match(bestToGet(pc(null, 16)).why, /memory/); assert.match(bestToGet(pc(32)).why, /graphics card/);
  for (const r of RANK.filter((x) => x.name)) assert.ok(PICKS.some((p) => p.name === r.name && Math.abs(p.gb * GB - r.bytes) < 0.6 * GB), r.name + ' is in the download list with the same size');
});
test('the best one already here is known by any of its names, and an unknown model is never called best', () => {
  assert.equal(bestHere(mine, pc(32)), Q); assert.equal(bestHere([mine[1]], pc(32)), 'gemma4:26b');
  assert.equal(bestHere([{ name: 'something:7b', bytes: 4 * GB }], pc(32)), null); assert.equal(bestHere([{ name: 'qwen3.8:27b', bytes: 17.7 * GB }], pc(8, 16)), null);
  assert.deepEqual(['muse-glimmer-1.5:latest', 'qwen4:latest', 'gemma4:latest', 'bonsai-2:2b', 'bonsai-2:27b', 'qwen4-coder:9b'].map(rankOf), [0, 1, Infinity, Infinity, Infinity, Infinity]);
});
test('the menu marks the best one here and names the better one to get, until that is here too', async () => {
  const list = async (models, me = pc(32)) => (await createChatModels({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mr-')), 'c.json'), ollama: { models: async () => models, loaded: async () => [] }, pc: async () => me }).list()).groups[0];
  const a = await list(mine); assert.deepEqual(a.models.map((m) => m.best), ['Best you have', '']); assert.deepEqual(a.best, { name: 'muse-glimmer-1.5:30b', label: 'Muse Glimmer 1.5 30B' });
  const b = await list([...mine, { name: 'muse-glimmer-1.5:30b', bytes: 19.2 * GB }]); assert.deepEqual(b.models.map((m) => m.best), ['', '', 'Best for this PC']); assert.equal(b.best, null);
  const c = await list(mine, null); assert.deepEqual([c.models.map((m) => m.best), c.best], [['', ''], null]);
  assert.equal((await list(null)).ready, false);
});
test('the download list puts the best one first', async () => {
  const p = async (card) => (await createPuller({ card: async () => card && card * GiB, ram: 64 * GiB, free: () => 1, installed: async () => [] }).picks()).picks;
  const a = await p(32); assert.equal(a[0].name, 'muse-glimmer-1.5:30b'); assert.equal(a.filter((x) => x.best).length, 1); assert.equal(a.length, PICKS.length);
  assert.equal((await p(12))[0].name, 'gemma4:12b');
});
