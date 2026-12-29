'use strict';
// My looks: the names, the old Clips presets, and that the preset file only changes when somebody changes a look.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPresetStore } = require('../presets-store.cjs');
const { createMyLooks, fromOld, lookOfClip } = require('../clip-my-looks.cjs');

const OLD = [
  { panel: 'clips', id: 'podcast', name: 'Podcast', input: { clips: 5, minSeconds: 30, maxSeconds: 90, layout: 'split', captionPreset: 'hormozi', fontSize: 60, highlightColor: '#ff00aa', trimSilence: true, musicPath: 'C:/a.mp3' }, meta: { account: 'x' }, builtin: true, createdAt: 'a', updatedAt: 'b' },
  { panel: 'clips', id: 'quiet', name: 'Quiet', input: { captions: false, hook: false, aspect: '4:5', layout: 'blur' }, createdAt: 'a', updatedAt: 'b' },
  { panel: 'music', id: 'm', name: 'Song', input: { a: 1 }, createdAt: 'a', updatedAt: 'b' },
];
function rig(presets = OLD) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-looks-')), file = path.join(dir, 'presets.json');
  if (presets) fs.writeFileSync(file, JSON.stringify({ v: 1, seeded: { clips: true }, migrated: [], presets }));
  return { file, looks: createMyLooks({ store: createPresetStore({ dataDir: dir }) }), raw: () => fs.readFileSync(file, 'utf8'), clean: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const WHAT = lookOfClip({ captions: 'pop', aspect: '9:16', reframe: 'manual' }, { minSeconds: 20, maxSeconds: 60, count: 8 }, false);

test('presets of the old Clips page are there, translated, and the file stays as it was', () => {
  const r = rig(), was = r.raw();
  try {
    const [a, b, ...more] = r.looks.list().looks; assert.equal(more.length, 0);
    assert.deepEqual([a.id, a.name, a.old, a.look.captions, a.look.layout, a.look.color, a.look.capSize, a.look.cut, a.look.showTitle], ['old:podcast', 'Podcast', true, 'yellow', 'stack', '#FF00AA', 'l', true, true]);
    assert.deepEqual(a.find, { minSeconds: 30, maxSeconds: 90, count: 5 }); assert.deepEqual([b.look.captions, b.look.showTitle, b.look.aspect, b.look.layout], ['none', false, '1:1', 'fit']);
    assert.equal(r.raw(), was);
  } finally { r.clean(); }
});
test('a changed old preset keeps all its old fields; its new look is next to them', () => {
  const r = rig();
  try {
    assert.equal(r.looks.rename('old:podcast', 'My show').look.name, 'My show'); assert.equal(r.looks.update('old:podcast', WHAT).look.look.captions, 'pop');
    const now = JSON.parse(r.raw()).presets, p = now.find((x) => x.id === 'podcast'), { myLook, ...rest } = p.input;
    assert.deepEqual(rest, OLD[0].input); assert.deepEqual([p.name, p.meta.account, p.builtin, myLook.look.layout], ['My show', 'x', true, 'face']);
    assert.deepEqual(now.filter((x) => x.id !== 'podcast'), OLD.slice(1), 'nothing else moved');
  } finally { r.clean(); }
});
test('a look has a name of its own, and one that was deleted can come back where it was', () => {
  const r = rig();
  try {
    assert.equal(r.looks.save('podcast', WHAT).code, 'taken'); const l = r.looks.save('Morning', WHAT).look; assert.equal(r.looks.rename(l.id, 'QUIET').code, 'taken'); assert.equal(r.looks.rename(l.id, 'morning').ok, true, 'its own name in other letters is fine');
    const was = r.looks.list(); r.looks.remove('old:podcast'); assert.equal(r.looks.list().looks.length, 2); assert.equal(r.looks.putBack().ok, true); assert.deepEqual(r.looks.list(), was); assert.equal(r.looks.putBack().ok, false);
    assert.equal(r.looks.remove('old:nobody').ok, false); assert.equal(r.looks.rename('x', 'y').ok, false); assert.equal(r.looks.get('my:zzz'), null);
  } finally { r.clean(); }
});
test('a new PC has no looks, and strange old presets do no harm', () => {
  const r = rig(null); try { assert.deepEqual(r.looks.list(), { ok: true, looks: [] }); } finally { r.clean(); }
  for (const x of [null, 5, {}, { layout: 'moon', captionPreset: 7, fontSize: 'big', clips: 900 }]) { const l = fromOld(x); assert.equal(l.look.layout, 'auto'); assert.equal(l.look.captions, 'pop'); assert.ok(l.find.count <= 60); }
});
