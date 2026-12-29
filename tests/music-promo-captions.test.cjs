'use strict';
// Music promo viral style: no lyric captions by default (80%+ of the top music promos
// in the reference set have none), but the Captions pass can still be ticked per clip.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { planEdit } = require('../viral-engine.cjs');

const style = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'viral-styles', 'music-promo.json'), 'utf8'));
const words = ['we', 'never', 'stop', 'until', 'this', 'song', 'blows', 'up', 'tonight', 'yeah'].map((w, i) => ({ w, s: 0.5 + i * 0.6, e: 0.5 + i * 0.6 + 0.45 }));
const analysis = { duration: 8, words, beats: [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5], faces: [] };
const dialogue = (ass) => (String(ass).match(/^Dialogue:/gm) || []).length;

test('music-promo has captions off by default and keeps the caption look for when it is switched on', () => {
  assert.strictEqual(style.render.captions.enabled, false);
  assert.strictEqual(style.render.captions.style, 'phrase');
  assert.ok(style.render.captions.font && style.render.captions.wordsPerLine, 'caption settings kept');
  assert.match(style.description, /no captions by default/);
  assert.ok(!style.description.includes('\u2014'));
});

test('a default music-promo edit has no lyric lines; ticking Captions puts them back', () => {
  const off = planEdit(analysis, style, { passes: {} }).ass;
  const explicitOff = planEdit(analysis, style, { passes: { captions: false } }).ass;
  const on = planEdit(analysis, style, { passes: { captions: true } }).ass;
  // Default = exactly the captions-off edit (only the hook title card remains).
  assert.strictEqual(off, explicitOff);
  assert.ok(dialogue(off) <= 1, 'at most the hook title line');
  assert.ok(dialogue(on) > dialogue(off) + 1, 'lyric lines drawn when Captions is ticked');
});

test('other styles keep captions on, and an explicit off still wins', () => {
  const hormozi = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'viral-styles', 'hormozi-education.json'), 'utf8'));
  assert.notStrictEqual(hormozi.render.captions.enabled, false);
  const plan = planEdit(analysis, hormozi, { passes: {} }).ass;
  const offPlan = planEdit(analysis, hormozi, { passes: { captions: false } }).ass;
  assert.ok(dialogue(plan) > dialogue(offPlan) + 1, 'hormozi still captions by default; an explicit off removes them');
});
