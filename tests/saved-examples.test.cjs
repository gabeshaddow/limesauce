'use strict';
// A model with no Civitai picture may show its own saved example, always under that example's label.
const { test } = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { creatorPreview, savedExample } = require('../creator-previews.cjs');
const { finalizeCompat, toolPartFor } = require('../local-models/routing.cjs');

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'saved-ex-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sha = 'b'.repeat(64), dir = path.join(root, 'previews', sha), local = `previews/${sha}/own.jpg`;
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(root, local), 'image');
  const entry = { file: 'm.safetensors', sha256: sha, previews: [{ local, type: 'image', source: 'own', label: 'Your render with this model', checkedByEye: true }] };
  return { root, sha, dir, local, entry, file: path.join(root, 'm.safetensors'), none: { sha256: sha, sample: undefined, withheld: false } };
}

test('a saved example shows with its own label when the creator has no picture', t => {
  const s = setup(t), got = savedExample(s.file, s.entry, s.none, s.root);
  assert.equal(got.label, 'Your render with this model');
  assert.equal(got.type, 'image');
});

test('a saved example never stands in for a creator picture, shown or held back', t => {
  const s = setup(t);
  assert.equal(savedExample(s.file, s.entry, { ...s.none, sample: {} }, s.root), null);
  assert.equal(savedExample(s.file, s.entry, { ...s.none, withheld: true }, s.root), null);
});

test('a saved example needs the exact file, the exact hash, a checked picture and an honest label', t => {
  const s = setup(t), withP = p => ({ ...s.entry, previews: [{ ...s.entry.previews[0], ...p }] });
  assert.equal(savedExample(path.join(s.root, 'other.safetensors'), s.entry, s.none, s.root), null);
  assert.equal(savedExample(s.file, { ...s.entry, sha256: 'c'.repeat(64) }, s.none, s.root), null);
  assert.equal(savedExample(s.file, withP({ checkedByEye: false }), s.none, s.root), null);
  assert.equal(savedExample(s.file, withP({ label: '' }), s.none, s.root), null);
  assert.equal(savedExample(s.file, withP({ label: 'Civitai example' }), s.none, s.root), null, 'not from Civitai, so it may not say so');
  assert.equal(savedExample(s.file, withP({ local: '../../secret.jpg' }), s.none, s.root), null);
  assert.equal(savedExample(s.file, s.entry, s.none, s.root, { [s.local]: true }), null, 'a blocked picture stays blocked');
});

test('a creator picture over the preview setting is marked as held back', t => {
  const s = setup(t); fs.writeFileSync(s.file, 'model'); const st = fs.statSync(s.file);
  const write = (f, x) => fs.writeFileSync(f, JSON.stringify(x));
  write(path.join(s.root, 'sha256-index.json'), { [s.file.toLowerCase()]: { sha256: s.sha, size: st.size, mtimeMs: Math.round(st.mtimeMs) } });
  write(path.join(s.dir, 'meta.json'), { sha256: s.sha, status: 'adult-only', civitai: { matched: true }, items: [] });
  assert.equal(creatorPreview(s.file, st, s.root).withheld, true);
  write(path.join(s.dir, 'meta.json'), { sha256: s.sha, status: 'unavailable', civitai: { matched: false }, items: [] });
  assert.equal(creatorPreview(s.file, st, s.root).withheld, false);
});

test('sound, song and upscale files are parts, never picture models', () => {
  for (const [p, name] of [['C:/c/models/audioldm2/x/a.safetensors', 'a.safetensors'], ['C:/c/models/mmaudio/m.safetensors', 'm.safetensors'], ['C:/c/models/FlashVSR/f.safetensors', 'f.safetensors'], ['C:/c/models/checkpoints/ace_step_v1.safetensors', 'ace_step_v1.safetensors']]) {
    const m = finalizeCompat({ path: p, name, kind: 'Checkpoint' });
    assert.equal(m.compatible, false, name); assert.ok(m.partOf && m.blocker, name);
  }
  assert.equal(toolPartFor({ path: 'C:/c/models/checkpoints/sample_photo_sd15.safetensors', name: 'sample_photo_sd15.safetensors' }), null);
});
