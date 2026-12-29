'use strict';
// Model previews: the catalog reads Civitai previews cached per SHA256 (_model_browser/previews/<sha>/) as well
// as the older media/ folder, falls back to cache.json `previews` (Hugging Face card, own render, sample
// render) with its label, and never shows a blocked file. Runs the real catalog in a child process with a
// scratch model library (CC_MODELS_ROOT / CC_COMFY_ROOT are read when paths.cjs loads).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('catalog: per-sha Civitai previews, labelled fallbacks, blocked files skipped, every file served', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mprev-'));
  const comfy = path.join(root, 'Comfy', 'ComfyUI');
  const mb = path.join(root, '_model_browser');
  for (const d of [path.join(mb, 'media'), path.join(mb, 'previews', 'aaa'), path.join(mb, 'previews', 'bbb'), path.join(mb, 'previews', 'ccc'), path.join(comfy, 'models', 'loras')]) fs.mkdirSync(d, { recursive: true });
  const w = (p, s = 'x') => fs.writeFileSync(p, s);
  w(path.join(root, 'civ.safetensors')); w(path.join(root, 'hf.safetensors')); w(path.join(root, 'blocked.safetensors'));
  w(path.join(mb, 'previews', 'aaa', 'civ0.mp4')); w(path.join(mb, 'previews', 'bbb', 'fallback0.png')); w(path.join(mb, 'previews', 'ccc', 'civ0.jpg')); w(path.join(mb, 'previews', 'ccc', 'fallback0.jpg'));
  w(path.join(mb, 'cache.json'), JSON.stringify({
    'civ.safetensors': { file: 'civ.safetensors', civitai: { model_name: 'Civ', images: [{ local: 'previews/aaa/civ0.mp4', nsfw: 1, type: 'video' }] } },
    'hf.safetensors': { file: 'hf.safetensors', previews: [{ local: 'previews/bbb/fallback0.png', type: 'image', label: 'Hugging Face model card image (x/y)' }] },
    'blocked.safetensors': { file: 'blocked.safetensors', civitai: { images: [{ local: 'previews/ccc/civ0.jpg', nsfw: 1 }] }, previews: [{ local: 'previews/ccc/fallback0.jpg', label: 'Your render with this model' }] },
  }));
  w(path.join(mb, 'bad-previews.json'), JSON.stringify({ blocked: { 'previews/ccc/civ0.jpg': 'error screen' } }));
  const sha = 'a'.repeat(64), dir = path.join(mb, 'previews', sha); fs.mkdirSync(dir, { recursive: true });
  w(path.join(dir, 'creator.mp4'));
  const st = fs.statSync(path.join(root, 'civ.safetensors'));
  w(path.join(mb, 'sha256-index.json'), JSON.stringify({ [path.join(root, 'civ.safetensors').toLowerCase()]: { sha256: sha, size: st.size, mtimeMs: Math.round(st.mtimeMs) } }));
  w(path.join(dir, 'meta.json'), JSON.stringify({ sha256: sha, model: 'Civ', version: 'v1', civitai: { matched: true }, items: [{ local: `previews/${sha}/creator.mp4`, nsfw: 1, source: 'civitai by-hash' }] }));
  const script = `const { createModelBridge } = require(${JSON.stringify(path.join(__dirname, '..', 'local-models.cjs'))});
    const b = createModelBridge(${JSON.stringify(path.join(__dirname, '..', 'config'))});
    (async () => { for (let i = 0; i < 50 && !b.mediaPort(); i++) await new Promise(r => setTimeout(r, 50));
      const rows = (await b.catalog()).filter(m => /\\.safetensors$/.test(m.name)).map(m => ({ name: m.name, url: m.previewUrl, type: m.previewType, src: m.previewSource }));
      const got = []; for (const r of rows) { const res = r.url ? await fetch(r.url) : null; got.push({ ...r, status: res?.status }); }
      console.log(JSON.stringify(got)); b.close(); process.exit(0); })();`;
  // A node child that exits with the media server open can trip a libuv assertion on Windows after printing;
  // the printed rows are what counts.
  const out = spawnSync(process.execPath, ['-e', script], { env: { ...process.env, CC_MODELS_ROOT: root, CC_COMFY_ROOT: comfy, CC_MEDIA_PORT: String(40100 + Math.floor(Math.random() * 400)) }, encoding: 'utf8' }).stdout;
  const rows = JSON.parse(out.trim().split('\n').pop());
  const by = Object.fromEntries(rows.map((r) => [r.name, r]));
  assert.strictEqual(by['civ.safetensors'].type, 'video');
  assert.match(by['civ.safetensors'].src, /Civitai/);
  assert.strictEqual(by['hf.safetensors'].url, undefined, 'unverified fallback cannot masquerade as creator media');
  assert.match(by['hf.safetensors'].src, /unavailable/);
  assert.strictEqual(by['blocked.safetensors'].url, undefined, 'neither blocked media nor own output replaces creator media');
  assert.strictEqual(by['civ.safetensors'].status, 200);
});
