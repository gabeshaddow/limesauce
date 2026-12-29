'use strict';
// A PC without an NVIDIA card is not a PC with something wrong: the line says what works, and Home does not count it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createHealthCheck } = require('../health-check.cjs');

const vram = async (nvidiaImpl) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nocard-'));
  const P = require('../paths.cjs').build({ USERPROFILE: d, APPDATA: d, LOCALAPPDATA: d, CC_MODELS_ROOT: d, CC_COMFY_ROOT: path.join(d, 'c') }, d);
  try {
    const h = createHealthCheck({ P, configDir: path.join(__dirname, '..', 'config'), rendererDir: d, fetchImpl: async () => { throw new Error('off'); }, exec: async () => ({ code: 1, stdout: '', stderr: '' }), siq: null, services: [], drives: ['C:/'], nvidiaImpl });
    const r = await h.run(); return (r.checks || r.items).find((c) => c.id === 'vram');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
};

test('no driver: not set up, never a fault; a card that does not answer is still worth a look', async () => {
  const none = await vram(async () => ({ none: true }));
  assert.equal(none.state, 'missing'); assert.match(none.text, /has no NVIDIA graphics card\. Clips, the Editor/);
  const quiet = await vram(async () => null);
  assert.equal(quiet.status, 'warn'); assert.equal(quiet.state, undefined); assert.match(quiet.text, /did not answer/);
});
