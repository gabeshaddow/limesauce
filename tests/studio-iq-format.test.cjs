'use strict';
// Studio IQ "Steal this format" and "Draft SEO": prompts carry only index facts, replies are cleaned.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const f = require('../studio-iq-format.cjs');
const { openDb, createIndex } = require('../studio-iq-db.cjs');
const { createServer } = require('../studio-iq-server.cjs');

test('formatFacts lists only what the index knows', () => {
  const t = f.formatFacts({ title: 'Cabin Jazz', channel: 'Other', duration: 7200, views: 90001, multiple: 12.5, tags: '["jazz","cabin"]', description: 'Warm piano.', chapters: 4 });
  assert.match(t, /Title: Cabin Jazz/); assert.match(t, /Length: 2 h/); assert.match(t, /12\.5x/); assert.match(t, /Tags: jazz, cabin/); assert.match(t, /Chapters: 4/);
  assert.doesNotMatch(f.formatFacts({ title: 'x' }), /Views|Tags|Chapters/);
  assert.equal(f.formatFacts(null), '');
});

test('parseFormat and parseSeo clean the model reply', () => {
  const p = f.parseFormat('Sure! {"hook":"Snow — then fire","titlePattern":"Place + Mood","structure":["a","b"],"titles":["One","Two","Three","Four"],"brief":"b"}');
  assert.equal(p.hook, 'Snow, then fire')
  assert.doesNotMatch(JSON.stringify(p), /—/);
  assert.equal(p.titles.length, 3);
  assert.throws(() => f.parseFormat('no json here'), /clean JSON/);
  assert.throws(() => f.parseFormat('{}'), /empty/);
  const s = f.parseSeo('{"title":"Fireplace Jazz","description":"d","tags":"#jazz, fireplace, jazz"}');
  assert.deepEqual(s.tags, ['jazz', 'fireplace']);
  assert.throws(() => f.parseSeo('{"title":""}'), /no title/);
});

test('draftSeoPrompt includes ranking titles as do-not-copy context', () => {
  const m = f.draftSeoPrompt({ topic: 'Rainy jazz cafe', keyword: 'rain jazz', tags: ['rain sounds'], top: [{ title: 'Rain Jazz 10 Hours', views: 5 }] });
  assert.match(m[1].content, /do not copy/); assert.match(m[1].content, /Rain Jazz 10 Hours/); assert.match(m[1].content, /rain sounds/);
});

const T0 = Date.UTC(2026, 9, 18, 12);
async function boot(chat) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'siqf-'));
  const db = openDb(':memory:');
  const index = createIndex(db, { now: () => T0 });
  index.upsertChannel({ id: 'UCother', name: 'Other', role: 'discovered', niche: 'fireplace jazz', subscribers: 5000 });
  index.ingestVideos(Array.from({ length: 5 }, (_, i) => ({ id: 'abcdefghij' + i, channelId: 'UCother', title: 'Cabin Fireplace Jazz ' + i, duration: 3600, views: i === 4 ? 50000 : 1000 })), { source: 't', niche: 'fireplace jazz' });
  const s = createServer({ db, dataDir, ytdlp: 'missing.exe', chat, tokenValue: 'b'.repeat(48), now: () => T0, vault: dataDir });
  const srv = http.createServer(s.handler);
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const post = (name, body) => fetch(`http://127.0.0.1:${srv.address().port}/api/${name}`, { method: 'POST', headers: { 'x-siq-token': 'b'.repeat(48), 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }).then(r => r.json());
  const wait = async (id) => { for (let i = 0; i < 100; i++) { const j = (await post('jobs')).jobs.find(x => x.id === id); if (j && j.status !== 'running') return j; await new Promise(r => setTimeout(r, 20)); } };
  return { srv, post, wait, dataDir };
}

test('server: opportunityThumbs accepts real ids with digits and capitals', async () => {
  const { srv, post, dataDir } = await boot(async () => ({ text: '{}', model: 'fake' }));
  try {
    const dir = path.join(dataDir, 'yt-cache', 'thumbimg'); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'yUL_krTp0WE.jpg'), Buffer.from([0xff, 0xd8, 0xff]));
    const r = await post('opportunityThumbs', { ids: ['yUL_krTp0WE', 'bad id'] });
    assert.deepEqual(Object.keys(r.thumbs), ['yUL_krTp0WE']);
  } finally { srv.close(); }
});

test('server: stealFormat sends index facts and returns the format; draftSeo scores its draft', async () => {
  const seen = [];
  const chat = async (msgs) => { seen.push(msgs[1].content); return msgs[0].content.includes('format') ? { text: '{"hook":"h","titlePattern":"p","structure":["s1"],"length":"1 hour","why":"w","titles":["A","B","C"],"brief":"b"}', model: 'fake' } : { text: '{"title":"Fireplace Jazz for Snowy Nights","description":"Fireplace jazz for a snowy night.","tags":["fireplace jazz","snow"]}', model: 'fake' }; };
  const { srv, post, wait } = await boot(chat);
  try {
    assert.match((await wait((await post('stealFormat', { id: 'nope' })).id)).error, /Pick a YouTube video/);
    const j = await wait((await post('stealFormat', { id: 'abcdefghij4' })).id);
    assert.equal(j.status, 'done', j.error);
    assert.deepEqual(j.result.titles, ['A', 'B', 'C']);
    assert.match(seen[0], /Cabin Fireplace Jazz 4/); assert.match(seen[0], /Views: 50000/);
    const d = await wait((await post('draftSeo', { topic: 'One hour of fireplace jazz on a snowy night', keyword: 'fireplace jazz' })).id);
    assert.equal(d.status, 'done', d.error);
    assert.equal(d.result.title, 'Fireplace Jazz for Snowy Nights');
    assert.equal(typeof d.result.score, 'number');
    assert.ok(Array.isArray(d.result.checks));
    assert.match((await wait((await post('draftSeo', {})).id)).error, /Say what the video is about/);
  } finally { srv.close(); }
});
