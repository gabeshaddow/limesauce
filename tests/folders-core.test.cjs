'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const F = require('../folders-core.cjs');
const P = require('../paths.cjs');

const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'folders-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const fwd = (p) => p.replace(/\\/g, '/');

test('a ComfyUI folder is the one with main.py; the portable outer folder resolves to it', (t) => {
  const d = tmp(t); const data = path.join(d, 'data');
  fs.mkdirSync(path.join(d, 'portable', 'ComfyUI'), { recursive: true });
  fs.writeFileSync(path.join(d, 'portable', 'ComfyUI', 'main.py'), '');
  const r = F.saveFolder(data, 'comfyRoot', path.join(d, 'portable'));
  assert.equal(r.ok, true); assert.equal(r.path, fwd(path.join(d, 'portable', 'ComfyUI'))); assert.equal(r.restart, true);
  assert.equal(F.read(data).comfyRoot, r.path);
});

test('the folder Extract All makes around the portable install resolves too', () => {
  const has = (p) => p === 'C:/dl/ComfyUI_nvidia/ComfyUI_windows_portable/ComfyUI/main.py';
  assert.equal(require('../folders-core.cjs').resolveComfy('C:\\dl\\ComfyUI_nvidia', has), 'C:/dl/ComfyUI_nvidia/ComfyUI_windows_portable/ComfyUI');
});

test('a folder without ComfyUI, a missing folder and an unknown key are refused and nothing is saved', (t) => {
  const d = tmp(t); const data = path.join(d, 'data');
  assert.match(F.saveFolder(data, 'comfyRoot', d).error, /not a ComfyUI folder/);
  assert.match(F.saveFolder(data, 'modelsRoot', path.join(d, 'nope')).error, /does not exist/);
  assert.match(F.saveFolder(data, 'vault', d).error, /Unknown folder/);
  assert.deepEqual(F.read(data), {});
});

test('paths.cjs uses a saved folder, a CC_ variable still wins, and reset goes back to finding it', (t) => {
  const d = tmp(t); const data = path.join(d, 'data'); const models = path.join(d, 'my-models');
  fs.mkdirSync(models);
  F.saveFolder(data, 'modelsRoot', models);
  assert.equal(P.build({ CC_DATA_DIR: data, USERPROFILE: d }).MODELS_ROOT, fwd(models));
  assert.equal(P.build({ CC_DATA_DIR: data, USERPROFILE: d, CC_MODELS_ROOT: 'X:/m' }).MODELS_ROOT, 'X:/m');
  F.resetFolder(data, 'modelsRoot');
  assert.notEqual(P.build({ CC_DATA_DIR: data, USERPROFILE: d }).MODELS_ROOT, fwd(models));
});

test('a broken folders.json is ignored, not fatal', (t) => {
  const d = tmp(t); const data = path.join(d, 'data'); fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'folders.json'), '{not json');
  assert.deepEqual(F.read(data), {});
  assert.ok(P.build({ CC_DATA_DIR: data, USERPROFILE: d }).COMFY_ROOT);
});

test('ffmpeg folder: the folder with ffmpeg.exe and ffprobe.exe, or its bin folder; anything else is refused', () => {
  const F = require('../folders-core.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-pick-'));
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin); fs.writeFileSync(path.join(bin, 'ffmpeg.exe'), '');
  const data = path.join(dir, 'data');
  assert.match(F.saveFolder(data, 'ffmpegDir', dir).error, /needs both ffmpeg\.exe and ffprobe\.exe/);
  fs.writeFileSync(path.join(bin, 'ffprobe.exe'), '');
  const r = F.saveFolder(data, 'ffmpegDir', dir);
  assert.equal(r.ok, true); assert.match(r.path, /\/bin$/);
  assert.equal(F.saveFolder(data, 'ffmpegDir', data.replace(/data$/, '') + 'bin/..').ok, true);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-none-'));
  assert.match(F.saveFolder(data, 'ffmpegDir', empty).error, /needs both/);
  assert.equal(F.saveFolder(data, 'agentApps', empty).ok, true);
});

test('Knowledge first run: a picked vault folder is saved as vaultRoot', (t) => {
  const data = tmp(t), vault = tmp(t);
  const r = F.saveFolder(data, 'vaultRoot', vault);
  assert.equal(r.ok, true);
  assert.equal(F.read(data).vaultRoot, fwd(vault).replace(/\/+$/, ''));
});

test('createVault makes an empty vault with a welcome note and Inbox, and saves it', (t) => {
  const data = tmp(t), docs = tmp(t);
  const r = F.createVault(data, docs, { now: () => new Date('2026-12-08T10:00:00Z') });
  assert.equal(r.ok, true);
  assert.ok(fs.existsSync(path.join(docs, 'LimeSauce Vault', 'Inbox')));
  const welcome = fs.readFileSync(path.join(docs, 'LimeSauce Vault', 'Welcome.md'), 'utf8');
  assert.match(welcome, /2026-12-08/);
  assert.ok(!/—/.test(welcome), 'no em dashes');
  assert.equal(F.read(data).vaultRoot, r.path);
});

test('createVault never writes into a folder that already has files', (t) => {
  const data = tmp(t), docs = tmp(t);
  fs.mkdirSync(path.join(docs, 'LimeSauce Vault'));
  fs.writeFileSync(path.join(docs, 'LimeSauce Vault', 'mine.md'), 'keep');
  const r = F.createVault(data, docs);
  assert.equal(r.ok, false);
  assert.equal(fs.readFileSync(path.join(docs, 'LimeSauce Vault', 'mine.md'), 'utf8'), 'keep');
  assert.equal(F.read(data).vaultRoot, undefined);
});

test('the helper apps: OpenShorts itself saves the folder around it, and the setup check wants OpenShorts there', (t) => {
  const data = tmp(t), apps = tmp(t), empty = tmp(t), own = path.join(apps, 'openshorts');
  fs.mkdirSync(own); fs.writeFileSync(path.join(own, 'launch-local.py'), '');
  const want = fwd(apps).replace(/\/+$/, '');
  assert.equal(F.saveFolder(data, 'agentApps', own, { needs: 'openshorts' }).path, want);
  assert.equal(F.saveFolder(data, 'agentApps', apps, { needs: 'openshorts' }).path, want);
  const no = F.saveFolder(data, 'agentApps', empty, { needs: 'openshorts' });
  assert.equal(no.ok, false); assert.match(no.error, /holds the openshorts folder/);
  assert.equal(F.read(data).agentApps, want, 'a refused folder changes nothing');
  const named = path.join(empty, 'shorts-main'); fs.mkdirSync(named); fs.writeFileSync(path.join(named, 'launch-local.py'), '');
  assert.equal(F.saveFolder(data, 'agentApps', named).ok, false);
});
