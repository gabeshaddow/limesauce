'use strict';
require('./fixtures/mapped-vault.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const H = require('../brain-history.cjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'brain-hist-'));
const turn = (i, status = 'done') => ({ question: 'q' + i, mode: 'ask', modeLabel: 'Ask', provider: 'qwen', status, streamId: 's' + i, streamText: 'partial', phase: 'streaming', answers: [{ provider: 'qwen', ok: true, content: 'a' + i, ms: 10, providerModel: 'qwen27b' }], context: { tokens: 100, budget: 6000, sources: ['0 Home/Now.md'], chunks: [{ id: 'now', label: 'Now', path: '0 Home/Now.md', paths: [], tokens: 100, text: 'SECRET BODY' }], dropped: [] } });

test('cleanTurns keeps the last 50 finished turns and strips streaming state and chunk text', () => {
  const list = Array.from({ length: 60 }, (_, i) => turn(i));
  list.push(turn(99, 'loading'));
  const c = H.cleanTurns(list);
  assert.equal(c.length, 50); assert.equal(c[0].question, 'q10'); assert.equal(c[49].question, 'q59');
  assert.equal('streamId' in c[0] || 'streamText' in c[0] || 'phase' in c[0], false);
  assert.equal(JSON.stringify(c).includes('SECRET BODY'), false);
  assert.equal(c[0].answers[0].content, 'a10'); assert.equal(c[0].answers[0].providerModel, 'qwen27b');
  assert.deepEqual(c[0].context.sources, ['0 Home/Now.md']);
  assert.deepEqual(H.cleanTurns('nope'), []);
});

test('store: save, load after a fresh instance (app restart), clear removes the file', () => {
  const dir = tmp();
  const a = H.createBrainHistory({ dataDir: dir });
  assert.deepEqual(a.load(), []);
  assert.equal(a.save([turn(1), turn(2, 'error'), turn(3, 'locked')]), 2);
  assert.equal(path.basename(a.file), 'brain-chat-history.json');
  const b = H.createBrainHistory({ dataDir: dir });
  assert.deepEqual(b.load().map((t) => t.question), ['q1', 'q2']);
  b.clear(); assert.equal(fs.existsSync(a.file), false); assert.deepEqual(b.load(), []);
  fs.writeFileSync(a.file, '{broken'); assert.deepEqual(b.load(), []);
});

test('IPC: one gated channel with allowlisted ops', async () => {
  const dir = tmp(); const handlers = {}; let locked = true;
  H.registerBrainHistoryIpc({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, isLocked: () => locked, lockedReply: () => ({ ok: false, locked: true }), dataDir: dir });
  const call = (...a) => handlers['cc:brain:history']({}, ...a);
  assert.equal((await call('load')).locked, true);
  locked = false;
  assert.equal((await call('save', [turn(7)])).saved, 1);
  assert.equal((await call('load')).turns[0].question, 'q7');
  assert.equal((await call('rm', '/')).ok, false);
  assert.equal((await call('clear')).ok, true);
  assert.deepEqual((await call('load')).turns, []);
});

test('main.js registers it and preload exposes only load/save/clear', () => {
  const root = path.join(__dirname, '..');
  assert.match(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), /require\('\.\/brain-history\.cjs'\)\.registerBrainHistoryIpc\(/);
  assert.match(fs.readFileSync(path.join(root, 'preload.js'), 'utf8'), /brainHistory: \(op, turns\) => \(\['load', 'save', 'clear'\]\.includes\(op\)/);
});

test('a ChatGPT answer keeps its provider in the saved chat', () => {
  const { cleanTurns } = require('../brain-history.cjs');
  const c = cleanTurns([{ question: 'q', mode: 'ask', modeLabel: 'Ask', provider: 'chatgpt', status: 'done', answers: [{ provider: 'chatgpt', ok: true, content: 'a' }, { provider: 'weird', ok: true, content: 'b' }] }]);
  assert.deepEqual(c[0].answers.map(a => a.provider), ['chatgpt', 'qwen']);
  assert.equal(c[0].provider, 'chatgpt');
});
