'use strict';
// Intent-aware prompt linter (Phase 0 hardening, issue c): ten prompts plus negation edge cases.
// The renderer copy (renderer2/tests/promptLint.test.ts) runs the same fixture.
const test = require('node:test');
const assert = require('node:assert/strict');
const MP = require('../model-presets.cjs');
const { styleConflict, positiveText } = require('../prompt-lint.cjs');
const { cases } = require('./fixtures/prompt-lint-cases.json');

const doc = MP.load();
test('ten Create prompts get the right verdict', () => {
  assert.equal(cases.length, 10);
  for (const c of cases) {
    const r = MP.styleConflict(c.prompt, c.style, doc, { triggers: c.triggers });
    assert.deepEqual(r ? r.words : null, c.expect, c.name);
  }
});

test('negations: Avoid: sections, no / not / without / never, non-, and the negative prompt never count', () => {
  const w = { styleWords: doc.styleWords };
  for (const p of [
    'cozy anime room. Avoid: people, text, and photorealism.',
    'a quiet harbour, no photorealism, no people',
    'a quiet harbour without film grain or 85mm lens look',
    'a quiet harbour, never photorealistic',
    'a non-photorealistic harbour',
    'a quiet harbour. Negative prompt: photo, photograph, dslr',
  ]) assert.equal(styleConflict(p, 'anime', w), null, p);
  assert.equal(styleConflict('a quiet harbour', 'anime', { ...w, negative: 'photorealistic, photo' }), null);
  // The same words asked for positively still warn.
  assert.deepEqual(styleConflict('a quiet harbour, photorealistic, 85mm lens', 'anime', w).words, ['photorealistic', '85mm', 'lens']);
  // Photo models: drawn words in an Avoid section or after 'no' do not count; 'anime girl' alone still warns.
  assert.equal(styleConflict('cozy room photo. Avoid: cartoon styling, anime.', 'photo', w), null);
  assert.equal(styleConflict('a living room, no cartoon look', 'photo', w), null);
  assert.ok(styleConflict('anime girl with headphones', 'photo', w));
});

test('stated style overrides: drawn words beat photo words for drawn models, photo words beat drawn words for photo models', () => {
  const w = { styleWords: doc.styleWords };
  assert.equal(styleConflict('illustrated lo-fi room with soft film grain', 'anime', w), null);
  assert.equal(styleConflict('painted harbour, 35mm framing', 'paint', w), null);
  assert.equal(styleConflict('photograph of a man wearing an anime t-shirt', 'photo', w), null);
  // A LoRA's own trigger words are not the writer's style.
  assert.ok(styleConflict('p4intly, paint style, a photorealistic dog', 'anime', { ...w, triggers: ['p4intly, paint style'] }));
  assert.equal(styleConflict('p4intly, paint style, a photorealistic dog', 'anime', w), null, 'without trigger info the stated style wins');
});

test('positiveText keeps only what is asked for', () => {
  const t = positiveText('A, no photo. Avoid: x, y. B without lens, C');
  assert.ok(!/photo|lens|x|y/.test(t), t);
  assert.match(t, /a/); assert.match(t, /c/);
});
