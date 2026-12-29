'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Z = require('../postiz-client.cjs');

function env(withKey = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postiz-'));
  const f = path.join(dir, '.env');
  fs.writeFileSync(f, 'OTHER=1\n' + (withKey ? 'POSTIZ_API_KEY=pz-FAKE-key-123\n' : ''));
  const media = path.join(dir, 'v.mp4'); fs.writeFileSync(media, Buffer.alloc(2000));
  return { f, media };
}
function mockFetch(log) {
  return async (url, init) => {
    log.push({ url, method: init.method, headers: init.headers, body: init.body });
    if (url.endsWith('/integrations')) return new Response(JSON.stringify([{ id: 'int-tt', name: 'RISINGDAILY', identifier: 'tiktok' }]), { status: 200 });
    if (url.endsWith('/upload')) return new Response(JSON.stringify({ id: 'up-1', path: 'http://localhost:4007/uploads/v.mp4' }), { status: 200 });
    if (url.endsWith('/posts')) { const b = JSON.parse(init.body); return new Response(JSON.stringify(b.posts.map((p, i) => ({ postId: 'post-' + b.type + '-' + i, integration: p.integration.id }))), { status: 200 }); }
    return new Response('nope', { status: 404 });
  };
}
const future = new Date(Date.now() + 3 * 3600000).toISOString();
const version = (id = 'risingdaily--tiktok') => ({ id, account: 'RISINGDAILY', platform: 'tiktok', platformLabel: 'TikTok', postiz: 'tiktok', caption: 'Day 12 #newmusic', hook: 'They mad', aiDisclosure: { needed: false }, schedule: { at: future } });

test('no key: every call reports Needs Sam and nothing is fetched', async () => {
  const { f } = env(false);
  const log = [];
  const c = Z.createPostizClient({ envFile: f, fetchImpl: mockFetch(log) });
  assert.equal(c.hasKey(), false);
  const r = await c.integrations();
  assert.equal(r.needsKey, true);
  assert.match(r.error, /paste the key in Settings/);
  assert.equal(Z.createPostizClient({ envFile: f, savedKey: () => 'pasted-in-the-app', fetchImpl: mockFetch(log) }).hasKey(), true);
  assert.equal(log.length, 0);
});

test('drafts go out as type draft with the key in the header only, never "now"', async () => {
  const { f, media } = env();
  const log = [];
  const c = Z.createPostizClient({ envFile: f, fetchImpl: mockFetch(log) });
  const up = await c.upload(media);
  assert.deepEqual(up.media, { id: 'up-1', path: 'http://localhost:4007/uploads/v.mp4' });
  const r = await c.createDrafts([{ version: version(), integrationId: 'int-tt', media: [up.media] }]);
  assert.equal(r[0].ok, true);
  assert.deepEqual(Z.postIds(r[0].postiz), ['post-draft-0']);
  const post = log.find(x => x.url.endsWith('/posts'));
  const body = JSON.parse(post.body);
  assert.equal(body.type, 'draft');
  assert.equal(post.headers.Authorization, 'pz-FAKE-key-123');
  assert.equal(body.posts[0].settings.privacy_level, 'SELF_ONLY', 'unaudited TikTok stays private');
  for (const x of log) assert.ok(!String(x.body || '').includes('pz-FAKE-key-123'));
  assert.ok(!log.some(x => String(x.body || '').includes('"now"')));
});

test('schedule without an approval token is refused before any request', async () => {
  const { f } = env();
  const log = [];
  const c = Z.createPostizClient({ envFile: f, fetchImpl: mockFetch(log) });
  const r = await c.schedule([{ version: version(), integrationId: 'int-tt', media: [] }], null);
  assert.equal(r[0].refused, true);
  assert.match(r[0].error, /Approve selected/);
  const forged = await c.schedule([{ version: version(), integrationId: 'int-tt', media: [] }], 'deadbeef');
  assert.equal(forged[0].refused, true);
  assert.equal(log.length, 0);
});

test('approval token works once, only for the same ids', async () => {
  const { f } = env();
  const log = [];
  const approvals = Z.createApprovals();
  const c = Z.createPostizClient({ envFile: f, fetchImpl: mockFetch(log), approvals });
  const items = [{ version: version(), integrationId: 'int-tt', media: [] }];
  const wrong = approvals.issue(['someone-else--x']);
  assert.equal((await c.schedule(items, wrong))[0].refused, true);
  const tok = approvals.issue(['risingdaily--tiktok']);
  const ok = await c.schedule(items, tok);
  assert.equal(ok[0].ok, true);
  assert.equal(JSON.parse(log[0].body).type, 'schedule');
  assert.equal(JSON.parse(log[0].body).date, future);
  const replay = await c.schedule(items, tok);
  assert.equal(replay[0].refused, true, 'tokens are single use');
  assert.equal(log.length, 1);
});

test('approval tokens expire', () => {
  let t = 0;
  const a = Z.createApprovals({ ttlMs: 1000, now: () => t });
  const tok = a.issue(['x']);
  t = 5000;
  assert.match(a.consume(tok, ['x']).error, /expired/);
});

test('the cron view of the client can only make drafts', () => {
  const { f } = env();
  const cron = Z.createPostizClient({ envFile: f, fetchImpl: mockFetch([]) }).forCron();
  assert.deepEqual(Object.keys(cron).sort(), ['createDrafts', 'hasKey', 'integrations']);
  assert.equal(cron.schedule, undefined);
  assert.ok(Object.isFrozen(cron));
});

test('settings per platform carry AI disclosure and limits; Pinterest needs a board', () => {
  const s = Z.settingsFor({ postiz: 'youtube', title: 'x'.repeat(150), tags: ['a'] });
  assert.equal(s.title.length, 100);
  assert.equal(Z.settingsFor({ postiz: 'x', aiDisclosure: { needed: true } }).made_with_ai, true);
  assert.equal(Z.settingsFor({ postiz: 'tiktok', aiDisclosure: { needed: true } }).video_made_with_ai, true);
  assert.throws(() => Z.buildEntry({ postiz: 'pinterest', account: 'Jazz', platformLabel: 'Pinterest' }, 'int-p', []), /Pinterest board/);
  assert.throws(() => Z.buildEntry({ postiz: 'x', account: 'Sam', platformLabel: 'X' }, null, []), /No Postiz channel/);
});

test('a YouTube thumbnail is passed through, and without one the settings have no thumbnail key', () => {
  const v = { postiz: 'youtube', title: 'My video', tags: ['a'] };
  assert.ok(!('thumbnail' in Z.settingsFor(v)));
  assert.ok(!('thumbnail' in Z.settingsFor(v, { thumbnail: null })));
  assert.deepEqual(Z.buildEntry(v, 'int-yt', [], { thumbnail: { id: 't1', path: 'p' } }).settings.thumbnail, { id: 't1', path: 'p' });
});

test('an upload is read from disk with its type, and a missing or refused file is said plainly', async () => {
  const { f, media } = env();
  const log = [];
  const c = Z.createPostizClient({ envFile: f, fetchImpl: mockFetch(log) });
  assert.equal((await c.upload(media)).ok, true);
  const sent = log[0].body.get('file');
  assert.deepEqual([sent.size, sent.type, sent.name], [2000, 'video/mp4', 'v.mp4']);
  assert.match((await c.upload(media + '.gone.mp4')).error, /./);
  const small = Z.createPostizClient({ envFile: f, fetchImpl: async () => new Response('', { status: 413 }) });
  assert.match((await small.upload(media)).error, /too big/);
});
