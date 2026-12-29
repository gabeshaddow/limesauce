'use strict';
// Opening the Music page only asks what is ready. It never starts the picture engine.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-music-status-'));
process.env.CC_COMFY_ROOT = path.join(root, 'comfy');
process.env.CC_MODELS_ROOT = path.join(root, 'models');
fs.mkdirSync(process.env.CC_MODELS_ROOT, { recursive: true });
const starter = require('../comfy-start.cjs');
let started = 0;
starter.ensureComfy = async () => { started++; throw new Error('should not start'); };
starter.isUp = async () => false;
const P = require('../paths.cjs');
const bridge = require('../local-models.cjs').createModelBridge(root);
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

test('nothing installed: says so, starts nothing', async () => {
  const s = await bridge.musicStatus();
  assert.deepEqual([s.ok, s.ready, s.need, started], [true, false, 'engine', 0]);
  const a = await bridge.audioStatus();
  assert.deepEqual([a.acestep.ready, a.sounds.need, started], [false, 'engine', 0]);
});

test('engine closed: the files on disk decide', async () => {
  fs.mkdirSync(P.COMFY_ROOT, { recursive: true }); fs.writeFileSync(path.join(P.COMFY_ROOT, 'main.py'), '');
  fs.mkdirSync(path.dirname(P.COMFY_PYTHON), { recursive: true }); fs.writeFileSync(P.COMFY_PYTHON, '');
  let s = await bridge.musicStatus();
  assert.deepEqual([s.ready, s.need], [false, 'model']);
  fs.writeFileSync(path.join(P.MODELS_ROOT, require('../music-yue2.cjs').MODELS.full), 'x');
  s = await bridge.musicStatus();
  assert.deepEqual([s.ready, s.need, s.cover, s.precision, started], [true, null, false, 'bf16', 0]);
});
