'use strict';
// yt-data: parsers, query expansion, cache and the 1 request/second limiter with 429 back off. No network.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const d = require('../yt-data.cjs');

const FLAT = { entries: [
  { _type: 'url', id: 'aaa', title: 'Cozy Fireplace Jazz', view_count: 920954, channel: 'Relax TV', channel_id: 'UC1', uploader_id: '@relax', duration: 43200, channel_is_verified: true },
  { _type: 'url', id: 'bbb', title: 'Rain Jazz', view_count: 1200, channel: 'Small', channel_id: 'UC2', duration: 3600 },
  { _type: 'playlist', id: 'pl' },
] };

test('expansionQueries covers seed, a to z, question and seasonal words without duplicates', () => {
  const q = d.expansionQueries('Fireplace  Jazz');
  assert.equal(q[0], 'fireplace jazz');
  assert.ok(q.includes('fireplace jazz a') && q.includes('fireplace jazz z'));
  assert.ok(q.includes('how fireplace jazz') && q.includes('fireplace jazz for'));
  assert.ok(q.includes('fireplace jazz christmas'));
  assert.equal(new Set(q).size, q.length);
  assert.ok(!d.expansionQueries('winter jazz').includes('winter jazz winter'));
  assert.deepEqual(d.expansionQueries(''), []);
});

test('parseSuggest reads the firefox client shape and survives junk', () => {
  assert.deepEqual(d.parseSuggest('["fireplace jazz",["fireplace jazz music","fireplace jazz 10 hours"]]'), ['fireplace jazz music', 'fireplace jazz 10 hours']);
  assert.deepEqual(d.parseSuggest('<html>'), []);
  assert.deepEqual(d.parseSuggest([1, 2]), []);
});

test('parseFlatEntries and parseChannelTab keep the fields the scores need', () => {
  const rows = d.parseFlatEntries(FLAT);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { id: 'aaa', title: 'Cozy Fireplace Jazz', views: 920954, duration: 43200, channel: 'Relax TV', channelId: 'UC1', handle: '@relax', verified: true, uploadDate: null, timestamp: null, liveStatus: null });
  const tab = d.parseChannelTab({ ...FLAT, channel: 'Relax TV', channel_id: 'UC1', channel_follower_count: 213000, uploader_id: '@relax' });
  assert.equal(tab.subscribers, 213000);
  assert.equal(tab.videos.length, 2);
});

test('parseVideoMeta picks the true video size and max fps from formats', () => {
  const m = d.parseVideoMeta({ id: 'x', title: 't', width: 1920, height: 1068, upload_date: '20261010', view_count: 58, tags: ['a'], chapters: [{ start_time: 0, title: '<Untitled Chapter 1>' }],
    formats: [{ vcodec: 'avc1', width: 640, height: 356, fps: 24 }, { vcodec: 'vp9', width: 1920, height: 1068, fps: 24 }, { vcodec: 'none', acodec: 'opus' }] });
  assert.equal(m.width, 1920); assert.equal(m.height, 1068); assert.equal(m.fps, 24);
  assert.equal(m.chapters[0].title, '<Untitled Chapter 1>');
  assert.equal(m.uploadDate, '20261010');
});

test('parseRss reads id, title, publish time and views', () => {
  const xml = '<feed><entry><yt:videoId>v1</yt:videoId><yt:channelId>UC1</yt:channelId><title>Fall &amp; Fire</title><published>2026-10-01T10:00:00+00:00</published><media:group><media:community><media:statistics views="78000"/></media:community></media:group></entry><entry><yt:videoId>v2</yt:videoId><title>B</title><published>2026-09-01T00:00:00+00:00</published></entry></feed>';
  const r = d.parseRss(xml);
  assert.equal(r.length, 2);
  assert.deepEqual(r[0], { id: 'v1', channelId: 'UC1', title: 'Fall & Fire', published: '2026-10-01T10:00:00+00:00', views: 78000 });
  assert.equal(r[1].views, null);
});

test('limiter keeps at least 1 s between calls and backs off on 429', async () => {
  let clock = 0; const sleeps = [];
  const sleep = async (ms) => { sleeps.push(ms); clock += ms; };
  const lim = d.createLimiter({ minIntervalMs: 1000, baseBackoffMs: 4000, sleep, now: () => clock });
  const stamps = [];
  await Promise.all([1, 2, 3].map(() => lim.run(async () => { stamps.push(clock); return 1; })));
  assert.ok(stamps[1] - stamps[0] >= 1000 && stamps[2] - stamps[1] >= 1000);
  let n = 0;
  const v = await lim.run(async () => { n++; if (n < 3) { const e = new Error('HTTP Error 429: Too Many Requests'); throw e; } return 'ok'; });
  assert.equal(v, 'ok');
  assert.equal(lim.stats.retries, 2);
  assert.ok(sleeps.includes(4000) && sleeps.includes(8000));
  await assert.rejects(lim.run(async () => { throw new Error('404'); }), /404/);
});

test('createYtData caches by key, serves stale data on failure and reports source and time', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ytc-'));
  let clock = Date.UTC(2026, 9, 17); let calls = 0; let fail = false;
  const lim = d.createLimiter({ minIntervalMs: 0, sleep: async () => {}, now: () => clock });
  const yt = d.createYtData({ ytdlp: 'yt-dlp', cacheDir: dir, limiter: lim, now: () => clock,
    fetchText: async () => { calls++; if (fail) throw new Error('HTTP 503'); return '["q",["a","b"]]'; },
    runExe: async (exe, args) => { calls++; assert.ok(args.includes('ytsearch20:fireplace jazz')); return JSON.stringify(FLAT); } });
  const a = await yt.suggest('q');
  assert.deepEqual(a.data, ['a', 'b']); assert.equal(a.cached, false); assert.equal(a.source, 'YouTube search suggestions'); assert.ok(a.fetchedAt.startsWith('2026-10-17'));
  const b = await yt.suggest('q');
  assert.equal(b.cached, true); assert.equal(calls, 1);
  clock += 2 * 86400000; fail = true;
  const c = await yt.suggest('q');
  assert.equal(c.ok, true); assert.equal(c.stale, true); assert.match(c.warning, /503/);
  const s = await yt.search('fireplace jazz', 20);
  assert.equal(s.data.length, 2); assert.equal(s.source, 'yt-dlp ytsearch20');
  fs.rmSync(dir, { recursive: true, force: true });
});
