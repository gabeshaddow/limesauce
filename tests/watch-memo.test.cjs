'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { watchMemo, release } = require('../watch-memo.cjs');

test('builds once, serves from memory, rebuilds on a key change or after the TTL', () => {
  let t = 0, n = 0;
  const m = watchMemo(() => ++n, { now: () => t, ttlMs: 1000, watch: () => ({ on() {}, close() {} }) });
  assert.equal(m.get('a'), 1); assert.equal(m.get('a'), 1);
  assert.equal(m.get('b'), 2, 'new key');
  t = 1500; assert.equal(m.get('b'), 3, 'expired');
  assert.deepEqual(m.stats(), { builds: 3, hits: 1, invalidations: 0, watching: 0 });
});

test('a change in a watched folder drops the cached value', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-'));
  let n = 0;
  const m = watchMemo(() => ++n, { dirs: [dir], ttlMs: 60000 });
  assert.equal(m.get(), 1); assert.equal(m.get(), 1);
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', 'model.safetensors'), 'x');
  for (let i = 0; i < 50 && m.get() === 1; i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(m.get() >= 2, 'rebuilt after the folder changed');
  m.close(); fs.rmSync(dir, { recursive: true, force: true });
});

test('a missing folder is fine: the TTL still refreshes', () => {
  let n = 0;
  const m = watchMemo(() => ++n, { dirs: [path.join(os.tmpdir(), 'does-not-exist-' + Date.now())], ttlMs: 0 });
  assert.equal(m.get(), 1); assert.equal(m.get(), 2);
});

test('release lets go of a watched folder so it can be moved, and the next read watches again', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-')), a = path.join(root, 'a', 'models'), b = path.join(root, 'ab');
  fs.mkdirSync(a, { recursive: true }); fs.mkdirSync(b);
  const m = watchMemo(() => 1, { dirs: [a, b] });
  m.get(); assert.equal(m.stats().watching, 2);
  const resume = release(path.join(root, 'a'));
  assert.equal(m.stats().watching, 1, 'only the one inside, not a neighbour with a similar name');
  m.get(); assert.equal(m.stats().watching, 1, 'a read in between does not take it back');
  fs.renameSync(path.join(root, 'a'), path.join(root, 'moved')); fs.renameSync(path.join(root, 'moved'), path.join(root, 'a'));
  resume(); m.get(); assert.equal(m.stats().watching, 2);
  m.close(); fs.rmSync(root, { recursive: true, force: true });
});

test('a folder that arrives later is watched from then on', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-')), d = path.join(root, 'models');
  let n = 0; const m = watchMemo(() => ++n, { dirs: [d] });
  assert.equal(m.get(), 1); assert.equal(m.get(), 1); assert.equal(m.stats().watching, 0);
  fs.mkdirSync(d); assert.equal(m.get(), 2, 'read again because it arrived'); assert.equal(m.stats().watching, 1);
  m.close(); fs.rmSync(root, { recursive: true, force: true });
});
