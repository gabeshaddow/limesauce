'use strict';
const test = require('node:test');
const assert = require('node:assert');
const s = require('../yt-score.cjs');

const NOW = Date.UTC(2026, 9, 17);

test('median handles odd, even and empty lists', () => {
  assert.equal(s.median([3, 1, 2]), 2);
  assert.equal(s.median([1, 2, 3, 4]), 2.5);
  assert.equal(s.median([]), null);
});

test('keywordScore follows the shown formula exactly', () => {
  const results = Array.from({ length: 20 }, (_, i) => ({ id: 'v' + i, title: i < 10 ? 'Fireplace Jazz ' + i : 'Cozy fire ' + i, views: 100000, channelId: i < 4 ? 'small' : 'big' }));
  const r = s.keywordScore('fireplace jazz', results, { subsByChannel: { small: 5000, big: 1000000 }, now: NOW });
  // demand: no dates -> (0.6*log10(100001)/6*100 + 0.25*log10(2000001)/8*100)/0.85
  const dMed = 100 * Math.log10(100001) / 6, dSum = 100 * Math.log10(2000001) / 8;
  const demand = (0.6 * dMed + 0.25 * dSum) / 0.85;
  const medSubs = (5000 + 1000000) / 2; // two unique channels
  const comp = (0.5 * (100 * Math.log10(medSubs + 1) / 6.3) + 0.3 * 50) / 0.8;
  const opp = Math.min(100, 4 / 20 * 200);
  assert.equal(r.score, Math.round(0.5 * demand + 0.4 * (100 - comp) + 0.1 * opp));
  assert.equal(r.inputs.titleMatchRate, 50);
  assert.equal(r.inputs.smallChannelWinners, 4);
  assert.match(r.formula, /0\.5 x Demand/);
  assert.ok(r.score >= 0 && r.score <= 100);
});

test('keywordScore uses dates for freshness and age when known', () => {
  const results = Array.from({ length: 5 }, (_, i) => ({ id: 'v' + i, title: 'rain', views: 1000, channelId: 'c' }));
  const datesById = { v0: '20260901', v1: '20260101', v2: '20200101', v3: '20190101', v4: '20261001' };
  const r = s.keywordScore('rain', results, { subsByChannel: { c: 100 }, datesById, now: NOW });
  assert.equal(r.inputs.top5Dated, 5);
  assert.equal(r.inputs.top5FreshShare, 60);
  assert.equal(r.inputs.top5OldShare, 40);
});

test('outliers: multiples vs channel median, tiers 3/5/10/20, Shorts excluded from the median', () => {
  const vids = [100, 100, 100, 100, 300, 500, 1000, 2000].map((v, i) => ({ id: 'v' + i, views: v, duration: 3600, uploadDate: '20261007' }));
  vids.push({ id: 'short', views: 99999, duration: 30 });
  const o = s.outliers(vids, { now: NOW });
  assert.equal(o.median, 200);
  const by = Object.fromEntries(o.rows.map(r => [r.id, r]));
  assert.equal(by.v4.tier, 0); // 1.5x
  assert.equal(by.v6.tier, 5); // 5x
  assert.equal(by.v7.tier, 10); // 10x
  assert.equal(by.short.short, true);
  assert.equal(by.v7.viewsPerDay, 200); // 2000 views over 10 days
  assert.equal(s.outlierTier(20), 20);
  assert.equal(s.outlierTier(3), 3);
  assert.equal(s.outlierTier(2.9), 0);
});

test('titleScore rewards place, month, instrument and novelty; flags false 4K and em dashes', () => {
  const good = s.titleScore('Quiet Library Fireplace, Slow Jazz Piano and Rain for Reading', { keywords: ['fireplace jazz'], recent: ['Cozy Fireplace & Soft Jazz to Rest'] });
  assert.equal(good.parts.specificity, 30);
  assert.ok(good.found.place.includes('library'));
  const generic = s.titleScore('Cozy Fireplace & Soft Jazz to Rest', { keywords: ['fireplace jazz'], recent: ['Cozy Fireplace & Soft Jazz to Rest'] });
  assert.equal(generic.parts.novelty, 0);
  assert.ok(good.score > generic.score);
  const fake = s.titleScore('Fireplace Jazz 4K \u2014 7 Hours', {});
  assert.equal(fake.flags.length, 2);
  assert.equal(s.titleScore('Fireplace Jazz 4K', { verified4k: true }).flags.length, 0);
});

test('earningsEstimate is labelled as an estimate', () => {
  const e = s.earningsEstimate(10000, 'ambience');
  assert.deepEqual([e.low, e.high], [20, 60]);
  assert.match(e.label, /Estimate/);
});

test('seasonCalendar on 2026-10-17: harvest open, Christmas opens Oct 25 with upload by Nov 20', () => {
  const c = s.seasonCalendar(new Date(2026, 9, 17, 12).getTime());
  const by = Object.fromEntries(c.windows.map(w => [w.id, w]));
  assert.equal(by.harvest.status, 'open');
  assert.equal(by.christmas.status, 'upcoming');
  assert.equal(by.christmas.opens, '2026-10-25');
  assert.equal(by.christmas.uploadBy, '2026-11-20');
  assert.equal(by.christmas.daysUntilOpen, 8);
  const jan = s.seasonCalendar(new Date(2027, 0, 5).getTime()).windows.find(w => w.id === 'january');
  assert.equal(jan.status, 'open');
  assert.equal(jan.uploadBy, '2027-01-10');
});
