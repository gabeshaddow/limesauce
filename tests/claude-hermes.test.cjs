'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { buildPrompt, chatViaHermes, MAX_ARG } = require('../claude-hermes.cjs');

test('prompt keeps the last turns and stays under the Windows command-line cap', () => {
  const msgs = Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'turn ' + i }));
  const p = buildPrompt(msgs, 'x'.repeat(60000));
  assert.ok(p.length <= MAX_ARG + 50, 'length ' + p.length);
  assert.ok(p.includes('turn 19') && !p.includes('turn 7\n'));
  assert.ok(p.includes('[context trimmed]'));
});

test('chatViaHermes reports failure honestly', async () => {
  const r = await chatViaHermes([{ role: 'user', content: 'hi' }], {}, { hermesExe: 'x', execFile: (e, a, o, cb) => cb(new Error('boom'), '', 'not logged in') });
  assert.equal(r.ok, false);
  assert.match(r.error, /not logged in/);
});
