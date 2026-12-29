'use strict';
// Slice 8: Create tasks are template DATA and their runnable/unusable state comes from the real
// capability registry (capabilities.cjs over config/capabilities.json), not from a list in code.
// The ship pass cut four task templates that repeated a Create card (music, upscale,
// lyric card). They live on as test fixtures (tests/fixtures/task-templates.json) so the engine
// keeps its coverage; the shipped document is checked on its own below.
// Owned scratch files only; no GPU, network, user data or real dispatch.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const C = require('../capabilities.cjs');
const store = require('../template-store.cjs');
const { createTemplateLauncher, taskAdapter } = require('../template-launch.cjs');
const { RECIPES } = require('../recipes.cjs');
const presets = require('../config/studio-presets.json').presets;
const RAW = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'capabilities.json'), 'utf8'));

function registry(mutate = null, { recipeHandler = true } = {}) {
  const data = structuredClone(RAW);
  if (mutate) mutate(data);
  const r = C.createRegistry({ data });
  if (recipeHandler && data.capabilities.some(c => c.id === 'recipe.run')) r.register('recipe.run', async () => ({ ok: true }));
  return r;
}
const FIXTURES = require('./fixtures/task-templates.json').templates;
/** The shipped document plus the fixture task templates. */
const { fullDocument } = require('./fixtures/template-doc.cjs');
function launcher(caps, { assets = { get: () => null }, document = null, shippedOnly = false } = {}) {
  const calls = { generate: 0, invoke: 0 };
  const bridge = { catalog: () => [], studioEngineFor: () => 'image', preflight: async () => ({ ok: true }), generate: async () => { calls.generate++; return { ok: true }; } };
  const wrapped = { ...caps, list: () => caps.list(), authorize: (...a) => caps.authorize(...a), invoke: async (...a) => { calls.invoke++; return caps.invoke(...a); } };
  const l = createTemplateLauncher({ bridge, caps: wrapped, getPresets: () => presets, assets, recipes: RECIPES,
    loadDocument: () => (document ? { ok: true, doc: document } : shippedOnly ? store.loadTemplateDocument() : { ok: true, doc: fullDocument() }) });
  return { l, calls };
}
const TASKS = ['music', 'clips', 'thumbnail', 'upscale', 'design'];
const byTask = (g, task) => g.templates.filter(t => t.task === task);

test('the shipped document no longer carries the four templates that repeated a Create card', async () => {
  const doc = store.loadTemplateDocument().doc;
  const ids = doc.templates.map(t => t.id || t.extends);
  for (const gone of FIXTURES.map(t => t.id || t.extends)) assert.ok(!ids.includes(gone), gone);
  assert.deepEqual(FIXTURES.map(t => t.id || t.extends).sort(), ['recipe:long-to-shorts', 'tpl:lyric-motion-card', 'tpl:song-from-style', 'tpl:thumbnail-from-frame', 'tpl:upscale-media']);
  // Stage 3: the four preset overlays, the Clips recipe card and the thumbnail card left too. Nothing bundled is left.
  assert.deepEqual(doc.templates, []);
  const g = await launcher(registry(), { shippedOnly: true }).l.gallery();
  assert.equal(g.ok, true);
  for (const task of ['music', 'upscale', 'design', 'clips', 'thumbnail', 'image', 'video']) assert.equal(byTask(g, task).length, 0, task + ' has no template card');
  // The gallery shows only what the owner imports; the recipes themselves stay in the registry for the Recipes row.
  assert.deepEqual(g.templates, []);
  assert.ok(RECIPES.some(r => r.id === 'long-to-shorts'));
});

test('the gallery lists every task from template data, runnable exactly when the real registry says so', async () => {
  const caps = registry();
  const { l, calls } = launcher(caps);
  const g = await l.gallery();
  assert.equal(g.ok, true);
  const list = caps.list();
  for (const task of TASKS) {
    const ts = byTask(g, task);
    assert.ok(ts.length >= 1, `${task} is listed`);
    for (const t of ts) {
      const expected = taskAdapter(t, list);
      assert.equal(t.mode, expected.mode, t.id);
      assert.equal(t.ready, expected.runnable, t.id);
      assert.deepEqual(t.action, expected.action, t.id);
      if (t.ready) assert.equal(t.action.trigger, 'click');
    }
  }
  assert.equal(calls.generate, 0); assert.equal(calls.invoke, 0, 'listing never runs anything');
});

test('changing the registry (not code) flips a task between runnable and unusable', async () => {
  // Registry without upscale.media: the Upscale template becomes unusable with an honest reason.
  let g = await launcher(registry(d => { d.capabilities = d.capabilities.filter(c => c.id !== 'upscale.media'); })).l.gallery();
  let t = g.templates.find(x => x.id === 'tpl:upscale-media');
  assert.equal(t.ready, false); assert.equal(t.action, null);
  assert.ok(t.issues.some(i => i.code === 'CAPABILITY_NOT_REGISTERED' || i.code === 'UNKNOWN_CAPABILITY'));
  // Music with no bridge and no handler: unusable, never presented as runnable.
  g = await launcher(registry(d => { d.capabilities.find(c => c.id === 'music.make').bridge = null; })).l.gallery();
  t = g.templates.find(x => x.id === 'tpl:song-from-style');
  assert.equal(t.ready, false); assert.ok(t.issues.some(i => i.code === 'NO_RUNNABLE_BRIDGE'));
  // A capability that gains an outbound effect is no longer a creation task.
  g = await launcher(registry(d => { d.capabilities.find(c => c.id === 'thumb.make').effects.push('upload'); })).l.gallery();
  t = g.templates.find(x => x.id === 'tpl:thumbnail-from-frame');
  assert.equal(t.ready, false); assert.ok(t.issues.some(i => i.code === 'SEPARATE_APPROVAL_REQUIRED'));
  // No recipe handler registered in this session: the recipe-backed Clips template is unusable.
  g = await launcher(registry(null, { recipeHandler: false })).l.gallery();
  for (const id of ['recipe:long-to-shorts']) {
    t = g.templates.find(x => x.id === id);
    assert.equal(t.ready, false, id); assert.ok(t.issues.some(i => i.code === 'HANDLER_UNAVAILABLE'), id);
  }
  // With the handler registered they are runnable through the existing recipe launcher (a click, then its own Start).
  g = await launcher(registry()).l.gallery();
  t = g.templates.find(x => x.id === 'recipe:long-to-shorts');
  assert.equal(t.ready, true); assert.deepEqual(t.action, { kind: 'open-recipe', templateId: t.id, recipeId: 'long-to-shorts', capabilityId: 'recipe.run', trigger: 'click' });
  // The Fireplace maker was removed: no fireplace template is listed.
  assert.ok(!g.templates.some(x => /fireplace/.test(x.id)));
});

test('an outbound capability can never become a template action (approval stays separate and click-only)', async () => {
  const doc = fullDocument();
  doc.templates.push({ id: 'tpl:schedule-posts', name: 'Schedule', task: 'research', summary: 'unit', target: { capabilityId: 'post.schedule' }, requiredInputs: [{ name: 'drafts', type: 'drafts', ask: true }], preview: { recordId: null, reason: 'unit' } });
  const { l, calls } = launcher(registry(), { document: doc });
  const t = (await l.gallery()).templates.find(x => x.id === 'tpl:schedule-posts');
  assert.equal(t.ready, false); assert.equal(t.action, null);
  assert.ok(t.issues.some(i => i.code === 'SEPARATE_APPROVAL_REQUIRED'));
  assert.equal((await l.preflight({ templateId: 'tpl:schedule-posts' })).ok, false);
  assert.equal(calls.invoke, 0); assert.equal(calls.generate, 0);
});

test('source/input mismatch is blocked before anything is queued; a matching source is verified by bytes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-adapters-'));
  try {
    const png = path.join(dir, 'still.png'); fs.writeFileSync(png, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(32)]));
    const fake = path.join(dir, 'fake.png'); fs.writeFileSync(fake, 'not an image at all, just text');
    const song = path.join(dir, 'song.mp3'); fs.writeFileSync(song, Buffer.concat([Buffer.from('ID3'), Buffer.alloc(32)]));
    const lib = { a_png: { id: 'a_png', type: 'image', file: png }, a_fake: { id: 'a_fake', type: 'image', file: fake }, a_song: { id: 'a_song', type: 'audio', file: song } };
    const { l, calls } = launcher(registry(), { assets: { get: id => lib[id] || null } });
    // Thumbnail needs a video or still: a song is refused.
    let r = await l.preflight({ templateId: 'tpl:thumbnail-from-frame', sourceAssetIds: { asset: 'a_song' } });
    assert.equal(r.ok, false); assert.ok(r.issues.some(i => i.code === 'SOURCE_MISMATCH'));
    // An "image" whose bytes are not an image is refused.
    r = await l.preflight({ templateId: 'tpl:upscale-media', sourceAssetIds: { media: 'a_fake' } });
    assert.equal(r.ok, false); assert.ok(r.issues.some(i => i.code === 'SOURCE_MISMATCH'));
    // A source for an input the task does not have is refused.
    r = await l.preflight({ templateId: 'tpl:song-from-style', sourceAssetIds: { video: 'a_png' } });
    assert.equal(r.ok, false); assert.ok(r.issues.some(i => i.code === 'SOURCE_INPUT_MISMATCH'));
    // Typed edits are checked against the capability input types.
    r = await l.preflight({ templateId: 'tpl:upscale-media', values: { scale: 'four' } });
    assert.equal(r.ok, false); assert.ok(r.issues.some(i => i.code === 'INPUT_TYPE'));
    // A real image passes; the handoff carries the asset id, never bytes or paths.
    r = await l.preflight({ templateId: 'tpl:upscale-media', sourceAssetIds: { media: 'a_png' }, values: { scale: 2 } });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(r.handoff.sources, { media: { assetId: 'a_png', type: 'image' } });
    assert.equal(r.handoff.page, 'upscale'); assert.deepEqual(r.handoff.pending, []);
    assert.ok(!JSON.stringify(r.handoff).includes(dir.replace(/\\/g, '\\\\')), 'no file path in the handoff');
    // Without a selection the Pick step is the workspace: ok, with the pending input named.
    r = await l.preflight({ templateId: 'tpl:thumbnail-from-frame' });
    assert.equal(r.ok, true); assert.deepEqual(r.handoff.pending, ['asset']);
    // Launch never generates or invokes for a task template: the workspace owns Generate.
    r = await l.launch({ templateId: 'tpl:upscale-media', sourceAssetIds: { media: 'a_png' } });
    assert.equal(r.ok, false); assert.equal(calls.generate, 0); assert.equal(calls.invoke, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('no duplicate engines: each task maps to one existing capability and no template invents a bridge', async () => {
  const doc = fullDocument();
  const caps = new Map(RAW.capabilities.map(c => [c.id, c]));
  const recipeIds = new Set(RECIPES.map(r => r.id));
  const taskTargets = new Map();
  for (const e of doc.templates) {
    if (!['music', 'thumbnail', 'upscale', 'design'].includes(e.task)) continue;
    const capId = e.target?.capabilityId;
    assert.ok(caps.has(capId), `${e.id} targets a registered capability`);
    assert.ok(!e.target.engineId && !e.target.modelName, `${e.id} does not name a second engine`);
    if (taskTargets.has(e.task)) assert.equal(taskTargets.get(e.task), capId, `${e.task} has one engine`);
    taskTargets.set(e.task, capId);
  }
  for (const e of doc.templates.filter(x => x.extends && x.extends.startsWith('recipe:'))) assert.ok(recipeIds.has(e.extends.slice(7)));
  // Registry-level: one capability per bridge for the creation tasks (no parallel engine registered twice).
  const bridges = RAW.capabilities.filter(c => ['music.make', 'thumb.make', 'upscale.media', 'hyperframes.render', 'clips.findMoments'].includes(c.id)).map(c => c.bridge);
  assert.equal(new Set(bridges).size, bridges.length);
  // Every template's preview declares an honest reason instead of borrowed media.
  for (const e of doc.templates.filter(x => ['music', 'thumbnail', 'upscale', 'design'].includes(x.task))) {
    assert.equal(e.preview.recordId, null); assert.ok(e.preview.reason.length > 10);
  }
});
