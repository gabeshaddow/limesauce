'use strict';
// Leftovers (b): the regenerate fallback graph (Wan 2.1 image-to-video 14B fp8 + lightx2v, 6 steps) used when
// the card cannot hold Wan VACE 14B fp16. The live /object_info check is tests/regen-graph-validate.cjs.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const P = require('../paths.cjs');

test('regenerate fallback: the fp8 image-to-video graph starts from the clip frame and writes Editor_take', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'regen-fb-'));
  const api = require('../editor-ipc.cjs').registerEditorIpc({ ipcMain: { handle: () => {} }, dialog: {}, shell: {}, getWin: () => null, isLocked: () => false, lockedReply: () => ({}), P, dataDir, exportRoot: path.join(dataDir, 'x'), vramFree: async () => 6000 });
  const wf = api.regenI2vWorkflow({ prompt: 'p', width: 480, height: 832, length: 17, image: 'first.png', seed: 7 });
  const by = (t) => Object.values(wf).filter((n) => n.class_type === t);
  assert.equal(by('UNETLoader')[0].inputs.unet_name, 'wan2.1_i2v_720p_14B_fp8_scaled.safetensors');
  assert.match(by('LoraLoaderModelOnly')[0].inputs.lora_name, /lightx2v/);
  assert.deepEqual([by('KSampler')[0].inputs.steps, by('KSampler')[0].inputs.cfg, by('KSampler')[0].inputs.seed], [6, 1, 7]);
  const i2v = by('WanImageToVideo')[0].inputs;
  assert.deepEqual([i2v.width, i2v.height, i2v.length], [480, 832, 17]);
  assert.deepEqual(i2v.start_image, ['7', 0]); assert.equal(wf[7].inputs.image, 'first.png');
  assert.equal(by('VHS_VideoCombine')[0].inputs.filename_prefix, 'Editor_take');
  fs.rmSync(dataDir, { recursive: true, force: true });
});
