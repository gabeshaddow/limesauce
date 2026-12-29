// Regression: a reference photo must reach ComfyUI's LoadImage node (the upload returns a plain name).
const test = require('node:test');
const assert = require('node:assert');
const { buildGenerateWorkflow } = require('../local-models.cjs');
for (const u of ['ref.png', { name: 'ref.png' }]) {
  test('LoadImage gets the uploaded name for ' + JSON.stringify(u), () => {
    const wf = buildGenerateWorkflow({ ckptName: 'm.safetensors', prompt: 'p', size: '1:1', uploaded: u });
    const load = Object.values(wf).find(n => n.class_type === 'LoadImage');
    assert.ok(load, 'LoadImage present');
    assert.strictEqual(load.inputs.image, 'ref.png');
  });
}
test('no LoadImage without a photo', () => {
  for (const u of [null, '', { name: '' }]) {
    const wf = buildGenerateWorkflow({ ckptName: 'm.safetensors', prompt: 'p', size: '1:1', uploaded: u });
    assert.ok(!Object.values(wf).some(n => n.class_type === 'LoadImage'));
  }
});
