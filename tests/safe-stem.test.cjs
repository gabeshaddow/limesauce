'use strict';
// Files this app makes keep the name a person gave them, in any language, and never one Windows refuses.
const test = require('node:test');
const assert = require('node:assert/strict');
const { safeStem } = require('../safe-stem.cjs');

test('letters of every language stay in the name of a made file', () => {
  assert.equal(safeStem('photo \u00e9\u00e9n'), 'photo \u00e9\u00e9n');
  assert.equal(safeStem('e\u0301t\u00e9'), '\u00e9t\u00e9', 'an accent typed as its own letter joins its letter');
  assert.equal(safeStem('\u591c\u306e\u8857'), '\u591c\u306e\u8857');
  assert.equal(safeStem('my_clip-2.final'), 'my_clip-2.final');
});

test('what Windows or a program would trip over goes', () => {
  assert.equal(safeStem('a/b\\c:d*?"<>|%\'x'), 'a b c d x');
  assert.equal(safeStem('..hidden. '), 'hidden');
  assert.equal(safeStem('CON'), 'CON file');
  assert.equal(safeStem('\u{1F525}!!', 'clip'), 'clip');
  assert.equal(safeStem(null, 'clip'), 'clip');
  assert.equal([...safeStem('x'.repeat(200), 'clip', 50)].length, 50);
});
