'use strict';
// Where a model's age comes from (civitai-cache publishedDate, enrichment, store) and which model an entry really runs on.
// Mock replies only: nothing is asked online.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { publishedDate } = require('../civitai-cache.cjs');
const { enrichCivitai } = require('../civitai-enrichment.cjs');
const { creatorPreview } = require('../creator-previews.cjs');
const { mapModel } = require('../civitai-store.cjs');
const { dropDeadEnds, runsOnFor, videoEngineFor } = require('../local-models/routing.cjs');
const G = require('../local-models/graphs.cjs');
const AGES = require('../config/model-ages.json');
const NOW = Date.parse('2026-12-27T12:00:00Z');

test('a publish day is kept only when it can be the real one', () => {
  assert.equal(publishedDate({ publishedAt: '2026-10-05T10:00:00Z' }, NOW), '2026-10-05T10:00:00.000Z');
  for (const v of [undefined, {}, { publishedAt: null }, { publishedAt: 'soon' }, { publishedAt: '2030-01-01' }, { publishedAt: '1970-01-01' }]) assert.equal(publishedDate(v, NOW), '');
  // Pony V6: posted again in 2026, but its file was scanned in January 2024.
  assert.equal(publishedDate({ publishedAt: '2026-04-29T20:17:54Z', files: [{ scannedAt: '2024-01-12T23:21:01Z' }] }, NOW), '');
  assert.equal(publishedDate({ publishedAt: '2026-04-29T20:17:54Z', createdAt: '2024-01-08T00:00:00Z' }, NOW), '');
  assert.ok(publishedDate({ publishedAt: '2024-08-02T00:00:00Z', files: [{ scannedAt: '2025-01-02T00:00:00Z' }] }, NOW), 'a later scan is normal');
});

test('the lookup keeps the publish day, an old record gets it at its next refresh, and a removed page does not lose it', async (t) => {
  const browser = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'model-age-')));
  t.after(() => fs.rmSync(browser, { recursive: true, force: true }));
  const sha = 'c'.repeat(64), file = path.join(browser, 'm.safetensors');
  fs.writeFileSync(file, 'x');
  const st = fs.statSync(file);
  fs.writeFileSync(path.join(browser, 'sha256-index.json'), JSON.stringify({ [path.resolve(file).toLowerCase()]: { sha256: sha, size: st.size, mtimeMs: Math.round(st.mtimeMs) } }));
  const version = { id: 2, modelId: 1, name: 'v', baseModel: 'Krea 2', files: [{ hashes: { SHA256: sha } }], images: [] };
  let calls = 0, fail = 0;
  const client = { now: () => NOW, media: async () => { throw Error('no media'); }, get: async (u) => { calls++; if (fail) throw Object.assign(Error('gone'), { status: fail }); return u.includes('by-hash') ? version : { id: 1, name: 'M', modelVersions: [version] }; } };
  const run = (o) => enrichCivitai({ browser, file, sha256: sha, client, ...o });
  assert.equal((await run()).publishedAt, undefined);
  version.publishedAt = '2026-10-05T10:00:00Z';
  const before = calls;
  await run();
  assert.equal(calls, before, 'nothing is asked again before the record is due');
  assert.equal((await run({ ttlMs: 0 })).publishedAt, '2026-10-05T10:00:00.000Z');
  assert.equal(creatorPreview(file, st, browser).publishedAt, '2026-10-05T10:00:00.000Z');
  fail = 404;
  assert.equal((await run({ force: true })).publishedAt, '2026-10-05T10:00:00.000Z');
});

test('the Civitai list carries the publish day of each version', () => {
  const m = mapModel({ id: 1, name: 'A', type: 'LORA', modelVersions: [{ id: 2, name: 'v', baseModel: 'Krea 2', publishedAt: '2026-10-05T10:00:00Z', files: [] }, { id: 3, name: 'w', files: [] }] });
  assert.deepEqual(m.versions.map(v => v.publishedAt), ['2026-10-05T10:00:00.000Z', '']);
});

test('the named model is the one the engine loads', () => {
  const on = (name, action, more) => runsOnFor({ name, action, compatible: true, ...more });
  // Whatever model an H3 add-on was matched with, the graph opens MiniMax H3 itself.
  assert.equal(on('sample_pov_minimaxh3.safetensors', 'lora-load', { base: 'MiniMax H3', baseCkpt: 'sample_full_minimaxh3.safetensors' }).family, 'minimax-h3');
  const wf = G.h3VideoWorkflow({ prompt: 'x', width: 64, height: 64, length: 9, styleLora: 'sample_pov_minimaxh3.safetensors' });
  assert.equal(wf['1'].inputs.unet_name, G.H3_BASE_UNET);
  assert.equal(wf['3'].inputs.lora_name, 'sample_pov_minimaxh3.safetensors');
  assert.equal(on('sample_full_minimaxh3.safetensors', 'load', { base: 'MiniMax H3' }), undefined, 'a full model runs itself');
  assert.deepEqual(on('vdn-minimax-h3', 'load', { base: 'MiniMax H3', runsAs: G.H3_BASE_UNET }), { family: 'minimax-h3', label: 'MiniMax H3', notLoaded: true });
  // A Wan 2.1 entry opens VACE, and nothing of the picked file.
  const vace = G.wanVaceVideoWorkflow({ prompt: 'x', width: 64, height: 64, length: 9 });
  assert.equal(vace['1'].inputs.unet_name, G.WAN_VACE_UNET);
  assert.ok(!Object.values(vace).some(n => /Lora/.test(n.class_type)));
  assert.deepEqual(on('wan2.1_t2v_14B_fp16.safetensors', 'load'), { family: 'wan-2.1-vace', label: 'Wan 2.1 VACE', notLoaded: true });
  // SCAIL 2 has no graph here. It is not offered, and VACE is not run under its name.
  for (const [name, action] of [['wan2.1_14B_SCAIL_2_fp16.safetensors', 'load'], ['wan2.1_SCAIL_2_DPO_lora_bf16.safetensors', 'lora-load']]) {
    const m = { name, action, base: 'Wan 2.1', compatible: true };
    assert.equal(videoEngineFor(m), null); assert.equal(runsOnFor(m), undefined);
    const off = dropDeadEnds(m); assert.equal(off.compatible, false); assert.match(off.blocker, /does not know how to run this model yet/);
  }
  assert.equal(on(G.WAN_VACE_UNET, 'load'), undefined);
  assert.equal(on(G.WAN22_RELIGHT_LORA, 'lora-load').family, 'wan-2.2-animate');
  assert.equal(on('x.safetensors', 'lora', { base: 'Krea 2' }), undefined, 'a picture style runs on the model you picked');
  assert.equal(runsOnFor({ name: 'sample_pov_minimaxh3.safetensors', action: 'lora-load', compatible: false }), undefined);
  const ids = new Set(AGES.families.map(f => f.id));
  for (const id of ['minimax-h3', 'wan-2.2-animate', 'wan-2.1-vace']) assert.ok(ids.has(id), id);
});
