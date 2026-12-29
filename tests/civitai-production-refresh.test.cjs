'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { boundedClient, backupMetadata, indexedFiles } = require('../scripts/civitai-production-refresh.cjs');
test('bounded public client stops at budget and immediately on 429 (no retries)', async () => {
  let calls = 0;
  const b = boundedClient({ maxRequests: 1, maxNewBytes: 10, minIntervalMs: 0, fetchImpl: async () => { calls++; return new Response('{}'); } });
  await b.client.get('https://civitai.com/api/v1/models/1');
  await assert.rejects(b.client.get('https://civitai.com/api/v1/models/2'), /budget/);
  assert.equal(calls, 1);
  const rate = boundedClient({ minIntervalMs: 0, fetchImpl: async () => { calls++; return new Response('', { status: 429, headers: { 'retry-after': '120' } }); } });
  await assert.rejects(rate.client.get('https://civitai.com/api/v1/models/1'), e => e.status === 429);
  assert.equal(rate.stats.stopped, 'HTTP 429');
  await assert.rejects(rate.client.get('https://civitai.com/api/v1/models/1'));
  assert.equal(calls, 2);
});
test('backup metadata byte-exact before mutation; valid hash discovery never reads weights', () => {
  const scratch = path.join(require('../paths.cjs').HERMES_HOME, 'cache/scratch'); fs.mkdirSync(scratch, { recursive: true });
  const root = fs.mkdtempSync(path.join(scratch, 'civitai-refresh-'));
  try {
    const weight = path.join(root, 'model.safetensors'); fs.writeFileSync(weight, 'not real weights');
    const st = fs.statSync(weight), sha = 'a'.repeat(64), browser = path.join(root, '_model_browser');
    fs.mkdirSync(path.join(browser, 'previews', sha), { recursive: true });
    const raw = Buffer.from('{"items":[]}\r\n'); fs.writeFileSync(path.join(browser, 'previews', sha, 'meta.json'), raw);
    fs.writeFileSync(path.join(browser, 'sha256-index.json'), JSON.stringify({ [weight.toLowerCase()]: { size: st.size, mtimeMs: Math.round(st.mtimeMs), sha256: sha } }));
    const rows = indexedFiles(browser); assert.equal(rows.length, 1); assert.equal(rows[0].sha256, sha);
    const result = backupMetadata(browser);
    assert.deepEqual(fs.readFileSync(path.join(result.directory, 'previews', sha, 'meta.json')), raw);
    assert.equal(result.files.length, 2);
    fs.appendFileSync(weight, '!'); assert.equal(indexedFiles(browser).length, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
