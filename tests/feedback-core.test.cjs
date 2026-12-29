'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFeedback, compare, reading, measureProjects, attachAssetResults } = require('../feedback-core.cjs');
const { createProjects } = require('../projects-core.cjs');
const { createEvents } = require('../events-core.cjs');

const NOW = Date.parse('2026-10-20T00:00:00Z');
const day = 86400000;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'feedback-'));
const vid = (i, o) => ({ id: ('vid' + i).padEnd(11, 'x'), title: 'Cozy Fireplace Jazz ' + i, isShort: 0, duration: 6 * 3600, publishedAt: NOW - 20 * day, views: 100, ...o });

test('reading: views a day since it went up', () => {
  const r = reading({ id: 'ownVideo001', title: 'Settle In Tonight', views: 1956, publishedAt: NOW - 18 * day }, NOW);
  assert.equal(r.viewsPerDay, 108.7);
  assert.equal(r.url, 'https://www.youtube.com/watch?v=ownVideo001');
});

test('compare: a clear title signal queues an Evolve run for the title rules; Shorts length only matters when it separates best from weakest', () => {
  const fire = [vid(1, { title: 'Settle In Tonight: Cozy Apartment Fireplace', views: 2000 }), vid(2, { title: 'City Night Lo-Fi Jazz | Fireplace' }), vid(3, { title: 'Rainy Night in the City | Fireplace Jazz' }), vid(4, { title: 'A Quiet Cozy Cabin Fireplace', views: 300 }), vid(5, { title: 'Late Night Jazz Fireplace', views: 250 })].map((v) => reading(v, NOW));
  const sameLen = Array.from({ length: 9 }, (_, i) => reading({ id: ('s' + i).padEnd(11, 'y'), title: 'Short ' + i, isShort: 1, duration: 15, publishedAt: NOW - 10 * day, views: (i + 1) * 100 }, NOW));
  const a = compare([...fire, ...sameLen], { styleId: 'podcast-clip', styleName: 'Podcast clip', style: { duration: { lo: 19, hi: 84, median: 43 } }, recipeLength: 3600 });
  const t = a.candidates.find((c) => c.kind === 'evolve');
  assert.equal(t.promptId, 'yt-title-rules');
  assert.equal(t.examples[0].recent[0], 'Settle In Tonight: Cozy Apartment Fireplace');
  assert.ok(!a.candidates.some((c) => c.kind === 'style'), 'same length for best and weakest: no style change');
  assert.ok(a.lines.some((l) => /Length does not explain it/.test(l)));
  assert.ok(a.lines.some((l) => /Small sample/.test(l)));
  const varied = Array.from({ length: 9 }, (_, i) => reading({ id: ('s' + i).padEnd(11, 'y'), title: 'Short ' + i, isShort: 1, duration: i >= 6 ? 14 : 45, publishedAt: NOW - 10 * day, views: (i + 1) * 100 }, NOW));
  const b = compare(varied, { styleId: 'podcast-clip', styleName: 'Podcast clip', style: { duration: { lo: 19, hi: 84, median: 43 } } });
  const s = b.candidates.find((c) => c.kind === 'style');
  assert.equal(s.value.median, 14);
  assert.equal(s.target, 'duration');
});

test('record queues only new suggestions in Needs me; apply is click only and does what it says', async () => {
  const dir = tmp();
  const bus = createEvents({ dataDir: dir, now: () => NOW });
  const fb = createFeedback({ dataDir: dir, bus, now: () => NOW });
  const cands = [
    { key: 'title-rules:x', kind: 'evolve', promptId: 'yt-title-rules', title: 'Teach the title rules', why: 'w', button: 'Run Evolve', examples: [{ brief: 'b', keywords: [], recent: ['Settle In Tonight'] }] },
    { key: 'style-duration:podcast-clip:14', kind: 'style', styleId: 'podcast-clip', target: 'duration', value: { lo: 12, hi: 16, median: 14 }, title: 'Podcast clip style: aim for about 14 s', why: 'w', button: 'Aim for 14 s' },
    { key: 'recipe-length:21600', kind: 'recipe-default', recipe: 'fireplace-video', field: 'length', value: 21600, title: 'Fireplace video: default length 6 hours', why: 'w', button: 'Use 6 hours' },
  ];
  const r1 = fb.record({ lines: ['a'], candidates: cands });
  assert.equal(r1.fresh.length, 3);
  const offers = bus.list().filter((o) => o.type === 'feedback.candidate');
  assert.equal(offers.length, 3);
  assert.ok(offers.every((o) => o.action.kind === 'feedback'));
  assert.equal(fb.record({ lines: ['a'], candidates: cands }).fresh.length, 0, 'never queued twice');
  const ids = Object.fromEntries(fb.candidates().map((c) => [c.kind, c.id]));
  assert.equal((await fb.apply(ids.style, { caller: 'cron' })).ok, false);
  assert.equal((await fb.apply(ids.style, { caller: 'mcp' })).ok, false);
  const saved = [];
  const styles = { get: () => ({ id: 'podcast-clip', name: 'Podcast clip', targetOverrides: {} }), save: (s) => { saved.push(s); return { ok: true } } };
  assert.equal((await fb.apply(ids.style, { styles })).ok, true);
  assert.deepEqual(saved[0].targetOverrides.duration, { lo: 12, hi: 16, median: 14 });
  const f = path.join(dir, 'recipe-defaults.json');
  assert.equal((await fb.apply(ids['recipe-default'], { recipeDefaults: f })).ok, true);
  assert.equal(JSON.parse(fs.readFileSync(f, 'utf8'))['fireplace-video:last'].length, 21600);
  const started = [];
  const r = await fb.apply(ids.evolve, { evolve: { start: (o) => { started.push(o); return { ok: true, id: 'ev1' }; } } });
  assert.match(r.note, /waits for your OK/);
  assert.equal(started[0].promptId, 'yt-title-rules');
  assert.equal((await fb.apply(ids.evolve, { evolve: { start: () => ({ ok: true }) } })).error, 'Already handled.');
  assert.match(fb.whatWorked().text, /^a/);
});

test('measured results attach to the project that published the video, and Post stats and style scores to assets', () => {
  const dir = tmp();
  const pj = createProjects({ dataDir: dir, now: () => NOW });
  const p = pj.create({ title: 'Fireplace uploads', kind: 'fireplace' }).project;
  pj.attach(p.id, { links: [{ url: 'https://www.youtube.com/watch?v=ownVideo001', label: 'Settle In Tonight' }] });
  const m = measureProjects({ projects: pj, cardOf: (id) => (id === 'ownVideo001' ? { id, title: 'Settle In Tonight', views: 1956, publishedAt: NOW - 18 * day } : null), now: NOW });
  assert.equal(m.readings, 1);
  const v = pj.get(p.id);
  assert.equal(v.stage, 'measured');
  assert.equal(v.results[0].views, 1956);
  assert.match(v.timeline.find((t) => t.stage === 'measured').label, /1,956 views, 108\.7 a day/);
  const attached = [];
  const assets = { byFile: (f) => ({ id: 'a_' + path.basename(f), scores: {} }), attach: (id, o) => attached.push([id, o]) };
  const n = attachAssetResults({ assets, postJobs: [{ content: { file: 'C:/v/clip.mp4' }, versions: [{ state: 'published', platform: 'tiktok', account: 'samrivera', stats: { views: 1200 } }, { state: 'review' }] }], reviews: [{ review: { items: [{ file: 'C:/v/clip2.mp4', styleScore: 81 }] } }] });
  assert.equal(n, 2);
  assert.equal(attached[0][1].scores.tiktokViews, 1200);
  assert.equal(attached[1][1].scores.style, 81);
});
