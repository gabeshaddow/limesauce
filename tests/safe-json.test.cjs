// Saved work survives a damaged file, a busy file and a failed swap. Everything here runs on made-up files in a temp folder.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readJson, writeJson } = require('../safe-json.cjs');

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'safe-json-'));
const busy = (times, match, fn) => {
  const real = fs.readFileSync; let left = times;
  fs.readFileSync = function (f, ...a) { if (left > 0 && String(f) === match) { left--; throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } return real.call(fs, f, ...a); };
  try { return fn(); } finally { fs.readFileSync = real; }
};

test('a missing file is empty, and a save makes it', () => {
  const f = path.join(dir(), 'sub', 'a.json');
  assert.deepStrictEqual(readJson(f, []), []);
  writeJson(f, [1]); assert.deepStrictEqual(readJson(f, []), [1]);
  assert.deepStrictEqual(fs.readdirSync(path.dirname(f)), ['a.json']);
});

test('a damaged file comes back from the last good copy, and the damaged one is kept', () => {
  const d = dir(), f = path.join(d, 'a.json');
  writeJson(f, { n: 1 }); writeJson(f, { n: 2 });
  fs.writeFileSync(f, Buffer.alloc(64)); // what a power cut leaves
  assert.deepStrictEqual(readJson(f, {}), { n: 1 });
  writeJson(f, { n: 3 });
  assert.deepStrictEqual(readJson(f, {}), { n: 3 });
  const kept = fs.readdirSync(d).filter((n) => n.includes('.damaged-'));
  assert.strictEqual(kept.length, 1); assert.strictEqual(fs.statSync(path.join(d, kept[0])).size, 64);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(f + '.bak', 'utf8')), { n: 1 }, 'a damaged file never becomes the good copy');
});

test('a file that is busy for a moment is waited for; one that stays busy is not written over', () => {
  const f = path.join(dir(), 'a.json'); writeJson(f, [1, 2, 3]);
  assert.deepStrictEqual(busy(2, f, () => readJson(f, [])), [1, 2, 3]);
  busy(99, f, () => readJson(f, []));
  assert.throws(() => writeJson(f, []), /nothing was saved over it/);
  assert.deepStrictEqual(readJson(f, []), [1, 2, 3]);
  writeJson(f, [4]); assert.deepStrictEqual(readJson(f, []), [4], 'saving works again after a good read');
});

test('a store that reads only once keeps a copy of what it could not read', () => {
  const d = dir(), f = path.join(d, 'a.json'); writeJson(f, [1, 2]);
  busy(99, f, () => readJson(f, []));
  writeJson(f, [9], { once: true });
  const kept = fs.readdirSync(d).find((n) => n.includes('.before-'));
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(d, kept), 'utf8')), [1, 2]);
});

test('no store that holds work reads its own list the unsafe way', () => {
  const root = path.join(__dirname, '..');
  for (const n of ['projects-core', 'kits-core', 'feedback-core', 'post-ipc', 'editor-ipc', 'local-models/shared', 'script-library', 'shot-library', 'lyric-studio', 'file-shrinker', 'clipper', 'viral-styles', 'gif-maker', 'easy-video', 'hyperframes-render', 'upscaler', 'downloader', 'post-accounts', 'brain-hub']) {
    const src = fs.readFileSync(path.join(root, n + '.cjs'), 'utf8');
    assert.match(src, /safe-json\.cjs/, n);
    assert.doesNotMatch(src, /(writeFileSync|JSON\.parse\(fs\.readFileSync)\((store|projectsFile|GENERATIONS|presetStore|songStore|userFile|exportsFile)\b/, n);
  }
});

test('removing text twice from one video keeps both results', () => {
  const d = dir(), v = path.join(d, 'holiday.mp4'); fs.writeFileSync(v, 'x');
  const { outPathFor } = require('../video-remove.cjs');
  const a = outPathFor(v, null, true), b = outPathFor(v, null, true);
  assert.strictEqual(path.basename(a), 'removed_holiday.mp4'); assert.strictEqual(path.basename(b), 'removed_holiday-2.mp4');
  fs.writeFileSync(path.join(d, 'removed_holiday.mp4'), 'mine');
  assert.strictEqual(path.basename(outPathFor(v)), 'removed_holiday-2.mp4');
});
