'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const A = require('../amika.cjs');

/** The player files, as if each were n zero bytes. */
const libsOf = (n) => A.VENDOR.map((v) => ({ ...v, sha256: require('crypto').createHash('sha256').update(Buffer.alloc(n)).digest('hex') }));

test('a player file that is not the checked one is thrown away', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amika-'));
  const root = path.join(dataDir, 'amika', 'Amika'); fs.mkdirSync(root, { recursive: true }); fs.writeFileSync(path.join(root, A.MODEL_FILE), '{}');
  for (const v of A.VENDOR) assert.match(v.sha256, /^[0-9a-f]{64}$/);
  const a = A.createAmika({ dataDir, fetchImpl: async () => ({ ok: true, arrayBuffer: async () => new Uint8Array(1).buffer, json: async () => [] }) });
  a.download({ accepted: true });
  for (let i = 0; i < 50 && !a.status().error; i++) await new Promise((r) => setTimeout(r, 10));
  assert.match(a.status().error, /not the file LimeSauce knows/);
  const dir = path.join(dataDir, 'amika', 'vendor'); assert.deepEqual(fs.existsSync(dir) ? fs.readdirSync(dir) : [], []);
});

test('nothing downloads until the owner accepts her licence', () => {
  const a = A.createAmika({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'amika-')), fetchImpl: async () => { throw new Error('must not fetch') } });
  assert.equal(a.download({}).ok, false);
  assert.equal(a.download({ accepted: 'yes' }).ok, false);
  assert.equal(a.status().ready, false);
});

test('an existing OpenAmika install is found without downloading', () => {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'openamika-'));
  fs.mkdirSync(path.join(r, 'avatar', 'models', 'Amika'), { recursive: true });
  fs.writeFileSync(path.join(r, 'avatar', 'models', 'Amika', A.MODEL_FILE), '{}');
  fs.mkdirSync(path.join(r, 'ui', 'vendor'), { recursive: true });
  for (const v of A.VENDOR) fs.writeFileSync(path.join(r, 'ui', 'vendor', v.name), '');
  const s = A.createAmika({ dataDir: os.tmpdir() + '/none-' + Date.now(), extraRoots: [r] }).status();
  assert.equal(s.ready, true);
  assert.match(s.model, /avatar\/models\/Amika\/AmikaV4\.model3\.json$/);
  assert.equal(s.vendor.length, A.VENDOR.length);
});

test('a model with a missing player library asks for a repair, which fetches only that library', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amika-'));
  const root = path.join(dataDir, 'amika');
  fs.mkdirSync(path.join(root, 'Amika'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Amika', A.MODEL_FILE), '{}');
  fs.mkdirSync(path.join(root, 'vendor'), { recursive: true });
  for (const v of A.VENDOR.slice(0, -1)) fs.writeFileSync(path.join(root, 'vendor', v.name), '');
  const calls = [];
  const a = A.createAmika({ dataDir, playerFiles: libsOf(1), fetchImpl: async (u) => { calls.push(u); return { ok: true, arrayBuffer: async () => new Uint8Array(1).buffer }; } });
  assert.equal(a.status().ready, false);
  assert.equal(a.status().needsLibs, true);
  assert.equal(a.repair().started, true);
  for (let i = 0; i < 50 && !a.status().ready; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(a.status().ready, true);
  assert.deepEqual(calls, [A.VENDOR[A.VENDOR.length - 1].url]);
});

test('accepted download fetches the pinned model and checks sizes', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amika-'));
  const calls = [];
  const fake = async (u) => {
    calls.push(u);
    if (u.includes('/api/models/')) return { ok: true, json: async () => u.endsWith('live2d/Amika') ? [{ type: 'file', path: 'live2d/Amika/' + A.MODEL_FILE, size: 2 }, { type: 'directory', path: 'live2d/Amika/tex' }] : [{ type: 'file', path: 'live2d/Amika/tex/a.png', size: 3 }] }
    return { ok: true, arrayBuffer: async () => new Uint8Array(u.endsWith('a.png') ? 3 : 2).buffer }
  };
  const a = A.createAmika({ dataDir, playerFiles: libsOf(2), fetchImpl: fake });
  assert.equal(a.download({ accepted: true }).started, true);
  for (let i = 0; i < 50 && !a.status().ready && !a.status().error; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(a.status().error, null);
  assert.equal(a.status().ready, true);
  assert.ok(calls.every(u => !u.includes('/resolve/') || u.includes(A.REV)));
  assert.ok(fs.existsSync(path.join(dataDir, 'amika', 'Amika', 'tex', 'a.png')));
});
