'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { openDb, createIndex } = require('../studio-iq-db.cjs');
const { createSummary } = require('../studio-iq-summary.cjs');

test('a busy database costs a diary line, not the crawl, and other errors still show', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'siq-lock-')); const file = path.join(dir, 'x.db');
  const db = openDb(file); const other = new DatabaseSync(file);
  try {
    const index = createIndex(db); db.exec('PRAGMA busy_timeout=50');
    other.exec('BEGIN IMMEDIATE');
    assert.doesNotThrow(() => index.log('rss', 'UC1', false, 0, 'x', 1));
    assert.throws(() => index.ingestVideos([{ id: 'v1', title: 't', views: 5 }]), /locked/, 'real data is never dropped silently');
    other.exec('COMMIT');
    index.log('rss', 'UC1', true, 1, null, 1);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM crawl_log').get().n, 1);
    assert.equal(index.ingestVideos([{ id: 'v1', title: 't', views: 5 }]), 1);
    db.exec('DROP TABLE crawl_log'); assert.throws(() => index.log('rss', 'x', true), /crawl_log/);
  } finally { other.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('ensure never puts an older row over a newer one', () => {
  const db = openDb(':memory:');
  createIndex(db).ingestVideos([{ id: 'v1', title: 't', views: 5 }]);
  const s = createSummary(db); s.step(5000);
  db.exec('UPDATE video_stats SET views = 999'); s.ensure(['v1']);
  assert.equal(db.prepare('SELECT views FROM video_stats').get().views, 999); db.close();
});

test('the summary holds no write lock while it reads', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'siq-lock-')); const file = path.join(dir, 'x.db');
  const db = openDb(file); const other = new DatabaseSync(file);
  try {
    createIndex(db).ingestVideos([{ id: 'v1', title: 't', views: 5 }, { id: 'v2', title: 't', views: 6 }]);
    other.exec('PRAGMA busy_timeout=0'); let reads = 0;
    const spy = { exec: (s) => db.exec(s), prepare: (s) => { const p = db.prepare(s); if (!/MIN\(at\) a/.test(s)) return p; return { get: (...a) => { reads++; other.exec('BEGIN IMMEDIATE'); other.exec('COMMIT'); return p.get(...a); } }; } };
    assert.equal(createSummary(spy).step(5000), true);
    assert.equal(reads, 2); assert.equal(db.prepare('SELECT COUNT(*) n FROM video_stats').get().n, 2);
  } finally { other.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
