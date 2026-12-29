const test = require('node:test');
const assert = require('node:assert');
// An empty data folder: the owner's own model-presets.json renames models, and must not decide these tests.
process.env.CC_DATA_DIR = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'ms-'));
const { settleStatus, buildGenerateWorkflow, inferBaseFromName } = require('../local-models.cjs');

test('settleStatus: OpenVDN H3 repo runs through the ComfyUI H3 engine', () => {
  const [m] = settleStatus([{ name: 'vdn-minimax-h3', compatible: false, blocker: 'Requires its own compatible local runner or architecture-specific workflow.' }]);
  assert.equal(m.status, 'ready'); assert.equal(m.compatible, true); assert.equal(m.action, 'load');
  assert.equal(m.runsAs, 'minimax_h3_ref2va_pruned_int8_convrot.safetensors'); assert.equal(m.blocker, undefined);
});

test('settleStatus: no entry is left in a vague setup state', () => {
  const out = settleStatus([
    { name: 'minimaxH3_sample_camera.json', role: 'workflow', compatible: false },
    { name: 'minimax_h3_video_vae_fp16.safetensors', role: 'dependency', compatible: false },
    { name: 'sample texture zib v2.safetensors', compatible: false },
    { name: 'mystery.bin', compatible: false, blocker: 'x' },
  ]);
  assert.deepEqual(out.map(m => m.status), ['part', 'part', 'unusable', 'unusable']);
  assert.equal(out[0].partOf, 'MiniMax H3');
  for (const m of out) assert.ok(!/setup needed/i.test(m.blocker || ''));
  for (const m of out.filter(m => m.status === 'unusable')) assert.match(m.blocker, /^Not usable on this PC: /);
});

test('Qwen-Image 2.1 graph: AuraFlow shift, qwen_image CLIP, LoRA after sampling patch', () => {
  assert.equal(inferBaseFromName('qwen_image_21_bf16.safetensors'), 'Qwen 2.1');
  const wf = buildGenerateWorkflow({ engine: 'qwen-image', ckptName: 'qwen_image_21_bf16.safetensors', loraName: 'sample_analog_qwen21.safetensors', clipName: 'qwen3vl_8b.safetensors', vaeName: 'qwen_image_2.1_vae_bf16.safetensors', prompt: 'p', width: 1024, height: 1024, settings: { seed: 1 } });
  assert.equal(wf['12'].class_type, 'ModelSamplingAuraFlow'); assert.equal(wf['12'].inputs.shift, 3.1);
  assert.equal(wf['10'].inputs.type, 'qwen_image');
  assert.deepEqual(wf['2'].inputs.model, ['12', 0]); assert.deepEqual(wf['7'].inputs.model, ['2', 0]);
  assert.equal(wf['7'].inputs.cfg, 1);
});

test('settleStatus: Character reel parts open the recipe, never Studio', () => {
  const out = settleStatus([
    { name: 'wan2.1_infiniteTalk_single_fp16.safetensors', compatible: false },
    { name: 'wav2vec2-chinese-base_fp16.safetensors', compatible: false },
    { name: 'wan2.1_i2v_720p_14B_fp8_scaled.safetensors', compatible: true, action: 'load' },
  ]);
  for (const m of out) {
    assert.equal(m.status, 'part'); assert.equal(m.partOf, 'Character reel'); assert.equal(m.recipe, 'character-reel');
    assert.equal(m.compatible, false); assert.equal(m.action, undefined); assert.ok(!m.notUsable);
  }
});

test('settleStatus: LTX 2.5 and its LoRAs are parts, no button, out of pickers', () => {
  const out = settleStatus([
    { name: 'ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors', compatible: true, action: 'load' },
    { name: 'gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors', compatible: false },
    { name: 'ltx-2.5-video-vae-conv-bf16.safetensors', compatible: false },
    { name: 'ltx-2.5-audio-vae-bf16.safetensors', compatible: false },
    { name: 'sample_edit_ltx25.safetensors', compatible: false },
  ]);
  for (const m of out) {
    assert.equal(m.status, 'part'); assert.equal(m.partOf, 'LTX 2.5 video');
    assert.equal(m.compatible, false); assert.equal(m.action, undefined); assert.equal(m.recipe, undefined);
  }
});

test('what people read on model cards, templates and errors names no private project', () => {
  const fs = require('node:fs'), path = require('node:path'), at = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), name = /nexora|fortress/i;
  assert.doesNotMatch(at('config/studio-presets.json'), name);
  for (const f of ['main.js', 'local-models/catalog.cjs', 'integrations.cjs', 'local-tools.cjs']) assert.deepEqual(at(f).replace(/^\s*\/\/.*$/gm, '').match(/(['"`])(?:(?!\1)[^\\\n]|\\.)*(?:nexora|fortress)(?:(?!\1)[^\\\n]|\\.)*\1/gi) || [], [], f);
  assert.doesNotMatch(JSON.stringify(settleStatus([{ name: 'sample_edit_ltx25.safetensors' }, { name: 'gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors' }])), name);
});

test('settleStatus: Z-Image Base LoRA stays not usable (no Z-Image base installed)', () => {
  const [m] = settleStatus([{ name: 'sample texture zib v2.safetensors', compatible: false }]);
  assert.equal(m.status, 'unusable'); assert.match(m.notUsable, /Z-Image Base/);
});
