'use strict';
// Features read the approved prompt library version when one exists (v2 or later), else their built-in text.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const L = require('../prompt-library.cjs');
const { seeds } = require('../prompt-ipc.cjs');
const pack = require('../yt-pack.cjs');
const clips = require('../clips-llm.cjs');

function scratch(approve = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plib-wire-'));
  const lib = L.createLibrary({ dataDir: dir, seeds: seeds() });
  lib.list();
  for (const [id, text] of Object.entries(approve)) assert.equal(lib.save({ id, text, source: 'evolve', approve: true }).ok, true);
  return dir;
}

test('approvedText: null without a library, for the built-in seed and for unknown ids; the approved v2 otherwise', () => {
  assert.equal(L.approvedText(null, 'clips-caption'), null);
  assert.equal(L.approvedText(fs.mkdtempSync(path.join(os.tmpdir(), 'plib-empty-')), 'clips-caption'), null);
  const seeded = scratch();
  for (const id of ['yt-title-rules', 'clips-caption']) assert.equal(L.approvedText(seeded, id), null);
  const dir = scratch({ 'clips-caption': 'APPROVED CAPTION RULES' });
  assert.deepEqual(L.approvedText(dir, 'clips-caption'), { id: 'clips-caption', v: 2, text: 'APPROVED CAPTION RULES' });
  assert.equal(L.approvedText(dir, 'nope'), null);
  // a saved but not approved v3 does not change what features read
  L.createLibrary({ dataDir: dir }).save({ id: 'clips-caption', text: 'DRAFT', approve: false });
  assert.equal(L.approvedText(dir, 'clips-caption').text, 'APPROVED CAPTION RULES');
});

test('yt-pack titles: approved rules replace the Fireplace rules only, and the source says so', async () => {
  const user = (m) => m[1].content;
  assert.match(user(pack.buildTitlePrompt({ brief: 'b' })), /Formula: specific place/);
  const lib = user(pack.buildTitlePrompt({ brief: 'b', rulesText: 'LIB TITLE RULES' }));
  assert.match(lib, /Rules:\nLIB TITLE RULES/); assert.equal(/Formula: specific place/.test(lib), false);
  assert.match(user(pack.buildTitlePrompt({ kind: 'faceless', brief: 'b', rulesText: 'LIB TITLE RULES' })), /Lead with the concrete payoff/);
  let sent = null;
  const r = await pack.generateTitles(async (m) => { sent = m; return { text: '["Quiet Library Fireplace, Soft Piano"]', model: 'm' }; }, { brief: 'b', rulesText: 'LIB TITLE RULES', rulesVersion: 4 });
  assert.match(sent[1].content, /LIB TITLE RULES/); assert.match(r.source, /prompt library v4/); assert.equal(r.rulesVersion, 4);
  const plain = await pack.generateTitles(async () => ({ text: '["A"]', model: 'm' }), { brief: 'b' });
  assert.equal(/library/.test(plain.source), false);
});

test('clips-llm: approved caption prompt replaces the built-in rules; the JSON shape and transcript stay', async () => {
  const built = clips.buildMessages({ transcript: 'T', account: 'Sam' })[1].content;
  assert.match(built, /hook is at most 9 words/);
  const lib = clips.buildMessages({ transcript: 'T', account: 'Sam', instructions: 'LIB CAPTION' })[1].content;
  assert.match(lib, /^LIB CAPTION\nPosted by Sam\./); assert.equal(/hook is at most 9 words/.test(lib), false);
  assert.match(lib, /Transcript:\nT/); assert.match(lib, /Return: \{"title"/);
  const serverJson = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'plib-srv-')), 'server.json');
  fs.writeFileSync(serverJson, JSON.stringify({ base_url: 'http://x/v1', api_key: 'k' }));
  const bodies = [];
  const fetchImpl = async (url, o) => { bodies.push(o && o.body); return { ok: true, json: async () => ({ choices: [{ message: { content: '{"title":"t","hook":"h","tiktok":"a","instagram":"b"}' } }] }) }; };
  const withLib = await clips.createClipsLlm({ serverJson, fetchImpl, dataDir: scratch({ 'clips-caption': 'LIB CAPTION V2' }) }).rewrite({ transcript: 'T', model: 'm' });
  assert.match(JSON.parse(bodies.pop()).messages[1].content, /^LIB CAPTION V2/); assert.equal(withLib.promptVersion, 2);
  const noLib = await clips.createClipsLlm({ serverJson, fetchImpl, dataDir: scratch() }).rewrite({ transcript: 'T', model: 'm' });
  assert.match(JSON.parse(bodies.pop()).messages[1].content, /hook is at most 9 words/); assert.equal('promptVersion' in noLib, false);
});
