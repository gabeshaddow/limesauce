// Studio history merge rules (Phase 3): IndexedDB UI history -> engine log.
// Run: node --test tests/studio-history.test.cjs
const test = require('node:test');
const assert = require('node:assert');
const { mergeImported, fromRunRecord, historyView, filenameFromUrl } = require('../studio-history.cjs');

const T = 1_700_000_000_000;

function engine(over = {}) {
  return { id: 'prompt-1', ts: T, modelId: 'm1', modelName: 'model.safetensors', modelTitle: 'Model One', prompt: 'a cat', usedImage: false, usedVideo: false,
    media: [{ url: 'http://127.0.0.1:5000/output-aaaaaaaaaaaaaaaaaaaa.png', type: 'image', filename: 'Studio_00001.png' }], status: 'success', ...over };
}
function ui(over = {}) {
  return { id: 'local-1-abc', requestId: 'local-1-abc', surface: 'image', modelId: 'm1', modelLabel: 'Model One', prompt: 'a cat', ratio: '4 / 3', meta: '', kind: 'image',
    urls: ['http://127.0.0.1:5000/output-aaaaaaaaaaaaaaaaaaaa.png'], status: 'completed', art: '', createdAt: T + 500, favorite: true, settings: { aspectRatio: '4:3' }, ...over };
}

test('same output filename -> merged onto the engine twin, favorite and settings carried, no duplicate', () => {
  const resolveUrl = () => ({ filename: 'Studio_00001.png', subfolder: '' });
  const r = mergeImported([engine()], [ui()], { resolveUrl });
  assert.equal(r.list.length, 1);
  assert.equal(r.merged, 1); assert.equal(r.imported, 0);
  assert.equal(r.list[0].favorite, true);
  assert.deepEqual(r.list[0].settings, { aspectRatio: '4:3' });
  assert.equal(r.list[0].ratio, '4 / 3');
  assert.equal(r.list[0].uiId, 'local-1-abc');
  assert.equal(r.list[0].id, 'prompt-1', 'engine id is kept');
});

test('same model + prompt within the time window -> merged even when the file cannot be resolved', () => {
  const r = mergeImported([engine()], [ui({ urls: ['http://127.0.0.1:9999/output-ffffffffffffffffffff.png'] })], { resolveUrl: () => null });
  assert.equal(r.list.length, 1);
  assert.equal(r.merged, 1);
});

test('unmatched UI record is imported as a new record with source studio-ui and status mapped', () => {
  const r = mergeImported([engine()], [ui({ id: 'local-2', requestId: 'local-2', prompt: 'a dog', status: 'failed', error: 'engine said no', urls: [], favorite: false, createdAt: T - 10_000_000 })], {});
  assert.equal(r.list.length, 2);
  assert.equal(r.imported, 1);
  const added = r.list.find(x => x.id === 'local-2');
  assert.equal(added.source, 'studio-ui');
  assert.equal(added.status, 'error');
  assert.equal(added.error, 'engine said no');
  assert.equal(added.ts, T - 10_000_000);
  assert.equal(added.modelTitle, 'Model One');
  assert.equal(added.favorite, undefined);
});

test('idempotent: importing the same records twice adds nothing', () => {
  const once = mergeImported([engine()], [ui({ id: 'local-2', requestId: 'local-2', prompt: 'a dog', createdAt: T - 10_000_000 })], {});
  const twice = mergeImported(once.list, [ui({ id: 'local-2', requestId: 'local-2', prompt: 'a dog', createdAt: T - 10_000_000 })], {});
  assert.equal(twice.list.length, once.list.length);
  assert.equal(twice.imported, 0);
  assert.equal(twice.merged, 1);
});

test('running rows are skipped; malformed rows are counted invalid; list is newest-first', () => {
  const r = mergeImported([engine({ ts: T - 5000 })], [ui({ status: 'running' }), { nope: true }, ui({ id: 'local-3', requestId: 'local-3', prompt: 'new', createdAt: T + 99_000_000 })], {});
  assert.equal(r.skipped, 1); assert.equal(r.invalid, 1); assert.equal(r.imported, 1);
  assert.equal(r.list[0].id, 'local-3');
});

test('fromRunRecord maps a ComfyUI /view URL back to filename + subfolder', () => {
  const rec = fromRunRecord(ui({ urls: ['http://127.0.0.1:8188/view?filename=Studio_00009.png&subfolder=sub&type=output'] }));
  assert.equal(rec.media[0].filename, 'Studio_00009.png');
  assert.equal(rec.media[0].subfolder, 'sub');
  assert.deepEqual(filenameFromUrl('not a url'), null);
});

test('historyView keeps error records, labels engine source, drops music', () => {
  const view = historyView([engine({ status: 'error', error: 'boom', media: [] }), engine({ id: 'mz', modelId: 'music-yue2' }), engine({ id: 'fx', modelId: 'music-sfx' }), engine({ id: 'ace', modelId: 'music-acestep' }), engine({ id: 'imp', source: 'studio-ui' })]);
  assert.equal(view.length, 2);
  assert.ok(view.some(v => v.status === 'error' && v.error === 'boom' && v.source === 'engine'));
  assert.ok(view.some(v => v.source === 'studio-ui'));
});
