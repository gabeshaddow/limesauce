'use strict';
// A copy started with --fresh=folder keeps to that folder and finds nothing of this PC.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { folderFrom, freshEnv, apply } = require('../fresh-copy.cjs');
const { savedKey } = require('../saved-key.cjs');

const mine = { USERPROFILE: 'C:\\Users\\me', APPDATA: 'C:\\Users\\me\\AppData\\Roaming', Path: 'C:\\tools\\ffmpeg;C:\\Windows', SystemRoot: 'C:\\Windows', OBSIDIAN_VAULT_PATH: 'C:\\Users\\me\\Notes', CC_COMFY_ROOT: 'D:\\ComfyUI', CC_HOME: 'C:\\Users\\me', FFMPEG: 'C:\\tools\\ffmpeg.exe', KEEP: '1' };

test('without the flag nothing changes', () => {
  const env = { ...mine }; assert.equal(folderFrom(['LimeSauce.exe']), ''); assert.equal(apply({ argv: ['LimeSauce.exe'], env }), ''); assert.deepEqual(env, mine);
});

test('with it, every path is inside the folder and nothing of the normal copy is left', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-fresh-')); const env = { ...mine }, set = {};
  assert.equal(apply({ argv: ['LimeSauce.exe', '--fresh=' + dir], env, app: { setPath: (k, v) => { set[k] = v; } } }), dir);
  assert.equal(env.KEEP, '1'); assert.equal(env.OBSIDIAN_VAULT_PATH, undefined); assert.equal(env.FFMPEG, undefined); assert.equal(env.Path, undefined);
  assert.doesNotMatch(JSON.stringify(env), /Users\\\\me|D:\\\\ComfyUI|tools/);
  const P = require('../paths.cjs').build(env, dir);
  const inside = (p) => path.resolve(p).toLowerCase().startsWith(dir.toLowerCase());
  for (const k of ['HOME', 'APPDATA', 'DATA_DIR', 'MODELS_ROOT', 'HERMES_HOME', 'AGENT_APPS', 'XPORT_ROOT', 'FFMPEG_DIR', 'YTDLP', 'TOOLS_ROOT', 'KITS_DIR']) assert.ok(inside(P[k]), k + ' ' + P[k]);
  for (const k of ['appData', 'userData', 'documents', 'videos', 'downloads']) assert.ok(inside(set[k]), k);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('asked for a fresh copy without a folder: it stops instead of opening the real one', () => {
  for (const bad of ['--fresh', '--fresh=']) { const env = { ...mine }; let code = null; assert.equal(apply({ argv: ['x', bad], env, exit: (c) => { code = c; } }), ''); assert.equal(code, 1, bad); assert.deepEqual(env, mine); }
});

test('its temp folder and its chat server are its own', () => {
  const e = freshEnv('C:\\x', { ...mine, TEMP: 'C:\\Users\\me\\Temp', OLLAMA_HOST: '127.0.0.1:11434', OLLAMA_MODELS: 'D:\\m' });
  assert.match(e.TEMP, /^C:\\x/); assert.equal(e.TMP, e.TEMP); assert.notEqual(new URL(e.CC_OLLAMA_URL).port, '11434');
  assert.equal(e.OLLAMA_HOST, undefined); assert.equal(e.OLLAMA_MODELS, undefined);
});

test('main.js does it before anything reads a path', () => {
  const s = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.ok(s.indexOf("require('./fresh-copy.cjs').apply") < s.indexOf("require('./paths.cjs')"));
  assert.ok(s.indexOf("require('./fresh-copy.cjs').apply") < s.indexOf('requestSingleInstanceLock'));
  assert.equal(freshEnv('C:\\x', mine).CC_NO_FIND, '1');
});

test('a pasted key is kept encrypted, and an empty one forgets it', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ls-key-')), 'k.bin');
  const k = savedKey(file, () => ({ isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s, 'utf8').reverse(), decryptString: (b) => Buffer.from(b).reverse().toString('utf8') }));
  assert.equal(k.read(), ''); assert.equal(k.save('short').ok, false);
  assert.deepEqual(k.save(' abcdefghijklmnop1234 '), { ok: true, hasKey: true }); assert.equal(k.read(), 'abcdefghijklmnop1234');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('abcdefgh')); k.save(''); assert.equal(fs.existsSync(file), false);
  assert.equal(savedKey(file, () => ({ isEncryptionAvailable: () => false })).save('abcdefghijklmnop1234').ok, false);
});
