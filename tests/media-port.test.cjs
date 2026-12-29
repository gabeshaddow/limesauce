'use strict';
// Media server: stable port with fallback, and saved URLs resolve by file
// identity without a prior catalog()/history() call (the restart case).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');

const get = (url) => new Promise((resolve) => {
  http.get(url, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', () => resolve(0));
});
const waitPort = async (b) => { for (let i = 0; i < 50 && !b.mediaPort(); i++) await new Promise(r => setTimeout(r, 50)); return b.mediaPort(); };

test('media port is the fixed one, or the next free one when taken', async () => {
  const base = 39000 + Math.floor(Math.random() * 500);
  process.env.CC_MEDIA_PORT = String(base);
  const { createModelBridge } = require('../local-models.cjs');
  const a = createModelBridge(os.tmpdir());
  const pa = await waitPort(a);
  assert.strictEqual(pa, base);
  const b = createModelBridge(os.tmpdir());
  const pb = await waitPort(b);
  assert.ok(pb && pb !== base, 'second bridge falls back to another port');
  a.close(); b.close();
  delete process.env.CC_MEDIA_PORT;
});

test('a saved output-<hash> URL resolves on a fresh bridge with no prior lookups', async () => {
  const P = require('../paths.cjs');
  const outDir = path.join(P.COMFY_ROOT, 'output');
  if (!fs.existsSync(outDir)) return; // no ComfyUI on this machine
  const file = fs.readdirSync(outDir).find(n => /\.(png|mp4)$/i.test(n));
  if (!file) return;
  process.env.CC_MEDIA_PORT = String(39600 + Math.floor(Math.random() * 300));
  const { createModelBridge, idFor } = require('../local-models.cjs');
  const br = createModelBridge(os.tmpdir());
  const port = await waitPort(br);
  const key = 'output-' + idFor(path.join(outDir, file)) + path.extname(file);
  assert.strictEqual(await get(`http://127.0.0.1:${port}/${key}`), 200);
  assert.strictEqual(await get(`http://127.0.0.1:${port}/output-00000000000000000000.png`), 404);
  br.close();
  delete process.env.CC_MEDIA_PORT;
});
