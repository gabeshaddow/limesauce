'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPostAccounts, validateAccount, NEEDS } = require('../post-accounts.cjs');
const SEED = require('./fixtures/post-accounts-sample.json').accounts;
const { createStyles } = require('../viral-styles.cjs');
require('../personal-pack.cjs').useForThisProcess({ 'post-accounts': require('./fixtures/post-accounts-sample.json') });

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'post-accounts-'));

test('first read seeds post-accounts.json from the vault seed and every seed account validates', () => {
  const dir = tmp();
  const a = createPostAccounts({ dataDir: dir });
  const list = a.list();
  assert.ok(fs.existsSync(path.join(dir, 'post-accounts.json')));
  assert.deepEqual(list.map(x => x.name).slice(0, 3), ['RISINGDAILY', 'SONGDIARY', 'ONESONGEVERYDAYCHALLENGE365']);
  for (const acc of SEED) assert.deepEqual(validateAccount(acc), [], acc.id);
  for (const acc of list.filter(x => x.group === 'Daily Song Campaign')) {
    assert.equal(acc.active, true);
    assert.match(acc.note, /never suggest pausing/i);
  }
});

test('uncertain fields are marked Needs Sam and listed in plain words', () => {
  const a = createPostAccounts({ dataDir: tmp() });
  const needs = a.needs();
  assert.ok(needs.length > 5);
  assert.ok(needs.some(n => /ONESONGEVERYDAYCHALLENGE365: tiktok handle .*24 characters/.test(n)));
  assert.ok(needs.some(n => /Lofi Lounge: youtube handle/.test(n)));
  assert.ok(!a.get('samrivera').linkInBio.startsWith(NEEDS));
});

test('each account resolves its Clips edit style from config/viral-styles', () => {
  const dir = tmp();
  const styles = createStyles({ configDir: path.join(__dirname, '..', 'config', 'viral-styles'), dataDir: dir });
  const a = createPostAccounts({ dataDir: dir, styles });
  assert.equal(a.resolved('risingdaily').style.id, 'music-promo');
  assert.equal(a.resolved('songdiary').style.id, 'hiphop-interview');
  assert.equal(a.resolved('lofilounge').style.id, 'aesthetic-ambience');
});

test('save validates and persists; bad accounts are refused', () => {
  const dir = tmp();
  const a = createPostAccounts({ dataDir: dir });
  const acc = { ...a.get('beatlab'), linkInBio: 'https://xportstudio.com/free' };
  assert.equal(a.save(acc).ok, true);
  assert.equal(createPostAccounts({ dataDir: dir }).get('beatlab').linkInBio, 'https://xportstudio.com/free');
  assert.equal(a.save({ id: 'Bad Id', name: '', platforms: [] }).ok, false);
  assert.equal(a.save({ ...acc, windows: { default: ['6pm'] } }).ok, false);
  assert.equal(a.save({ ...acc, audience: 'fans \u2014 everyone' }).ok, false);
});

test('no personal pack: first run starts empty; older Needs Sam marks still count', () => {
  const pack = require('../personal-pack.cjs');
  pack.useForThisProcess({});
  try {
    const a = createPostAccounts({ dataDir: tmp() });
    assert.deepEqual(a.list(), []);
    assert.deepEqual(a.artists(), {});
    const { needsList } = require('../post-accounts.cjs');
    assert.deepEqual(needsList([{ name: 'Old', handles: { tiktok: 'Needs Sam' } }]), ['Old: tiktok handle (not filled in)']);
  } finally { pack.useForThisProcess({ 'post-accounts': require('./fixtures/post-accounts-sample.json') }); }
});

test('somebody with no accounts only ticks places: one valid account of their own, kept and updated', () => {
  const { OWN_ID } = require('../post-accounts.cjs');
  const a = createPostAccounts({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'post-own-')), seed: [] });
  assert.equal(a.own([]).ok, false);
  assert.equal(a.own(['nowhere']).ok, false);
  assert.deepEqual(a.own(['tiktok', 'youtube', 'tiktok']).account.platforms, ['tiktok', 'youtube']);
  assert.equal(a.own(['instagram']).ok, true);
  assert.deepEqual(a.list().map(x => [x.id, x.platforms]), [[OWN_ID, ['instagram']]]);
  assert.deepEqual(a.needs(), [], 'nothing is asked of them');
});
