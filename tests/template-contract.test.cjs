'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const T = require('../template-contract.cjs');
const presets = require('../config/studio-presets.json').presets;
const capabilities = require('../config/capabilities.json').capabilities;
const { RECIPES } = require('../recipes.cjs');
const { createPresetStore } = require('../presets-store.cjs');
const snapshot = () => ({ presets, capabilities, recipes: RECIPES });
const find = (id) => T.buildRegistry(snapshot()).templates.find(t => t.id === id);
const context = () => ({ presets, capabilities, recipes: RECIPES, models: [{ id: 'catalog-reference', name: presets[0].model, compatible: true }], engines: { 'wan22-animate': { inputs: ['prompt', 'image', 'video'] } }, engineFor: () => 'wan22-animate', handlers: ['studio.make'] });
test('versioned registry adapts every existing preset and recipe without inventing inputs or previews', () => {
  const r = T.buildRegistry(snapshot());
  assert.equal(r.schemaVersion, 1);
  assert.equal(r.templates.length, presets.length + RECIPES.length);
  assert.equal(new Set(r.templates.map(t => t.id)).size, r.templates.length);
  for (const p of presets) {
    const t = find('preset:' + p.id);
    assert.equal(t.target.presetId, p.id);
    assert.equal(t.target.engineId, p.engine);
    assert.deepEqual(t.defaults, { ...p.settings, prompt: p.defaultPrompt });
    assert.equal(t.previewRef, null);
    assert.deepEqual(t.requiredInputs.filter(i => i.name !== 'prompt').map(i => i.name), p.inputs.filter(i => i !== 'prompt'));
  }
});
test('missing real source blocks otherwise compatible preset', () => {
  const r = T.evaluateTemplate(find('preset:motion-swap'), {}, context());
  assert.equal(r.ready, false);
  assert.ok(r.issues.some(i => i.code === 'MISSING_INPUT' && i.field === 'video'));
  assert.equal(r.canAutoLaunch, false);
});
test('unknown engines and wrong model routes fail closed', () => {
  const t = find('preset:motion-swap');
  assert.ok(T.evaluateTemplate({ ...t, target: { ...t.target, engineId: 'unknown' } }, {}, context()).issues.some(i => i.code === 'UNKNOWN_ENGINE'));
  assert.ok(T.evaluateTemplate(t, {}, { ...context(), engineFor: () => 'image' }).issues.some(i => i.code === 'MODEL_ENGINE_MISMATCH'));
  assert.ok(T.evaluateTemplate(t, {}, { ...context(), engines: { 'wan22-animate': { inputs: ['prompt'] } } }).issues.some(i => i.code === 'INPUT_ENGINE_MISMATCH'));
});
test('real selected source evidence and registered handler required; evaluation never dispatches', () => {
  const input = { video: 'owned-video', image: 'owned-image' }; // unit-only identifiers, not shipped media
  const sources = { video: { value: input.video, type: 'video', available: true, approved: true }, image: { value: input.image, type: 'image', available: true, approved: true } };
  const t = find('preset:motion-swap');
  assert.equal(T.evaluateTemplate(t, input, { ...context(), sources }).ready, true);
  assert.equal(T.evaluateTemplate(t, input, { ...context(), sources }).canAutoLaunch, false);
  assert.ok(T.evaluateTemplate(t, input, context()).issues.some(i => i.code === 'SOURCE_UNVERIFIED'));
  assert.equal(T.evaluateTemplate(t, input, { ...context(), sources, handlers: [] }).ready, false);
  assert.equal(T.evaluateTemplate(t, input, { ...context(), sources: { ...sources, video: { ...sources.video, type: 'audio' } } }).ready, false);
});
test('outbound capability stays separate and cannot be made ready by template or click flags', () => {
  const t = { schemaVersion: 1, id: 'unit-outbound', name: 'unit-only', target: { capabilityId: 'post.schedule' }, requiredInputs: [], optionalInputs: [], defaults: {}, previewRef: null, kitId: null };
  const r = T.evaluateTemplate(t, { drafts: ['unit-draft'] }, { capabilities, handlers: ['post.schedule'], approved: true, caller: 'click' });
  assert.equal(r.ready, false);
  assert.equal(r.canAutoLaunch, false);
  assert.ok(r.issues.some(i => i.code === 'SEPARATE_APPROVAL_REQUIRED'));
});
test('capability-required fields cannot be removed by template metadata; malformed versions fail closed', () => {
  const t = find('preset:motion-swap');
  assert.equal(T.evaluateTemplate({ ...t, schemaVersion: 2 }, {}, context()).ready, false);
  const plain = { ...t, target: { capabilityId: 'music.make' }, requiredInputs: [], defaults: {} };
  assert.ok(T.evaluateTemplate(plain, {}, { capabilities, handlers: ['music.make'] }).issues.some(i => i.code === 'CAPABILITY_INPUT'));
});
test('recipe readiness is not implied by generic recipe.run handler; defaults retain source prerequisites', () => {
  const t = find('recipe:release-song');
  assert.equal(t.target.recipeId, 'release-song');
  assert.equal(T.evaluateTemplate(t, {}, { capabilities, recipes: RECIPES, handlers: ['recipe.run'] }).ready, false);
  assert.ok(T.evaluateTemplate(t, {}, { capabilities, recipes: RECIPES, handlers: ['recipe.run'] }).issues.some(i => i.code === 'RECIPE_READINESS_REQUIRED'));
});
test('preview references preserve exact schema-2 provenance, never glob/name fallback', () => {
  const p = presets[0];
  const provenance = { schemaVersion: 2, source: 'civitai', sha256: 'a'.repeat(64), modelId: 1, versionId: 2, creator: null, sourceUrl: 'https://civitai.com/models/1' };
  const media = { source: 'civitai by-hash', modelId: 1, versionId: 2, gallery: 'modelVersions.images', local: 'previews/' + provenance.sha256 + '/exact.mp4', type: 'video', rating: { raw: { nsfwLevel: 1, nsfw: false } }, thumbnail: { type: 'image', local: 'previews/' + provenance.sha256 + '/exact.jpg' } };
  const s = { ...snapshot(), models: [{ name: p.model, previewProvenance: provenance, previewMedia: [media] }] };
  const t = T.buildRegistry(s).templates[0];
  assert.deepEqual(t.previewRef, { provenance, media });
  media.versionId = 3;
  assert.equal(T.buildRegistry(s).templates[0].previewRef, null);
});
test('additive migration is pure, idempotent, preserves source defaults and unknown metadata', () => {
  const doc = { v: 1, presets: [{ id: 'owned', panel: 'studio-effects', name: 'Owned', input: { ...presets[0], video: 'selected-source', image: 'selected-face', settings: { duration: 7 } }, seed: 0, meta: { custom: true } }], extra: { retain: true } };
  const before = structuredClone(doc);
  const migrated = T.migratePresetDocument(doc);
  assert.deepEqual(doc, before);
  assert.deepEqual(migrated.presets, before.presets);
  assert.deepEqual(migrated.extra, before.extra);
  assert.deepEqual(T.migratePresetDocument(migrated), migrated);
  const t = T.buildRegistry({ ...snapshot(), presetDocument: migrated }).templates.find(t => t.id === 'saved:studio-effects:owned');
  assert.equal(t.defaults.video, 'selected-source');
  assert.equal(t.defaults.image, 'selected-face');
  assert.equal(t.defaults.settings.duration, 7);
  assert.equal(T.evaluateTemplate(t, {}, context()).ready, false, 'saved source string is not proof it exists');
});
test('template cannot erase native preset source requirements or omit studio engine/recipe identity', () => {
  const t = find('preset:motion-swap');
  const tampered = { ...t, requiredInputs: [], optionalInputs: [] };
  assert.equal(T.evaluateTemplate(tampered, {}, context()).ready, false);
  assert.ok(T.evaluateTemplate(tampered, {}, context()).issues.some(i => i.code === 'MISSING_INPUT' && i.field === 'video'));
  assert.equal(T.evaluateTemplate({ ...t, target: { capabilityId: 'studio.make' } }, {}, context()).ready, false);
  assert.equal(T.evaluateTemplate({ ...t, target: { capabilityId: 'recipe.run' } }, { recipe: 'release-song' }, { capabilities, handlers: ['recipe.run'] }).ready, false);
});
test('malformed specs fail closed rather than throw, and unknown/missing kits do not become ready', () => {
  const t = find('preset:motion-swap');
  assert.equal(T.evaluateTemplate({ ...t, requiredInputs: [null] }, {}, context()).ready, false);
  assert.equal(T.evaluateTemplate({ ...t, name: '' }, {}, context()).ready, false);
  assert.equal(T.evaluateTemplate({ ...t, kitId: 'missing-kit' }, {}, context()).ready, false);
});
test('remembered recipe source defaults are preserved without IO and precedence matches existing owner', () => {
  const r = RECIPES.find(r => r.id === 'release-song');
  const remembered = { 'release-song:last': { artist: 'owned-artist', song: 'owned-song', count: 4 }, 'release-song:owned-artist': { count: 6, custom: true } };
  const original = structuredClone(remembered);
  const out = T.recipeDefaultsFor(r, remembered);
  assert.equal(out.song, 'owned-song'); assert.equal(out.count, 6); assert.equal(out.custom, true);
  assert.deepEqual(remembered, original);
});
test('legacy per-panel migration exercised only in owned scratch, original bytes and backups preserved', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'template-owned-'));
  try {
    const file = path.join(dir, 'studio-presets-user.json');
    const old = JSON.stringify([{ ...presets[0], id: 'owned', video: 'selected-source', image: 'selected-face' }]);
    fs.writeFileSync(file, old);
    const store = createPresetStore({ dataDir: dir });
    const doc = store.load();
    const result = T.migratePresetDocument(doc);
    assert.equal(result.presets[0].input.video, 'selected-source');
    assert.equal(fs.readFileSync(file, 'utf8'), old);
    assert.equal(fs.readFileSync(file + '.bak-phase6', 'utf8'), old);
    assert.deepEqual(JSON.parse(fs.readFileSync(store.file)), doc, 'new migration did not persist');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
