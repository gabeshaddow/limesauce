'use strict';
// Create picker: support files (text encoders, VAEs...) and the YuE music model never become image cards.
const test = require('node:test');
const assert = require('node:assert');
const { routeModel } = require('../model-routing.cjs');
const { finalizeCompat } = require('../local-models.cjs');
const C = 'D:/ComfyUI/models';
const card = (name, dir, extra = {}) => finalizeCompat(routeModel({ name, path: `${C}/${dir}/${name}`, kind: 'Model', ...extra }));

test('qwen_3 text encoders, the LTX gemma encoder and VAEs are support files, never compatible', () => {
  for (const [n, d] of [['qwen_3_06b_base.safetensors', 'text_encoders'], ['qwen_3_4b.safetensors', 'text_encoders'], ['qwen_3_4b.safetensors', 'checkpoints'], ['gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors', 'checkpoints'], ['wan_2.1_vae.safetensors', 'vae'], ['taesd_decoder.safetensors', 'vae_approx'], ['clip_vision_h.safetensors', 'clip_vision'], ['umt5_xxl_fp8_e4m3fn_scaled.safetensors', 'text_encoders']]) {
    const m = card(n, d, { base: 'Qwen' });
    assert.equal(m.compatible, false, n + ' in ' + d); assert.equal(m.role, 'dependency', n);
  }
});
test('YuE2 is a music model, not an image checkpoint', () => {
  const m = card('yue2_3b_int8_convrot.safetensors', 'checkpoints');
  assert.equal(m.compatible, false); assert.equal(m.modelFamily, 'music'); assert.equal(m.kind, 'Music model');
});
test('real image checkpoints stay pickable (VAE inside a name is not a VAE file)', () => {
  const m = card('sample_realistic_sd15.safetensors', 'checkpoints', { base: 'SD 1.5', kind: 'Checkpoint' });
  assert.equal(m.compatible, true); assert.equal(m.action, 'generate');
});
