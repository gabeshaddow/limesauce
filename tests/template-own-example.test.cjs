'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { ownExample, cardPreview } = require('../template-launch.cjs');
const { exampleRules } = require('../template-contract.cjs');

const lib = (assets) => ({ list: ({ types, origin }) => assets.filter(a => (!types || types.includes(a.type)) && (!origin || a.origin === origin)) });
const A = (o) => ({ id: o.file, url: 'file:///' + o.file, title: o.file, at: null, kind: o.type, ...o });

test('exampleRules accepts one rule or a list and rejects bad fields', () => {
  assert.deepEqual(exampleRules(undefined), { rules: [], problems: [] });
  assert.equal(exampleRules({ origin: 'Clips', type: 'video' }).rules.length, 1);
  assert.equal(exampleRules([{ origin: 'Faceless', type: 'video' }, { origin: 'Faceless', type: 'image' }]).rules.length, 2);
  assert.equal(exampleRules({ origin: 'Clips', type: 'gif' }).problems.length, 1);
  assert.equal(exampleRules({ origin: 'Clips', type: 'video', match: '(' }).problems.length, 1);
  assert.equal(exampleRules({ origin: 'Clips', type: 'video', extra: 1 }).problems.length, 1);
});

test('ownExample picks the newest real output matching origin, kind and name pattern', () => {
  const assets = lib([
    A({ file: 'C:/v/swap_old.mp4', type: 'video', origin: 'Creative Studio', mtime: 1 }),
    A({ file: 'C:/v/swap_new.mp4', type: 'video', origin: 'Creative Studio', mtime: 9 }),
    A({ file: 'C:/v/Studio_9.mp4', type: 'video', origin: 'Creative Studio', mtime: 99 }),
    A({ file: 'C:/f/loop.mp4', type: 'video', origin: 'Fireplace', kind: 'loop', mtime: 5 }),
  ]);
  assert.equal(ownExample([{ origin: 'Creative Studio', type: 'video', match: '(^|_)swap' }], assets).url, 'file:///C:/v/swap_new.mp4');
  assert.equal(ownExample([{ origin: 'Fireplace', type: 'video', kind: 'fireplace video' }], assets), null);
  const second = ownExample([{ origin: 'Faceless', type: 'video' }, { origin: 'Fireplace', type: 'video', kind: 'loop' }], assets);
  assert.equal(second.state, 'own');
  assert.equal(second.origin, 'Fireplace');
  assert.equal(ownExample([], assets), null);
  assert.equal(ownExample([{ origin: 'Clips', type: 'video' }], null), null);
});

test('cardPreview: verified example first, then your render, else first-run (never blank)', () => {
  const available = { state: 'available', url: 'x' };
  const own = { state: 'own', url: 'y' };
  assert.equal(cardPreview(available, own), available);
  assert.equal(cardPreview({ state: 'none', reason: 'r' }, own), own);
  assert.equal(cardPreview({ state: 'hidden', reason: 'r' }, own), own);
  assert.equal(cardPreview({ state: 'unavailable', reason: 'r' }, null).state, 'first-run');
});
