'use strict';
// Slice 9: opportunity-v1 factor panel, missing evidence, 10k boundary, age direction, rounding,
// confidence, title profiles, typed Create handoff, Retry-After back off and the cached ranked view.
// Synthetic unit fixtures only (labelled), in-memory SQLite, injected sleep/fetch: no crawl, no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
// Made-up lists, so this test never reads the personal pack of the PC it runs on. Set before the modules that read it.
require('../personal-pack.cjs').useForThisProcess({ 'youtube-research': { niches: [{ id: 'fireplace jazz', group: 'fireplace' }] } });
require('../owner-core.cjs').useForThisProcess({});
const { keywordScore } = require('../yt-score.cjs');
const { opportunityTitles, titleProfileFor, videoBrief, validateBrief } = require('../yt-pack.cjs');
const { createLimiter, createYtData, retryAfterMs } = require('../yt-data.cjs');
const { openDb, createIndex } = require('../studio-iq-db.cjs');
const { createQueries } = require('../studio-iq-query.cjs');

const DAY = 86400000;
const now = Date.UTC(2026, 9, 31);
const rows = Array.from({ length: 10 }, (_, i) => ({ id: 'unit' + i, title: 'guitar tutorial basics', channelId: 'c' + i, views: 20000 }));
const opts = (o = {}) => ({ profile: 'opportunity-v1', now, observedAt: now, subsByChannel: Object.fromEntries(rows.map(r => [r.channelId, 5000])), datesById: Object.fromEntries(rows.map(r => [r.id, now - 100 * DAY])), ...o });
const score = (r = rows, o = {}) => keywordScore('guitar tutorial', r, opts(o));
const part = (s, f, p) => s.panel.find(x => x.key === f).parts.find(x => x.key === p);

test('factor panel recomputes every transform from raw readings with explicit weights', () => {
  const s = score(rows, { suggestCount: 4 });
  assert.equal(s.status, 'scored');
  // views/day = 20000/100 = 200 -> log10(201)/4*100
  assert.equal(part(s, 'demand', 'velocity').raw, 200);
  assert.equal(part(s, 'demand', 'velocity').value, Math.round(Math.log10(201) / 4 * 1000) / 10);
  assert.equal(part(s, 'demand', 'autocomplete').value, 40);
  assert.equal(part(s, 'demand', 'velocity').weight + part(s, 'demand', 'autocomplete').weight, 1);
  // every title fully covers the keyword -> relevance gap 0; nothing older than 730 days -> stale 0
  assert.equal(part(s, 'supplyGap', 'relevance').raw, 1); assert.equal(part(s, 'supplyGap', 'relevance').value, 0);
  assert.equal(part(s, 'supplyGap', 'stale').value, 0);
  // all 10 channels are 5000 subs with 20000 views -> 10 of 10 small wins; views/sub 4
  assert.equal(part(s, 'winnability', 'smallWins').raw, '10 of 10');
  assert.equal(part(s, 'winnability', 'viewsPerSub').raw, 4);
  assert.equal(part(s, 'winnability', 'viewsPerSub').value, Math.round(Math.log10(5) / Math.log10(11) * 1000) / 10);
  for (const f of s.panel) assert.equal(f.weight, s.factors[f.key].weight);
  assert.deepEqual(s.panel.map(f => f.weight), [0.4, 0.3, 0.3]);
  assert.equal(s.display, String(s.score));
});

test('missing evidence: listed, lowers confidence, never zero, never a perfect gap, Unscored when critical', () => {
  const noAc = score();
  assert.equal(noAc.evidence.autocompleteCount, null);
  assert.equal(part(noAc, 'demand', 'autocomplete').value, null);
  assert.equal(part(noAc, 'demand', 'autocomplete').weight, 0);
  assert.ok(noAc.missing.some(m => /Autocomplete/.test(m)));
  assert.ok(noAc.missing.some(m => /Measured search volume/.test(m)));
  // zero suggestions recorded is not the same as unknown: callers pass null when nothing was recorded.
  assert.equal(score(rows, { suggestCount: 0 }).evidence.autocompleteCount, 0);
  const empty = score([]);
  assert.equal(empty.score, null); assert.equal(empty.display, 'Unscored'); assert.equal(empty.confidence, 'insufficient');
  assert.equal(empty.factors.supplyGap.value, null, 'empty results are not a perfect gap');
  assert.equal(empty.factors.winnability.value, null);
  assert.ok(empty.panel.every(f => f.contribution === null));
  const noSubs = score(rows, { subsByChannel: {} });
  assert.equal(noSubs.score, null); assert.equal(noSubs.factors.winnability.value, null);
  assert.equal(part(noSubs, 'winnability', 'smallWins').raw, null);
  assert.ok(noSubs.missing.some(m => /Under-10k/.test(m)));
});

test('10k boundary and views/subscriber rules are exact; channel-median outlier is not used', () => {
  const at = n => score(rows, { subsByChannel: Object.fromEntries(rows.map(r => [r.channelId, n])) });
  assert.equal(at(9999).evidence.smallChannelWinners, 10);
  assert.equal(at(10000).evidence.smallChannelWinners, 0);
  assert.ok(at(9999).factors.winnability.value > at(10000).factors.winnability.value);
  // Under 10k but fewer views than subscribers is not a win.
  assert.equal(score(rows.map(r => ({ ...r, views: 4000 }))).evidence.smallChannelWinners, 0);
  assert.ok(!JSON.stringify(score().panel).includes('median of its channel'));
});

test('age direction: older relevant results raise gap and winnability; future dates excluded', () => {
  const old = score(rows, { datesById: Object.fromEntries(rows.map(r => [r.id, now - 800 * DAY])) });
  const fresh = score();
  assert.ok(old.factors.supplyGap.value > fresh.factors.supplyGap.value);
  assert.ok(old.factors.winnability.value > fresh.factors.winnability.value);
  assert.equal(part(old, 'supplyGap', 'stale').raw, 1);
  const half = score(rows, { datesById: Object.fromEntries(rows.map((r, i) => [r.id, now - (i < 5 ? 800 : 100) * DAY])) });
  assert.equal(part(half, 'supplyGap', 'stale').raw, 0.5);
  const future = score(rows, { datesById: Object.fromEntries(rows.map(r => [r.id, now + DAY])) });
  assert.equal(future.score, null);
});

test('rounding: only the final score is an integer; factors combine unrounded', () => {
  for (const o of [{}, { suggestCount: 3 }, { datesById: Object.fromEntries(rows.map((r, i) => [r.id, now - (300 + i * 97) * DAY])) }]) {
    const s = score(rows, o);
    const exact = s.factors.demand.value * 0.4 + s.factors.supplyGap.value * 0.3 + s.factors.winnability.value * 0.3;
    assert.equal(s.score, Math.round(exact));
    assert.ok(Number.isInteger(s.score));
    for (const f of s.panel) assert.equal(f.value, Math.round(s.factors[f.key].value * 10) / 10);
  }
});

test('confidence: medium only with fresh, full-coverage, 10-row samples', () => {
  assert.equal(score().confidence, 'medium');
  assert.equal(score(rows, { observedAt: now - 4 * DAY }).confidence, 'low');
  assert.equal(score(rows.slice(0, 9)).confidence, 'low');
  const partial = score(rows, { subsByChannel: Object.fromEntries(rows.slice(0, 3).map(r => [r.channelId, 5000])) });
  assert.ok(partial.coverage < 80); assert.equal(partial.confidence, 'low');
  assert.equal(score([]).confidence, 'insufficient');
});

test('titles: niche-aware versioned profile, 5 to 10 unique drafts, computed character counts', () => {
  assert.equal(titleProfileFor('fireplace jazz'), 'ambience-v1');
  assert.equal(titleProfileFor('guitar tutorial'), 'general-v1');
  assert.equal(titleProfileFor(''), 'general-v1');
  for (const [kw, niche, profile] of [['guitar tutorial', 'guitar tutorial', 'general-v1'], ['fireplace jazz', 'fireplace jazz', 'ambience-v1']]) {
    const t = opportunityTitles({ keyword: kw, niche });
    assert.ok(t.length >= 5 && t.length <= 10);
    assert.equal(new Set(t.map(x => x.hook)).size, t.length);
    for (const x of t) {
      assert.equal(x.profile, profile); assert.equal(x.characters, [...x.title].length); assert.ok(x.characters <= 100);
      assert.ok(!/\u2014/.test(x.title)); assert.equal(x.keyword, kw); assert.ok(Number.isInteger(x.score));
      assert.ok(x.title.toLowerCase().includes(kw));
    }
    for (let i = 1; i < t.length; i++) assert.ok(t[i - 1].score >= t[i].score, 'sorted by score');
  }
  // General niche titles get no place/season/instrument bonus even when the template words appear.
  const general = opportunityTitles({ keyword: 'piano lessons', niche: 'music education' });
  assert.ok(general.every(x => x.parts.specificity === 0));
  assert.deepEqual(opportunityTitles({ keyword: '   ' }), []);
});

test('Create this video: typed brief with topic/title/outline, provenance and projectId, validated', () => {
  const row = { keyword: 'guitar tutorial', niche: 'guitar tutorial', at: new Date(now - DAY).toISOString(), opportunity: score() };
  const title = opportunityTitles({ keyword: 'guitar tutorial', niche: 'guitar tutorial' })[0];
  const b = videoBrief({ opportunity: row, title, projectId: 'proj-unit', format: 'long', at: new Date(now).toISOString() });
  assert.deepEqual(validateBrief(b), []);
  assert.equal(b.topic, 'guitar tutorial'); assert.equal(b.title, title.title); assert.equal(b.titleCharacters, title.title.length);
  assert.equal(b.projectId, 'proj-unit'); assert.equal(b.format, 'long'); assert.ok(b.outline.length >= 3);
  assert.equal(b.provenance.scoreVersion, 'opportunity-v1'); assert.equal(b.provenance.score, row.opportunity.score);
  assert.equal(b.provenance.serpAt, row.at); assert.equal(b.provenance.titleProfile, 'general-v1');
  const unscored = videoBrief({ opportunity: { ...row, opportunity: score([]) }, title });
  assert.equal(unscored.provenance.score, null); assert.equal(unscored.provenance.display, 'Unscored'); assert.equal(unscored.projectId, null);
  assert.ok(validateBrief({ ...b, titleCharacters: 3 }).length);
  assert.ok(validateBrief({ ...b, outline: [] }).length);
  assert.ok(validateBrief({ ...b, projectId: '' }).length);
  assert.ok(validateBrief({ ...b, version: 2 }).length);
  assert.throws(() => videoBrief({ opportunity: row }), TypeError);
});

test('Retry-After is honoured (seconds and HTTP date), capped, and a 429 without cache gives a source message', async () => {
  assert.equal(retryAfterMs('120'), 120000);
  assert.equal(retryAfterMs(new Date(now + 30000).toUTCString(), now), 30000);
  assert.equal(retryAfterMs('soon'), null); assert.equal(retryAfterMs(null), null);
  const waits = []; let t = 0;
  const lim = createLimiter({ minIntervalMs: 0, baseBackoffMs: 1000, maxWaitMs: 60000, sleep: async ms => { waits.push(ms); t += ms; }, now: () => t });
  let n = 0;
  const v = await lim.run(async () => { n++; if (n === 1) { const e = new Error('HTTP 429'); e.rateLimited = true; e.retryAfterMs = 45000; throw e; } if (n === 2) { const e = new Error('HTTP 429'); e.rateLimited = true; e.retryAfterMs = 999999999; throw e; } return 'ok'; });
  assert.equal(v, 'ok'); assert.deepEqual(waits, [45000, 60000]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yt-unit-'));
  try {
    const limited = async () => { const e = new Error('HTTP 429 Too Many Requests'); e.rateLimited = true; e.retryAfterMs = 120000; throw e; };
    const data = createYtData({ ytdlp: 'unit-not-run', cacheDir: dir, fetchText: limited, limiter: createLimiter({ minIntervalMs: 0, maxRetries: 0, sleep: async () => {} }) });
    const r = await data.suggest('unit query');
    assert.equal(r.ok, false); assert.equal(r.rateLimited, true); assert.equal(r.retryAfterMs, 120000);
    assert.match(r.error, /YouTube search suggestions is rate limiting/); assert.match(r.error, /2 min/);
    // With a cached copy the stale result is returned instead, labelled stale.
    const ok = createYtData({ ytdlp: 'unit-not-run', cacheDir: dir, fetchText: async () => '["unit query",["a","b"]]', limiter: createLimiter({ minIntervalMs: 0, sleep: async () => {} }) });
    assert.equal((await ok.suggest('unit query 2')).ok, true);
    const again = createYtData({ ytdlp: 'unit-not-run', cacheDir: dir, fetchText: limited, limiter: createLimiter({ minIntervalMs: 0, maxRetries: 0, sleep: async () => {} }) });
    const st = await again.suggest('unit query 2', { fresh: true });
    assert.equal(st.ok, true); assert.equal(st.stale, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('ranked view: honest empty and stale states, one refresh action, separate outlier metric, no crawl', () => {
  const db = openDb(':memory:');
  try {
    let clock = now;
    const q = createQueries(db, { now: () => clock });
    const empty = q.opportunities({});
    assert.equal(empty.state, 'empty'); assert.equal(empty.rows.length, 0);
    assert.equal(empty.refresh.call, 'inspect'); assert.equal(empty.refresh.args.refresh, true);
    assert.ok(empty.limits.some(l => /No vidIQ/.test(l)));
    const idx = createIndex(db, { now: () => clock });
    const vids = Array.from({ length: 10 }, (_, i) => ({ id: 'unitv' + i, title: 'guitar tutorial lesson ' + i, channelId: 'uc' + i, views: 5000 + i, duration: 600, published: new Date(now - 400 * DAY).toISOString() }));
    for (const v of vids) idx.upsertChannel({ id: v.channelId, name: v.channelId, subscribers: i9(v.channelId), source: 'synthetic unit test' });
    idx.ingestVideos(vids, { source: 'synthetic unit test' });
    idx.saveSerp('guitar tutorial', vids, now - 5 * DAY);
    idx.saveKeyword({ keyword: 'guitar tutorial', score: 40 }, { niche: 'guitar tutorial', at: now - 5 * DAY });
    idx.saveKeyword({ keyword: 'no serp yet', score: 10 }, { niche: 'guitar tutorial', at: now });
    const r = q.opportunities({ niche: 'guitar tutorial' });
    assert.equal(r.state, 'stale'); assert.equal(r.rows.length, 1); assert.equal(r.withoutSerp, 1);
    const row = r.rows[0];
    assert.equal(row.stale, true); assert.equal(row.at, new Date(now - 5 * DAY).toISOString());
    assert.equal(row.opportunity.stale, true); assert.equal(row.opportunity.confidence, 'low');
    assert.equal(row.refresh, undefined); assert.equal(r.refresh.args.keyword, 'guitar tutorial');
    assert.ok(row.why.some(w => /under 10,000/.test(w)));
    assert.ok('channelMedianMultiple' in row.top[0]); assert.equal(row.top[0].channelMedianMultiple, null, 'needs 5 channel videos');
    assert.equal(row.highlights.measuredVolume, null);
    assert.ok(row.titles.length >= 5 && row.titles.length <= 10);
    assert.strictEqual(q.opportunities({ niche: 'guitar tutorial' }), r, 'cached until the index changes');
    idx.saveSerp('guitar tutorial', vids, now);
    clock = now + 1000;
    const fresh = q.opportunities({ niche: 'guitar tutorial' });
    assert.notStrictEqual(fresh, r); assert.equal(fresh.state, 'ready');
  } finally { db.close(); }
});
function i9(id) { return Number(id.slice(2)) % 2 ? 50000 : 2000; }
