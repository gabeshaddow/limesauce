'use strict';
// Watched channels and niches come only from the personal pack; a fresh install has none.
const test = require('node:test');
const assert = require('node:assert');
const pack = require('../personal-pack.cjs');

test('pack lists feed Studio IQ and the daily digest; digestNiches narrows the digest', () => {
  pack.useForThisProcess({ 'youtube-research': {
    competitors: [{ id: 'UCaaaaaaaaaaaaaaaaaaaaaa', name: 'A', handle: '@a' }, { name: 'no id' }],
    niches: [{ id: 'rain ambience', group: 'calm' }, { id: 'album breakdown', group: 'talk' }],
    digestNiches: ['rain ambience'],
  } });
  for (const m of ['../studio-iq-crawl.cjs', '../yt-watch.cjs']) delete require.cache[require.resolve(m)];
  const crawl = require('../studio-iq-crawl.cjs'); const watch = require('../yt-watch.cjs');
  assert.deepEqual(crawl.COMPETITORS, [{ id: 'UCaaaaaaaaaaaaaaaaaaaaaa', name: 'A' }]);
  assert.deepEqual(crawl.NICHES.map((n) => n.id), ['rain ambience', 'album breakdown']);
  assert.deepEqual(watch.SEED_NICHES, ['rain ambience']);
  assert.equal(watch.SEED_COMPETITORS.length, 1);
});

test('no pack: no seeded channels or niches', () => {
  pack.useForThisProcess({});
  for (const m of ['../studio-iq-crawl.cjs', '../yt-watch.cjs']) delete require.cache[require.resolve(m)];
  assert.deepEqual(require('../studio-iq-crawl.cjs').COMPETITORS, []);
  assert.deepEqual(require('../studio-iq-crawl.cjs').NICHES, []);
  assert.deepEqual(require('../yt-watch.cjs').SEED_COMPETITORS, []);
  assert.deepEqual(require('../yt-watch.cjs').SEED_NICHES, []);
  pack.useForThisProcess(null);
});
