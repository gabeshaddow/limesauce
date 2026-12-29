'use strict';
const test = require('node:test');
const assert = require('node:assert');
const S = require('../post-schedule.cjs');
const { planVersions } = require('../post-variants.cjs');
const SEED = require('./fixtures/post-accounts-sample.json').accounts;

const acc = (id) => SEED.find(a => a.id === id);
const byId = Object.fromEntries(SEED.map(a => [a.id, a]));
const LA = 'America/Los_Angeles';
const NOW = Date.parse('2026-10-18T19:00:00Z'); // noon in Los Angeles (PDT)

test('time zone helpers round-trip Los Angeles wall-clock times across DST', () => {
  const t = S.zonedToUtc(2026, 10, 18, 18, 30, LA);
  assert.equal(new Date(t).toISOString(), '2026-10-19T01:30:00.000Z');
  const w = S.zonedToUtc(2026, 12, 1, 18, 30, LA);
  assert.equal(new Date(w).toISOString(), '2026-12-02T02:30:00.000Z');
  assert.deepEqual(S.localParts(t, LA).h, 18);
});

test('every version lands inside its account window, after the review lead time, spread across accounts', () => {
  const content = { kind: 'clip', w: 1080, h: 1920, duration: 23, title: 'x', hook: 'They left because the van was full' };
  const accounts = [acc('risingdaily'), acc('songdiary'), acc('onesongeverydaychallenge365'), acc('samrivera')];
  const { versions } = planVersions(content, accounts);
  const r = S.plan(versions, byId, { tz: LA, now: NOW });
  assert.deepEqual(r.warnings, []);
  for (const v of versions) {
    const at = Date.parse(v.schedule.at);
    assert.ok(at >= NOW + 120 * 60000, v.id);
    const lp = S.localParts(at, LA);
    const mins = lp.h * 60 + lp.min;
    const wins = S.windowsFor(byId[v.accountId], v.platform);
    assert.ok(wins.some(w => mins >= w.a && mins <= w.b + 30), `${v.id} at ${v.schedule.local} outside ${JSON.stringify(wins)}`);
  }
  assert.ok(S.minPlatformGap(versions) >= 40, 'same platform at least 40 minutes apart');
  const tiktokTimes = versions.filter(v => v.platform === 'tiktok').map(v => v.schedule.at);
  assert.equal(new Set(tiktokTimes).size, tiktokTimes.length);
  // The fourth account moves to another day.
  const g = versions.find(v => v.accountId === 'samrivera');
  assert.match(g.schedule.reason, /day \+1/);
});

test('Fireplace pacing guard keeps long releases 3 days apart', () => {
  const { versions } = planVersions({ kind: 'fireplace', w: 3840, h: 2160, duration: 7200, title: 'Late night jazz' }, [acc('lofilounge')]);
  const last = '2026-10-18T10:00:00Z';
  S.plan(versions, byId, { tz: LA, now: NOW, lastFireplaceAt: last });
  const yt = versions.find(v => v.platform === 'youtube-long');
  assert.ok(Date.parse(yt.schedule.at) >= Date.parse(last) + 3 * 86400000);
  assert.match(yt.schedule.reason, /Fireplace pacing/);
});

test('existing scheduled posts are respected with the minimum gap', () => {
  const content = { kind: 'clip', w: 1080, h: 1920, duration: 23, hook: 'h' };
  const { versions } = planVersions(content, [acc('risingdaily')], { only: ['tiktok'] });
  S.plan(versions, byId, { tz: LA, now: NOW });
  const first = versions[0].schedule.at;
  const again = planVersions(content, [acc('risingdaily')], { only: ['tiktok'] }).versions;
  S.plan(again, byId, { tz: LA, now: NOW, existing: [{ platform: 'tiktok', at: first }] });
  assert.ok(Math.abs(Date.parse(again[0].schedule.at) - Date.parse(first)) >= 40 * 60000);
});
