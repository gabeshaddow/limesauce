'use strict';
// The first read of YouTube asks for a topic or a channel, saves them, and never ends without a word.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'first-read-'));
process.env.CC_DATA_DIR = dir;
require('../owner-core.cjs').useForThisProcess({}); require('../personal-pack.cjs').useForThisProcess({});
const C = require('../studio-iq-crawl.cjs');
const { openDb } = require('../studio-iq-db.cjs');
const { createServer } = require('../studio-iq-server.cjs');

test('nothing given: it is refused with what to do, and no job is made', () => {
  const s = createServer({ db: openDb(':memory:'), dataDir: dir, ytdlp: 'missing.exe', chat: async () => ({ text: '' }), tokenValue: 'a'.repeat(48) });
  assert.deepEqual(s.api.firstRead({}), { ok: false, error: 'Add a channel or a topic first.' });
  assert.match(s.api.firstRead({ channel: 'https://example.com/x y' }).error, /does not look like a YouTube channel/);
  assert.equal(s.jobs.size, 0);
});
test('a channel that is not there ends as an error with the reason', async () => {
  const s = createServer({ db: openDb(':memory:'), dataDir: dir, ytdlp: 'missing.exe', chat: async () => ({ text: '' }), tokenValue: 'a'.repeat(48) });
  const { id } = s.api.firstRead({ channel: 'https://www.youtube.com/@nobody-here/videos', topics: ['Piano  Lessons', 'piano lessons', 'b', 'c', 'd'] });
  while (s.jobs.get(id).status === 'running') await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.jobs.get(id).status, 'error'); assert.match(s.jobs.get(id).error, /was not found on YouTube/);
  assert.deepEqual(C.readTopics(dir), ['piano lessons', 'b', 'c'], 'the topics are kept'); assert.ok(C.NICHES.some((n) => n.id === 'piano lessons'));
});
test('a read that asked for nothing, or got no answer, says so', () => {
  assert.match(C.emptyRead('nightly', { requests: 0, errors: 0 }), /Nothing to read yet\. Add a channel or a topic/);
  assert.match(C.emptyRead('light', { requests: 0, errors: 3 }), /did not answer/);
  assert.equal(C.emptyRead('nightly', { requests: 4, errors: 1 }), ''); assert.equal(C.emptyRead('rescore', { requests: 0 }), '');
});
test('the real run on an empty PC ends with that message, not with ok', () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'first-read-'));
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'studio-iq-run.cjs'), 'nightly', '--minutes', '1'], { env: { ...process.env, CC_DATA_DIR: empty, APPDATA: empty, SIQ_DB: path.join(empty, 'x.db') }, encoding: 'utf8', timeout: 30000 });
  const j = JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
  assert.equal(j.ok, false); assert.match(j.error, /Nothing to read yet/);
});
