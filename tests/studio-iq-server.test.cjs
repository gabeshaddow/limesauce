'use strict';
// Studio IQ server + Electron client: token gate, loopback only, API answers from the index,
// ideas fall back to templates without the LLM, coach cites numbered sources.
const test = require('node:test');
// The channel these fixtures treat as "mine" (owner.json is per machine, so tests set it).
require('../owner-core.cjs').useForThisProcess({ youtube: { id: 'UCownerchannel0000000000', handle: 'OwnChannel', name: 'Own Channel' } });
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDb, createIndex } = require('../studio-iq-db.cjs');
const { createServer } = require('../studio-iq-server.cjs');
const { createSiqClient, registerStudioIqIpc, ALLOWED } = require('../studio-iq-ipc.cjs');
const ideas = require('../studio-iq-ideas.cjs');

const T0 = Date.UTC(2026, 9, 18, 12);
function seed(db) {
  const index = createIndex(db, { now: () => T0 - 3600000 });
  index.upsertChannel({ id: 'UCownerchannel0000000000', name: 'Sam', role: 'own', subscribers: 800 });
  index.upsertChannel({ id: 'UCother', name: 'Other', role: 'discovered', niche: 'fireplace jazz', subscribers: 5000 });
  const own = Array.from({ length: 6 }, (_, i) => ({ id: 'own' + i, channelId: 'UCownerchannel0000000000', title: 'Harlem Fireplace Jazz ' + i, duration: 3600, views: 100 + i * 10 }));
  const oth = Array.from({ length: 8 }, (_, i) => ({ id: 'oth' + i, channelId: 'UCother', title: 'Christmas Cabin Fireplace Jazz Piano ' + i, duration: 7200, views: i === 7 ? 90001 : 3001, published: new Date(T0 - (i + 2) * 86400000).toISOString() }));
  index.ingestVideos([...own, ...oth], { source: 't', niche: 'fireplace jazz' });
  const later = createIndex(db, { now: () => T0 });
  later.ingestVideos([...own, ...oth].map(v => ({ ...v, views: v.views + 50 })), { source: 't', niche: 'fireplace jazz' });
}

function boot(chat) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'siq-'));
  const db = openDb(':memory:');
  seed(db);
  const s = createServer({ db, dataDir, ytdlp: 'missing.exe', chat, tokenValue: 'a'.repeat(48), now: () => T0, vault: dataDir });
  const srv = http.createServer(s.handler);
  return new Promise(res => srv.listen(0, '127.0.0.1', () => res({ s, srv, port: srv.address().port, dataDir })));
}
const post = (port, name, body, token = 'a'.repeat(48)) => fetch(`http://127.0.0.1:${port}/api/${name}`, { method: 'POST', headers: { 'x-siq-token': token, 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }).then(r => r.json());

test('server: token required, health open, data from the index', async () => {
  const { srv, port } = await boot(async () => ({ text: '[]', model: 'fake' }));
  try {
    assert.equal((await (await fetch(`http://127.0.0.1:${port}/health`)).json()).ok, true);
    const no = await post(port, 'stats', {}, 'wrong');
    assert.equal(no.ok, false); assert.match(no.error, /pairing code/);
    const st = await post(port, 'stats');
    assert.equal(st.ok, true); assert.equal(st.videos, 14); assert.equal(st.withVph, 14);
    const o = await post(port, 'outliers', { niche: 'fireplace jazz', sort: 'multiple' });
    assert.equal(o.rows[0].id, 'oth7'); assert.ok(o.rows[0].multiple > 20); assert.equal(o.rows[0].vph, 50);
    const card = await post(port, 'videoCard', { id: 'oth7' });
    assert.equal(card.inIndex, true); assert.ok(card.multiple > 20);
    const unknown = await post(port, 'nope');
    assert.equal(unknown.ok, false);
  } finally { srv.close(); }
});

const ended = async (s, id) => { for (;;) { const j = s.jobs.get(id); if (j.status !== 'running') return j; await new Promise(r => setTimeout(r, 25)); } };

test('a YouTube search that fails ends as an error with the reason, not as Done', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline'); }); // yt-dlp is missing too
  const { s, srv } = await boot(async () => ({ text: '[]', model: 'fake' }));
  try {
    const i = await ended(s, s.api.inspect({ keyword: 'never searched' }).id);
    assert.deepEqual([i.status, i.error], ['error', 'The search failed. Try again in a minute.']);
    // Nothing tracked is not a failure.
    assert.equal((await ended(s, s.api.checkRanks().id)).status, 'done');
    s.api.addRank({ keyword: 'fireplace jazz' });
    const c = await ended(s, s.api.checkRanks().id);
    assert.deepEqual([c.status, c.error], ['error', 'YouTube did not answer. Try again in a minute.']);
  } finally { srv.close(); }
});

test('Check now says how many keywords could not be checked when only some fail', async () => {
  const crawl = require('../studio-iq-crawl.cjs'), file = require.resolve('../studio-iq-server.cjs');
  const real = crawl.createCrawler, cached = require.cache[file];
  crawl.createCrawler = () => ({ keyword: async (k) => (k === 'works' ? { rows: [] } : null) });
  delete require.cache[file];
  let make;
  try { make = require(file).createServer; } finally { crawl.createCrawler = real; require.cache[file] = cached; }
  const db = openDb(':memory:'); seed(db);
  const s = make({ db, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'siq-')), ytdlp: 'missing.exe', chat: async () => ({ text: '[]' }), tokenValue: 'a'.repeat(48), now: () => T0 });
  s.api.addRank({ keyword: 'works' }); s.api.addRank({ keyword: 'fails' });
  const j = await ended(s, s.api.checkRanks().id);
  assert.deepEqual([j.status, j.result.failed, j.result.keywords.length], ['done', 1, 2]);
});

test('Check now that is cancelled stays cancelled and searches no further keyword', async () => {
  const crawl = require('../studio-iq-crawl.cjs'), file = require.resolve('../studio-iq-server.cjs');
  const real = crawl.createCrawler, cached = require.cache[file];
  const asked = []; let release;
  const held = new Promise(r => { release = r; });
  crawl.createCrawler = () => ({ keyword: async (k) => { asked.push(k); await held; return null; } });
  delete require.cache[file];
  let make;
  try { make = require(file).createServer; } finally { crawl.createCrawler = real; require.cache[file] = cached; }
  const db = openDb(':memory:'); seed(db);
  const s = make({ db, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'siq-')), ytdlp: 'missing.exe', chat: async () => ({ text: '[]' }), tokenValue: 'a'.repeat(48), now: () => T0 });
  s.api.addRank({ keyword: 'one' }); s.api.addRank({ keyword: 'two' });
  const { id } = s.api.checkRanks();
  while (!asked.length) await new Promise(r => setTimeout(r, 5));
  assert.equal(s.api.cancel({ id }).ok, true);
  release();
  while (!s.jobs.get(id).endedAt) await new Promise(r => setTimeout(r, 5));
  const j = s.jobs.get(id);
  assert.deepEqual([j.status, j.step, j.error, asked.length], ['cancelled', 'Cancelled', undefined, 1]);
});

test('a job that fails because it was cancelled stays cancelled', async () => {
  const { s, srv } = await boot(async () => { await new Promise(r => setTimeout(r, 60)); throw new Error('stopped'); });
  try {
    const { id } = s.api.translate({ title: 'Cozy Fireplace', langs: ['de'] });
    await new Promise(r => setTimeout(r, 10));
    s.api.cancel({ id });
    while (!s.jobs.get(id).endedAt) await new Promise(r => setTimeout(r, 5));
    assert.deepEqual([s.jobs.get(id).status, s.jobs.get(id).error], ['cancelled', undefined]);
  } finally { srv.close(); }
});

test('ideas use the LLM JSON when it parses and templates when it does not; coach cites sources', async () => {
  const good = async (msgs) => msgs[0].content.includes('Studio IQ Coach')
    ? { text: 'Your best video is small next to the niche [1]. Christmas cabin videos outperform [3].', model: 'fake' }
    : { text: '[{"title":"Snowy Harlem Loft Fireplace \u2014 Slow Piano Jazz","angle":"Christmas outlier","basedOn":[1],"keyword":"christmas fireplace jazz"}]', model: 'fake' };
  const { s, srv } = await boot(good);
  try {
    const r = await s.makeIdeas({ group: 'fireplace' });
    assert.equal(r.count, 1);
    const st = await s.api.ideas({});
    assert.equal(st.ideas[0].title.includes('\u2014'), false);
    assert.ok(Array.isArray(st.ideas[0].predicted));
    const c = await s.coach({ question: 'What should I make next for Christmas?' });
    assert.ok(c.sources.find(x => x.n === 1).cited);
    assert.ok(c.sources.length >= 3);
  } finally { srv.close(); }
  const { s: s2, srv: srv2 } = await boot(async () => { throw new Error('busy'); });
  try { const r2 = await s2.makeIdeas({ group: 'fireplace' }); assert.ok(r2.count >= 1); assert.equal(r2.model, null); } finally { srv2.close(); }
});

test('social: Instagram refused (needs login), TikTok profile parsed into outliers', async () => {
  await assert.rejects(ideas.socialOutliers({ url: 'https://www.instagram.com/x/' }), /logging in/);
  const db = openDb(':memory:'); const index = createIndex(db);
  const run = async () => JSON.stringify({ id: 'MS4', entries: [1, 2, 3, 4, 5].map(i => ({ id: String(i), title: 't' + i, view_count: i === 5 ? 5000 : 100, timestamp: 1792261301, duration: 14, channel: 'Lofi' })) });
  const r = await ideas.socialOutliers({ url: 'https://www.tiktok.com/@lofigirl', ytdlp: 'x', index, run });
  assert.equal(r.rows[0].multiple, 50);
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM videos WHERE platform='tiktok'`).get().n, 5);
});

test('OAuth URL uses the owner\'s own client with PKCE and read-only scopes', () => {
  const u = new URL(ideas.oauthUrl({ clientId: 'x.apps.googleusercontent.com', redirect: 'http://127.0.0.1:37831/oauth/callback', state: 's', challenge: 'c' }));
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.match(u.searchParams.get('scope'), /yt-analytics\.readonly/);
  assert.doesNotMatch(u.searchParams.get('scope'), /youtube\.upload|force-ssl/);
});

test('Electron client: every IPC call is gated and only allowed names reach the server', async () => {
  const handlers = {};
  registerStudioIqIpc({ ipcMain: { handle: (c, f) => { handlers[c] = f; } }, isLocked: () => true, lockedReply: () => ({ ok: false, locked: true }), dataDir: os.tmpdir(), clipboard: { writeText() {} }, shell: null });
  for (const c of Object.keys(handlers)) assert.equal((await handlers[c]({}, 'stats')).locked, true, c);
  assert.ok(ALLOWED.has('outliers')); assert.ok(!ALLOWED.has('vidiq'));
  const seen = [];
  const client = createSiqClient({ dataDir: os.tmpdir(), fetchImpl: async (u) => { seen.push(u); return { ok: true, json: async () => ({ ok: true }) }; } });
  assert.equal((await client.call('dropTables')).ok, false);
  assert.equal((await client.call('stats')).ok, true);
  assert.ok(seen.some(u => /127\.0\.0\.1:37831\/api\/stats$/.test(u)));
});

test('app client: a helper that belongs to another copy, or does not answer, is said in plain words', async () => {
  const { srv, port } = await boot(async () => ({ text: '[]', model: 'fake' }));
  const mine = fs.mkdtempSync(path.join(os.tmpdir(), 'siq-other-'));
  try {
    // The real server, asked by a copy with its own data folder and so another token.
    fs.writeFileSync(path.join(mine, 'studio-iq-token.json'), JSON.stringify({ token: 'b'.repeat(48) }));
    const r = await createSiqClient({ dataDir: mine, port }).call('stats');
    assert.equal(r.ok, false); assert.equal(r.otherCopy, true);
    assert.equal(r.error, 'Another LimeSauce is open. Close it to use YouTube here.');
    fs.writeFileSync(path.join(mine, 'studio-iq-token.json'), JSON.stringify({ token: 'a'.repeat(48) }));
    assert.equal((await createSiqClient({ dataDir: mine, port }).call('stats')).ok, true, 'the right token still works');
  } finally { srv.close(); fs.rmSync(mine, { recursive: true, force: true }); }
  const cut = createSiqClient({ dataDir: os.tmpdir(), fetchImpl: async (u) => { if (/health$/.test(u)) return { ok: true }; throw new Error('fetch failed'); } });
  const gone = await cut.call('stats');
  assert.equal(gone.ok, false); assert.doesNotMatch(gone.error, /fetch failed|pairing/i); assert.match(gone.error, /Try again/);
});

test('browser extension: Manifest V3, talks only to 127.0.0.1, no telemetry hosts', () => {
  const dir = path.join(__dirname, '..', 'studio-iq-extension');
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  assert.equal(m.manifest_version, 3);
  assert.deepEqual(m.host_permissions, ['http://127.0.0.1:37831/*']);
  for (const f of ['background.js', 'content.js', 'options.js']) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    const hosts = (src.match(/https?:\/\/[^'"`\s/]+/g) || []).filter(h => !/^http:\/\/127\.0\.0\.1:37831$/.test(h));
    assert.deepEqual(hosts, [], f + ' contacts ' + hosts.join(', '));
    assert.doesNotMatch(src, /amplitude|analytics|vidiq|sentry/i, f);
  }
});

test('a channel with no topic of its own counts under the person\'s first topic, never a made-up one', () => {
  const { myTopic } = require('../studio-iq-crawl.cjs');
  assert.equal(myTopic([]), null);
  assert.equal(myTopic([{ id: 'piano lessons' }, { id: 'bread' }]), 'piano lessons');
  assert.equal(myTopic([{ id: 'lofi' }, { id: 'fireplace jazz' }]), 'fireplace jazz');
});

test('server: an address that is not one gets 400 and the server stays up', async () => {
  const { srv, port } = await boot(async () => ({ text: '[]', model: 'fake' }));
  try {
    const code = await new Promise((res, rej) => http.get({ host: '127.0.0.1', port, path: '//' }, (r) => { r.resume(); res(r.statusCode); }).on('error', rej));
    assert.equal(code, 400);
    assert.equal((await (await fetch(`http://127.0.0.1:${port}/health`)).json()).ok, true);
  } finally { srv.close(); }
});
