'use strict';
// A base file with no Civitai page still gets a name a person can read; an unknown file keeps its own name.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

test('known base files show a plain name, unknown files keep theirs', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-names-'));
  const dir = path.join(root, 'comfy', 'models', 'diffusion_models');
  fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(path.join(root, 'models', '_model_browser'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'qwen_image_21_bf16.safetensors'), 'a'); fs.writeFileSync(path.join(dir, 'my_own.safetensors'), 'bb');
  const out = require('node:child_process').execFileSync(process.execPath, ['-e', "console.log(JSON.stringify(require('./local-models/catalog.cjs').buildCatalog({ mediaPort: 1, mediaPaths: new Map() }).map((m) => [m.name, m.title])))"], {
    cwd: path.join(__dirname, '..'), encoding: 'utf8',
    env: { ...process.env, CC_MODELS_ROOT: path.join(root, 'models'), CC_COMFY_ROOT: path.join(root, 'comfy'), CC_APPDATA: root, CC_DATA_DIR: path.join(root, 'data') },
  });
  const names = Object.fromEntries(JSON.parse(out.trim().split('\n').pop()));
  assert.equal(names['qwen_image_21_bf16.safetensors'], 'Qwen-Image 2.1');
  assert.equal(names['my_own.safetensors'], 'my_own.safetensors');
  fs.rmSync(root, { recursive: true, force: true });
});
