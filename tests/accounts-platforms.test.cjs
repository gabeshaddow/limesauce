// Accounts: every platform reader against recorded-shape fixtures, and the rule that a number is never made up.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../accounts-platforms.cjs');

const fx = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', 'accounts', name), 'utf8');
const fxj = (name) => JSON.parse(fx(name));
const acc = (platform, handle) => ({ id: P.accountId(platform, handle), platform, handle });
const KEY = 'SECRET-example-key-0123456789';
/** A fetch that answers from a table of [url part, reply] and records what was asked. */
function fakeFetch(routes) {
  const calls = [];
  const impl = async (url, init = {}) => {
    calls.push({ url, headers: init.headers || {}, redirect: init.redirect });
    const hit = routes.find(([part]) => url.includes(part));
    if (!hit) throw new Error('no route for ' + url);
    const r = typeof hit[1] === 'function' ? hit[1](url, init) : hit[1];
    const status = r.status || 200;
    return { ok: status >= 200 && status < 300, status, headers: new Headers(r.headers || {}), text: async () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)), json: async () => (typeof r.body === 'string' ? JSON.parse(r.body) : r.body) };
  };
  return { impl, calls };
}

test('the nine platforms of the spec, each with a plain line that says nothing is posted', () => {
  assert.deepEqual(P.PLATFORM_IDS.slice().sort(), ['bluesky', 'facebook', 'instagram', 'linkedin', 'pinterest', 'threads', 'tiktok', 'x', 'youtube']);
  for (const p of P.platformList()) {
    assert.match(p.reads, /Nothing is posted\.$/, p.id);
    assert.doesNotMatch(p.reads + p.keyWhy + p.handleHint, /[\u2014\u2013]/, p.id + ' has a long dash');
    assert.ok(p.hasPublic || p.hasKey, p.id + ' has a read path');
    if (p.hasKey) { assert.ok(p.keyName && p.keyHelp.startsWith('https://'), p.id + ' names its key and where to get it'); }
  }
  // No sign-in scraping: a public reader exists only for pages served without a sign-in.
  assert.deepEqual(Object.keys(P.PUBLIC).sort(), ['bluesky', 'instagram', 'tiktok', 'youtube']);
});

test('handles: a pasted link, an @handle and a bare handle all become the same handle', () => {
  assert.deepEqual(P.cleanHandle('youtube', 'https://www.youtube.com/@BigExample/videos'), { ok: true, handle: 'BigExample' });
  assert.deepEqual(P.cleanHandle('tiktok', '@example.dancer'), { ok: true, handle: 'example.dancer' });
  assert.deepEqual(P.cleanHandle('bluesky', 'Jay'), { ok: true, handle: 'jay.bsky.social' });
  assert.deepEqual(P.cleanHandle('bluesky', 'https://bsky.app/profile/bsky.app'), { ok: true, handle: 'bsky.app' });
  assert.deepEqual(P.cleanHandle('linkedin', 'https://www.linkedin.com/company/1035/admin/'), { ok: true, handle: '1035' });
  assert.equal(P.cleanHandle('x', 'x.com/NASA?s=20').handle, 'NASA');
  assert.equal(P.cleanHandle('x', 'this_handle_is_far_too_long').ok, false);
  assert.equal(P.cleanHandle('instagram', '').ok, false);
  assert.equal(P.cleanHandle('linkedin', 'microsoft').ok, false, 'LinkedIn needs the page number');
  assert.equal(P.cleanHandle('myspace', 'tom').ok, false);
  assert.equal(P.platformId('Twitter'), 'x'); assert.equal(P.platformId('YouTube'), 'youtube'); assert.equal(P.platformId('twitch'), '');
});

test('counts: exact, rounded by the platform, or not a count at all', () => {
  assert.deepEqual(P.parseCount('33,341'), { value: 33341, rounded: false });
  assert.deepEqual(P.parseCount('33.3K'), { value: 33300, rounded: true });
  assert.deepEqual(P.parseCount('531 million'), { value: 531000000, rounded: true });
  assert.deepEqual(P.parseCount('98.7 thousand'), { value: 98700, rounded: true });
  for (const bad of ['', 'many', '-5', '1e9', 'NaN', '12 apples', null, undefined]) assert.equal(P.parseCount(bad), null, String(bad));
  assert.equal(P.int('162951072'), 162951072); assert.equal(P.int(0), 0);
  for (const bad of [-1, 1.5, NaN, Infinity, '', '12k', null, undefined, {}, [], true, '-1588703013']) assert.equal(P.int(bad), null, String(bad));
});

test('YouTube public page: the channel own header count, never another channel on the page', () => {
  const html = fx('youtube-channel-page.html');
  const m = P.PUBLIC.youtube.parse(acc('youtube', 'bigexample'), html);
  assert.equal(m.followers, 531000000); assert.equal(m.precision, 'rounded'); assert.equal(m.posts, 1000); assert.equal(m.views, null);
  assert.equal(m.name, 'BigExample'); assert.match(m.avatarUrl, /^https:\/\/yt3\.googleusercontent\.com\/.+=s160-/);
  assert.match(html, /98\.7K subscribers/, 'the fixture really holds another channel count');
  assert.throws(() => P.PUBLIC.youtube.parse(acc('youtube', 'someoneelse'), html), (e) => e.kind === 'not_found');
  // A page with other channels' counts but no header count for this channel gives no number.
  const noHeader = html.replace(/"accessibilityLabel":"531 million subscribers, 1K videos"/, '"accessibilityLabel":""').replace(/"content":"531M[^"]*"/, '"content":""');
  assert.throws(() => P.PUBLIC.youtube.parse(acc('youtube', 'bigexample'), noHeader), /does not show a subscriber count/);
  assert.throws(() => P.PUBLIC.youtube.parse(acc('youtube', 'bigexample'), '<html>Before you continue to YouTube</html>'), (e) => e.kind === 'blocked');
});

test('TikTok public page: the exact numbers, for the exact account', () => {
  const html = fx('tiktok-profile-page.html');
  const m = P.PUBLIC.tiktok.parse(acc('tiktok', 'example.dancer'), html);
  assert.equal(m.followers, 162951072); assert.equal(m.precision, 'exact'); assert.equal(m.likes, 2706264283); assert.equal(m.posts, 1364);
  assert.equal(m.name, 'Example Dancer'); assert.match(m.avatarUrl, /^https:\/\//);
  assert.match(html, /"heartCount":-1588703013/, 'the fixture really holds the overflowed like count'); // never used
  assert.throws(() => P.PUBLIC.tiktok.parse(acc('tiktok', 'other'), html), (e) => e.kind === 'not_found');
  assert.throws(() => P.PUBLIC.tiktok.parse(acc('tiktok', 'example.dancer'), '<html>Verify to continue</html>'), (e) => e.kind === 'blocked');
  // Only the rounded numbers: still a real reading, marked rounded.
  const rounded = html.replace(/"statsV2":\{[^}]*\}/, '"statsV2":{}');
  const r = P.PUBLIC.tiktok.parse(acc('tiktok', 'example.dancer'), rounded);
  assert.equal(r.followers, 163000000); assert.equal(r.precision, 'rounded'); assert.equal(r.likes, 2700000000);
});

test('Instagram public page: read when it is served, and a plain sign-in answer when it is not', () => {
  const m = P.PUBLIC.instagram.parse(acc('instagram', 'examplemaker'), fx('instagram-profile-page.html'));
  assert.equal(m.followers, 33341); assert.equal(m.precision, 'exact'); assert.equal(m.posts, 1204); assert.match(m.avatarUrl, /^https:\/\/.+&oh=/);
  assert.throws(() => P.PUBLIC.instagram.parse(acc('instagram', 'someoneelse'), fx('instagram-profile-page.html')), (e) => e.kind === 'blocked');
  assert.throws(() => P.PUBLIC.instagram.parse(acc('instagram', 'natgeo'), fx('instagram-signin-page.html')), (e) => e.kind === 'blocked' && /sign-in/.test(e.message));
});

test('Bluesky public API', () => {
  const m = P.PUBLIC.bluesky.parse(acc('bluesky', 'maker.example'), fxj('bluesky-profile.json'));
  assert.equal(m.followers, fxj('bluesky-profile.json').followersCount); assert.equal(m.precision, 'exact'); assert.equal(m.posts, 980); assert.equal(m.name, 'Example Maker');
  assert.throws(() => P.PUBLIC.bluesky.parse(acc('bluesky', 'other.bsky.social'), fxj('bluesky-profile.json')), (e) => e.kind === 'not_found');
});

test('key readers: each official API shape', () => {
  const yt = P.KEYED.youtube.parse(acc('youtube', 'examplemaker'), [fxj('youtube-api-channels.json')]);
  assert.deepEqual([yt.followers, yt.views, yt.posts, yt.precision, yt.name], [8230, 1234567, 142, 'rounded', 'Example Maker']);
  assert.throws(() => P.KEYED.youtube.parse(acc('youtube', 'other'), [fxj('youtube-api-channels.json')]), (e) => e.kind === 'not_found');
  const hidden = fxj('youtube-api-channels.json'); hidden.items[0].statistics.hiddenSubscriberCount = true;
  assert.throws(() => P.KEYED.youtube.parse(acc('youtube', 'examplemaker'), [hidden]), /hides its subscriber count/);

  const ig = P.KEYED.instagram.parse(acc('instagram', 'examplemaker'), [fxj('instagram-api-me.json')]);
  assert.deepEqual([ig.followers, ig.posts, ig.precision], [33341, 1204, 'exact']);
  assert.throws(() => P.KEYED.instagram.parse(acc('instagram', 'another'), [fxj('instagram-api-me.json')]), (e) => e.kind === 'key_refused' && /belongs to @examplemaker/.test(e.message));

  const x = P.KEYED.x.parse(acc('x', 'ExampleMaker'), [fxj('x-api-user.json')]);
  assert.deepEqual([x.followers, x.posts], [5120, 987]); assert.match(x.avatarUrl, /_200x200\.jpg$/);

  const th = P.KEYED.threads.parse(acc('threads', 'examplemaker'), [fxj('threads-api-me.json'), fxj('threads-api-insights.json')]);
  assert.equal(th.followers, 2140); assert.equal(th.views, null);
  assert.throws(() => P.KEYED.threads.parse(acc('threads', 'examplemaker'), [fxj('threads-api-me.json'), { data: [] }]), /no follower count/);

  const fb = P.KEYED.facebook.parse(acc('facebook', 'examplemakerpage'), [fxj('facebook-api-page.json')]);
  assert.deepEqual([fb.followers, fb.likes], [9120, 8800]);
  assert.equal(P.KEYED.facebook.parse(acc('facebook', '104000000000000'), [fxj('facebook-api-page.json')]).followers, 9120, 'a Page ID works as the handle');

  assert.equal(P.KEYED.linkedin.parse(acc('linkedin', '1035'), [fxj('linkedin-api-network-size.json')]).followers, 4321);
  const pin = P.KEYED.pinterest.parse(acc('pinterest', 'examplemaker'), [fxj('pinterest-api-user-account.json')]);
  assert.deepEqual([pin.followers, pin.views, pin.posts], [6400, 250000, 812]);
  assert.throws(() => P.KEYED.pinterest.parse(acc('pinterest', 'other'), [fxj('pinterest-api-user-account.json')]), (e) => e.kind === 'key_refused');
});

test('never invent a number: an empty, broken or unrelated answer gives an error, not a count', () => {
  const junk = ['', '<html></html>', '{}', 'null', '[]', '<meta property="og:description" content="1,000,000 Followers">', '"followerCount":999999', '{"followers_count":"lots"}', 'var ytInitialData = {"header":{}};</script>'];
  for (const [platform, reader] of Object.entries(P.PUBLIC)) {
    for (const body of junk) {
      let input = body;
      if (reader.request(acc(platform, 'someone.example')).json) { try { input = JSON.parse(body); } catch { input = null; } }
      assert.throws(() => reader.parse(acc(platform, platform === 'bluesky' ? 'someone.example' : 'someone'), input), (e) => e instanceof P.ReadError, `${platform} public: ${body.slice(0, 40)}`);
    }
  }
  const junkJson = [null, {}, [], { data: null }, { items: [] }, { username: 'someone' }, { data: { username: 'someone', public_metrics: { followers_count: 'many' } } }, { firstDegreeSize: -4 }, { username: 'someone', follower_count: 1.5 }, { id: 'someone', followers_count: null }];
  for (const [platform, reader] of Object.entries(P.KEYED)) {
    for (const body of junkJson) {
      assert.throws(() => reader.parse(acc(platform, 'someone'), [body, body]), (e) => e instanceof P.ReadError, `${platform} key: ${JSON.stringify(body)}`);
    }
  }
});

test('readAccount: no key and no public page means "needs your key", with no request sent', async () => {
  for (const platform of ['x', 'threads', 'facebook', 'linkedin', 'pinterest']) {
    const f = fakeFetch([]);
    const r = await P.readAccount(acc(platform, platform === 'linkedin' ? '1035' : 'someone'), { fetchImpl: f.impl, getKey: () => '' });
    assert.equal(r.ok, false); assert.equal(r.kind, 'needs_key'); assert.match(r.error, /needs your own/);
    assert.equal(f.calls.length, 0, platform + ' sent a request without a key');
    assert.equal('followers' in r, false);
  }
});

test('readAccount: a key goes in a header, never in the link, and never into an error', async () => {
  const routes = {
    youtube: [['googleapis.com/youtube/v3/channels', { body: fxj('youtube-api-channels.json') }]],
    instagram: [['graph.instagram.com', { body: fxj('instagram-api-me.json') }]],
    x: [['api.x.com/2/users/by/username/examplemaker', { body: fxj('x-api-user.json') }]],
    threads: [['threads_insights', { body: fxj('threads-api-insights.json') }], ['graph.threads.net/v1.0/me', { body: fxj('threads-api-me.json') }]],
    facebook: [['graph.facebook.com', { body: fxj('facebook-api-page.json') }]],
    linkedin: [['api.linkedin.com/rest/networkSizes/urn%3Ali%3Aorganization%3A1035', { body: fxj('linkedin-api-network-size.json') }]],
    pinterest: [['api.pinterest.com/v5/user_account', { body: fxj('pinterest-api-user-account.json') }]],
  };
  const handles = { facebook: 'examplemakerpage', linkedin: '1035' };
  for (const [platform, table] of Object.entries(routes)) {
    const a = acc(platform, handles[platform] || 'examplemaker');
    const f = fakeFetch(table);
    const scopes = [];
    const r = await P.readAccount(a, { fetchImpl: f.impl, getKey: (s) => { scopes.push(s); return KEY; } });
    assert.equal(r.ok, true, platform + ': ' + r.error); assert.equal(r.source, 'official API'); assert.ok(Number.isSafeInteger(r.followers));
    assert.deepEqual(scopes, [P.PLATFORMS[platform].keyScope === 'platform' ? 'platform:' + platform : 'account:' + a.id]);
    for (const c of f.calls) { assert.ok(!c.url.includes(KEY), platform + ' put the key in the link'); assert.ok(JSON.stringify(c.headers).includes(KEY), platform + ' sent the key in a header'); assert.match(c.url, /^https:\/\//); assert.equal(c.redirect, 'error', platform + ': a request with a key never follows a redirect'); }
    // A refused key: plain words, no key in the message.
    const refused = await P.readAccount(a, { fetchImpl: fakeFetch([['', { status: 401, body: { error: { message: 'Invalid token ' + KEY } } }]]).impl, getKey: () => KEY });
    if (!P.PUBLIC[platform]) { assert.equal(refused.kind, 'key_refused'); assert.ok(!JSON.stringify(refused).includes(KEY)); }
  }
});

test('readAccount: "slow down" carries the wait the platform asked for', async () => {
  const now = () => Date.parse('2026-12-19T12:00:00Z');
  const a = await P.readAccount(acc('bluesky', 'maker.example'), { fetchImpl: fakeFetch([['', { status: 429, headers: { 'retry-after': '120' } }]]).impl, now });
  assert.deepEqual([a.ok, a.kind, a.retryAfterMs], [false, 'rate_limited', 120000]);
  const reset = String(Math.round(now() / 1000) + 900);
  const b = await P.readAccount(acc('x', 'someone'), { fetchImpl: fakeFetch([['', { status: 429, headers: { 'x-rate-limit-reset': reset } }]]).impl, getKey: () => KEY, now });
  assert.deepEqual([b.kind, b.retryAfterMs], ['rate_limited', 900000]);
  const c = await P.readAccount(acc('tiktok', 'someone'), { fetchImpl: fakeFetch([['', { status: 429 }]]).impl, now });
  assert.equal(c.kind, 'rate_limited'); assert.equal('retryAfterMs' in c, false);
});

test('readAccount: public paths end to end, and the honest answers when a page is not served', async () => {
  const yt = await P.readAccount(acc('youtube', 'BigExample'), { fetchImpl: fakeFetch([['youtube.com/@BigExample', { body: fx('youtube-channel-page.html') }]]).impl });
  assert.deepEqual([yt.ok, yt.source, yt.followers, yt.precision, yt.views], [true, 'public page', 531000000, 'rounded', null]);
  const bs = await P.readAccount(acc('bluesky', 'maker.example'), { fetchImpl: fakeFetch([['public.api.bsky.app', { body: fxj('bluesky-profile.json') }]]).impl });
  assert.equal(bs.ok, true); assert.equal(bs.source, 'public API');
  const gone = await P.readAccount(acc('bluesky', 'nobody.example'), { fetchImpl: fakeFetch([['', { status: 400, body: { error: 'InvalidRequest', message: 'Profile not found' } }]]).impl });
  assert.equal(gone.kind, 'not_found');
  // Instagram's sign-in wall with no token: the next step is the user's own token.
  const ig = await P.readAccount(acc('instagram', 'natgeo'), { fetchImpl: fakeFetch([['instagram.com/natgeo', { body: fx('instagram-signin-page.html') }]]).impl });
  assert.deepEqual([ig.ok, ig.kind], [false, 'needs_key']); assert.match(ig.error, /sign-in/);
  const down = await P.readAccount(acc('tiktok', 'someone'), { fetchImpl: async () => { throw new Error('getaddrinfo ENOTFOUND'); } });
  assert.deepEqual([down.ok, down.kind], [false, 'error']); assert.match(down.error, /could not be reached/);
  // YouTube with a key that fails falls back to the public page; the reading says where it came from.
  const fb = await P.readAccount(acc('youtube', 'BigExample'), { fetchImpl: fakeFetch([['googleapis.com', { status: 403, body: {} }], ['youtube.com/@BigExample', { body: fx('youtube-channel-page.html') }]]).impl, getKey: () => KEY });
  assert.deepEqual([fb.ok, fb.source], [true, 'public page']);
});

test('terms: public reads send no key, no cookie and no browser disguise, and only go to the platform itself', async () => {
  assert.equal(P.UA, 'Mozilla/5.0', 'the agent line does not name a browser it is not');
  const hosts = { youtube: 'www.youtube.com', tiktok: 'www.tiktok.com', instagram: 'www.instagram.com', bluesky: 'public.api.bsky.app' };
  assert.deepEqual(Object.keys(P.PUBLIC).sort(), Object.keys(hosts).sort(), 'only the four public reads the app is meant to make');
  for (const [platform, host] of Object.entries(hosts)) {
    const req = P.PUBLIC[platform].request(acc(platform, platform === 'bluesky' ? 'example.bsky.social' : 'examplemaker'));
    assert.equal(new URL(req.url).host, host);
    const names = Object.keys(req.headers).map((h) => h.toLowerCase());
    for (const banned of ['cookie', 'authorization', 'x-csrftoken', 'x-ig-app-id', 'sec-ch-ua', 'referer']) assert.ok(!names.includes(banned), platform + ' sends ' + banned);
    assert.ok(!/chrome|safari|firefox|edg\//i.test(JSON.stringify(req.headers)), platform + ' poses as a browser');
  }
  // Nothing in the readers can write to a platform: every request is a plain GET with no body.
  const f = fakeFetch([['', { body: {} }]]);
  for (const platform of P.PLATFORM_IDS) await P.readAccount(acc(platform, platform === 'linkedin' ? '1035' : platform === 'bluesky' ? 'example.bsky.social' : 'examplemaker'), { fetchImpl: (u, init) => { assert.equal(init.method, undefined, platform + ' sets a method'); assert.equal(init.body, undefined, platform + ' sends a body'); return f.impl(u, init); }, getKey: () => KEY });
  assert.ok(f.calls.length >= 9);
});

test('a dropped connection is tried once more; a slow answer, an error page and "slow down" are not', async () => {
  const a = acc('bluesky', 'example.bsky.social');
  const ok = { ok: true, status: 200, headers: new Headers(), json: async () => fxj('bluesky-profile.json'), text: async () => fx('bluesky-profile.json') };
  const run = async (script) => { let n = 0; const waits = []; const r = await P.readAccount({ ...a, handle: fxj('bluesky-profile.json').handle }, { fetchImpl: async () => { const step = script[Math.min(n++, script.length - 1)]; if (step instanceof Error) throw step; return step; }, pause: async (ms) => { waits.push(ms); } }); return { r, n, waits }; };
  const dropped = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
  const slow = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
  let x = await run([dropped, ok]);
  assert.deepEqual([x.r.ok, x.n, x.waits.length], [true, 2, 1], 'one more try, after a pause');
  assert.ok(x.waits[0] >= 1000);
  x = await run([dropped, dropped, ok]);
  assert.deepEqual([x.r.ok, x.r.kind, x.n], [false, 'error', 2], 'never a third try');
  assert.match(x.r.error, /could not be reached \(network error\)/);
  x = await run([slow, ok]);
  assert.deepEqual([x.r.ok, x.n], [false, 1]); assert.match(x.r.error, /took too long/);
  x = await run([{ ok: false, status: 429, headers: new Headers({ 'retry-after': '60' }) }, ok]);
  assert.deepEqual([x.r.kind, x.n, x.r.retryAfterMs], ['rate_limited', 1, 60000], '"slow down" is obeyed, not retried');
  x = await run([{ ok: false, status: 503, headers: new Headers() }, ok]);
  assert.deepEqual([x.r.kind, x.n], ['error', 1]);
});
