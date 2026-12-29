'use strict';
// Slice 7: Create template gallery over the slice 6 document. Gallery exposes a click action only
// for templates whose validators and fresh preflight pass; preview states are honest; the launch
// handoff carries complete defaults and provenance; nothing is dispatched by gallery/preflight.
// Unit fixtures and owned scratch dirs only: no user data, network, GPU or real catalog.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTemplateLauncher, createPreviewResolver, galleryPreview } = require('../template-launch.cjs');
const { writePreference } = require('../preview-preference.cjs');
const T = require('../template-contract.cjs');
const presets = require('./fixtures/own-models.cjs').effects();
const capabilities = require('../config/capabilities.json').capabilities;
const { RECIPES } = require('../recipes.cjs');

const SHA = 'a'.repeat(64), VID = 101, MID = 202, CONTENT = 'b'.repeat(64), CONTENT2 = 'c'.repeat(64);
const recordId = `civitai:${SHA}:${VID}:${CONTENT}`;
// Synthetic schema-2 meta shaped like the creator-preview cache (unit fixture, not live media).
function meta({ level = 1, contents = [CONTENT] } = {}) {
  return { schemaVersion: 2, source: 'civitai', sha256: SHA, file: 'sample_pov_minimaxh3.safetensors', status: 'available', civitai: { matched: true }, modelId: MID, versionId: VID,
    sourceUrl: `https://civitai.com/models/${MID}?modelVersionId=${VID}`, creator: { username: 'unit-creator', sourceUrl: 'https://civitai.com/user/unit-creator' }, fetchedAt: '2026-11-01T00:00:00.000Z',
    items: contents.map((c, i) => ({ local: `previews/${SHA}/v${i}.mp4`, type: 'video', contentSha256: c, thumbnail: { type: 'image', local: `previews/${SHA}/t${i}.jpg` }, rating: { raw: { nsfwLevel: level, nsfw: level !== 1 } }, source: 'civitai by-hash', gallery: 'modelVersions.images', modelId: MID, versionId: VID, sourceUrl: `https://civitai.com/images/${100 + i}` })) };
}
const catalogModels = () => [
  { id: 'smpov', name: 'sample_pov_minimaxh3.safetensors', path: 'C:/fixture/sample_pov_minimaxh3.safetensors', compatible: true, action: 'lora-load',
    previewMedia: [{ type: 'video', url: 'http://127.0.0.1:1/smpov-creator-0-media.mp4', thumbnailUrl: 'http://127.0.0.1:1/smpov-creator-0-thumb.jpg', modelId: MID, versionId: VID, uploader: { username: 'unit-uploader', sourceUrl: 'https://civitai.com/user/unit-uploader' }, width: 720, height: 1280 }] },
  { id: 'real', name: 'sample_realistic_sd15.safetensors', path: 'C:/fixture/real.safetensors', compatible: true, action: 'generate', previewMedia: [] },
  { id: 'speech', name: 'sample_speech_minimaxh3.safetensors', path: 'C:/fixture/speech.safetensors', compatible: true, action: 'lora-load', previewMedia: [] },
];
const doc = (extra = []) => ({ schema: 'commandcenter.templates', schemaVersion: 1, templates: [
  { extends: 'preset:first-person-h3', task: 'video', summary: 'Input: defaults. Output: a POV clip.', defaults: { seed: 42 }, preview: { recordId } },
  { extends: 'preset:genjitsu', task: 'image', summary: 'Input: an image you select. Output: a photoreal still.', preview: { recordId: null, reason: 'No verified example for this unit fixture.' } },
  { extends: 'preset:natural-speech-h3', task: 'video', summary: 'Input: defaults. Output: a talking clip.', preview: { recordId: null, reason: 'Creator gallery cached as unavailable.' } },
  ...extra,
] });

function launcher({ document = doc(), metas = [meta()], resolver, preflightOk = true, preflightError = 'ComfyUI unavailable; preflight never starts services.', pref = 'safe' } = {}) {
  const calls = { generate: 0, preflight: [] };
  const bridge = {
    catalog: catalogModels,
    studioEngineFor: m => (m.action === 'generate' || m.action === 'lora' ? 'image' : 'h3'),
    preflight: async p => { calls.preflight.push(p); return preflightOk ? { ok: true, settings: p.settings } : { ok: false, error: preflightError }; },
    generate: async () => { calls.generate++; return { ok: true }; },
  };
  const caps = { list: () => capabilities, authorize: () => ({ ok: true }) };
  const l = createTemplateLauncher({ bridge, caps, getPresets: () => presets, assets: { get: () => null }, recipes: RECIPES,
    loadDocument: () => ({ ok: true, doc: document }), loadPreviewRecords: () => T.previewRecordsFrom(metas), preference: () => pref,
    previewResolver: resolver || ((ref, model) => ({ ok: true, url: model.previewMedia[0].url, stillUrl: model.previewMedia[0].thumbnailUrl, uploader: model.previewMedia[0].uploader, width: 720, height: 1280 })) });
  return { l, calls };
}
const byId = (g, id) => g.templates.find(t => t.id === id);

test('gallery lists only document-curated templates and gives the click action only to validated ones', async () => {
  const { l, calls } = launcher();
  const g = await l.gallery();
  assert.equal(g.ok, true); assert.equal(g.documentVersion, 1); assert.equal(g.preference, 'safe');
  assert.deepEqual(g.templates.map(t => t.id).sort(), ['preset:first-person-h3', 'preset:genjitsu', 'preset:natural-speech-h3']);
  assert.ok(g.omitted > 0, 'uncurated presets/recipes are counted, not shown');
  const pov = byId(g, 'preset:first-person-h3');
  assert.equal(pov.ready, true); assert.deepEqual(pov.issues, []);
  assert.deepEqual(pov.action, { kind: 'use-template', templateId: 'preset:first-person-h3', trigger: 'click' });
  assert.equal(pov.modelId, 'smpov');
  // A required user source is never synthesized: the template is blocked with the validator's reason.
  const gen = byId(g, 'preset:genjitsu');
  assert.equal(gen.ready, false); assert.equal(gen.action, null);
  assert.ok(gen.issues.some(i => i.code === 'MISSING_INPUT' && i.field === 'image'));
  // Ready without an example is still launchable but says why there is no preview.
  const speech = byId(g, 'preset:natural-speech-h3');
  assert.equal(speech.ready, true);
  // No example and no own output yet: a first-run card, still carrying the honest reason.
  assert.deepEqual(speech.preview, { state: 'first-run', reason: 'Your first run becomes this preview.', why: 'Creator gallery cached as unavailable.', from: 'none' });
  assert.equal(calls.generate, 0, 'reading the gallery never generates');
});

test('blocked model/input incompatibility and failed native preflight expose no action', async () => {
  const bad = { id: 'tpl:still-with-duration', name: 'Still with duration', task: 'image', summary: 'Input: defaults. Output: a still.', target: { capabilityId: 'studio.make', presetId: 'genjitsu', engineId: 'image', modelName: 'sample_realistic_sd15.safetensors' }, requiredInputs: [{ name: 'prompt', type: 'text' }], defaults: { prompt: 'A still', duration: 5 }, preview: { recordId: null, reason: 'Unit fixture.' } };
  const { l } = launcher({ document: doc([bad]) });
  const t = byId(await l.gallery(), 'tpl:still-with-duration');
  assert.equal(t.ready, false); assert.equal(t.action, null);
  assert.ok(t.issues.some(i => i.code === 'SETTING_ENGINE_MISMATCH'), JSON.stringify(t.issues));
  const broken = launcher({ preflightOk: false, preflightError: 'H3 text encoder is not registered with ComfyUI.' });
  const pov = byId(await broken.l.gallery(), 'preset:first-person-h3');
  assert.equal(pov.ready, false); assert.equal(pov.action, null);
  assert.equal(pov.issues.find(i => i.code === 'NATIVE_PREFLIGHT').message, 'H3 text encoder is not registered with ComfyUI.');
  // An engine that is merely not running is a visible note, not a block: the existing generate path starts it on click.
  const off = launcher({ preflightOk: false });
  const idle = byId(await off.l.gallery(), 'preset:first-person-h3');
  assert.equal(idle.ready, true); assert.ok(idle.action);
  assert.deepEqual(idle.notes, ['Local ComfyUI is not running now; Use template starts it, so the first run takes longer.']);
});

test('missing-preview states are honest: unknown record, missing bytes, unresolved media; never a URL', async () => {
  // Unknown record: the validator blocks the template and the preview says why.
  const unknown = launcher({ metas: [] });
  const u = byId(await unknown.l.gallery(), 'preset:first-person-h3');
  assert.equal(u.ready, false); assert.equal(u.action, null);
  assert.equal(u.preview.from, 'unavailable'); assert.match(u.preview.why, /not in the verified local cache/);
  assert.equal(u.preview.url, undefined);
  // Cached bytes missing: record exists but is unavailable.
  const recs = T.previewRecordsFrom([meta()], { present: () => false });
  const missing = createTemplateLauncher({ bridge: { catalog: catalogModels, studioEngineFor: () => 'h3', preflight: async () => ({ ok: true }), generate: async () => ({}) }, caps: { list: () => capabilities, authorize: () => ({ ok: true }) }, getPresets: () => presets, recipes: RECIPES, loadDocument: () => ({ ok: true, doc: doc() }), loadPreviewRecords: () => recs });
  const m = byId(await missing.gallery(), 'preset:first-person-h3');
  assert.equal(m.preview.from, 'unavailable'); assert.match(m.preview.why, /cached media bytes missing/);
  // Resolver cannot serve the media: ready template, honest unavailable preview.
  const unserved = launcher({ resolver: () => ({ ok: false, reason: 'Example media is not being served by the running app.' }) });
  const s = byId(await unserved.l.gallery(), 'preset:first-person-h3');
  assert.equal(s.ready, true);
  assert.deepEqual(s.preview, { state: 'first-run', reason: 'Your first run becomes this preview.', why: 'Example media is not being served by the running app.', from: 'unavailable' });
});

test('available video preview carries still + clip URLs and exact provenance; unknown ratings fail closed', async () => {
  const { l } = launcher();
  const p = byId(await l.gallery(), 'preset:first-person-h3').preview;
  assert.equal(p.state, 'available'); assert.equal(p.type, 'video');
  assert.match(p.stillUrl, /thumb\.jpg$/); assert.match(p.url, /media\.mp4$/);
  assert.deepEqual(p.provenance, { recordId, source: 'civitai', sha256: SHA, modelId: MID, versionId: VID, creator: { username: 'unit-creator', sourceUrl: 'https://civitai.com/user/unit-creator' }, uploader: { username: 'unit-uploader', sourceUrl: 'https://civitai.com/user/unit-uploader' }, sourceUrl: 'https://civitai.com/images/100', fetchedAt: '2026-11-01T00:00:00.000Z' });
  // Same reference with an unknown rating (or a ceiling that does not allow it) is hidden, not shown.
  const ref = { recordId, provenance: { sha256: SHA, modelId: MID, versionId: VID }, media: { type: 'video', rating: { raw: { nsfwLevel: 99 } } } };
  assert.equal(galleryPreview({ previewRef: ref }, [], { ok: true, url: 'u', stillUrl: 's' }, 'soft').state, 'hidden');
  const soft = { ...ref, media: { ...ref.media, rating: { raw: { nsfwLevel: 2, nsfw: true } } } };
  assert.equal(galleryPreview({ previewRef: soft }, [], { ok: true, url: 'u', stillUrl: 's' }, 'safe').state, 'hidden');
  assert.equal(galleryPreview({ previewRef: soft }, [], { ok: true, url: 'u', stillUrl: 's' }, 'bogus').state, 'hidden');
});

test('preview resolver honours the persisted preference through creatorPreview and never borrows media', () => {
  const browser = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-gallery-'));
  try {
    const ref = T.previewRecordsFrom([meta({ contents: [CONTENT, CONTENT2] })]).get(`civitai:${SHA}:${VID}:${CONTENT2}`);
    const model = { ...catalogModels()[0], previewMedia: [
      { type: 'video', url: 'u0', thumbnailUrl: 't0', modelId: MID, versionId: VID },
      { type: 'video', url: 'u1', thumbnailUrl: 't1', modelId: MID, versionId: VID } ] };
    let exposed = [{ contentSha256: CONTENT }, { contentSha256: CONTENT2 }];
    const seen = [];
    const creatorPreview = (file, st, b, blocked) => { seen.push({ file, b, blocked }); return { provenance: { sha256: SHA }, items: exposed }; };
    const resolve = createPreviewResolver({ browser, creatorPreview, blocked: () => ({ x: true }), stat: () => ({ size: 1, mtimeMs: 1 }) });
    const ok = resolve({ recordId: ref.id, provenance: ref.provenance, media: ref.media }, model);
    assert.deepEqual([ok.ok, ok.url, ok.stillUrl, ok.preference], [true, 'u1', 't1', 'adult']);
    assert.equal(seen[0].b, browser); assert.deepEqual(seen[0].blocked, { x: true });
    // The preference-filtered list no longer contains the record: hidden with the persisted level named.
    writePreference(browser, 'soft');
    exposed = [{ contentSha256: CONTENT }];
    const hidden = resolve({ recordId: ref.id, provenance: ref.provenance, media: ref.media }, model);
    assert.equal(hidden.ok, false); assert.match(hidden.reason, /preview preference \(soft\)/);
    // A different model's hash is never accepted.
    const other = createPreviewResolver({ browser, creatorPreview: () => ({ provenance: { sha256: 'd'.repeat(64) }, items: [{ contentSha256: CONTENT2 }] }), stat: () => ({}) });
    assert.equal(other({ recordId: ref.id, provenance: ref.provenance, media: ref.media }, model).ok, false);
    assert.equal(resolve({ recordId: ref.id, provenance: ref.provenance, media: ref.media }, null).ok, false);
  } finally { fs.rmSync(browser, { recursive: true, force: true }); }
});

test('Use template handoff carries the complete defaults and provenance from a fresh preflight, without dispatch', async () => {
  const { l, calls } = launcher();
  const r = await l.preflight({ templateId: 'preset:first-person-h3' });
  assert.equal(r.ok, true);
  const fp = presets.find(p => p.id === 'first-person-h3');
  assert.deepEqual(r.handoff, {
    schemaVersion: 1, templateId: 'preset:first-person-h3', documentVersion: 1, task: 'video', modelId: 'smpov', modelName: 'sample_pov_minimaxh3.safetensors', engineId: 'h3',
    prompt: fp.defaultPrompt, aspectRatio: fp.settings.aspectRatio, duration: fp.settings.duration, settings: { seed: 42 },
    defaults: { ...fp.settings, prompt: fp.defaultPrompt, seed: 42 },
    provenance: { recordId, schemaVersion: 2, source: 'civitai', sha256: SHA, modelId: MID, versionId: VID, creator: { username: 'unit-creator', sourceUrl: 'https://civitai.com/user/unit-creator' }, sourceUrl: `https://civitai.com/models/${MID}?modelVersionId=${VID}`, fetchedAt: '2026-11-01T00:00:00.000Z' },
  });
  assert.equal(calls.generate, 0, 'preflight never generates');
  assert.equal(calls.preflight.at(-1).id, 'smpov');
  // A blocked template returns no handoff.
  const blocked = await l.preflight({ templateId: 'preset:genjitsu' });
  assert.equal(blocked.ok, false); assert.equal(blocked.handoff, undefined);
  // A renderer cannot attest readiness or smuggle fields.
  const smuggled = await l.preflight({ templateId: 'preset:first-person-h3', ready: true });
  assert.equal(smuggled.ok, false); assert.equal(smuggled.handoff, undefined);
});

test('a missing or corrupt template document fails closed with a reason', async () => {
  const { l } = launcher();
  const broken = createTemplateLauncher({ bridge: { catalog: catalogModels, studioEngineFor: () => 'h3', preflight: async () => ({ ok: true }), generate: async () => ({}) }, caps: { list: () => capabilities, authorize: () => ({ ok: true }) }, getPresets: () => presets, recipes: RECIPES, loadDocument: () => ({ ok: false, doc: null, error: 'Template document is not valid JSON.' }) });
  assert.deepEqual(await broken.gallery(), { ok: false, error: 'Template document is not valid JSON.', templates: [] });
  assert.equal((await l.gallery()).ok, true);
});
