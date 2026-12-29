'use strict';
// Slice 6: data-driven template document, validators before ready actions, preview record
// references and backed-up additive migration of saved defaults. Pure fixtures + owned scratch
// directories only; no user data, network, dispatch or GPU.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const T = require('../template-contract.cjs');
const S = require('../template-store.cjs');
const { createPresetStore } = require('../presets-store.cjs');
const presets = require('./fixtures/own-models.cjs').effects();
const capabilities = require('../config/capabilities.json').capabilities;
const modelPresets = require('./fixtures/own-models.cjs').mergedDoc();
const { RECIPES } = require('../recipes.cjs');
// The shipped file has no bundled entries since ship pass stage 3; the rules are exercised on it plus
// the entries that used to ship (tests/fixtures), with preview ids from a made-up personal file.
const shipped = () => require('./fixtures/template-doc.cjs').fullDocument();

// Synthetic schema-2 meta documents shaped like the creator-preview cache (unit fixtures, not live media).
function meta(file, sha, modelId, versionId, contents, { level = 1, status = 'available' } = {}) {
  return { schemaVersion: 2, source: 'civitai', sha256: sha, file, status, civitai: { matched: true }, modelId, versionId, sourceUrl: `https://civitai.com/models/${modelId}?modelVersionId=${versionId}`, creator: { username: 'unit-creator' },
    items: contents.map((c, i) => ({ local: `previews/${sha}/m${i}.jpg`, type: 'image', contentSha256: c, thumbnail: { type: 'image', local: `previews/${sha}/m${i}.jpg` }, rating: { raw: { nsfwLevel: level } }, source: 'civitai by-hash', gallery: 'modelVersions.images', modelId, versionId })) };
}
const refIds = shipped().templates.map(t => t.preview?.recordId).filter(Boolean).map(id => id.split(':'));
const fixtureMetas = () => [
  meta('sample_realistic_sd15.safetensors', refIds[0][1], 201, Number(refIds[0][2]), [refIds[0][3]]),
  meta('sample_pov_minimaxh3.safetensors', refIds[1][1], 202, Number(refIds[1][2]), [refIds[1][3]]),
];
const registry = (document, extra = {}) => T.buildRegistry({ presets, capabilities, recipes: RECIPES, document, previewRecords: T.previewRecordsFrom(fixtureMetas()), modelPresets, ...extra });
const issuesFor = (r, id) => r.issues.filter(i => i.templateId === id).map(i => i.code);
const readyCtx = () => ({ presets, capabilities, recipes: RECIPES, handlers: ['studio.make', 'music.make'], engines: { h3: { inputs: ['prompt', 'image', 'video'] }, image: { inputs: ['prompt', 'image'] } }, models: [{ name: 'sample_pov_minimaxh3.safetensors', compatible: true }, { name: 'sample_realistic_sd15.safetensors', compatible: true }], engineFor: m => /minimaxh3/.test(m.name) ? 'h3' : 'image' });

test('shipped config/templates.json is a valid v1 document whose references all resolve', () => {
  const file = JSON.parse(fs.readFileSync(S.DEFAULT_FILE, 'utf8'));
  assert.equal(file.schema, T.DOCUMENT_SCHEMA); assert.equal(file.schemaVersion, 1);
  assert.deepEqual(file.templates, [], 'no bundled template: presets live in studio-presets.json, recipes on Create and Clips');
  assert.deepEqual(registry(file).issues, []);
  const doc = shipped();
  assert.equal(doc.schema, T.DOCUMENT_SCHEMA); assert.equal(doc.schemaVersion, 1);
  const r = registry(doc);
  assert.deepEqual(r.issues, []);
  assert.equal(r.documentVersion, 1);
  const g = r.templates.find(t => t.id === 'preset:genjitsu');
  assert.equal(g.task, 'image');
  assert.equal(g.previewRef.recordId, doc.templates[0].preview.recordId);
  assert.equal(g.previewRef.provenance.modelId, 201);
  // Overlays keep the native target, inputs and defaults; base registry size grows only by new ids.
  const base = T.buildRegistry({ presets, capabilities, recipes: RECIPES });
  assert.deepEqual(g.target, base.templates.find(t => t.id === 'preset:genjitsu').target);
  assert.equal(r.templates.length, base.templates.length + doc.templates.filter(e => e.id).length);
  for (const t of r.templates.filter(t => t.documentVersion)) assert.ok(t.previewRef || t.previewReason, t.id);
});

test('a new template is added by data alone and gets a ready click action only after validation', () => {
  const doc = shipped();
  doc.templates.push({ id: 'tpl:pov-walk', name: 'POV walk', task: 'video', summary: 'Input: nothing. Output: a first-person walking clip.', target: { capabilityId: 'studio.make', presetId: 'first-person-h3', engineId: 'h3', modelName: 'sample_pov_minimaxh3.safetensors' }, requiredInputs: [{ name: 'prompt', type: 'text' }], defaults: { prompt: 'Walking through a rainy night market, handheld POV', aspectRatio: '9:16', duration: 5 }, preview: { recordId: refIds[1].join(':') } });
  const r = registry(doc);
  assert.deepEqual(issuesFor(r, 'tpl:pov-walk'), []);
  const exposed = T.exposeTemplates(r, readyCtx());
  const t = exposed.find(x => x.id === 'tpl:pov-walk');
  assert.equal(t.readiness.ready, true);
  assert.deepEqual(t.action, { kind: 'use-template', templateId: 'tpl:pov-walk', trigger: 'click' });
  assert.equal(t.readiness.canAutoLaunch, false);
  // Without handler evidence the same data exposes no action.
  assert.equal(T.exposeTemplates(r, { ...readyCtx(), handlers: [] }).find(x => x.id === 'tpl:pov-walk').action, null);
});

test('schema validation: malformed entries and documents fail closed with precise codes', () => {
  const doc = shipped();
  doc.templates.push(
    { id: 'Bad Id', name: 'x', task: 'video', summary: 's', target: { capabilityId: 'studio.make' }, preview: { recordId: null, reason: 'r' } },
    { id: 'tpl:no-task', name: 'x', summary: 's', target: { capabilityId: 'music.make' }, requiredInputs: [{ name: 'style', type: 'text', ask: true }], preview: { recordId: null, reason: 'r' }, colour: 'red' },
    { extends: 'preset:genjitsu', task: 'image', summary: 's', target: { capabilityId: 'post.schedule' }, preview: { recordId: null, reason: 'r' } },
    { extends: 'preset:does-not-exist', task: 'image', summary: 's', preview: { recordId: null, reason: 'r' } },
    { id: 'tpl:thumbnail-from-frame', name: 'dupe', task: 'thumbnail', summary: 's', target: { capabilityId: 'thumb.make' }, requiredInputs: [{ name: 'asset', type: 'video|image', label: 'a video or still' }], preview: { recordId: null, reason: 'r' } },
    'not an object',
  );
  const r = registry(doc);
  assert.ok(issuesFor(r, 'Bad Id').includes('INVALID_ID'));
  assert.ok(!r.templates.some(t => t.id === 'Bad Id'));
  assert.ok(issuesFor(r, 'tpl:no-task').includes('INVALID_TASK'));
  assert.ok(issuesFor(r, 'tpl:no-task').includes('UNKNOWN_FIELD'));
  assert.ok(issuesFor(r, 'preset:genjitsu').includes('OVERLAY_RETARGET'));
  assert.ok(issuesFor(r, 'preset:does-not-exist').includes('UNKNOWN_TEMPLATE_BASE'));
  assert.ok(issuesFor(r, 'tpl:thumbnail-from-frame').includes('DUPLICATE_ID'));
  assert.ok(r.issues.some(i => i.code === 'INVALID_ENTRY'));
  assert.equal(r.templates.filter(t => t.id === 'tpl:thumbnail-from-frame').length, 1);
  // Each invalid template that exists is blocked before any action is exposed.
  const exposed = T.exposeTemplates(r, readyCtx());
  for (const id of ['tpl:no-task', 'preset:genjitsu']) assert.equal(exposed.find(t => t.id === id).action, null, id);
  for (const bad of [{ ...shipped(), schemaVersion: 2 }, { ...shipped(), schema: 'other' }, 'not a document', { schema: T.DOCUMENT_SCHEMA, schemaVersion: 1, templates: {} }]) {
    const rr = registry(bad);
    assert.ok(rr.issues.some(i => ['UNSUPPORTED_DOCUMENT_VERSION', 'INVALID_DOCUMENT'].includes(i.code)));
    assert.ok(!rr.templates.some(t => t.documentVersion), 'no document template loaded from a rejected document');
  }
});

test('model/input/setting incompatibility is blocked before a ready action', () => {
  const studio = (id, patch) => ({ id, name: id, task: 'video', summary: 'unit', target: { capabilityId: 'studio.make', presetId: 'first-person-h3', engineId: 'h3', modelName: 'sample_pov_minimaxh3.safetensors' }, requiredInputs: [{ name: 'prompt', type: 'text' }], defaults: { prompt: 'unit prompt' }, preview: { recordId: null, reason: 'unit' }, ...patch });
  const doc = { schema: T.DOCUMENT_SCHEMA, schemaVersion: 1, templates: [
    studio('tpl:lora-wrong-base', { target: { capabilityId: 'studio.make', presetId: 'first-person-h3', engineId: 'h3', modelName: 'sample_pov_minimaxh3.safetensors', baseModel: 'sample_realistic_sd15.safetensors' } }),
    studio('tpl:wrong-preset-model', { target: { capabilityId: 'studio.make', presetId: 'first-person-h3', engineId: 'h3', modelName: 'sample_motion_repair_minimaxh3.safetensors' } }),
    { extends: 'preset:genjitsu', task: 'image', summary: 'unit', defaults: { duration: 5 }, preview: { recordId: null, reason: 'unit' } },
    studio('tpl:source-prefill', { defaults: { prompt: 'p', video: 'C:/somewhere/clip.mp4' } }),
    studio('tpl:no-prompt', { defaults: {} }),
    { id: 'tpl:song-bad-input', name: 'x', task: 'music', summary: 'unit', target: { capabilityId: 'music.make' }, requiredInputs: [{ name: 'video', type: 'file' }], preview: { recordId: null, reason: 'unit' } },
    { id: 'tpl:song-typed', name: 'x', task: 'music', summary: 'unit', target: { capabilityId: 'music.make' }, requiredInputs: [{ name: 'style', type: 'number' }], defaults: { style: 3 }, preview: { recordId: null, reason: 'unit' } },
    { id: 'tpl:song-incomplete', name: 'x', task: 'music', summary: 'unit', target: { capabilityId: 'music.make' }, requiredInputs: [{ name: 'style', type: 'text' }], preview: { recordId: null, reason: 'unit' } },
    { id: 'tpl:song-engine', name: 'x', task: 'music', summary: 'unit', target: { capabilityId: 'music.make', engineId: 'h3' }, requiredInputs: [{ name: 'style', type: 'text', ask: true }], preview: { recordId: null, reason: 'unit' } },
  ] };
  const r = registry(doc);
  const expect = { 'tpl:lora-wrong-base': 'MODEL_FAMILY_MISMATCH', 'tpl:wrong-preset-model': 'PRESET_TARGET_MISMATCH', 'preset:genjitsu': 'SETTING_ENGINE_MISMATCH', 'tpl:source-prefill': 'SOURCE_DEFAULT_FORBIDDEN', 'tpl:no-prompt': 'INCOMPLETE_DEFAULTS', 'tpl:song-incomplete': 'INCOMPLETE_DEFAULTS', 'tpl:song-typed': 'INPUT_TYPE_MISMATCH', 'tpl:song-engine': 'INVALID_TARGET' };
  for (const [id, code] of Object.entries(expect)) assert.ok(issuesFor(r, id).includes(code), `${id} -> ${code}: ${issuesFor(r, id)}`);
  assert.ok(issuesFor(r, 'tpl:song-bad-input').includes('INPUT_CAPABILITY_MISMATCH'));
  assert.ok(issuesFor(r, 'tpl:song-bad-input').includes('REQUIRED_INPUT_OMITTED'));
  const exposed = T.exposeTemplates(r, readyCtx());
  for (const id of [...Object.keys(expect), 'tpl:song-bad-input']) {
    const t = exposed.find(x => x.id === id);
    assert.equal(t.action, null, id); assert.equal(t.readiness.ready, false, id);
  }
  // The compatible LoRA/base pair is not flagged (same minimax-h3 family on both sides would pass).
  assert.equal(require('../model-presets.cjs').loraBaseMismatch('sample_pov_minimaxh3.safetensors', 'sample_motion_repair_minimaxh3.safetensors', modelPresets), null);
});

test('unknown, foreign, unsafe and missing preview records are never shown and block the action', () => {
  const sha = 'b'.repeat(64), content = 'c'.repeat(64);
  const metas = [...fixtureMetas(), meta('unsafe.safetensors', sha, 9, 10, [content], { level: 4 }), meta('missing.safetensors', 'd'.repeat(64), 11, 12, ['e'.repeat(64)])];
  const records = T.previewRecordsFrom(metas, { present: rel => !rel.includes('d'.repeat(64)) });
  assert.equal(records.get(`civitai:${sha}:10:${content}`).available, false);
  assert.match(records.get(`civitai:${'d'.repeat(64)}:12:${'e'.repeat(64)}`).reason, /missing/);
  const overlay = recordId => ({ extends: 'preset:first-person-h3', task: 'video', summary: 'unit', preview: recordId === undefined ? undefined : { recordId, ...(recordId === null ? {} : {}) } });
  const cases = [
    [`civitai:${'f'.repeat(64)}:1:${'f'.repeat(64)}`, 'UNKNOWN_PREVIEW_RECORD'],
    [refIds[0].join(':'), 'PREVIEW_MODEL_MISMATCH'],
    ['previews/some/file.jpg', 'INVALID_PREVIEW_ID'],
    [null, 'PREVIEW_REASON_REQUIRED'],
    [undefined, 'PREVIEW_REQUIRED'],
  ];
  for (const [recordId, code] of cases) {
    const r = T.buildRegistry({ presets, capabilities, recipes: RECIPES, previewRecords: records, modelPresets, document: { schema: T.DOCUMENT_SCHEMA, schemaVersion: 1, templates: [overlay(recordId)] } });
    assert.ok(issuesFor(r, 'preset:first-person-h3').includes(code), code);
    const t = r.templates.find(x => x.id === 'preset:first-person-h3');
    assert.equal(t.previewRef, null, code);
    assert.equal(T.exposeTemplates(r, readyCtx()).find(x => x.id === 'preset:first-person-h3').action, null, code);
  }
  // Unsafe/missing records on the template's own model are reported unavailable, not shown.
  const own = T.buildRegistry({ presets, capabilities, recipes: RECIPES, previewRecords: T.previewRecordsFrom([meta('sample_pov_minimaxh3.safetensors', sha, 9, 10, [content], { level: 4 })]), document: { schema: T.DOCUMENT_SCHEMA, schemaVersion: 1, templates: [overlay(`civitai:${sha}:10:${content}`)] } });
  assert.ok(issuesFor(own, 'preset:first-person-h3').includes('PREVIEW_UNAVAILABLE'));
  // Recipe templates can never borrow a model gallery image.
  const rec = registry({ schema: T.DOCUMENT_SCHEMA, schemaVersion: 1, templates: [{ extends: 'recipe:long-to-shorts', task: 'clips', summary: 'unit', preview: { recordId: refIds[0].join(':') } }] });
  assert.ok(issuesFor(rec, 'recipe:long-to-shorts').includes('PREVIEW_MODEL_MISMATCH'));
});

test('old saved defaults: backed-up additive migration in owned scratch, idempotent, still readable', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'template-migrate-'));
  try {
    const old = { v: 1, createdAt: '2026-10-01T00:00:00.000Z', seeded: { clips: true }, migrated: [], custom: { keep: 1 }, presets: [
      { panel: 'studio-effects', id: 'owned-swap', name: 'Owned swap', input: { ...presets[0], video: 'selected-source', settings: { duration: 7 }, seed: 42 }, createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-02T00:00:00.000Z' },
      { panel: 'recipe', id: 'owned-recipe', name: 'Owned recipe', input: { recipe: 'release-song', artist: 'owned-artist', count: 5 }, createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z' },
      { panel: 'clips', id: 'acct', name: 'Account', input: { style: 'x' }, meta: { account: 'a' }, createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z' },
    ] };
    const file = path.join(dir, 'presets.json');
    const bytes = JSON.stringify(old, null, 1);
    fs.writeFileSync(file, bytes);
    fs.writeFileSync(path.join(dir, 'recipe-defaults.json'), JSON.stringify({ 'release-song:last': { artist: 'owned-artist', count: 4 } }));
    const store = createPresetStore({ dataDir: dir });
    const first = S.migrateSavedPresets(store);
    assert.equal(first.ok, true); assert.equal(first.changed, true);
    assert.equal(fs.readFileSync(file + '.bak-template-v1', 'utf8'), bytes, 'backup is byte-identical to the pre-migration file');
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(doc.templateContract, { schemaVersion: 1 });
    const { templateContract, ...rest } = doc;
    assert.deepEqual(rest, old, 'every pre-existing key and preset preserved');
    assert.deepEqual(S.migrateSavedPresets(store), { ok: true, changed: false });
    assert.equal(fs.readFileSync(file + '.bak-template-v1', 'utf8'), bytes, 'backup never overwritten');
    // Saved defaults stay readable as templates, with their sources still requiring real selection.
    const r = T.buildRegistry({ presets, capabilities, recipes: RECIPES, presetDocument: doc });
    const saved = r.templates.find(t => t.id === 'saved:studio-effects:owned-swap');
    assert.equal(saved.defaults.video, 'selected-source'); assert.equal(saved.defaults.settings.duration, 7); assert.equal(saved.defaults.seed, 42);
    assert.equal(r.templates.find(t => t.id === 'saved:recipe:owned-recipe').defaults.count, 5);
    assert.equal(store.view('clips').get('acct').meta.account, 'a');
    const remembered = JSON.parse(fs.readFileSync(path.join(dir, 'recipe-defaults.json'), 'utf8'));
    assert.equal(T.recipeDefaultsFor(RECIPES.find(x => x.id === 'release-song'), remembered).count, 4);
    // A non-additive migration is refused and writes nothing.
    const before = fs.readFileSync(file, 'utf8');
    assert.equal(store.migrateDocument(d => ({ ...d, presets: d.presets.slice(1) }), 'unit-drop').ok, false);
    assert.equal(store.migrateDocument(d => ({ ...d, custom: { keep: 2 } }), 'unit-alter').ok, false);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    assert.ok(!fs.existsSync(file + '.bak-unit-drop'));
    // A future template-contract version fails closed instead of silently downgrading.
    fs.writeFileSync(file, JSON.stringify({ ...old, templateContract: { schemaVersion: 9 } }));
    assert.throws(() => S.migrateSavedPresets(store), /Unsupported template contract version/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('IO adapter: document and preview cache readers fail closed in owned scratch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'template-io-'));
  try {
    assert.equal(S.loadTemplateDocument(path.join(dir, 'missing.json')).ok, false);
    fs.writeFileSync(path.join(dir, 'bad.json'), '{nope');
    assert.equal(S.loadTemplateDocument(path.join(dir, 'bad.json')).doc, null);
    assert.equal(S.loadPreviewRecords(path.join(dir, 'none')).size, 0);
    const sha = 'a'.repeat(64), content = '1'.repeat(64), content2 = '2'.repeat(64);
    const m = meta('x.safetensors', sha, 1, 2, [content, content2]);
    fs.mkdirSync(path.join(dir, 'previews', sha), { recursive: true });
    fs.writeFileSync(path.join(dir, 'previews', sha, 'meta.json'), JSON.stringify(m));
    fs.writeFileSync(path.join(dir, 'previews', sha, 'm0.jpg'), Buffer.from([255, 216, 255, 0]));
    const recs = S.loadPreviewRecords(dir);
    assert.equal(recs.get(`civitai:${sha}:2:${content}`).available, true);
    assert.equal(recs.get(`civitai:${sha}:2:${content2}`).available, false, 'missing bytes are not a usable preview');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
