'use strict';
// SOURCE-SHAPE-ONLY MOCKS. Not live Civitai data or media decode evidence.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const SCRATCH = path.join(require('../paths.cjs').HERMES_HOME, 'cache/scratch');
fs.mkdirSync(SCRATCH, { recursive: true });
const cp = require('../creator-previews.cjs');
const SHA = 'a'.repeat(64);
const URL = 'https://image.civitai.com/key/asset/original=true/123.jpeg';
function fixture(t) {
  const browser = fs.mkdtempSync(path.join(SCRATCH, 'civitai-mock-'));
  t.after(() => fs.rmSync(browser, { recursive: true, force: true }));
  const file = path.join(browser, 'local.safetensors'); fs.writeFileSync(file, 'mock weight');
  const st = fs.statSync(file), ix = { sha256: SHA, size: st.size, mtimeMs: Math.round(st.mtimeMs) };
  fs.writeFileSync(path.join(browser, 'sha256-index.json'), JSON.stringify({ [file.toLowerCase()]: ix }));
  const image = { url: URL, type: 'image', nsfwLevel: 1, width: 1, height: 1 };
  const version = { id: 20, modelId: 10, name: 'mock version', files: [{ id: 30, hashes: { SHA256: SHA.toUpperCase() } }], images: [image] };
  const model = { id: 10, name: 'mock model', creator: { username: 'model-author' }, modelVersions: [version] };
  return { browser, file, st, version, model, image };
}
const json = value => new Response(JSON.stringify(value), { status: 200 });
function client(f, options = {}) {
  return cp.createCivitaiClient({ minIntervalMs: 0, retries: 0, fetchImpl: async url => {
    if (url.includes('/by-hash/')) return json(f.version);
    if (url.includes('/api/v1/models/')) return json(f.model);
    if (url.includes('/api/v1/images?')) return json({ items: [{ id: 123, url: URL, username: 'media-uploader', browsingLevel: 1, nsfwLevel: 'None', nsfw: false }] });
    // Mock image signature only, deliberately NOT a valid decode fixture.
    return new Response(Buffer.from('ffd8ff00000000000000000000000000', 'hex'));
  }, ...options });
}
test('shared run byte budget includes all hashes; a video with no uploaded still uses the Civitai-rendered still', async t => {
  const budget = { limit: 16, used: 0 };
  const first = fixture(t); await cp.enrichCivitai({ ...first, sha256: SHA, client: client(first), byteBudget: budget });
  assert.equal(budget.used, 16);
  const second = fixture(t); const m = await cp.enrichCivitai({ ...second, sha256: SHA, client: client(second), byteBudget: budget });
  assert.equal(m.items.length, 0); assert.equal(budget.used, 16);
  assert.equal(fs.readdirSync(path.join(second.browser, 'previews', SHA)).filter(n => n !== 'meta.json').length, 0);
  const video = fixture(t); video.image.type = 'video'; let mediaRequests = 0;
  const asked = []; const c = client(video); const wrapped = { ...c, media: async url => { mediaRequests++; asked.push(url); return c.media(url); } };
  const noStill = await cp.enrichCivitai({ ...video, sha256: SHA, client: wrapped });
  assert.equal(noStill.items.length, 1, 'video keeps a preview from the server-rendered still');
  assert.ok(asked[0].endsWith('/anim=false,transcode=true,width=450/123.jpeg'), asked[0]);
  assert.equal(noStill.items[0].thumbnail.type, 'image');
  assert.ok(mediaRequests >= 1);
});
test('ratings are endpoint-specific, strict and unknown-deny', () => {
  for (const bad of [undefined, null, true, false, '', '1', 0, 3, -1, 99]) assert.equal(cp.normalizeRating({ nsfwLevel: bad }, 'model-gallery').level, 'unknown');
  assert.equal(cp.normalizeRating({ nsfwLevel: 1 }, 'model-gallery').level, 'safe');
  assert.equal(cp.normalizeRating({ nsfwLevel: 2 }, 'model-gallery').level, 'soft');
  assert.equal(cp.normalizeRating({ nsfwLevel: 'None', browsingLevel: 1 }, 'images').level, 'safe');
  assert.equal(cp.normalizeRating({ nsfwLevel: 'None', browsingLevel: 2 }, 'images').level, 'unknown');
  assert.equal(cp.normalizeRating({ nsfwLevel: 'None', browsingLevel: 1, nsfw: true }, 'images').level, 'unknown');
});
test('exact hash -> model/version -> official gallery, distinct creator/uploader and offline read', async t => {
  const f = fixture(t); const meta = await cp.enrichCivitai({ ...f, sha256: SHA, client: client(f) });
  assert.equal(meta.schemaVersion, 2); assert.equal(meta.creator.username, 'model-author');
  assert.equal(meta.reason, '', 'available media must not carry a no-media error');
  assert.equal(meta.items[0].uploader.username, 'media-uploader');
  assert.equal(meta.items[0].modelId, 10); assert.equal(meta.items[0].versionId, 20);
  assert.equal(meta.items[0].gallery, 'modelVersions.images');
  const got = cp.creatorPreview(f.file, f.st, f.browser);
  assert.equal(got.status, 'available'); assert.equal(got.provenance.creator.username, 'model-author');
  assert.equal(got.sample.thumbnail.local, got.sample.local);
  assert.equal(got.items.length, 1);
});
test('never name-match or borrow another version gallery, including mismatched response hashes', async t => {
  for (const kind of ['hash', 'model', 'version']) {
    const f = fixture(t);
    if (kind === 'hash') f.version.files[0].hashes.SHA256 = 'b'.repeat(64);
    if (kind === 'model') f.model.id = 11;
    if (kind === 'version') f.model.modelVersions = [{ ...f.version, id: 21 }];
    const m = await cp.enrichCivitai({ ...f, sha256: SHA, client: client(f) });
    assert.equal(m.status, 'unavailable'); assert.equal(m.items.length, 0);
  }
});
test('403/404 revoke exposure but retain bytes; 429/network retain stale offline media', async t => {
  for (const status of [403, 404, 429, 503, 'offline']) {
    const f = fixture(t); await cp.enrichCivitai({ ...f, sha256: SHA, client: client(f) });
    const before = cp.creatorPreview(f.file, f.st, f.browser).sample.local;
    const failing = client(f, { fetchImpl: async () => { if (status === 'offline') throw Error('offline'); return new Response('', { status }); } });
    const m = await cp.enrichCivitai({ ...f, sha256: SHA, client: failing, force: true });
    assert.ok(fs.existsSync(path.join(f.browser, before)));
    assert.equal(Boolean(cp.creatorPreview(f.file, f.st, f.browser).sample), ![403, 404].includes(status));
    if ([429, 503, 'offline'].includes(status)) assert.equal(m.stale, true);
    if (status === 429) assert.ok(m.refresh.retryAt);
  }
});
test('TTL, persistent Retry-After cooldown and bounded retries make no unbounded network calls', async t => {
  const f = fixture(t); let calls = 0; let time = Date.parse('2026-10-31T12:00:00Z');
  const waits = [];
  const c = cp.createCivitaiClient({ now: () => time, sleep: async ms => { waits.push(ms); time += ms; }, minIntervalMs: 0, retries: 1, maxWaitMs: 10000,
    fetchImpl: async () => { calls++; return new Response('', { status: 429, headers: { 'Retry-After': '3600' } }); } });
  const m = await cp.enrichCivitai({ ...f, sha256: SHA, client: c });
  assert.equal(calls, 1); assert.equal(waits.length, 0); assert.equal(m.refresh.retryAt, time + 3600000);
  await cp.enrichCivitai({ ...f, sha256: SHA, client: c, force: true }); assert.equal(calls, 1);
  assert.equal(cp.retryAfterMs('Sat, 31 Oct 2026 12:00:02 GMT', time), 2000);
  calls = 0;
  const c2 = cp.createCivitaiClient({ now: () => time, sleep: async ms => { waits.push(ms); time += ms; }, minIntervalMs: 0, retries: 1,
    fetchImpl: async () => ++calls === 1 ? new Response('', { status: 429, headers: { 'Retry-After': '2' } }) : json({ ok: true }) });
  assert.deepEqual(await c2.get('https://civitai.com/api/v1/models/10'), { ok: true }); assert.equal(calls, 2); assert.ok(waits.includes(2000));
});
test('CDN only, no redirects, capped bodies and no malformed hash requests', async t => {
  const f = fixture(t); let calls = 0;
  const c = client(f, { fetchImpl: async () => { calls++; return new Response('x'.repeat(100)); }, maxJsonBytes: 20 });
  await assert.rejects(c.get('http://127.0.0.1/secret'), /URL/);
  await assert.rejects(c.get('https://civitai.com/api/download/models/1'), /URL/);
  await assert.rejects(c.get('https://civitai.com/api/v1/models/10'), /size/);
  await assert.rejects(cp.enrichCivitai({ ...f, sha256: '../bad', client: c }), /SHA256/);
  assert.equal(calls, 1);
});
test('reader rejects traversal, missing thumbnail, reparse escapes, blocked media and unsafe legacy coercion', t => {
  const f = fixture(t); const dir = path.join(f.browser, 'previews', SHA); fs.mkdirSync(dir, { recursive: true });
  const local = `previews/${SHA}/test.jpg`; fs.writeFileSync(path.join(f.browser, local), 'mock image');
  const m = { sha256: SHA, modelId: 10, versionId: 20, civitai: { matched: true }, items: [{ local, source: 'civitai by-hash', type: 'image', nsfw: 1 }] };
  const write = () => fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(m)); write();
  assert.equal(cp.creatorPreview(f.file, f.st, f.browser).status, 'available');
  for (const unsafe of ['1', true, null]) { m.items[0].nsfw = unsafe; write(); assert.equal(cp.creatorPreview(f.file, f.st, f.browser).sample, undefined); }
  m.items[0].nsfw = 1;
  m.items[0].local = '../local.safetensors'; write(); assert.equal(cp.creatorPreview(f.file, f.st, f.browser).sample, undefined);
  assert.equal(cp.cachePath(f.browser, SHA, `previews/${SHA}/x:stream.jpg`), null);
  assert.equal(cp.cachePath(f.browser, SHA, `previews/${SHA}/../escape.jpg`), null);
});
test('schema 2 video has typed offline still; missing/blocked thumbnail and junction escapes deny', async t => {
  const f = fixture(t); f.image.type = 'video';
  const thumb = URL.replace('123.jpeg', 'thumb.jpeg');
  const c = client(f, { fetchImpl: async url => {
    if (url.includes('/by-hash/')) return json(f.version);
    if (url.includes('/models/')) return json(f.model);
    if (url.includes('/images?')) return json({ items: [{ id: 123, url: URL, type: 'video', username: 'uploader', modelVersionIds: [20], browsingLevel: 1, nsfwLevel: 'None', nsfw: false, thumbnail: { url: thumb, width: 1, height: 1 } }] });
    return new Response(Buffer.from(url === thumb ? 'ffd8ff00000000000000000000000000' : '000000186674797069736f6d00000000', 'hex'));
  } });
  const meta = await cp.enrichCivitai({ ...f, sha256: SHA, client: c });
  const got = cp.creatorPreview(f.file, f.st, f.browser);
  assert.equal(got.sample.type, 'video'); assert.equal(got.sample.thumbnail.type, 'image');
  assert.notEqual(got.sample.local, got.sample.thumbnail.local);
  assert.equal(cp.creatorPreview(f.file, f.st, f.browser, { [got.sample.thumbnail.local]: true }).sample, undefined);
  const filename = path.join(f.browser, 'previews', SHA, 'meta.json');
  const realThumbnail = meta.items[0].thumbnail;
  delete meta.items[0].thumbnail; fs.writeFileSync(filename, JSON.stringify(meta));
  assert.equal(cp.creatorPreview(f.file, f.st, f.browser).sample, undefined);
  meta.items[0].thumbnail = realThumbnail; fs.writeFileSync(filename, JSON.stringify(meta));
  fs.unlinkSync(path.join(f.browser, realThumbnail.local));
  assert.equal(cp.creatorPreview(f.file, f.st, f.browser).sample, undefined);
  const outside = fs.mkdtempSync(path.join(SCRATCH, 'civitai-outside-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  const junction = path.join(f.browser, 'previews', SHA, 'escape');
  fs.symlinkSync(outside, junction, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(cp.cachePath(f.browser, SHA, `previews/${SHA}/escape/new.jpg`), null);
  fs.unlinkSync(junction);
});
test('legacy migration preserves bytes/unknown attribution and success TTL avoids all network', async t => {
  const f = fixture(t); let calls = 0;
  const dir = path.join(f.browser, 'previews', SHA); fs.mkdirSync(dir, { recursive: true });
  const legacy = `previews/${SHA}/legacy.jpg`; const bytes = Buffer.from('ffd8ff00000000000000000000000000', 'hex');
  fs.writeFileSync(path.join(f.browser, legacy), bytes);
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ sha256: SHA, civitai: { matched: true }, items: [{ url: URL, local: legacy, nsfw: 1, type: 'image', source: 'civitai by-hash' }] }));
  assert.equal(cp.creatorPreview(f.file, f.st, f.browser).provenance.creator, null);
  const offline = await cp.enrichCivitai({ ...f, sha256: SHA, client: client(f, { fetchImpl: async () => { throw Error('offline'); } }), force: true });
  assert.equal(offline.stale, true);
  assert.equal(cp.creatorPreview(f.file, f.st, f.browser).status, 'available', 'failed migration must retain readable legacy cache');
  // Only a successful identity/attribution refresh may promote legacy metadata.
  delete offline.refresh; fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(offline));
  const baseClient = client(f); const c = { ...baseClient, media: async () => { throw Error('must reuse legacy bytes'); }, get: async url => { calls++; return baseClient.get(url); } };
  const meta = await cp.enrichCivitai({ ...f, sha256: SHA, client: c });
  assert.equal(meta.schemaVersion, 2); assert.equal(meta.items.length, 1);
  assert.deepEqual(fs.readFileSync(path.join(f.browser, legacy)), bytes);
  assert.equal(calls, 3);
  await cp.enrichCivitai({ ...f, sha256: SHA, client: { ...c, get: async () => { throw Error('TTL must not fetch'); } } });
  assert.equal(calls, 3);
});
test('only official gallery URLs are exposed, unknown uploader stays unknown, max four and no adult fetch', async t => {
  const f = fixture(t); let downloads = 0;
  f.version.images = [ { ...f.image, nsfwLevel: '1', url: URL + '-unsafe' }, ...Array.from({ length: 8 }, (_, i) => ({ ...f.image, url: URL + '-' + i })) ];
  const c = client(f, { fetchImpl: async url => {
    if (url.includes('/by-hash/')) return json(f.version);
    if (url.includes('/models/')) return json(f.model);
    if (url.includes('/images?')) return json({ items: [{ url: URL, username: 'not-the-gallery-uploader', browsingLevel: 1, nsfwLevel: 'None' }] });
    assert.ok(!url.endsWith('-unsafe')); downloads++; return new Response(Buffer.from('ffd8ff00000000000000000000000000', 'hex'));
  } });
  const meta = await cp.enrichCivitai({ ...f, sha256: SHA, client: c });
  assert.equal(downloads, 4); assert.equal(meta.items.length, 4);
  assert.ok(meta.items.every(i => i.uploader === null && i.url !== URL));
});
test('contradictory public-image rating denies gallery media and cache budget refuses new bytes', async t => {
  const f = fixture(t);
  require('../preview-preference.cjs').writePreference(f.browser, 'safe');
  const c = client(f, { fetchImpl: async url => {
    if (url.includes('/by-hash/')) return json(f.version);
    if (url.includes('/models/')) return json(f.model);
    if (url.includes('/images?')) return json({ items: [{ url: URL, browsingLevel: 8, nsfwLevel: 'X', nsfw: true }] });
    throw Error('unsafe media must not download');
  } });
  const denied = await cp.enrichCivitai({ ...f, sha256: SHA, client: c });
  assert.equal(denied.items.length, 0); assert.equal(denied.stale, undefined);
  const limited = await cp.enrichCivitai({ ...f, sha256: SHA, client: client(f), force: true, maxCacheBytes: 1 });
  assert.equal(limited.items.length, 0);
  assert.equal(fs.readdirSync(path.join(f.browser, 'previews', SHA)).some(p => /\.(jpg|png|mp4)$/.test(p)), false);
});
test('client follows media redirects only within Civitai hosts, never for JSON, caps bodies, and retries stop at configured bound', async () => {
  let calls = 0;
  const c = cp.createCivitaiClient({ retries: 1, minIntervalMs: 0, sleep: async () => {}, maxMediaBytes: 10,
    fetchImpl: async (url, opts) => { calls++; assert.equal(opts.redirect, 'manual'); return new Response('too many media bytes'); } });
  await assert.rejects(c.media(URL), /size/); assert.equal(calls, 1);
  await assert.rejects(c.media('https://image.civitai.com.evil.test/a.jpg'), /URL/);
  const hops = [];
  const redirecting = cp.createCivitaiClient({ retries: 0, minIntervalMs: 0, fetchImpl: async (url, opts) => {
    hops.push(url);
    if (url.startsWith('https://image.civitai.com/')) return new Response(null, { status: 307, headers: { location: 'https://blobs-b2.civitai.com/x/y.jpeg' } });
    return new Response('ok');
  } });
  assert.equal(String(await redirecting.media(URL)), 'ok');
  assert.deepEqual(hops, [URL, 'https://blobs-b2.civitai.com/x/y.jpeg']);
  const offsite = cp.createCivitaiClient({ retries: 2, minIntervalMs: 0, sleep: async () => {}, fetchImpl: async () => new Response(null, { status: 302, headers: { location: 'https://evil.test/a.jpg' } }) });
  await assert.rejects(offsite.media(URL), /Disallowed/);
  const json = cp.createCivitaiClient({ retries: 0, minIntervalMs: 0, fetchImpl: async (url, opts) => { assert.equal(opts.redirect, 'error'); return new Response('{}'); } });
  await json.get('https://civitai.com/api/v1/models/10');
  calls = 0;
  const failures = cp.createCivitaiClient({ retries: 2, minIntervalMs: 0, sleep: async () => {}, fetchImpl: async () => { calls++; return new Response('', { status: 503 }); } });
  await assert.rejects(failures.get('https://civitai.com/api/v1/models/10'), /503/); assert.equal(calls, 3);
});
