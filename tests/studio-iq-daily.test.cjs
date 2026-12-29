'use strict';
// Studio IQ daily step and weekly coach report: alerts post once, dry runs remember nothing.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
// Made-up lists, so this test never reads the personal pack of the PC it runs on. Set before the modules that read it.
require('../personal-pack.cjs').useForThisProcess({ 'youtube-research': { niches: [{ id: 'christmas fireplace', group: 'fireplace' }] } });
require('../owner-core.cjs').useForThisProcess({});
const { openDb, createIndex } = require('../studio-iq-db.cjs');
const { createQueries } = require('../studio-iq-query.cjs');
const { collectAlerts, saveTemplateIdeas, runDaily } = require('../studio-iq-daily.cjs');
const { reportMarkdown } = require('../studio-iq-coach-weekly.cjs');

const H = 3600000;
function world(db, t0) {
  const a = createIndex(db, { now: () => t0 - 2 * H });
  const base = Array.from({ length: 8 }, (_, i) => ({ id: 'b' + i, channelId: 'UCn', title: 'Christmas Fireplace Jazz ' + i, duration: 7200, views: 2001, published: new Date(t0 - 200 * 24 * H).toISOString() }));
  const hot = { id: 'hot1', channelId: 'UCn', title: 'Snowy Cabin Christmas Fireplace Jazz', duration: 7200, views: 20017, published: new Date(t0 - 4 * 24 * H).toISOString() };
  a.upsertChannel({ id: 'UCn', name: 'Niche Ch', niche: 'christmas fireplace' });
  a.ingestVideos([...base, hot], { source: 't', niche: 'christmas fireplace' });
  createIndex(db, { now: () => t0 }).ingestVideos([...base.map(b => ({ ...b, views: 2002 })), { ...hot, views: 21017 }], { source: 't', niche: 'christmas fireplace' });
}

test('breakout alerts are reported once; template ideas need no LLM', () => {
  const t0 = Date.now();
  const db = openDb(':memory:'); world(db, t0);
  const index = createIndex(db); const q = createQueries(db);
  const first = collectAlerts(q, index);
  assert.equal(first.length, 1); assert.match(first[0].text, /Breakout in christmas fireplace/); assert.match(first[0].text, /500 views an hour/);
  assert.equal(collectAlerts(q, index).length, 0, 'same breakout is not posted twice');
  const made = saveTemplateIdeas(db, q);
  assert.equal(made.fireplace, 1);
  const idea = db.prepare('SELECT * FROM ideas').get();
  assert.match(idea.title, /Fireplace/); assert.doesNotMatch(idea.title, /\u2014|4k/i);
  assert.equal(saveTemplateIdeas(db, q).fireplace, 'kept');
});

test('runDaily: first run is a silent baseline, a dry run remembers nothing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'siqd-'));
  const dbPath = path.join(dir, 'siq.db');
  const t0 = Date.now();
  const db = openDb(dbPath); world(db, t0); db.close();
  const data = { channel: async () => ({ ok: false, error: 'offline' }), rss: async () => ({ ok: false, error: 'offline' }), search: async () => ({ ok: false, error: 'offline' }), suggest: async () => ({ ok: false, error: 'offline' }) };
  const dry = await runDaily({ data, dbPath, dry: true, budgetMs: 5000 });
  assert.equal(dry.baseline, true); assert.equal(dry.items.length, 0); assert.equal(dry.recorded, 1);
  const d2 = openDb(dbPath); assert.equal(d2.prepare('SELECT COUNT(*) n FROM alerts').get().n, 0); d2.close();
  const real = await runDaily({ data, dbPath, budgetMs: 5000 });
  assert.equal(real.baseline, true); assert.equal(real.items.length, 0);
  const d3 = openDb(dbPath); assert.equal(d3.prepare('SELECT COUNT(*) n FROM alerts').get().n, 1); d3.close();
});

test('weekly coach report lists cited sources and the model', () => {
  const md = reportMarkdown({ answer: 'Post on Friday [2].', sources: [{ n: 1, title: 'Your channel', cited: false }, { n: 2, title: 'Best time', cited: true }], model: 'Qwen 27B', at: '2026-10-19T15:00:00.000Z' });
  assert.match(md, /# Studio IQ Coach, week of 2026-10-19/); assert.match(md, /\[2\] Best time \(cited\)/); assert.match(md, /local Qwen 27B/);
});
