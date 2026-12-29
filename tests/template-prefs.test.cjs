'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createTemplatePrefs, readEntries } = require('../template-prefs.cjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tprefs-'));
// The shipped document plus the task templates the ship pass cut (kept as fixtures), so the
// "a built-in id cannot be shadowed" rule is still exercised with a task template.
const builtIn = () => require('./fixtures/template-doc.cjs').fullDocument();

test('on/off and order apply to the gallery list; new templates join at the end, shown', () => {
  const d = tmp();
  const p = createTemplatePrefs({ file: path.join(d, 'p.json'), previewsDir: path.join(d, 'pv') });
  p.setEnabled('b', false); p.setOrder(['c', 'a']);
  const out = p.arrange([{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }]);
  assert.deepEqual(out.map(t => t.id), ['c', 'a', 'b', 'd']);
  assert.deepEqual(out.map(t => t.enabled), [true, true, false, true]);
  const again = createTemplatePrefs({ file: path.join(d, 'p.json'), previewsDir: path.join(d, 'pv') });
  assert.deepEqual(again.get().hidden, ['b']);
});

test('import: new tpl: entries only, preview copied into the Library, folder re-read on each load', async () => {
  const d = tmp(), folder = path.join(d, 'my-template');
  fs.mkdirSync(folder);
  const song = builtIn().templates.find(t => t.id === 'tpl:song-from-style');
  fs.writeFileSync(path.join(folder, 'template.json'), JSON.stringify({ templates: [{ ...song, example: undefined, id: 'tpl:my-song', name: 'My song' }, { extends: 'preset:genjitsu', summary: 'hijack' }, { id: 'tpl:song-from-style', name: 'dup' }] }));
  fs.writeFileSync(path.join(folder, 'preview.mp4'), 'fake');
  const added = [];
  const p = createTemplatePrefs({ file: path.join(d, 'p.json'), previewsDir: path.join(d, 'pv'), addAsset: (f, o) => added.push({ f, o }) });
  const r = await p.importFolder(folder, { takenIds: builtIn().templates.map(t => t.id).filter(Boolean) });
  assert.equal(r.ok, true);
  assert.deepEqual(r.added, ['tpl:my-song']);
  assert.match(r.note, /extends.*cannot change built-in/);
  assert.match(r.note, /tpl:song-from-style already exists/);
  assert.equal(added.length, 1); assert.equal(added[0].o.origin, 'Templates');
  assert.ok(fs.existsSync(path.join(d, 'pv', 'template-my-song.mp4')));
  assert.equal((await p.importFolder(folder)).ok, false);
  const doc = p.mergeDocument(builtIn());
  const mine = doc.templates.filter(t => t.id === 'tpl:my-song');
  assert.equal(mine.length, 1);
  assert.deepEqual(mine[0].example, { origin: 'Templates', type: 'video', match: String.raw`^template\-my\-song\.` });
  assert.equal(doc.templates.filter(t => t.id === 'tpl:song-from-style').length, 1); // the built-in is never shadowed
  assert.ok(new RegExp(mine[0].example.match).test('template-my-song.mp4'));
  // edit the folder: the card follows
  fs.writeFileSync(path.join(folder, 'template.json'), JSON.stringify({ ...song, example: undefined, id: 'tpl:my-song', name: 'Renamed' }));
  assert.equal(p.mergeDocument(builtIn()).templates.find(t => t.id === 'tpl:my-song').name, 'Renamed');
  // the real contract accepts the imported entry
  const T = require('../template-contract.cjs');
  const caps = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'capabilities.json'), 'utf8'));
  const res = T.applyTemplateDocument([], p.mergeDocument(builtIn()), { capabilities: caps.capabilities || caps });
  assert.ok(res.templates.some(t => t.id === 'tpl:my-song'), JSON.stringify(res.issues.filter(i => i.templateId === 'tpl:my-song')));
  const arranged = p.arrange([{ id: 'tpl:my-song' }, { id: 'tpl:song-from-style' }]);
  assert.ok(arranged[0].imported && Date.parse(arranged[0].addedAt) > 0, 'an imported template carries when its folder was added (NEW badge)');
  assert.equal(arranged[1].addedAt, null);
  assert.equal(p.removeFolder(folder).ok, true);
  assert.equal(p.mergeDocument(builtIn()).templates.some(t => t.id === 'tpl:my-song'), false);
});

test('readEntries explains a missing or broken template.json', () => {
  const d = tmp();
  assert.match(readEntries(d).error, /No template.json/);
  fs.writeFileSync(path.join(d, 'template.json'), '{');
  assert.match(readEntries(d).error, /not valid JSON/);
});

test('HOT: the top 3 templates with 3 or more uses in 14 days', () => {
  const d = tmp();
  const p = createTemplatePrefs({ file: path.join(d, 'p.json'), previewsDir: path.join(d, 'pv') });
  const now = Date.parse('2026-12-07T12:00:00Z'), day = 86400000;
  for (const [id, n] of [['a', 5], ['b', 3], ['c', 4], ['d', 3], ['e', 2]]) for (let i = 0; i < n; i++) p.recordUse(id, now - i * 1000);
  for (let i = 0; i < 9; i++) p.recordUse('old', now - 20 * day);
  assert.deepEqual(p.hotIds(now), ['a', 'c', 'b']);
  const again = createTemplatePrefs({ file: path.join(d, 'p.json'), previewsDir: path.join(d, 'pv') });
  assert.equal(again.hotIds(now).length, 3);
});
