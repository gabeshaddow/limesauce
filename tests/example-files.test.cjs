'use strict';
// Example media: folders filled in for this PC, and missing files left out (never shown broken).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const E = require('../example-files.cjs');

test('present keeps only files that exist on this PC, with this PC folders filled in', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ex-files-'));
  const f = path.join(root, 'panel examples', 'studio #1.jpg');
  fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '');
  const expand = (s) => s.replace('{MODELS_ROOT}', root.split(path.sep).join('/'));
  const here = 'file:///{MODELS_ROOT}/panel%20examples/studio%20%231.jpg';
  const gone = 'file:///{MODELS_ROOT}/panel%20examples/missing.jpg';
  const r = E.present([here, gone, 'https://example.com/x.jpg', 'file:///{UNKNOWN}/a.jpg', 42], { expand });
  assert.deepEqual(Object.keys(r), [here]);
  assert.equal(r[here], E.toFileUrl(f));
  assert.match(r[here], /studio%20%231\.jpg$/);
});

test('shipped example lists name no one\'s home folder', () => {
  for (const c of ['model-examples.json']) assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'config', c), 'utf8'), /[A-Z]:[\\/]+Users[\\/]+(?!Public\b|you\b|name\b|me\b|alice\b|sam\b)[a-z0-9]/i, c);
});

test("packLists: the owner's lists from the pack, empty without one", () => {
  const { packLists } = require('../example-files.cjs');
  const read = (n) => (n === 'model-examples' ? { examples: { a: { source: 'own' } } } : n === 'panel-examples' ? { panels: { studio: [{ id: 'x' }] } } : null);
  assert.deepEqual(packLists({ read }), { engines: { a: { source: 'own' } }, panels: { studio: [{ id: 'x' }] } });
  assert.deepEqual(packLists({ read: () => null }), { engines: {}, panels: {} });
});
