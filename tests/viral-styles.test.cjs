'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const V = require('../viral-styles.cjs');

const CONFIG = path.join(__dirname, '..', 'config', 'viral-styles');

test('built-in styles: six presets with render params, mapped to the accounts', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-'));
  const s = V.createStyles({ configDir: CONFIG, dataDir });
  const all = s.list();
  const ids = all.map(x => x.id);
  for (const id of ['hormozi-education', 'podcast-clip', 'hiphop-interview', 'music-promo', 'story-voice', 'aesthetic-ambience']) assert.ok(ids.includes(id), id);
  for (const x of all) {
    assert.ok(x.render.loudness && x.render.loudness.I === -14, x.id + ' loudness');
    assert.ok(x.description && !x.description.includes('\u2014'), x.id + ' description');
  }
  const acc = s.accounts();
  assert.equal(acc['Music promo'], 'music-promo');
  assert.deepEqual(all.filter((x) => x.builtin).flatMap((x) => x.accounts).sort(), ['Music promo', 'Podcast quotes'], 'no style is tied to one person\'s channels');
  assert.ok(!ids.some((id) => id.startsWith('fs-')), 'no look copied from another product');
  for (const [old, now] of Object.entries(V.RETIRED)) assert.equal(s.get(old).id, now, old + ' still opens as a look we keep');
  assert.equal(acc['Podcast quotes'], 'podcast-clip');
  assert.equal(s.get('music-promo').render.zooms.mode, 'beat');
});

test('the owner can edit, save, remap and reset styles', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-'));
  const s = V.createStyles({ configDir: CONFIG, dataDir });
  const base = s.get('podcast-clip');
  const r = s.save({ ...base, render: { ...base.render, captions: { ...base.render.captions, style: 'bounce' } } });
  assert.ok(r.ok);
  assert.equal(s.get('podcast-clip').render.captions.style, 'bounce');
  assert.equal(s.get('podcast-clip').edited, true);
  const mine = s.save({ name: 'My loud style', render: { captions: { style: 'pop' } } });
  assert.equal(mine.style.id, 'my-loud-style');
  assert.ok(s.setAccount('RISINGDAILY', 'my-loud-style').ok);
  assert.equal(s.forAccount('RISINGDAILY').id, 'my-loud-style');
  assert.equal(s.setAccount('X', 'nope').ok, false);
  assert.ok(s.remove('podcast-clip').ok);
  assert.equal(s.get('podcast-clip').render.captions.style, 'karaoke');
  assert.equal(s.save({ name: '' }).ok, false);
  assert.deepEqual(V.effectiveTargets({ targets: { lufs: { lo: -15, hi: -13 } }, targetOverrides: { lufs: { hi: -12 } } }).lufs, { lo: -15, hi: -12 });
});
