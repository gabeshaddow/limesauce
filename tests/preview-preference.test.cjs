'use strict';
// SOURCE-SHAPE-ONLY MOCKS for the persisted preview content preference. Not live Civitai data or media decode evidence.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const SCRATCH = path.join(require('../paths.cjs').HERMES_HOME, 'cache/scratch');
fs.mkdirSync(SCRATCH, { recursive: true });
const cp = require('../creator-previews.cjs');
const { readPreference, writePreference, levelAllowed } = require('../preview-preference.cjs');
const SHA = 'a'.repeat(64);
const SAFE_URL = 'https://image.civitai.com/key/asset/original=true/123.jpeg';
const SOFT_URL = 'https://image.civitai.com/key/asset/original=true/456.jpeg';
const UNKNOWN_URL = 'https://image.civitai.com/key/asset/original=true/789.jpeg';
function fixture(t) {
  const browser = fs.mkdtempSync(path.join(SCRATCH, 'pref-mock-'));
  t.after(() => fs.rmSync(browser, { recursive: true, force: true }));
  const file = path.join(browser, 'local.safetensors'); fs.writeFileSync(file, 'mock weight');
  const st = fs.statSync(file), ix = { sha256: SHA, size: st.size, mtimeMs: Math.round(st.mtimeMs) };
  fs.writeFileSync(path.join(browser, 'sha256-index.json'), JSON.stringify({ [file.toLowerCase()]: ix }));
  // Gallery: one safe, one soft (PG13), one unknown/malformed rating.
  const version = { id: 20, modelId: 10, name: 'mock version', files: [{ id: 30, hashes: { SHA256: SHA } }], images: [
    { url: SAFE_URL, type: 'image', nsfwLevel: 1, nsfw: false, width: 1, height: 1 },
    { url: SOFT_URL, type: 'image', nsfwLevel: 2, nsfw: true, width: 1, height: 1 },
    { url: UNKNOWN_URL, type: 'image', nsfwLevel: 99, width: 1, height: 1 },
  ] };
  const model = { id: 10, name: 'mock model', creator: { username: 'model-author' }, modelVersions: [version] };
  return { browser, file, st, version, model };
}
const json = value => new Response(JSON.stringify(value), { status: 200 });
function client(f, extra = {}) {
  const downloads = [];
  const c = cp.createCivitaiClient({ minIntervalMs: 0, retries: 0, fetchImpl: async url => {
    if (url.includes('/by-hash/')) return json(f.version);
    if (url.includes('/api/v1/models/')) return json(f.model);
    // The bounded /images join always requests nsfw=false: only the safe uploader is ever listed.
    if (url.includes('/api/v1/images?')) return json({ items: [{ id: 123, url: SAFE_URL, username: 'media-uploader', browsingLevel: 1, nsfwLevel: 'None', nsfw: false }] });
    // Downloads are the sized copy Civitai serves; record the item identity they came from.
    downloads.push(url.replace('/width=1024/', '/original=true/')); return new Response(Buffer.from('ffd8ff00000000000000000000000000', 'hex'));
  } });
  return { ...c, downloads };
}
test('preference defaults to adult (everything) and fails closed on malformed, unknown or wider values', () => {
  const browser = fs.mkdtempSync(path.join(SCRATCH, 'pref-read-'));
  assert.equal(readPreference(browser).maxLevel, 'adult', 'missing preference file means the uncensored default');
  const file = path.join(browser, 'model-preview-preference.json');
  for (const bad of ['not json', '{}', { maxLevel: 'blocked' }, { maxLevel: 'unknown' }, { maxLevel: 'soft ' }, { maxLevel: 2 }, { maxLevel: null }]) {
    fs.writeFileSync(file, JSON.stringify(bad));
    assert.equal(readPreference(browser).maxLevel, 'safe', `malformed ${JSON.stringify(bad)} must fail closed`);
  }
  for (const bad of ['blocked', 'unknown', 'safe ', '', 2, undefined, true]) {
    assert.throws(() => writePreference(browser, bad), /Unknown preview preference/);
  }
  assert.equal(readPreference(browser).maxLevel, 'safe', 'rejected writes never persist');
  fs.rmSync(browser, { recursive: true, force: true });
});
test('levelAllowed: unknown or blocked never exposable; soft only under the explicit persisted choice', () => {
  assert.equal(levelAllowed('safe', 'safe'), true);
  assert.equal(levelAllowed('safe', 'soft'), true);
  assert.equal(levelAllowed('soft', 'safe'), false);
  assert.equal(levelAllowed('soft', 'soft'), true);
  for (const level of ['unknown', 'adult', 'blocked', undefined, null]) {
    assert.equal(levelAllowed(level, 'soft'), false, `${String(level)} is never exposable through the preference`);
  }
  assert.equal(levelAllowed('soft', 'garbage'), false, 'malformed ceiling fails closed to safe');
});
test('soft gallery media is cached and exposed only under the explicit persisted choice; narrowing never deletes bytes', async t => {
  const f = fixture(t);
  writePreference(f.browser, 'safe');
  const first = client(f);
  const safeOnly = await cp.enrichCivitai({ ...f, sha256: SHA, client: first });
  assert.equal(safeOnly.items.length, 1, 'default preference caches safe gallery media only');
  assert.equal(safeOnly.items[0].url, SAFE_URL);
  assert.deepEqual(first.downloads, [SAFE_URL], 'soft and unknown-rated media are never downloaded by default');
  assert.equal(cp.creatorPreview(f.file, f.st, f.browser).items.length, 1);
  // Deliberate persisted widening: soft gallery media is then cached and exposed.
  writePreference(f.browser, 'soft');
  const widened = client(f);
  const meta = await cp.enrichCivitai({ ...f, sha256: SHA, client: widened, force: true });
  assert.equal(meta.items.length, 2, 'soft choice adds the PG13 gallery item; unknown rating still denied');
  assert.equal(meta.items.find(i => i.url === SOFT_URL)?.uploader, null, 'soft uploader stays unknown, never copied from model creator');
  assert.deepEqual(widened.downloads, [SOFT_URL], 'safe bytes reused from the local cache offline; only the new soft bytes transfer');
  assert.ok(!widened.downloads.includes(UNKNOWN_URL), 'malformed rating fails closed even when soft is enabled');
  const exposed = cp.creatorPreview(f.file, f.st, f.browser);
  assert.equal(exposed.items.length, 2);
  assert.equal(exposed.provenance.preference, 'soft');
  assert.equal(exposed.items.find(i => i.url === SOFT_URL)?.rating.level, 'soft');
  // Narrowing back to safe stops exposure immediately but retains every cached byte.
  writePreference(f.browser, 'safe');
  const narrowed = cp.creatorPreview(f.file, f.st, f.browser);
  assert.equal(narrowed.items.length, 1);
  assert.equal(narrowed.provenance.preference, 'safe');
  const retained = fs.readdirSync(path.join(f.browser, 'previews', SHA));
  assert.ok(retained.filter(n => n !== 'meta.json').length >= 2, 'preference change must not delete cached media bytes');
});
test('legacy safe (numeric nsfw===1) items stay exposed under either preference; malformed coercion still denied', () => {
  const browser = fs.mkdtempSync(path.join(SCRATCH, 'pref-legacy-'));
  const file = path.join(browser, 'local.safetensors'); fs.writeFileSync(file, 'mock weight');
  const st = fs.statSync(file);
  fs.writeFileSync(path.join(browser, 'sha256-index.json'), JSON.stringify({ [file.toLowerCase()]: { sha256: SHA, size: st.size, mtimeMs: Math.round(st.mtimeMs) } }));
  const dir = path.join(browser, 'previews', SHA); fs.mkdirSync(dir, { recursive: true });
  const local = `previews/${SHA}/legacy.jpg`; fs.writeFileSync(path.join(browser, local), 'mock image');
  const write = nsfw => fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ sha256: SHA, civitai: { matched: true }, items: [{ local, source: 'civitai by-hash', type: 'image', nsfw }] }));
  write(1);
  assert.equal(cp.creatorPreview(file, st, browser).status, 'available', 'legacy safe item exposed under default safe');
  writePreference(browser, 'soft');
  assert.equal(cp.creatorPreview(file, st, browser).status, 'available', 'legacy safe item exposed under soft');
  write('1');
  assert.equal(cp.creatorPreview(file, st, browser).sample, undefined, 'string nsfw coercion is denied under every preference');
  fs.rmSync(browser, { recursive: true, force: true });
});
test('a non-regular preference file (junction/symlink) fails closed to safe', () => {
  const browser = fs.mkdtempSync(path.join(SCRATCH, 'pref-symlink-'));
  const file = path.join(browser, 'model-preview-preference.json');
  const target = path.join(browser, 'pref-target'); fs.mkdirSync(target);
  fs.symlinkSync(target, file, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(readPreference(browser).maxLevel, 'safe');
  fs.rmSync(browser, { recursive: true, force: true });
});

test('the choice can be saved on a new PC, before there is a model folder', (t) => {
  const root = fs.mkdtempSync(path.join(SCRATCH, 'pref-new-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const browser = path.join(root, 'models', '_model_browser');
  assert.equal(writePreference(browser, 'safe').maxLevel, 'safe');
  assert.equal(readPreference(browser).maxLevel, 'safe');
});
