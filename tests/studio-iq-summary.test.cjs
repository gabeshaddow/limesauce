'use strict';
// The per-video summary gives the same numbers as reading every snapshot, and stays right as new ones land.
const test = require('node:test');
const assert = require('node:assert');
const { openDb } = require('../studio-iq-db.cjs');
const { createSummary } = require('../studio-iq-summary.cjs');
const { createQueries } = require('../studio-iq-query.cjs');
const H = 3600000;

function seed(n) {
  const db = openDb(':memory:');
  for (let i = 0; i < n; i++) db.prepare('INSERT INTO videos (id, channel_id, title, is_short, published_at) VALUES (?,?,?,0,?)').run('v' + String(i).padStart(4, '0'), 'c' + (i % 5), 'Video ' + i, 1000);
  return { db, snap: (id, at, views) => db.prepare('INSERT OR REPLACE INTO snapshots (video_id, at, views, likes, comments, source) VALUES (?,?,?,1,2,?)').run(id, at, views, 't') };
}
const finish = (s) => { let i = 0; while (!s.step(0)) assert.ok(++i < 500, 'it finishes'); };

test('newest views, exact counts and the count before them; rounded counts are skipped for views per hour', () => {
  const { db, snap } = seed(1); const s = createSummary(db);
  snap('v0000', 1 * H, 501); snap('v0000', 3 * H, 703); snap('v0000', 3 * H + 60000, 704); snap('v0000', 5 * H, 12000);
  finish(s);
  const r = db.prepare('SELECT * FROM video_stats').get();
  assert.deepStrictEqual([r.views, r.at, r.snaps, r.first_at], [12000, 5 * H, 4, H]);
  assert.deepStrictEqual([r.exact_views, r.prev_views, r.prev_at], [704, 501, H], 'the one a minute earlier is too close');
});

test('a new snapshot only redoes its own video, and the first build runs in slices', () => {
  const { db, snap } = seed(180); const s = createSummary(db);
  for (let i = 0; i < 180; i++) snap('v' + String(i).padStart(4, '0'), H, 100 + i);
  assert.strictEqual(s.step(0), false, 'one slice is not the whole index');
  assert.ok(s.building().done < s.building().total);
  finish(s); assert.strictEqual(s.building(), null);
  db.prepare("UPDATE video_stats SET views = -1 WHERE video_id = 'v0001'").run();
  snap('v0002', 2 * H, 999); finish(s);
  assert.strictEqual(db.prepare("SELECT views FROM video_stats WHERE video_id='v0002'").get().views, 999);
  assert.strictEqual(db.prepare("SELECT views FROM video_stats WHERE video_id='v0001'").get().views, -1, 'untouched');
});

test('one video answers right away while the index is still being built', () => {
  const { db, snap } = seed(120);
  for (let i = 0; i < 120; i++) snap('v' + String(i).padStart(4, '0'), H, 100 + i);
  const q = createQueries(db); q.summary.ensure(['v0119']);
  assert.strictEqual(q.videoRows('v.id=?', 'v0119')[0].views, 219);
});
