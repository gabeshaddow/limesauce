'use strict';
// Studio IQ index, collectors and queries on an in-memory database with fake yt-dlp data.
const test = require('node:test');
const assert = require('node:assert');
const { openDb, createIndex, guessLang } = require('../studio-iq-db.cjs');
const { createCrawler, nicheSuggestQueries, pickSnowball, denseTargets, scoreKeyword, suggestDepth } = require('../studio-iq-crawl.cjs');
const { createQueries } = require('../studio-iq-query.cjs');

const H = 3600000;
const T0 = Date.UTC(2026, 9, 18, 12);

function setup(t = T0) {
  let clock = t;
  const db = openDb(':memory:');
  const index = createIndex(db, { now: () => clock });
  const q = createQueries(db, { now: () => clock, own: { id: 'UCown0000000000000000000' } });
  return { db, index, q, tick: (ms) => { clock += ms; }, now: () => clock };
}

test('VPH comes from our own snapshot deltas, never from one snapshot', () => {
  const { index, q, tick } = setup();
  index.upsertChannel({ id: 'UCa', name: 'A', role: 'competitor' });
  const vids = Array.from({ length: 6 }, (_, i) => ({ id: 'v' + i, channelId: 'UCa', title: 'fireplace jazz ' + i, duration: 3600, views: 1001 * (i + 1), published: new Date(T0 - 2 * 24 * H).toISOString() }));
  index.ingestVideos(vids, { source: 'test' });
  let r = q.outliers({}).rows.find(x => x.id === 'v5');
  assert.equal(r.vph, null, 'one snapshot gives no VPH');
  tick(2 * H);
  index.ingestVideos(vids.map(v => ({ ...v, views: v.views + (v.id === 'v5' ? 600 : 20) })), { source: 'test' });
  r = q.outliers({ sort: 'vph' }).rows[0];
  assert.equal(r.id, 'v5');
  assert.equal(r.vph, 300);
  assert.equal(r.vphHours, 2);
  assert.ok(r.multiple > 1.5, 'multiple vs channel median');
  assert.equal(q.indexStats().withVph, 6);
});

test('outlier multiple needs 5 channel videos; breakout = new and top 10% VPH or 3x', () => {
  const { index, q, tick } = setup();
  index.ingestVideos([{ id: 'x1', channelId: 'UCsmall', title: 'one', duration: 600, views: 50000 }], { source: 't' });
  const base = Array.from({ length: 9 }, (_, i) => ({ id: 'b' + i, channelId: 'UCb', title: 'cozy cabin ' + i, duration: 3600, views: 1000, published: new Date(T0 - 300 * 24 * H).toISOString() }));
  const hot = { id: 'hot', channelId: 'UCb', title: 'cozy cabin new', duration: 3600, views: 5000, published: new Date(T0 - 3 * 24 * H).toISOString() };
  index.ingestVideos([...base, hot], { source: 't', niche: 'cozy cabin ambience' });
  tick(H);
  index.ingestVideos([...base.map(b => ({ ...b, views: 1001 })), { ...hot, views: 5400 }], { source: 't', niche: 'cozy cabin ambience' });
  const rows = q.outliers({}).rows;
  assert.equal(rows.find(r => r.id === 'x1').multiple, null);
  const h = rows.find(r => r.id === 'hot');
  assert.equal(h.multiple, 5.4);
  assert.equal(h.breakout, true);
  assert.equal(q.outliers({ breakoutsOnly: true }).rows.length, 1);
  assert.equal(q.outliers({ niche: 'cozy cabin ambience', maxAgeDays: 7 }).rows.length, 1);
});

test('keyword score adds suggest depth; inspector splits related, matching and questions', () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({ id: 'k' + i, title: 'fireplace jazz night ' + i, views: 100000 + i, channelId: 'UC' + i }));
  const a = scoreKeyword('fireplace jazz', rows, { suggestCount: 10, now: T0 });
  const b = scoreKeyword('fireplace jazz', rows, { suggestCount: 0, now: T0 });
  assert.ok(a.score > b.score);
  assert.equal(suggestDepth(10), 100);
  assert.ok(a.searchVolumeEst > 0);
  const { index, q } = setup();
  index.ingestVideos(rows.map(r => ({ ...r, duration: 3600 })), { source: 't' });
  index.saveSerp('fireplace jazz', rows);
  index.saveSuggestions('fireplace jazz', 'fireplace jazz', ['fireplace jazz music', 'fireplace jazz christmas']);
  index.saveSuggestions('fireplace jazz', 'how fireplace jazz', ['how to make fireplace jazz videos']);
  index.saveSuggestions('fireplace jazz', 'fireplace jazz c', ['cozy coffee shop jazz']);
  index.saveKeyword(a, { niche: 'fireplace jazz', tracked: 1 });
  const k = q.keyword('fireplace jazz');
  assert.equal(k.found, true);
  assert.equal(k.top.length, 20);
  assert.equal(k.top[0].pos, 1);
  assert.deepEqual(k.matching.map(x => x.keyword).sort(), ['fireplace jazz christmas', 'fireplace jazz music']);
  assert.equal(k.questions[0].keyword, 'how to make fireplace jazz videos');
  assert.equal(k.related[0].keyword, 'cozy coffee shop jazz');
  assert.equal(q.keyword('nothing here').found, false);
});

test('rank tracker reads our positions from each stored search', () => {
  const { index, q, db, tick } = setup();
  db.prepare('INSERT INTO rank_targets VALUES (?,?)').run('harlem fireplace jazz', T0);
  const mk = (ownPos) => Array.from({ length: 30 }, (_, i) => ({ id: i + 1 === ownPos ? 'mine' : 'o' + i, channelId: i + 1 === ownPos ? 'UCown0000000000000000000' : 'UCx', title: 't' + i, views: 10 }));
  index.ingestVideos(mk(12), { source: 't' }); index.saveSerp('harlem fireplace jazz', mk(12), T0, 50);
  tick(24 * H);
  index.saveSerp('harlem fireplace jazz', mk(7), T0 + 24 * H, 50);
  const r = q.ranks().keywords[0];
  assert.equal(r.current, 7); assert.equal(r.previous, 12); assert.equal(r.runs, 2);
});

test('rank tracker: a shallow search that misses our video says nothing about a place below 20', () => {
  const { index, q, db } = setup();
  const kw = 'harlem fireplace jazz';
  db.prepare('INSERT INTO rank_targets VALUES (?,?)').run(kw, T0);
  const mk = (n, ownPos) => Array.from({ length: n }, (_, i) => ({ id: i + 1 === ownPos ? 'mine' : 'o' + i, channelId: i + 1 === ownPos ? 'UCown0000000000000000000' : 'UCx', title: 't' + i, views: 10 }));
  const run = (h, n, ownPos) => { index.ingestVideos(mk(n, ownPos), { source: 't' }); index.saveSerp(kw, mk(n, ownPos), T0 + h * H, n); return q.ranks().keywords[0]; };
  // Only shallow searches so far: they are all there is, so they stay.
  const only = run(0, 20);
  assert.deepEqual([only.current, only.runs, only.searchedDepth], [null, 1, 20]);
  run(24, 50, 30);
  const r = run(48, 20);
  assert.deepEqual([r.current, r.runs, r.searchedDepth], [30, 1, 50]);
  // A shallow search that does find our video counts, and a deep one without it is a real drop.
  const up = run(72, 20, 9);
  assert.deepEqual([up.current, up.previous, up.runs], [9, 30, 2]);
  const gone = run(96, 50);
  assert.deepEqual([gone.current, gone.previous, gone.searchedDepth], [null, 9, 50]);
});

test('SEO score has a checklist with fixes', () => {
  const { q } = setup();
  const bad = q.seoScore({ title: 'Video', description: '', tags: '[]', chapters: 0, duration: 3600 }, { keyword: 'fireplace jazz' });
  const good = q.seoScore({ title: 'Fireplace Jazz in a Harlem Apartment, Slow Piano and Rain', description: 'Fireplace jazz for a rainy night. ' + 'x'.repeat(220), tags: JSON.stringify(['fireplace jazz', 'jazz', 'fireplace', 'cozy', 'rain', 'piano', 'harlem', 'night'].concat(Array.from({ length: 6 }, (_, i) => 'relaxing fireplace jazz music ' + i + ' long tail tag text here'))), chapters: 4, duration: 3600 }, { keyword: 'fireplace jazz', thumbText: 'QUIET HOURS' });
  assert.ok(good.score > bad.score + 50, good.score + ' vs ' + bad.score);
  assert.ok(bad.checks.find(c => c.id === 'chapters').fix.length > 0);
  assert.equal(good.checks.find(c => c.id === 'chapters').ok, true);
  const fake4k = q.seoScore({ title: 'Cozy Fireplace Jazz 4K', description: '', tags: '[]', chapters: 0, duration: 3600, width: 1920, height: 1068 }, { keyword: 'fireplace jazz' });
  assert.equal(fake4k.checks.find(c => c.id === 'honest-4k').ok, false);
});

test('planning helpers: suggest queries, snowball cap, dense targets, language guess', () => {
  const qs = nicheSuggestQueries('Sleep Stories');
  assert.equal(qs[0], 'sleep stories'); assert.ok(qs.includes('how sleep stories'));
  const chans = Array.from({ length: 10 }, (_, i) => ({ id: 'c' + i, role: 'discovered', hits: i, last_crawled: i < 3 ? T0 : null }));
  const p = pickSnowball(chans, { cap: 6, maxPerRun: 10, now: T0 + H });
  assert.ok(p.length <= 6); assert.ok(p.every(c => !c.last_crawled));
  assert.deepEqual(denseTargets([{ id: 'a', newest: T0 - H }, { id: 'b', newest: T0 - 72 * H }], { now: T0 }), ['a']);
  assert.equal(guessLang('Lofi Jazz para dormir'), 'es'); assert.equal(guessLang('暖炉 ジャズ'), 'ja'); assert.equal(guessLang('Cozy fireplace'), 'en');
});

test('crawler fills the index from fake yt-dlp data at one call at a time, then rescores', async () => {
  const { index, q, now } = setup();
  const vids = (ch, n) => Array.from({ length: n }, (_, i) => ({ id: ch + 'v' + i, title: 'fireplace jazz ' + i, views: 100 * (i + 1), duration: 3600, channelId: ch, timestamp: Math.floor((T0 - (i + 1) * 86400000) / 1000) }));
  const calls = [];
  const data = {
    channel: async (id, n, o) => { calls.push('tab:' + id + (o && o.tab ? ':' + o.tab : '')); return { ok: true, data: { channel: 'Ch ' + id, handle: '@' + id, subscribers: 1000, videos: o && o.tab === 'shorts' ? [] : vids(id, 8) } }; },
    rss: async (id) => { calls.push('rss:' + id); return { ok: true, data: [{ id: id + 'v0', channelId: id, title: 'fireplace jazz 0', published: new Date(T0 - 86400000).toISOString(), views: 150 }] }; },
    search: async (kw, n) => { calls.push('search:' + kw); return { ok: true, data: vids('UCs' + kw.length, 20).map(v => ({ ...v, channel: 'S' })) }; },
    suggest: async (qq) => { calls.push('suggest:' + qq); return { ok: true, data: [qq + ' music', 'how ' + qq] }; },
    video: async () => ({ ok: false, error: 'not used' }),
  };
  const c = createCrawler({ data, index, now, budgetMs: 60000 });
  const stats = await c.nightly({ niches: [{ id: 'fireplace jazz', group: 'fireplace' }], competitors: [{ id: 'UCcomp', name: 'Comp' }], own: { id: 'UCown0000000000000000000' }, keywordsPerNiche: 1 });
  assert.ok(stats.snapshots > 20);
  assert.equal(stats.errors, 0);
  const s = q.indexStats();
  assert.ok(s.channels >= 3 && s.videos >= 20 && s.keywordsScored >= 1, JSON.stringify(s));
  assert.ok(calls.includes('rss:UCcomp'));
  assert.ok(calls.some(x => x.startsWith('suggest:how fireplace jazz')));
  const k = q.keyword('fireplace jazz');
  assert.ok(k.found && k.inputs.channelsWithSubs >= 1, 'rescore used channel subscribers learned by the snowball');
});

test('CSV export of outliers and the sensitive-word check', () => {
  const { index, q } = setup();
  index.ingestVideos(Array.from({ length: 6 }, (_, i) => ({ id: 'c' + i, channelId: 'UCc', title: i ? 'calm "fire", jazz' : 'Gun range jazz', duration: 3600, views: 100 * (i + 1) })), { source: 't' });
  const c = q.outliersCsv({});
  assert.equal(c.rows, 6);
  assert.match(c.csv.split('\n')[0], /^id,title,channel/);
  assert.ok(c.csv.includes('"calm ""fire"", jazz"'));
  const { controversial } = require('../studio-iq-query.cjs');
  assert.deepEqual(controversial('Gun range jazz'), ['gun']);
  assert.deepEqual(controversial('Cozy fireplace jazz'), []);
});

test('rounded list counts (1.1M, 34K) never make a VPH', () => {
  const { index, q, tick } = setup();
  const vids = Array.from({ length: 5 }, (_, i) => ({ id: 'r' + i, channelId: 'UCr', title: 't' + i, duration: 3600, views: 1199477 + i }));
  index.ingestVideos(vids, { source: 'rss' });
  tick(H);
  index.ingestVideos(vids.map(v => ({ ...v, views: 1100000 })), { source: 'tab (rounded)' });
  assert.equal(q.outliers({}).rows.find(r => r.id === 'r0').vph, null);
  tick(H);
  index.ingestVideos(vids.map(v => ({ ...v, views: v.views + 240 })), { source: 'rss' });
  const r = q.outliers({}).rows.find(x => x.id === 'r0');
  assert.equal(r.vph, 120); assert.equal(r.vphHours, 2);
  const { isExactViews } = require('../studio-iq-query.cjs');
  assert.equal(isExactViews(1100000), false); assert.equal(isExactViews(1199477), true); assert.equal(isExactViews(1200), false); assert.equal(isExactViews(999), true);
});

test('bestTime with a niche filter runs (myChannel calls it with fireplace jazz; it threw "strict is not defined")', () => {
  const { index, q } = setup();
  index.upsertChannel({ id: 'UCa', name: 'A', role: 'competitor', niche: 'fireplace jazz' });
  index.ingestVideos([{ id: 'b1', channelId: 'UCa', title: 'fireplace jazz', duration: 3600, views: 100, published: new Date(T0 - 24 * H).toISOString(), niche: 'fireplace jazz' }], { source: 'test' });
  const all = q.outliers({}).rows; assert.equal(all[0].niche, 'fireplace jazz', 'the row must carry the niche or the filter short-circuits');
  const r = q.bestTime({ niche: 'fireplace jazz' });
  assert.ok(Array.isArray(r.bestHours)); assert.ok(Array.isArray(r.bestDays));
  assert.ok(Array.isArray(q.bestTime({ niche: 'fireplace jazz', strict: false }).bestHours));
});
