'use strict';
// Model presets: data coverage, resolution order, LoRA family matching, prompt-style
// warnings, trigger swaps and every image graph validated against a real ComfyUI
// /object_info capture (tests/fixtures/comfy-object-info-image.json).
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const presets = require('../model-presets.cjs');
const { buildGenerateWorkflow } = require('../local-models.cjs');

const shipped = presets.load(path.join(__dirname, '..', 'config', 'model-presets.json'));
const doc = require('./fixtures/own-models.cjs').mergedDoc(); // the shipped file with made-up community models on top
const info = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'comfy-object-info-image.json'), 'utf8'));
const SAMPLERS = info.KSampler.input.required.sampler_name[0];
const SCHEDULERS = info.KSampler.input.required.scheduler[0];
const PAINT = 'sample_paint_krea2.safetensors';
const INK = 'sample_ink_anima.safetensors';
const MIX = 'sample_mix_krea2_int8.safetensors';
const DRAWN = 'sample_base_anima.safetensors';
const PLAIN = 'sample_base_krea2_fp8.safetensors';
const TURBO = 'krea2_turbo_fp8_scaled.safetensors';

test('every preset value is confirmed by a source or marked unverified', () => {
  const fields = ['sampler', 'scheduler', 'steps', 'cfg', 'width', 'height', 'negative', 'loraStrength', 'triggerWords', 'textEncoder', 'vae', 'loader'];
  let n = 0;
  for (const [file, p] of Object.entries(shipped.models)) {
    n++;
    assert.ok(p.role, file);
    for (const f of fields) {
      if (!(f in p)) continue;
      if (p[f] === 'unverified') assert.ok(p.unverified.includes(f), `${file} ${f} unverified but not listed`);
      else if (p[f] !== null || f !== 'negative') assert.ok(p.sources[f], `${file} ${f}=${JSON.stringify(p[f])} has no source`);
    }
    if (typeof p.sampler === 'string' && p.sampler !== 'unverified') assert.ok(SAMPLERS.includes(p.sampler), `${file} sampler ${p.sampler}`);
    if (typeof p.scheduler === 'string' && p.scheduler !== 'unverified') assert.ok(SCHEDULERS.includes(p.scheduler), `${file} scheduler ${p.scheduler}`);
    assert.strictEqual(p.verified, p.unverified.length === 0, file);
  }
  assert.ok(n >= 40, `only ${n} models`);
});

test('family wiring matches ComfyUI official templates', () => {
  assert.deepStrictEqual(doc.families.krea2.textEncoder, { name: 'qwen3vl_4b_fp8_scaled.safetensors', clipType: 'krea2' });
  assert.deepStrictEqual(doc.families.anima.textEncoder, { name: 'qwen_3_06b_base.safetensors', clipType: 'stable_diffusion' });
  assert.strictEqual(doc.families.anima.vae, 'qwen_image_vae.safetensors');
  assert.strictEqual(doc.families.sd15.loader, 'CheckpointLoaderSimple');
  assert.strictEqual(doc.families.krea2.loader, 'UNETLoader');
  const te = doc.models['qwen_3_06b_base.safetensors'];
  assert.strictEqual(te.role, 'support');
  assert.strictEqual(te.loader, 'CLIPLoader');
});

test('resolve: LoRA preset, then base, then family, then you', () => {
  const r = presets.resolve({ lora: PAINT, base: MIX }, doc);
  assert.strictEqual(r.family, 'krea2');
  assert.deepStrictEqual([r.sampler, r.scheduler, r.steps, r.cfg, r.loraStrength], ['euler', 'simple', 8, 1, 0.9]);
  assert.strictEqual(r.promptPrefix, 'samplepaint, paint style');
  assert.strictEqual(r.negative, null);
  const a = presets.resolve({ lora: INK, base: DRAWN }, doc);
  assert.strictEqual(a.sampler, 'euler_ancestral');
  assert.strictEqual(a.from.sampler, 'lora preset');
  assert.strictEqual(a.scheduler, 'simple');
  assert.strictEqual(a.from.scheduler, 'base model preset');
  assert.strictEqual(a.textEncoder.clipType, 'stable_diffusion');
  assert.strictEqual(a.promptPrefix, '@sampleink');
  const u = presets.resolve({ base: PLAIN }, doc);
  assert.deepStrictEqual([u.steps, u.cfg, u.sampler, u.scheduler], [8, 1, 'euler', 'simple']);
  assert.match(u.from.steps, /family/);
  const o = presets.resolve({ lora: PAINT, base: MIX, overrides: { steps: 12, cfg: 1.5 } }, doc);
  assert.deepStrictEqual([o.steps, o.cfg, o.from.steps], [12, 1.5, 'you']);
});

test('LoRAs only run on their own family', () => {
  assert.strictEqual(presets.loraBaseMismatch(PAINT, PLAIN, doc), null);
  assert.match(presets.loraBaseMismatch(PAINT, DRAWN, doc), /Krea 2 LoRA .* Anima model/);
  assert.match(presets.loraBaseMismatch(INK, MIX, doc), /Anima LoRA/);
  assert.deepStrictEqual([...doc.models[PAINT].compatibleBases].sort(), [MIX, TURBO, PLAIN].sort());
});

test('Krea 2 Turbo is the default base only for LoRAs whose creators used it', () => {
  const turboLoras = [PAINT, 'sample_house_krea2.safetensors', 'sample_portrait_krea2.safetensors', 'sample_soft_krea2.safetensors', 'sample_creature_krea2.safetensors', 'sample_drama_krea2.safetensors'];
  for (const f of turboLoras) {
    assert.strictEqual(doc.models[f].preferredBase, TURBO, f);
    assert.strictEqual(doc.models[f].compatibleBases[0], TURBO, f);
    assert.match(doc.models[f].sources.preferredBase, /creator examples ran on Krea 2 Turbo/);
  }
  for (const f of ['sample_cartoon_krea2.safetensors', 'sample_fantasy Krea-2.safetensors', 'sample_fashion_krea2.safetensors']) assert.strictEqual(doc.models[f].preferredBase, MIX, f);
  // The official base carries the official template's own settings, and creator values still win on the LoRA.
  const t = doc.models[TURBO];
  assert.deepStrictEqual([t.role, t.family, t.loader, t.sampler, t.scheduler, t.steps, t.cfg, t.width, t.height], ['base', 'krea2', 'UNETLoader', 'euler', 'simple', 8, 1, 1024, 1024]);
  const r = presets.resolve({ lora: 'sample_soft_krea2.safetensors', base: TURBO }, doc);
  assert.deepStrictEqual([r.sampler, r.steps, r.cfg], ['er_sde', 8, 1]);
  assert.strictEqual(presets.loraBaseMismatch(PAINT, TURBO, doc), null);
});

test('a base file with no preset entry resolves from its family instead of throwing', () => {
  const r = presets.resolve({ lora: null, base: 'krea2_new_unlisted.safetensors', catalogBase: '' }, doc);
  assert.strictEqual(r.family, 'krea2');
  assert.strictEqual(r.loader, 'UNETLoader');
});

test('prompt-style conflict warning', () => {
  const p = 'A photorealistic close-up of a German Shepherd, 85mm lens, sharp focus';
  const w = presets.styleConflict(p, doc.models[PAINT].style, doc);
  assert.ok(w && w.words.includes('photorealistic') && w.words.includes('85mm'), JSON.stringify(w));
  assert.ok(presets.styleConflict(p, 'anime', doc));
  assert.strictEqual(presets.styleConflict('a painted fox in a forest', 'anime', doc), null);
  assert.ok(presets.styleConflict('anime girl, cel shading', 'photo', doc));
});

test('trigger words go to the front and swap when the model changes', () => {
  let t = presets.applyTrigger('a dog in a forest', '', 'samplepaint, paint style');
  assert.strictEqual(t, 'samplepaint, paint style, a dog in a forest');
  t = presets.applyTrigger(t, 'samplepaint, paint style', '@sampleink');
  assert.strictEqual(t, '@sampleink, a dog in a forest');
  assert.strictEqual(presets.applyTrigger(t, '@sampleink', ''), 'a dog in a forest');
  assert.strictEqual(presets.applyTrigger('samplepaint, paint style, x', '', 'samplepaint, paint style'), 'samplepaint, paint style, x');
});

function graphFor(lora, base, extra = {}) {
  const r = presets.resolve({ lora, base }, doc);
  const engine = r.family === 'krea2' || r.family === 'anima' ? r.family : null;
  return buildGenerateWorkflow({ ckptName: base, loraName: lora, prompt: 'x', size: 1024, width: r.width || 1024, height: r.height || 1024, engine,
    clipName: r.textEncoder && r.textEncoder.name, vaeName: r.vae, settings: { ...r, clipType: r.textEncoder && r.textEncoder.clipType, seed: 1980957896 }, ...extra });
}

test('Studio image graphs pass ComfyUI /object_info validation', () => {
  for (const [lora, base] of [[PAINT, MIX], [PAINT, PLAIN], [INK, DRAWN], [null, PLAIN], [null, DRAWN], [null, 'sample_photo_sd15.safetensors'], [null, 'sample_realistic_sd15.safetensors'], ['sample_girl_illustrious.safetensors', 'sample_base_illustrious.safetensors']]) {
    const wf = graphFor(lora, base);
    assert.deepStrictEqual(presets.validateWorkflow(wf, info), [], `${lora} on ${base}`);
    assert.strictEqual(wf['7'].inputs.seed, 1980957896);
  }
  const k = graphFor(PAINT, MIX);
  assert.strictEqual(k['1'].class_type, 'UNETLoader');
  assert.strictEqual(k['10'].inputs.type, 'krea2');
  assert.strictEqual(k['2'].inputs.strength_model, 0.9);
  const a = graphFor(INK, DRAWN);
  assert.strictEqual(a['10'].inputs.clip_name, 'qwen_3_06b_base.safetensors');
  assert.strictEqual(a['10'].inputs.type, 'stable_diffusion');
  const j = graphFor(null, 'sample_photo_sd15.safetensors');
  assert.strictEqual(j['1'].class_type, 'CheckpointLoaderSimple');
  assert.deepStrictEqual([j['7'].inputs.sampler_name, j['7'].inputs.scheduler, j['7'].inputs.steps, j['7'].inputs.cfg], ['dpmpp_2m', 'karras', 35, 7]);
});

test('the missing picture failure is caught before queueing (empty LoadImage)', () => {
  // Root cause of 'Prompt outputs failed validation' on 2026-10-18: LoadImage got no image name.
  const bad = graphFor(null, PLAIN);
  bad['5'] = { class_type: 'LoadImage', inputs: { image: undefined } };
  assert.match(presets.validateWorkflow(bad, info).join(' '), /LoadImage: missing required input image/);
  // Fixed path: the upload name (string) reaches LoadImage and validates.
  const good = graphFor(INK, DRAWN, { uploaded: 'studio-ref-test.png', width: undefined, height: undefined });
  assert.deepStrictEqual(presets.validateWorkflow(good, info), []);
  // A text encoder routed into CheckpointLoaderSimple is rejected by the same check.
  const enc = { '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'qwen_3_06b_base.safetensors' } } };
  assert.match(presets.validateWorkflow(enc, info).join(' '), /ckpt_name 'qwen_3_06b_base.safetensors' is not one of/);
});

test('the change-a-picture graph passes, and a picture uploaded just now is not refused', () => {
  const { qwenEditWorkflow } = require('../local-models/graphs.cjs');
  // As ComfyUI 0.45 lists them (2026-12-23), without the tooltips.
  const live = { ...info,
    UNETLoader: { input: { required: { unet_name: [['qwen_image_21_bf16.safetensors']], weight_dtype: [['default']] } } },
    CLIPLoader: { input: { required: { clip_name: [['qwen3vl_8b.safetensors']], type: [['qwen_image']] } } },
    VAELoader: { input: { required: { vae_name: [['qwen_image_2.1_vae_bf16.safetensors']] } } },
    QwenImage21Cache: { input: { required: { model: ['MODEL', {}], device: ['COMBO', { options: ['auto', 'gpu', 'cpu', 'off'] }], dtype: ['COMBO', { options: ['default', 'int8', 'int4'] }] } } },
    TextEncodeQwenImage21: { input: { required: { clip: ['CLIP', {}], prompt: ['STRING', { multiline: true }], negative_prompt: ['STRING', { multiline: true }], resolution: ['INT', { default: 1024, min: 0, max: 4096, step: 32 }], images: ['COMFY_AUTOGROW_V3', { template: { input: { required: { image: ['IMAGE', {}] } }, names: ['image_1', 'image_2'], min: 0 } }] }, optional: { vae: ['VAE', {}] } } },
    GetImageSize: { input: { required: { image: ['IMAGE', {}] } } },
    ComfyMathExpression: { input: { required: { expression: ['STRING', { default: 'a + b', multiline: true }], values: ['COMFY_AUTOGROW_V3', { template: { input: { required: { value: ['FLOAT,INT,BOOLEAN', {}] } }, names: ['a', 'b'], min: 1 } }] } } },
    ImageScale: { input: { required: { image: ['IMAGE', {}], upscale_method: [['nearest-exact', 'bilinear', 'area', 'bicubic', 'lanczos']], width: ['INT', { default: 512, min: 0, max: 16384, step: 1 }], height: ['INT', { default: 512, min: 0, max: 16384, step: 1 }], crop: [['disabled', 'center']] } } },
  };
  const graph = (over = {}) => qwenEditWorkflow({ unetName: 'qwen_image_21_bf16.safetensors', clipName: 'qwen3vl_8b.safetensors', vaeName: 'qwen_image_2.1_vae_bf16.safetensors', image: 'uploaded-just-now.png', instruction: 'make it night', seed: 1, ...over });
  assert.deepStrictEqual(presets.validateWorkflow(graph(), live), []);
  const none = graph(); delete none['6'].inputs['images.image_1'];
  assert.match(presets.validateWorkflow(none, live).join(' '), /missing required input images/);
  assert.match(presets.validateWorkflow(graph({ unetName: 'gone.safetensors' }), live).join(' '), /unet_name 'gone.safetensors' is not one of/);
});

test('catalog rows carry their preset (bridge wiring, real model library)', { skip: !fs.existsSync(path.join(require('../paths.cjs').MODELS_ROOT, TURBO)) }, async () => {
  const { createModelBridge } = require('../local-models.cjs');
  const bridge = createModelBridge(path.join(__dirname, '..', 'config'));
  await new Promise(r => setTimeout(r, 800));
  const rows = bridge.catalog();
  const pe = rows.find(r => r.name === TURBO);
  assert.ok(pe && pe.preset, 'the Krea 2 Turbo row has a preset');
  assert.strictEqual(pe.preset.steps, 8);
  assert.ok(!rows.find(r => r.name === 'qwen_3_06b_base.safetensors' && r.compatible), 'text encoder is never a Create model');
  bridge.close && bridge.close();
});

test('a fast model refuses a guidance that burns the picture, and a normal model keeps what you picked', () => {
  const mp = require('../model-presets.cjs');
  const krea = 'krea2_turbo_fp8_scaled.safetensors';
  const r = mp.resolve({ base: krea, overrides: { cfg: 15, steps: 15 } }, doc);
  assert.equal(r.cfg, 1); assert.equal(r.steps, 15); assert.match(r.from.cfg, /15 is too high/);
  assert.equal(mp.resolve({ base: krea, overrides: { cfg: 2 } }, doc).cfg, 2);
  assert.equal(mp.resolve({ lora: 'sample_drama_krea2.safetensors', base: krea, overrides: { cfg: 15 } }, doc).cfg, 1);
  assert.equal(mp.resolve({ base: 'sample_realistic_sd15.safetensors', overrides: { cfg: 12 } }, doc).cfg, 12);
  assert.equal(mp.resolve({ lora: 'sample_turbo_anima.safetensors', base: 'sample_base_anima.safetensors', overrides: { cfg: 5 } }, doc).cfg, 1);
});

test('SDXL has no look of its own, and a fast model gets few steps and low guidance', () => {
  const at = (catalogBase, o = {}) => presets.resolve({ base: 'thing.safetensors', catalogBase, ...o }, doc);
  assert.deepStrictEqual([at('SDXL 1.0').family, at('SDXL 1.0').style, at('SDXL 1.0').steps], ['sdxl', null, 20]);
  assert.deepStrictEqual([at('Pony').loader, at('NoobAI').family, at('SD 1.5 Hyper').width], ['CheckpointLoaderSimple', 'illustrious', 512]);
  for (const b of ['SDXL Lightning', 'SDXL Hyper', 'SDXL Turbo', 'SD 1.5 LCM', 'SD 1.5 Hyper']) {
    const r = at(b); assert.ok(r.steps <= 8 && r.cfg <= presets.FAST_CFG, b);
    assert.ok(SAMPLERS.includes(r.sampler) && SCHEDULERS.includes(r.scheduler), b);
    assert.ok(at(b, { overrides: { cfg: 7 } }).cfg <= presets.FAST_CFG, b + ': a saved guidance of 7 is not used');
  }
  assert.strictEqual(at('SDXL Lightning', { lora: 'sample_girl_illustrious.safetensors' }).cfg, 1, 'a style does not bring its slow settings to a fast model');
  const clash = (a, b) => presets.loraBaseMismatch('a.safetensors', 'b.safetensors', doc, { 'a.safetensors': a, 'b.safetensors': b });
  assert.strictEqual(clash('SDXL 1.0', 'Illustrious'), null, 'pairs that worked before still do');
  assert.match(clash('SDXL 1.0', 'SD 1.5'), /Pick a SDXL base/);
});

test('saved trigger words are used only when the preset file has none, and only the first goes in the prompt', () => {
  const row = { action: 'lora', name: 'new.safetensors', base: 'Illustrious', baseCkpt: 'main.safetensors', ckptBase: 'Illustrious', bases: ['main.safetensors', 'two.safetensors'], words: ['inkwash', 'red hat'] };
  const s = presets.summaryFor(row, doc, { installed: new Set(['main.safetensors', 'two.safetensors']) });
  assert.deepStrictEqual([s.promptPrefix, s.triggerWords, s.compatibleBases, s.preferredBase, s.baseName], ['inkwash', ['inkwash', 'red hat'], ['main.safetensors', 'two.safetensors'], 'main.safetensors', 'Illustrious']);
  const own = presets.summaryFor({ ...row, name: PAINT, base: 'Krea 2', words: ['other'] }, doc, { installed: new Set([MIX]) });
  assert.strictEqual(own.promptPrefix, 'samplepaint, paint style');
  assert.strictEqual(own.preferredBase, 'main.safetensors', 'a preferred base that is not here is not offered');
  assert.strictEqual(own.compatibleBases[0], MIX);
});

test('styles are wired to every model they fit: own base first, close kin next, a fast one last, others never', () => {
  const { wireLoras } = require('../local-models/catalog.cjs');
  const ck = (name, base) => ({ name, base, kind: 'Checkpoint / base model', action: 'generate', compatible: true });
  const rows = wireLoras([ck('fast', 'SDXL Lightning'), ck('noob', 'NoobAI'), ck('xl', 'SDXL 1.0'), ck('ill', 'Illustrious'), ...['SDXL 1.0', 'Illustrious', 'NoobAI', 'Pony'].map((b) => ({ name: 'style ' + b, base: b, kind: 'LoRA' }))]);
  const of = (b) => rows.find((r) => r.name === 'style ' + b);
  assert.deepStrictEqual([of('SDXL 1.0').baseCkpt, of('SDXL 1.0').bases], ['xl', ['xl', 'fast']]);
  assert.deepStrictEqual([of('Illustrious').baseCkpt, of('Illustrious').bases], ['ill', ['ill', 'noob']]);
  assert.strictEqual(of('NoobAI').baseCkpt, 'noob');
  assert.strictEqual(of('Pony').compatible, false);
});
