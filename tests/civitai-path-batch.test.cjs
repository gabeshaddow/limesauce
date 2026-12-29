'use strict';
// Stage 8 (speed): one catalog build checks its Civitai cache paths through one batch checker. It must give
// exactly the answers of the single check (cachePath), refuse the same unsafe paths and links, and give the
// same creator preview.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { cachePath, cachePathChecker } = require('../civitai-cache.cjs');
const cp = require('../creator-previews.cjs');

const SHA = 'b'.repeat(64);
function fixture(t) {
  const browser = fs.mkdtempSync(path.join(os.tmpdir(), 'civitai-batch-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'civitai-batch-out-'));
  t.after(() => { fs.rmSync(browser, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); });
  const dir = path.join(browser, 'previews', SHA); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'a.jpg'), 'x');
  fs.symlinkSync(outside, path.join(dir, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  return { browser };
}

test('the batch checker answers exactly like the single check, unsafe paths and links included', (t) => {
  const { browser } = fixture(t);
  const rels = [`previews/${SHA}/a.jpg`, `previews/${SHA}/a.jpg`, `previews/${SHA}/not-yet.jpg`, `previews/${SHA}/escape/new.jpg`,
    `previews/${SHA}/../a.jpg`, `previews/${SHA}/x:stream.jpg`, `previews/${SHA}\\a.jpg`, `previews/${'c'.repeat(64)}/a.jpg`, 'meta.json', `previews/${SHA}/meta.json`];
  const check = cachePathChecker();
  for (const rel of rels) assert.equal(check(browser, SHA, rel), cachePath(browser, SHA, rel), rel);
  assert.equal(check(browser, SHA, `previews/${SHA}/escape/new.jpg`), null);
  assert.equal(check(browser, 'not-a-hash', `previews/not-a-hash/a.jpg`), null);
  assert.ok(check(browser, SHA, `previews/${SHA}/a.jpg`).endsWith('a.jpg'));
});

test('a creator preview is the same with or without the batch', (t) => {
  const { browser } = fixture(t);
  const file = path.join(browser, 'local.safetensors'); fs.writeFileSync(file, 'mock weight');
  const st = fs.statSync(file);
  fs.writeFileSync(path.join(browser, 'sha256-index.json'), JSON.stringify({ [file.toLowerCase()]: { sha256: SHA, size: st.size, mtimeMs: Math.round(st.mtimeMs) } }));
  const meta = { sha256: SHA, modelId: 10, versionId: 20, civitai: { matched: true }, items: [{ local: `previews/${SHA}/a.jpg`, source: 'civitai by-hash', type: 'image', nsfw: 1 }, { local: `previews/${SHA}/escape/new.jpg`, source: 'civitai by-hash', type: 'image', nsfw: 1 }] };
  fs.writeFileSync(path.join(browser, 'previews', SHA, 'meta.json'), JSON.stringify(meta));
  const single = cp.creatorPreview(file, st, browser);
  const batched = cp.creatorPreview(file, st, browser, {}, cp.previewBatch(browser));
  assert.equal(single.status, 'available');
  assert.deepEqual(batched, single);
  assert.equal(batched.items.length, 1, 'the item behind the link is refused');
});
