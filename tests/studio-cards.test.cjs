// Creative Studio model cards + Effects preset validation (Phase 5B).
// Run: node --test tests/studio-cards.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const sc = require('../studio-cards.cjs');

test('stripHtml and oneLine give one plain sentence', () => {
  assert.equal(sc.stripHtml('<p>Hello <b>world</b> &amp; you</p>'), 'Hello world & you');
  assert.equal(sc.oneLine('<p>Adds a POV camera. Trained on 28 images.</p>'), 'Adds a POV camera.');
  const long = sc.oneLine('word '.repeat(80), 60);
  assert.ok(long.length <= 64 && long.endsWith('...'));
  assert.equal(sc.oneLine(''), '');
});

test('triggerWords: local first, deduped, max 4, skips separators', () => {
  const md = { trigger_local: 'smpov', civitai: { trained_words: ['smpov, first-person pov', '---other prompt---', 'a,b,c,d,e'] } };
  assert.deepEqual(sc.triggerWords(md), ['smpov', 'first-person pov', 'a', 'b']);
  assert.deepEqual(sc.triggerWords(null), []);
});

test('newestOutputFor picks the newest success with media that exists', () => {
  const gens = [
    { status: 'success', modelName: 'x.safetensors', ts: 1, media: [{ filename: 'old.png', type: 'image' }] },
    { status: 'error', modelName: 'x.safetensors', ts: 9, media: [] },
    { status: 'success', modelName: 'x.safetensors', ts: 5, media: [{ filename: 'gone.mp4', type: 'video' }] },
    { status: 'success', modelName: 'y.safetensors', ts: 7, media: [{ filename: 'y.png', type: 'image' }] },
  ];
  assert.equal(sc.newestOutputFor('x.safetensors', gens).filename, 'gone.mp4');
  assert.equal(sc.newestOutputFor('x.safetensors', gens, m => m.filename !== 'gone.mp4').filename, 'old.png');
  assert.equal(sc.newestOutputFor('z.safetensors', gens), null);
  const old = [{ status: 'success', modelName: 'w', ts: 1, media: [{ filename: 'swap.mp4', type: 'image' }] }];
  assert.equal(sc.newestOutputFor('w', old).type, 'video', 'a clip saved with the wrong label');
});

test('modelCardFields carries preview, metadata text and example; drops boilerplate notes', () => {
  const item = { id: 'a1', name: 'sample_pov_minimaxh3.safetensors', title: 'Minimax H3 - Sample POV', kind: 'LoRA', base: 'MiniMax H3', action: 'lora-load', compatible: true, previewUrl: 'http://127.0.0.1:1/a1.mp4', previewType: 'video' };
  const md = { usage_hint: "Include 'smpov' in your prompt.", notes_local: 'Epoch 1 training via Civitai Spine Controller', tags_local: ['pov'], trigger_local: 'smpov', civitai: { description: '<p>Had trouble creating POV shots, so made this.</p>', tags: ['camera'] } };
  const f = sc.modelCardFields(item, md, [{ status: 'success', modelName: 'sample_pov_minimaxh3.safetensors', ts: 3, media: [{ filename: 'Studio_1.mp4', type: 'video' }] }]);
  assert.equal(f.previewUrl, item.previewUrl);
  assert.equal(f.usageHint, "Include 'smpov' in your prompt.");
  assert.equal(f.notes, '');
  assert.equal(f.civitaiSummary, 'Had trouble creating POV shots, so made this.');
  assert.deepEqual(f.tags, ['pov', 'camera']);
  assert.deepEqual(f.triggers, ['smpov']);
  assert.equal(f.example.filename, 'Studio_1.mp4');
});

const CATALOG = [
  { id: 'w22', name: 'wan2.2_animate_14B_bf16.safetensors', action: 'load', compatible: true },
  { id: 'cs', name: 'h3_character_swap_pro4500_1000.safetensors', action: 'lora-load', compatible: true },
  { id: 'ep', name: 'sample_realistic_sd15.safetensors', action: 'generate', compatible: true },
  { id: 'off', name: 'broken.safetensors', action: 'lora', compatible: false, blocker: 'no base installed' },
];
const engineFor = m => (m.action === 'generate' || m.action === 'lora' ? 'image' : /wan2\.2/.test(m.name) ? 'wan22-animate' : 'h3');

test('validatePresets: live presets resolve to a catalog id; invalid ones say what they need', () => {
  const out = sc.validatePresets([
    { id: 'a', name: 'Motion', engine: 'wan22-animate', model: 'wan2.2_animate_14B_bf16.safetensors', inputs: ['video', 'image', 'bogus'] },
    { id: 'b', name: 'Swap', engine: 'h3', model: 'h3_character_swap_pro4500_1000.safetensors' },
    { id: 'c', name: 'Missing', engine: 'h3', model: 'not-installed.safetensors' },
    { id: 'd', name: 'Wrong engine', engine: 'wan', model: 'sample_realistic_sd15.safetensors' },
    { id: 'e', name: 'Ripple', engine: 'ripple', model: 'sample_edit_ltx25.safetensors' },
    { id: 'f', name: 'Blocked LoRA', engine: 'image', model: 'broken.safetensors' },
    { id: 'g', name: 'Reason', engine: 'h3', model: 'h3_character_swap_pro4500_1000.safetensors', blockedReason: 'Runs from NEXORA' },
    { id: 'a', name: 'Dup', engine: 'image', model: 'sample_realistic_sd15.safetensors' },
    { id: 'h', engine: 'image', model: 'sample_realistic_sd15.safetensors' },
  ], CATALOG, engineFor);
  const by = Object.fromEntries(out.map((p, i) => [p.id + (i === 7 ? '#dup' : ''), p]));
  assert.equal(by.a.status, 'live'); assert.equal(by.a.modelId, 'w22'); assert.deepEqual(by.a.inputs, ['video', 'image']);
  assert.equal(by.b.status, 'live'); assert.equal(by.b.modelId, 'cs');
  assert.equal(by.c.status, 'blocked'); assert.match(by.c.needs, /not-installed\.safetensors installed/); assert.equal(by.c.modelId, undefined);
  assert.equal(by.d.status, 'blocked'); assert.match(by.d.needs, /routes to image/);
  assert.equal(by.e.status, 'blocked'); assert.match(by.e.needs, /ripple engine/);
  assert.equal(by.f.status, 'blocked'); assert.match(by.f.needs, /no base installed/);
  assert.equal(by.g.status, 'blocked'); assert.equal(by.g.needs, 'Runs from NEXORA');
  assert.equal(by['a#dup'].status, 'blocked'); assert.match(by['a#dup'].needs, /unique id/);
  assert.equal(by.h.status, 'blocked'); assert.match(by.h.needs, /a name/);
});

test('shipped config/studio-presets.json is well formed and references real engines', () => {
  const list = sc.loadPresetsFile(path.join(__dirname, '..', 'config', 'studio-presets.json'));
  assert.ok(list.length >= 8);
  const ids = new Set();
  for (const p of list) {
    assert.ok(p.id && !ids.has(p.id), 'unique id ' + p.id); ids.add(p.id);
    assert.ok(p.name && p.description && p.category && (p.model || (p.find && p.find.says)) && p.engine, p.id);
    assert.ok(Array.isArray(p.inputs) && p.inputs.length, p.id);
    assert.ok(!/\u2014/.test(p.description), 'no em dash in ' + p.id);
    if (!sc.CALLABLE_ENGINES.has(p.engine)) assert.ok(p.blockedReason, p.id + ' must explain why it cannot run');
  }
  for (const want of ['motion-swap', 'character-swap-h3', 'face-swap-h3', 'genjitsu', 'fireplace-loop', 'first-person-h3']) assert.ok(ids.has(want), want);
  const fire = list.find(p => p.id === 'fireplace-loop');
  assert.match(fire.defaultPrompt, /^Animate the supplied image as a calm ambience scene\./);
  assert.match(list.find(p => p.id === 'face-swap-h3').defaultPrompt, /Replace the face/);
});

test('photo looks: nine cards with a real example, and plain words when the model is not here', () => {
  const file = path.join(__dirname, '..', 'config', 'studio-presets.json'), raw = fs.readFileSync(file, 'utf8');
  const isEdit = m => m.name.startsWith('qwen');
  const live = sc.photoLooks(file, [{ id: 'q', name: 'qwen.safetensors', compatible: true }], isEdit);
  assert.deepEqual(live.map(l => l.name), ['Toy in a box', 'Building blocks', '3D cartoon', 'Clay film', 'Anime', 'Comic book', 'Movie poster', '90s flash photo', 'Instant photo']);
  const { editInstruction } = require('../local-models/graphs.cjs');
  for (const l of live) {
    assert.equal(l.status, 'live'); assert.equal(l.modelId, 'q'); assert.deepEqual(l.inputs, ['image']);
    // No example is shipped for the building blocks: the result looks like one brand's toy figure.
    if (l.id === 'look-building-blocks') assert.equal(l.exampleUrl, null);
    else {
      for (const u of [l.exampleUrl, l.beforeUrl]) assert.ok(fs.statSync(require('node:url').fileURLToPath(u)).size > 10000, l.id);
      assert.match(l.exampleLabel, /made-up person/);
    }
    assert.ok(!/[\u2013\u2014]/.test(l.name + l.description + (l.tips || '')), l.id);
    assert.equal(editInstruction(l.instruction, { exact: true }), l.instruction);
  }
  const poster = live.find(l => l.titleText);
  assert.equal(poster.name, 'Movie poster'); assert.ok(poster.instruction.includes('"' + poster.titleText + '"'));
  assert.match(live[1].tips, /drop what the person is holding/);
  const none = sc.photoLooks(file, CATALOG, isEdit);
  assert.ok(none.every(l => l.status === 'blocked' && !l.modelId && l.needs === 'Qwen-Image 2.1, and it is not on this PC. Look in Models.'));
  assert.match(sc.photoLooks(file, [{ id: 'q', name: 'qwen.safetensors', compatible: false }], isEdit)[0].needs, /not ready on this PC/);
  assert.deepEqual(sc.photoLooks('no-such-file.json', [], isEdit), []);
  assert.ok(!/vault|KB \d/i.test(raw), 'no private note is named');
});

test('presetExample resolves newest glob match to a file URL; none -> nulls', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccpre-'));
  const a = path.join(dir, 'swap_1.mp4'), b = path.join(dir, 'swap_2.mp4');
  fs.writeFileSync(a, 'x'); fs.writeFileSync(b, 'y');
  const later = new Date(Date.now() + 5000); fs.utimesSync(a, later, later);
  const ex = sc.presetExample({ exampleGlob: [dir.replace(/\\/g, '/') + '/swap_*.mp4'] });
  assert.equal(ex.exampleKind, 'video');
  assert.ok(ex.exampleUrl.startsWith('file:///') && ex.exampleUrl.endsWith('swap_1.mp4'));
  assert.deepEqual(sc.presetExample({ exampleGlob: [dir.replace(/\\/g, '/') + '/none_*.mp4'] }), { examplePath: null, exampleKind: null, exampleUrl: null });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('sanitizeUserPreset keeps only safe fields and rejects uncallable engines', () => {
  const p = sc.sanitizeUserPreset({ id: 'my one!', name: ' Night walk ', model: 'sample_pov_minimaxh3.safetensors', engine: 'h3', inputs: ['prompt', 'evil'], optional: ['image', 'x'], defaultPrompt: 'smpov walk', settings: { aspectRatio: '9:16', duration: 5, steps: 999 } });
  assert.equal(p.id, 'user-myone'); assert.equal(p.name, 'Night walk'); assert.equal(p.category, 'My presets');
  assert.deepEqual(p.inputs, ['prompt']); assert.deepEqual(p.optional, ['image']); assert.deepEqual(p.settings, { aspectRatio: '9:16', duration: 5 });
  assert.throws(() => sc.sanitizeUserPreset({ name: 'x', model: 'm', engine: 'ripple' }), /engine/);
  assert.throws(() => sc.sanitizeUserPreset({ model: 'm', engine: 'h3' }), /name/);
});

test('newestOutputFor never picks a run with a sexual prompt as a card example', () => {
  const { newestOutputFor, safePrompt } = require('../studio-cards.cjs');
  const gens = [
    { status: 'success', modelName: 'm.safetensors', ts: 2, prompt: 'Knights Templar sexy female with a claymore', media: [{ filename: 'a.mp4', type: 'video' }] },
    { status: 'success', modelName: 'm.safetensors', ts: 1, prompt: 'A red fox in the snow', media: [{ filename: 'b.png', type: 'image' }] },
  ];
  assert.strictEqual(newestOutputFor('m.safetensors', gens).filename, 'b.png');
  assert.strictEqual(safePrompt('Butterfly in a garden'), true);
  assert.strictEqual(safePrompt('nude portrait'), false);
});

test('a preset shows its own verified creator example, and never one from another file or version', () => {
  assert.ok(!sc.loadPresetsFile(path.join(__dirname, '..', 'config', 'studio-presets.json')).some(p => p.previewRecordId), 'the shipped presets point at no creator\'s file');
  const presets = require('./fixtures/own-models.cjs').effects();
  const withId = presets.filter(p => p.previewRecordId);
  assert.deepEqual(withId.map(p => p.id).sort(), ['first-person-h3', 'genjitsu']);
  const doc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'templates.json'), 'utf8'));
  assert.ok(!JSON.stringify(doc.templates).includes('civitai:'));
  const p = withId.find(x => x.id === 'first-person-h3');
  const [, sha, version, content] = p.previewRecordId.split(':');
  const media = { type: 'video', url: 'http://127.0.0.1:1/a.mp4', contentSha256: content, versionId: Number(version) };
  const model = { name: p.model, previewSource: 'Civitai, by file hash', previewProvenance: { sha256: sha, versionId: Number(version) }, previewMedia: [{ type: 'image', url: 'http://127.0.0.1:1/other.jpg', contentSha256: 'f'.repeat(64), versionId: Number(version) }, media] };
  assert.deepEqual(sc.presetPreview(p, model), { examplePath: null, exampleKind: 'video', exampleUrl: media.url, exampleSource: 'model-preview', exampleLabel: 'Civitai, by file hash' });
  // Not served (hidden by the preview setting or not cached), another file, another version, another model: nothing.
  assert.equal(sc.presetPreview(p, { ...model, previewMedia: [model.previewMedia[0]] }), null);
  assert.equal(sc.presetPreview(p, { ...model, previewMedia: [{ ...media, url: undefined }] }), null);
  assert.equal(sc.presetPreview(p, { ...model, previewProvenance: { sha256: 'a'.repeat(64), versionId: Number(version) } }), null);
  assert.equal(sc.presetPreview(p, { ...model, previewProvenance: { sha256: sha, versionId: 1 } }), null);
  assert.equal(sc.presetPreview(p, { ...model, name: 'other.safetensors' }), null);
  assert.equal(sc.presetPreview({ ...p, previewRecordId: 'civitai:nope' }, model), null);
  assert.equal(sc.presetPreview(presets.find(x => !x.previewRecordId), model), null);
});
