'use strict';
// Isolated SOURCE-SHAPE fixtures, not live API/real-media decode evidence.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const SCRATCH = path.join(require('../paths.cjs').HERMES_HOME, 'cache/scratch');
fs.mkdirSync(SCRATCH, { recursive: true });
const { spawnSync } = require('node:child_process');
test('actual catalog consumes schema 2 creator/media/still provenance and serves cached bytes offline', t => {
  const root = fs.mkdtempSync(path.join(SCRATCH, 'civitai-catalog-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const mb = path.join(root, '_model_browser'), comfy = path.join(root, 'comfy');
  fs.mkdirSync(mb); fs.mkdirSync(path.join(comfy, 'models'), { recursive: true });
  const script = `
  const fs = require('node:fs'), path = require('node:path');
  const cp = require('./creator-previews.cjs');
  (async () => {
    const root = process.env.CC_MODELS_ROOT, browser = path.join(root, '_model_browser'), file = path.join(root, 'exact.safetensors');
    fs.writeFileSync(file, 'weight'); const st = fs.statSync(file), sha = 'a'.repeat(64);
    fs.writeFileSync(path.join(browser, 'sha256-index.json'), JSON.stringify({ [file.toLowerCase()]: { sha256: sha, size: st.size, mtimeMs: Math.round(st.mtimeMs) } }));
    const url = 'https://image.civitai.com/key/video/original=true/123.mp4', thumb = 'https://image.civitai.com/key/still/width=450/123.jpeg';
    const v = { id: 20, modelId: 10, name: 'version', files: [{ hashes: { SHA256: sha } }], images: [{ url, type: 'video', nsfwLevel: 1 }] };
    const json = value => new Response(JSON.stringify(value));
    await cp.enrichCivitai({ browser, file, sha256: sha, client: cp.createCivitaiClient({ minIntervalMs: 0, retries: 0, fetchImpl: async u => {
      if (u.includes('/by-hash/')) return json(v);
      if (u.includes('/models/')) return json({ id: 10, name: 'model', creator: { username: 'author' }, modelVersions: [v] });
      if (u.includes('/images?')) return json({ items: [{ url, id: 123, username: 'uploader', browsingLevel: 1, nsfwLevel: 'None', nsfw: false, thumbnail: { url: thumb } }] });
      return new Response(Buffer.from(u === thumb ? 'ffd8ff00000000000000000000000000' : '000000186674797069736f6d00000000', 'hex'));
    } }) });
    global.fetch = async () => { throw Error('catalog attempted a network fetch'); };
    const { createModelBridge } = require('./local-models.cjs'), b = createModelBridge('config');
    for (let i = 0; i < 50 && !b.mediaPort(); i++) await new Promise(r => setTimeout(r, 20));
    const row = b.catalog().find(m => m.name === 'exact.safetensors');
    // Native HTTP loopback proves both registered paths, without restoring external fetch.
    const get = u => new Promise((resolve, reject) => require('node:http').get(u, r => { let n = 0; r.on('data', d => n += d.length); r.on('end', () => resolve({ status: r.statusCode, bytes: n })); }).on('error', reject));
    const served = await Promise.all(row.previewMedia.flatMap(x => [get(x.url), get(x.thumbnailUrl)]));
    console.log(JSON.stringify({ row, served, card: require('./studio-cards.cjs').modelCardFields(row, {}, [], () => true) })); b.close();
  })().catch(e => { console.error(e); process.exitCode = 1; });`;
  const child = spawnSync(process.execPath, ['-e', script], { cwd: path.join(__dirname, '..'), encoding: 'utf8', timeout: 15000, env: { ...process.env, CC_MODELS_ROOT: root, CC_COMFY_ROOT: comfy, CC_MEDIA_PORT: '0' } });
  assert.equal(child.status, 0, child.stderr);
  const { row, served, card } = JSON.parse(child.stdout.trim().split('\n').pop());
  assert.deepEqual(card.previewProvenance, row.previewProvenance, 'Studio picker must not drop model creator identity');
  assert.deepEqual(card.previewMedia, row.previewMedia, 'Studio picker must not drop uploader/still metadata');
  assert.equal(row.previewProvenance.schemaVersion, 2);
  assert.equal(row.previewProvenance.creator.username, 'author');
  assert.equal(row.previewMedia[0].uploader.username, 'uploader');
  assert.equal(row.previewMedia[0].modelId, 10); assert.equal(row.previewMedia[0].versionId, 20);
  assert.equal(row.previewMedia[0].type, 'video'); assert.equal(row.previewMedia[0].rating.level, 'safe');
  assert.notEqual(row.previewMedia[0].url, row.previewMedia[0].thumbnailUrl);
  assert.ok(served.every(x => x.status === 200 && x.bytes === 16));
});
