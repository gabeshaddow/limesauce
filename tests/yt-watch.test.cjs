'use strict';
const test = require('node:test');
// The channel these fixtures treat as "mine" (owner.json is per machine, so tests set it).
require('../owner-core.cjs').useForThisProcess({ youtube: { id: 'UCownerchannel0000000000', handle: 'OwnChannel', name: 'Own Channel' } });
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const w = require('../yt-watch.cjs');

const NOW = Date.UTC(2026, 9, 17);
// Fixture is a made-up channel: 10 fireplace videos.
const OWN = [
  ['ownVideo001', 'Settle In Tonight: Cozy Apartment Fireplace & Soft Music to Rest', '20261002', 1938, 3840, 2160, 'Just / RELAX', 21355],
  ['ownVideo002', 'Cozy Fireplace Jazz | Quiet Music for Reading (2.5 Hours)', '20260925', 269, 3840, 2160, 'FIRESIDE JAZZ 4K', 9036],
  ['ownVideo003', 'Lo-Fi JAZZ Cozy Apartment Mix for Homework | 6+ Hours', '20260925', 219, 1920, 1068, '6 HOURS COZY 4K', 22382],
  ['ownVideo004', 'City Night Lo-Fi Jazz | Cozy Apartment, Rainy Windows & Fireplace', '20261002', 199, 1920, 1068, 'LOFI JAZZ', 23623],
  ['ownVideo005', 'Late Night Jazz Cozy Fireplace Music for Reading | 6 Hours', '20260927', 167, 3840, 2160, 'LATE NIGHT JAZZ 4K', 21355],
  ['-wnVideo006', 'Settle In for an Autumn Night Cozy Fireplace & Soft Jazz to Rest (7+ Hours)', '20261010', 58, 1920, 1068, 'JUST / RELAX / 7+ HOURS / 4K / ULTRA HD', 25252],
  ['ownVideo007', 'A Quiet Cozy Cabin Fireplace & Soft Jazz for Relaxation (7+ hours)', '20261012', 45, 1920, 1068, 'JUST / RELAX / 7+ HOURS / 4K / ULTRA HD', 25252],
  ['ownVideo008', 'Rainy Night in the City | Cozy Fireplace Jazz to Rest (6+ Hours)', '20261009', 40, 1920, 1068, 'RAINY TOKYO JAZZ', 23550],
  ['ownVideo009', 'Cozy Fireplace Lo-Fi Jazz Relaxing Autumn Night (7+ Hours)', '20261014', 27, 1920, 1068, 'COZY LOFI JAZZ 7+ HOURS 4K', 25252],
  ['ownVideo010', 'A Night High Over the City: Cozy Fireplace & Soft Jazz to Rest (7+ Hours)', '20261011', 20, 1920, 1068, 'JUST / RELAX / 7+ HOURS / 4K / ULTRA HD', 25054],
].map(([id, title, uploadDate, views, width, height, thumbText, duration]) => ({ id, title, uploadDate, views, width, height, fps: 24, thumbText, duration, tags: [], chapters: [] }));
const OTHER = [{ id: 'yt1', title: '(Unreleased) Kid Example & Friends Studio Footage', views: 413, duration: 148, tags: [] }];

test('auditVideos on a made-up channel: 10 videos, 5 false 4K, 7 at 1068p (odd size), all 24 fps, no chapters', () => {
  const a = w.auditVideos([...OWN, ...OTHER], { now: NOW });
  assert.equal(a.summary.ambienceVideos, 10);
  assert.equal(a.summary.otherVideos, 1);
  assert.equal(a.summary.falseFourK, 5);
  assert.equal(a.summary.oddResolution, 7);
  assert.equal(a.summary.lowFps, 10);
  assert.equal(a.summary.noChapters, 10);
  assert.match(a.summary.mixedAudience, /non-ambience/);
  const best = a.rows.find(r => r.id === 'ownVideo001');
  assert.ok(best.multiple >= 10, 'best video is a 10x outlier on its own channel');
  assert.ok(!best.flags.some(f => f.id === 'false-4k'));
  assert.ok(a.rows.find(r => r.id === '-wnVideo006').flags.some(f => f.id === 'repeat-thumbnail'));
  assert.ok(a.summary.tooClose >= 4);
});

test('broken auto chapters count as no chapters', () => {
  const a = w.auditVideos([{ ...OWN[0], chapters: [{ start: 0, title: '<Untitled Chapter 1>' }, { start: 100, title: 'Video duration' }] }], { now: NOW });
  assert.match(a.rows[0].flags.find(f => f.id === 'no-chapters').text, /Broken auto chapters/);
});

test('competitorSummary computes cadence from RSS dates and lists outliers', () => {
  const vids = [100, 100, 100, 100, 2000].map((v, i) => ({ id: 'c' + i, title: 't' + i, views: v, duration: 9000 }));
  const rss = [{ id: 'c4', published: '2026-10-10T00:00:00Z' }, { id: 'c3', published: '2026-10-07T00:00:00Z' }, { id: 'c2', published: '2026-10-04T00:00:00Z' }];
  const s = w.competitorSummary({ name: 'X' }, vids, { now: NOW, rss });
  assert.equal(s.cadenceDays, 3);
  assert.equal(s.outliers[0].id, 'c4');
  assert.equal(s.outliers[0].tier, 20);
  assert.equal(s.outliers[0].viewsPerDay, Math.round(2000 / 7));
});

test('newUploads and notableChanges report each item once', () => {
  assert.deepEqual(w.newUploads(['a'], [{ id: 'a' }, { id: 'b' }]).map(v => v.id), ['b']);
  const items = w.notableChanges({ prevReported: ['o:x1'], competitorOutliers: [{ id: 'x1', multiple: 9, title: 'a' }, { id: 'x2', multiple: 6, title: 'b', channel: 'GHJ', views: 5000 }, { id: 'x3', multiple: 4, title: 'c' }],
    own: [{ id: 'o1', title: 'mine', viewsPerDay: 100, views: 1900 }, { id: 'o2', viewsPerDay: 5 }, { id: 'o3', viewsPerDay: 6 }] });
  assert.deepEqual(items.map(i => i.key), ['o:x2', 'u:o1:3']);
  assert.match(items[0].text, /6x/);
});

test('createYtWatch ownAudit runs on stubbed yt-data and OCR with no network', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ytw-'));
  const byId = Object.fromEntries(OWN.map(v => [v.id, v]));
  const data = {
    channel: async () => ({ ok: true, fetchedAt: '2026-10-17T00:00:00Z', data: { channel: 'Sam Rivera', subscribers: 803, videos: [...OWN, ...OTHER].map(v => ({ id: v.id, title: v.title, views: v.views, duration: v.duration })) } }),
    video: async (id) => ({ ok: true, data: { ...byId[id], thumbText: undefined } }),
  };
  const watch = w.createYtWatch({ data, cacheDir: dir, now: () => NOW, download: async (u, f) => fs.writeFileSync(f, 'x'), ocr: async (f) => byId[path.basename(f, '.jpg')].thumbText });
  const r = await watch.ownAudit();
  assert.equal(r.ok, true);
  assert.equal(r.summary.falseFourK, 5);
  assert.equal(r.channel.subscribers, 803);
  assert.ok(fs.existsSync(path.join(dir, 'thumbs', 'ownVideo001.txt')));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('cleanOcr drops unreadable OCR fragments and keeps real words', () => {
  assert.equal(w.cleanOcr('4K / ULTRA HD / e23\uFFFDq / ITARTe'), '4K / ULTRA HD');
  assert.equal(w.cleanOcr('Just / RELAX'), 'Just / RELAX');
});

test('dailyDigest: the first run seeds the baseline silently and posts nothing', () => {
  const comp = Array.from({ length: 40 }, (_, i) => ({ id: 'c' + i, title: 't' + i, multiple: 5 + i, views: 1000 }));
  const own = [{ id: 'o1', title: 'mine', viewsPerDay: 100, views: 1900 }, { id: 'o2', viewsPerDay: 5 }, { id: 'o3', viewsPerDay: 6 }];
  const r = w.dailyDigest({ state: {}, competitorOutliers: comp, own });
  assert.equal(r.seeded, true);
  assert.deepEqual(r.post, []);
  assert.ok(r.state.baselineAt);
  assert.ok(r.state.reported.includes('o:c39') && r.state.reported.includes('u:o1:3'));
  // same data the next day: nothing new, nothing posted
  const again = w.dailyDigest({ state: r.state, competitorOutliers: comp, own });
  assert.equal(again.seeded, false);
  assert.deepEqual(again.post, []);
});

test('dailyDigest: later runs post only new outliers, top 5 by multiple, plus own-video changes', () => {
  const base = w.dailyDigest({ state: {}, competitorOutliers: [{ id: 'old', multiple: 50, title: 'old' }] }).state;
  const fresh = [3, 6, 9, 12, 7, 30, 5.5, 8].map((m, i) => ({ id: 'n' + i, title: 'new ' + i, multiple: m, views: 1000, channel: 'X' }));
  const own = [{ id: 'o1', title: 'mine', viewsPerDay: 100, views: 1900 }, { id: 'o2', viewsPerDay: 5 }, { id: 'o3', viewsPerDay: 6 }];
  const r = w.dailyDigest({ state: base, competitorOutliers: [{ id: 'old', multiple: 50, title: 'old' }], nicheOutliers: fresh, own });
  const outs = r.post.filter(i => i.key.startsWith('o:')).map(i => i.key);
  assert.deepEqual(outs, ['o:n5', 'o:n3', 'o:n2', 'o:n7', 'o:n4']); // 30, 12, 9, 8, 7 (3x is below the 5x bar; 'old' was seen)
  assert.equal(r.held, 2); // 6x and 5.5x are new but over the cap
  assert.deepEqual(r.post.filter(i => i.key.startsWith('u:')).map(i => i.key), ['u:o1:3']);
  assert.ok(r.state.reported.includes('o:n1'), 'held items are marked seen so they never pile up');
});
