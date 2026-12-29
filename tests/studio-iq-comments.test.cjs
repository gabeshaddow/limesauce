'use strict';
// Studio IQ comments + achievements: yt-dlp comment parsing, quotes always real comments, heuristic
// fallback, reply drafts only for unanswered comments (never posted), milestones from our snapshots.
const test = require('node:test');
// The channel these fixtures treat as "mine" (owner.json is per machine, so tests set it).
require('../owner-core.cjs').useForThisProcess({ youtube: { id: 'UCownerchannel0000000000', handle: 'OwnChannel', name: 'Own Channel' } });
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDb, createIndex } = require('../studio-iq-db.cjs');
const { createServer } = require('../studio-iq-server.cjs');
const { createQueries } = require('../studio-iq-query.cjs');
const comm = require('../studio-iq-comments.cjs');
const ach = require('../studio-iq-achievements.cjs');
const { ALLOWED } = require('../studio-iq-ipc.cjs');

const OWN = 'UCownerchannel0000000000';
const T0 = Date.UTC(2026, 9, 18, 12);
const ytOut = (id, comments) => 'noise line\n' + JSON.stringify({ id, title: 'Video ' + id, channel_id: OWN, channel: 'Sam', comment_count: comments.length, comments }) + '\n';
const C = (id, text, likes = 0, extra = {}) => ({ id, parent: 'root', text, like_count: likes, author: '@u' + id, author_is_uploader: false, timestamp: 1700000000, is_pinned: false, is_favorited: false, ...extra });

test('comment args are read-only and parse keeps the fields we use', () => {
  const a = comm.commentArgs('abcdefghijk');
  assert.ok(a.includes('--skip-download') && a.includes('--write-comments'));
  assert.ok(a.join(' ').includes('--sleep-requests 1'));
  const p = comm.parseComments(ytOut('abcdefghijk', [C('c1', 'Love this', 5), C('c1.r', 'thanks!', 1, { parent: 'c1', author_is_uploader: true })]));
  assert.equal(p.video.commentCount, 2);
  assert.equal(p.comments[1].parent, 'c1'); assert.equal(p.comments[1].authorIsUploader, true);
});

test('analysis maps numbers to real comments, drops invented numbers, falls back to rules', () => {
  const list = [{ id: 'a', text: 'How long is this mix?', likes: 3 }, { id: 'b', text: 'Please make a rainy version', likes: 2 }, { id: 'c', text: 'Too many ads, boring', likes: 1 }];
  const r = comm.parseAnalysis('Sure: {"summary":"Fans want more \u2014 rain.","themes":[{"name":"Requests","summary":"rain","comments":[2,99]}],"questions":[1],"requests":[2],"positive":[],"negative":[3]}', list);
  assert.equal(r.themes[0].quotes.length, 1); assert.equal(r.themes[0].quotes[0].text, 'Please make a rainy version');
  assert.equal(r.questions[0].id, 'a'); assert.equal(r.sentiment.negative, 1); assert.equal(r.sentiment.neutral, 2);
  assert.ok(!r.summary.includes('\u2014'));
  assert.equal(comm.parseAnalysis('not json', list), null);
  const h = comm.heuristicReport(list.map(x => ({ ...x, authorIsUploader: false })));
  assert.equal(h.questions[0].id, 'a'); assert.equal(h.requests[0].id, 'b'); assert.equal(h.sentiment.negative, 1);
});

test('reply drafts: only unanswered top-level comments, cleaned, never longer than 300', () => {
  const cs = [{ id: 'a', text: 'Where was this filmed?', likes: 9 }, { id: 'b', text: 'fire', likes: 4 }, { id: 'b.r', parent: 'b', authorIsUploader: true, text: 'thanks', likes: 0 }, { id: 'c', text: 'yo', likes: 1, authorIsUploader: true }];
  const open = comm.unanswered(cs);
  assert.deepEqual(open.map(c => c.id), ['a']);
  const d = comm.parseReplies('[{"n":1,"reply":"LA \u2014 thanks nigga https://x.co"},{"n":5,"reply":"ghost"}]', open);
  assert.equal(d.length, 1); assert.ok(!/\u2014|https|nigga/.test(d[0].reply)); assert.equal(d[0].comment.id, 'a');
  // the 27B often answers with an object keyed by number
  const o = comm.parseReplies('{"1": "Shot it in Mid City LA.", "7": "ghost"}', open);
  assert.equal(o.length, 1); assert.equal(o[0].reply, 'Shot it in Mid City LA.');
});

function seedOwn(db) {
  const i1 = createIndex(db, { now: () => T0 - 5 * 86400000 });
  i1.upsertChannel({ id: OWN, name: 'Sam', role: 'own', subscribers: 780 });
  const vids = Array.from({ length: 12 }, (_, i) => ({ id: ('own' + i).padEnd(11, 'x'), channelId: OWN, title: 'Fireplace Jazz ' + i, duration: 3600, views: i === 0 ? 9500 : 300 + i, published: new Date(T0 - (40 - i * 3) * 86400000).toISOString() }));
  i1.ingestVideos(vids, { source: 't' });
  i1.channelSnapshot(OWN, { subscribers: 780, videosSeen: 12, viewsSeen: 12000 });
  const i2 = createIndex(db, { now: () => T0 });
  i2.ingestVideos(vids.map(v => ({ ...v, views: v.views + (v.views === 9500 ? 600 : 10) })), { source: 't' });
  i2.channelSnapshot(OWN, { subscribers: 805, videosSeen: 12, viewsSeen: 12800 });
  db.prepare('UPDATE channels SET subscribers=805 WHERE id=?').run(OWN);
  return vids;
}

test('achievements: passed milestones say "before our history", new ones carry the snapshot date, next has progress and ETA', () => {
  const db = openDb(':memory:');
  seedOwn(db);
  const r = ach.achievements(db, createQueries(db, { now: () => T0 }), OWN, { now: T0 });
  const by = Object.fromEntries(r.achievements.map(a => [a.id, a]));
  assert.equal(by['subscribers-500'].reached, true); assert.equal(by['subscribers-500'].before, true);
  assert.equal(by['subscribers-1000'].reached, false); assert.ok(by['subscribers-1000'].progress > 0);
  assert.match(by['subscribers-1000'].detail, /about 39 days/); // (1000-805) / (25 per 5 days)
  assert.equal(by['videoViews-10000'].reached, true); assert.equal(by['videoViews-10000'].before, false);
  assert.equal(by['videoViews-10000'].at, new Date(T0).toISOString());
  assert.equal(by['uploads-10'].reached, true); assert.equal(by['uploads-25'].reached, false);
  assert.equal(by['outlier-20'].reached, true); // 10100 / median ~312
  assert.ok(r.streak.best >= 2);
});

test('server: comment analysis job reads comments once, LLM themes with real quotes; replies are drafts; IPC allows the calls', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'siqc-'));
  const db = openDb(':memory:');
  const vids = seedOwn(db);
  const calls = [];
  const runExe = async (exe, args) => { calls.push(args); const id = args[args.length - 1].slice(-11); return ytOut(id, [C(id + 'a', 'How long did this take to make?', 7), C(id + 'b', 'Please do a rainy version', 3), C(id + 'c', 'So relaxing, love it', 2)]); };
  const chat = async (msgs) => msgs[0].content.includes('analyse YouTube comments')
    ? { text: '{"summary":"Viewers love the calm and want more.","themes":[{"name":"Calm","summary":"relaxing","comments":[1,3]}],"questions":[1],"requests":[2],"positive":[3],"negative":[]}', model: 'fake27b' }
    : { text: JSON.stringify(Array.from({ length: 12 }, (_, i) => ({ n: i + 1, reply: 'Thank you! About two days.' }))), model: 'fake27b' };
  const s = createServer({ db, dataDir, ytdlp: 'yt-dlp.exe', chat, runExe, tokenValue: 'a'.repeat(48), now: () => T0, vault: dataDir });
  const r = await s.commentAnalysis({ scope: 'own', limit: 2 });
  assert.equal(calls.length, 2); assert.ok(calls[0].includes('--skip-download'));
  assert.equal(r.method, 'local chat model (fake27b)'); assert.equal(r.themes[0].quotes[0].text, 'How long did this take to make?');
  assert.match(r.themes[0].quotes[0].url, /&lc=/);
  await s.commentAnalysis({ scope: 'own', limit: 2 });
  assert.equal(calls.length, 2, 'fresh comments are not read again within 3 days');
  const rep = s.api.commentReports();
  assert.equal(rep.reports[0].scope, 'own');
  const d = await s.commentReplies({ limit: 2 });
  assert.ok(d.drafts.length >= 2); assert.match(d.note, /never posts/);
  const a = s.api.achievements({});
  assert.equal(a.ok, true); assert.ok(a.reached > 3);
  for (const n of ['commentAnalysis', 'commentReplies', 'commentReports', 'achievements']) assert.ok(ALLOWED.has(n));
  assert.ok(vids.length);
});

test('MCP: initialize, tools/list with schemas, read tool, job tool polls to done, errors are isError', async () => {
  const { createMcp, TOOLS } = require('../studio-iq-mcp.cjs');
  const calls = [];
  const call = async (name, args) => {
    calls.push([name, args]);
    if (name === 'stats') return { ok: true, videos: 14 };
    if (name === 'coach') return { ok: true, id: 'coach-1' };
    if (name === 'jobs') return { ok: true, jobs: [{ id: 'coach-1', status: calls.filter(c => c[0] === 'jobs').length > 1 ? 'done' : 'running', result: { answer: 'Post Friday [1]' } }] };
    if (name === 'videoCard') return { ok: false, error: 'not in index' };
    return { ok: true };
  };
  const m = createMcp({ call, sleep: async () => {} });
  const init = await m.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  assert.equal(init.result.serverInfo.name, 'studio-iq'); assert.ok(init.result.capabilities.tools);
  assert.equal(await m.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  const list = await m.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(list.result.tools.length, TOOLS.length); assert.deepEqual(list.result.tools.find(t => t.name === 'siq_keyword').inputSchema.required, ['keyword']);
  const st = await m.handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'siq_stats', arguments: {} } });
  assert.equal(JSON.parse(st.result.content[0].text).videos, 14);
  const co = await m.handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'siq_coach', arguments: { question: 'when?' } } });
  assert.match(co.result.content[0].text, /Post Friday/);
  const bad = await m.handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'siq_video', arguments: { id: 'x' } } });
  assert.equal(bad.result.isError, true);
  assert.equal((await m.handle({ jsonrpc: '2.0', id: 6, method: 'nope' })).error.code, -32601);
  // every tool maps to a call the app's allow-list accepts
  for (const t of TOOLS) assert.ok(ALLOWED.has(t.call), t.call);
});

test('search mock: real top results from the index with cached thumbnails as data URLs, own video added', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'siqm-'));
  const db = openDb(':memory:');
  const vids = seedOwn(db);
  const idx = createIndex(db, { now: () => T0 });
  idx.saveSerp('fireplace jazz', vids.slice(1, 6).map(v => ({ id: v.id, channelId: OWN, views: 10 })), T0, 20);
  idx.saveKeyword({ keyword: 'fireplace jazz', score: 50, demand: 50, competition: 50 }, {});
  const fetched = [];
  const fetchImpl = async (u) => { fetched.push(u); return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([0xff, 0xd8, 0xff]).buffer }; };
  const s = createServer({ db, dataDir, ytdlp: 'x', chat: async () => ({ text: '' }), fetchImpl, tokenValue: 'a'.repeat(48), now: () => T0, vault: dataDir });
  const own = vids[0].id;
  const st = s.api.searchMock({ keyword: 'Fireplace Jazz', ownVideoId: own, n: 4 });
  assert.ok(st.id);
  let job; for (let i = 0; i < 200 && (!job || job.status === 'running'); i++) { await new Promise(r => setTimeout(r, 50)); job = s.jobs.get(st.id); }
  assert.equal(job.status, 'done', job.error);
  assert.ok(job.result.results.length >= 3 && job.result.results.length <= 5);
  assert.ok(job.result.results.every(r => r.id !== own));
  assert.match(job.result.results[0].thumb, /^data:image\/jpeg;base64,/);
  assert.equal(job.result.own.id, own);
  assert.ok(fetched.every(u => /^https:\/\/i\.ytimg\.com\/vi\/[\w-]{11}\/mqdefault\.jpg$/.test(u)));
  const n = fetched.length;
  s.api.searchMock({ keyword: 'fireplace jazz', ownVideoId: own, n: 4 });
  await new Promise(r => setTimeout(r, 300));
  assert.equal(fetched.length, n, 'thumbnails come from the disk cache the second time');
  assert.ok(ALLOWED.has('searchMock'));
});

test('reply drafts can put unanswered questions first (they become Needs me offers)', () => {
  const list = [{ id: 'a', parent: null, text: 'fire track', likes: 50, authorIsUploader: false }, { id: 'b', parent: null, text: 'anybody know the guitar?', likes: 1, authorIsUploader: false }];
  assert.equal(comm.unanswered(list, 1)[0].id, 'a');
  assert.equal(comm.unanswered(list, 1, { questionsFirst: true })[0].id, 'b');
});
