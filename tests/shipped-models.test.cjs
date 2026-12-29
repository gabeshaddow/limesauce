'use strict';
// The app may name official and general purpose model files only: the ones it downloads, recommends or loads by name.
// Models a person picked for their own PC belong in model-presets.json in the app's data folder, never in the app.
// The rules below say what is allowed and why. No private name is written here: known ones are kept as short hashes.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const json = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));

/** [name without its ending, why the app may name it]. A new line here needs a maker everyone can look up. */
const OFFICIAL = [
  [/^krea2_turbo_fp8_scaled$/, 'Krea 2 Turbo, the Comfy-Org file the Krea 2 template loads'],
  [/^qwen_image_(vae|21_bf16|2\.1_vae_bf16)$/, 'Qwen-Image and its picture part, by the Qwen team'],
  [/^qwen3vl_(4b_fp8_scaled|8b|32b_minimax_h3_nvfp4_awq)$|^qwen_3_(06b_base|4b)$/, 'text readers the image and video graphs load'],
  [/^minimax_h3_(fl2va|ref2va)_pruned_int8_convrot$|^minimax_h3_(video|audio)_vae_[a-z0-9_]+$/, 'MiniMax H3 and its picture and sound parts'],
  [/^minimax_h3_(fl2v|ref2v)_turbo_[48]step_v[\d.]+(_768p)?_comfyui_bf16$/, 'official MiniMax H3 speed add-ons'],
  [/^minimax_h3_fun_controlnet_union(_2\.0)?_pruned_int8_convrot$/, 'MiniMax H3 pose and depth control'],
  [/^h3_character_swap_(pro4500_1000|v1\.5)$/, 'the character swap effect needs this add-on by name'],
  [/^ltx-2\.5-(22b-distilled-transformer-comfy-int8-convrot|audio-vae-bf16|video-vae-conv-bf16)$|^gemma4-12b-with-proj-ltx-2\.5-comfy-int8-convrot$/, 'LTX 2.5 and its parts, by Lightricks'],
  [/^wan2\.1_(14B_SCAIL_2_fp16|SCAIL_2_DPO_lora_bf16|vace_14B_fp16|i2v_720p_14B_fp8_scaled|infiniteTalk_single_fp16)$|^wan_2\.1_vae$/, 'Wan 2.1, SCAIL and InfiniteTalk'],
  [/^wan2\.2_(animate_14B_bf16|animate_14B_relight_lora_bf16|i2v_(high|low)_noise_14B_fp8_scaled|i2v_lightx2v_4steps_lora_v1_(high|low)_noise)$/, 'Wan 2.2 and its official add-ons'],
  [/^lightx2v_I2V_14B_480p_cfg_step_distill_rank64_bf16$/, 'the LightX2V speed add-on for Wan 2.1'],
  [/^umt5_xxl_fp8_e4m3fn_scaled$|^clip_vision_h$|^wav2vec2-chinese-base_fp16$/, 'readers the Wan graphs load'],
  [/^flux1-dev-kontext_fp8_scaled$/, 'the file a stock ComfyUI template names'],
  [/^sam2\.1_hiera_large(-fp16)?$|^sam3\.1_multiplex_fp16$|^dw-ll_ucoco_384_bs5\.torchscript$|^yolov8n$/, 'cutting out people and reading poses'],
  [/^seedvr2_ema_(3b|7b)(_sharp)?_fp(16|8_e4m3fn)$|^ema_vae_fp16$|^RealESRGAN_x4plus$|^realesr-general-x4v3$|^rife(\d+|\*)?$/, 'the upscalers'],
  [/^(turbo_dit|lq_proj_in|TCDecoder|posi_prompt)_plus(_turbo)?$/, 'FlashVSR'],
  [/^big-lama$/, 'removing objects'],
  [/^tae(sd|sdxl|f1)_(en|de)coder$/, 'ComfyUI live previews'],
  [/^yue2_3b_(bf16|int8_convrot)$|^sheetsage2_bf16$|^ace_step_1\.5_turbo_aio$|^mmaudio_(large_44k_v2|synchformer|vae_44k)_fp16$|^apple_DFN5B-CLIP-ViT-H-14-384_fp16$/, 'music and sound'],
  [/^(audioGraphs|A)?\.?ACE$/, 'a line of code (ACE.ckpt), not a file'],
  [/^ggml-large-v3$/, 'the Whisper speech model'],
  [/^(yue2-3b|vdn-minimax-h3)$/, 'folders the makers publish under this name'],
];
const official = (name) => OFFICIAL.some(([re]) => re.test(name));
const ENDING = /\.(?:safetensors|sft|ckpt|gguf|pth|pt)$/i;
const FILE_NAME = /[\p{L}\p{N}_.@+*-]+\.(?:safetensors|sft|ckpt|gguf|pth|pt)(?![\p{L}\p{N}_])/giu;

// Tests may also use made-up names: anything that starts with "sample", or is put together from these plain words.
const PLAIN = new Set(('a an any anything animals animate animated anima b base blocked broken cam cat chat civ dance dedistill detail distill drawn e edit encoder exact f ' +
  'final fn fp gone half hf hidden high i ii iv illustrious image ink int installed juggernaut krea letters list llama local look lora low m main mine minimax missing mix mmh mn model my mystery never new noise not off old ' +
  'one other own page pk pov qwen real realism ref retro s scaled sdxl secret something else some somebodysmix speech style t thing two unlisted unsafe v va vace vae wan x xl y z zoom ' +
  'ace step b k q cast d ycast tv h ti fl turbo comfyui bf p build gguf').split(' '));
const plain = (name) => /^sample/i.test(name) || official(name) || name.toLowerCase().split(/[^a-z]+/).filter(Boolean).every((w) => PLAIN.has(w));

// The same files the public copy holds (scripts/public-export.cjs decides), so notes and hand-run tools are not looked at.
const { decide } = require('../scripts/public-export.cjs');
const listed = () => {
  try { return execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1e8 }).split(/\r?\n/); } catch { /* a copy without git */ }
  const walk = (d) => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true }).flatMap((e) => (/^(node_modules|dist|\.git)$/.test(e.name) ? [] : e.isDirectory() ? walk(d + e.name + '/') : [d + e.name]));
  return walk('');
};
const TEXTS = listed().filter((f) => f && fs.existsSync(path.join(ROOT, f)) && decide(f) === 'keep' && !/package-lock\.json$|\/vendor\//.test(f)).flatMap((f) => {
  const b = fs.readFileSync(path.join(ROOT, f)); return b.subarray(0, 8192).includes(0) ? [] : [[f, b.toString('utf8')]];
});
const isTest = (f) => /^(renderer2\/)?tests\//.test(f);

test('no shipped file names a model outside the allowed list', () => {
  assert.ok(TEXTS.length > 300, `only ${TEXTS.length} files were read`);
  const bad = [];
  for (const [f, text] of TEXTS) for (const [m] of text.matchAll(FILE_NAME)) {
    const name = m.replace(ENDING, '');
    if (!official(name) && !(isTest(f) && plain(name))) bad.push(`${f}: ${m}`);
  }
  assert.deepEqual([...new Set(bad)], [], 'put your own models in model-presets.json in the data folder, or say on the list above why the app needs this file');
});

test('the preset lists hold official models only', () => {
  const doc = json('config/model-presets.json');
  const stem = (n) => String(n).replace(ENDING, '');
  for (const [name, p] of Object.entries(doc.models)) {
    assert.ok(official(stem(name)), name);
    for (const b of [...(p.compatibleBases || []), p.preferredBase].filter(Boolean)) assert.ok(official(stem(b)), `${name} names ${b}`);
  }
  for (const k of ['show', 'route', 'effects', 'stills', 'motionRepair', 'chatModel']) assert.equal(doc[k], undefined, `${k} belongs in the personal file`);
  for (const p of json('config/studio-presets.json').presets) {
    if (p.model) assert.ok(official(stem(p.model)), p.id);
    assert.equal(p.previewRecordId, undefined, `${p.id}: a creator's own example belongs to the personal file`);
  }
});

// Names that were in the app once, as the first 12 signs of a SHA-256 over the lower case name. They also catch a name
// written without its file ending, which the first test cannot see.
const GONE = new Set((
  '28d8bf2ba7d1 2a5749a23dc1 2ca89f8fc294 2ef536e75fdc 3758ce8a0100 3aaf645add52 412d248e1a20 4d610e6fd8da 4e484e676844 4fe3cde7c6cf 5455b41fd075 562846a3266a ' +
  '57dd5ca2e019 5e4b3c17e52f 5f2bbdf7e683 6186f9b42319 6ef9be079594 75eb733c7edd 7f1f39f95925 839e327f874b 854fa5e437ae 8805272c0ec2 910f3b0a654f 955cd2daf136 ' +
  'a1ea9cf15e33 a3cdc14cf46f a4c753c6c184 af1be1d23c6d b5a08ba4f1c2 b67156cf6553 b6cf4a2d3d97 c1460cb45bd7 c7a9e2c53102 cfb02f5f08c0 d624f498c073 d99610f2d958 ' +
  'd9f63bfe124f dd8db470540d e202911d806d e8eceaf10e7f eb4c2c10d5df ef4109c3ae37 f1b071697364 f7a6723d8734 fb6cfecddddc fd1d4bc4f625'
).split(' '));
const hash = (s) => crypto.createHash('sha256').update('limesauce ' + s.toLowerCase()).digest('hex').slice(0, 12);
test('a name that was taken out does not come back', () => {
  assert.ok(GONE.size > 40);
  const seen = new Map(), bad = [];
  for (const [f, text] of TEXTS) for (const [w] of text.matchAll(/[\p{L}\p{N}_@+-]{6,}(?:\.\d[\p{L}\p{N}_-]*)*/gu)) {
    if (!seen.has(w)) seen.set(w, GONE.has(hash(w)));
    if (seen.get(w)) bad.push(f);
  }
  assert.deepEqual([...new Set(bad)], [], 'these files name a model that belongs in the personal file');
});

test('the rules see what they should', () => {
  assert.ok(official('krea2_turbo_fp8_scaled')); assert.ok(!official('krea2_turbo_fp8_scaled_by_somebody'));
  assert.ok(plain('sample_ink_v1')); assert.ok(plain('my_own')); assert.ok(!plain('famousperson_krea2'));
  assert.deepEqual('load sample-person_v2.safetensors now'.match(FILE_NAME), ['sample-person_v2.safetensors']);
});

test('no shipped model carries an adult tag from a website page', () => {
  for (const [k, m] of Object.entries(require('../config/model-presets.json').models)) for (const tag of m.civitaiTags || []) assert.ok(!/nsfw|nude|porn|sex|hentai|adult/i.test(tag), k + ': ' + tag);
});
