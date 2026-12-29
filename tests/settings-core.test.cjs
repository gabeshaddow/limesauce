'use strict';
// Control > Settings (redesign slice 12): settings round-trip through the persisted stores that already
// exist, on owned scratch folders only (never %APPDATA%/CommandCenter or the real model cache).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const SC = require('../settings-core.cjs');
const pref = require('../preview-preference.cjs');
const { createSecurity } = require('../security.cjs');
const N = require('../notify-core.cjs');

const ROOT = path.join(__dirname, '..');
function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-settings-'));
  const dataDir = path.join(dir, 'CommandCenter'); const previewDir = path.join(dir, '_model_browser');
  fs.mkdirSync(dataDir, { recursive: true }); fs.mkdirSync(previewDir, { recursive: true });
  return { dir, dataDir, previewDir };
}
function fakeIpc() { const h = {}; return { handle: (ch, fn) => { h[ch] = fn; }, call: (ch, ...a) => h[ch]({}, ...a), h }; }

test('preview preference round-trips through model-preview-preference.json and survives a fresh instance', () => {
  const { dataDir, previewDir } = scratch();
  const s = SC.createSettings({ dataDir, previewDir });
  const first = s.read();
  assert.equal(first.ok, true);
  assert.equal(first.preview.maxLevel, 'adult', 'everything is the default with no file');
  assert.deepEqual(first.preview.levels, ['safe', 'soft', 'adult']);
  assert.equal(first.stores.find(x => x.id === 'preview').exists, false);

  const saved = s.setPreview('soft');
  assert.equal(saved.ok, true);
  assert.equal(saved.preview.maxLevel, 'soft');
  // Read back from disk through the owning module and through a brand-new settings instance.
  assert.equal(pref.readPreference(previewDir).maxLevel, 'soft');
  const again = SC.createSettings({ dataDir, previewDir }).read();
  assert.equal(again.preview.maxLevel, 'soft');
  assert.equal(again.stores.find(x => x.id === 'preview').exists, true);

  assert.equal(s.setPreview('safe').preview.maxLevel, 'safe');
  assert.equal(JSON.parse(fs.readFileSync(pref.preferenceFile(previewDir), 'utf8')).maxLevel, 'safe');
});

test('unknown levels are refused without touching the stored preference', () => {
  const { dataDir, previewDir } = scratch();
  const s = SC.createSettings({ dataDir, previewDir });
  s.setPreview('soft');
  const before = fs.readFileSync(pref.preferenceFile(previewDir), 'utf8');
  for (const bad of ['x', 'mature', '', null, undefined, 3, { maxLevel: 'soft' }]) {
    const r = s.setPreview(bad);
    assert.equal(r.ok, false, String(bad));
    assert.match(r.error, /safe or soft/);
  }
  assert.equal(fs.readFileSync(pref.preferenceFile(previewDir), 'utf8'), before, 'stored bytes unchanged');
  // A malformed file fails closed to safe on read.
  fs.writeFileSync(pref.preferenceFile(previewDir), '{not json');
  assert.equal(s.read().preview.maxLevel, 'safe');
});

test('phone update settings round-trip through notify.json, the store the sheet edits via cc.notify', () => {
  const { dataDir, previewDir } = scratch();
  const a = N.createNotifier({ dataDir, send: async () => ({ ok: true }) });
  const r = a.setSettings({ enabled: false, quietStart: '22:00', quietEnd: '07:00', types: { needs: false } });
  assert.equal(r.ok, true);
  const b = N.createNotifier({ dataDir, send: async () => ({ ok: true }) });
  const s = b.settings();
  assert.equal(s.enabled, false); assert.equal(s.quietStart, '22:00'); assert.equal(s.quietEnd, '07:00');
  assert.equal(s.types.needs, false); assert.equal(s.types.done, true);
  const listed = SC.createSettings({ dataDir, previewDir }).read().stores.find(x => x.id === 'notify');
  assert.equal(listed.exists, true);
  assert.equal(listed.file, path.join(dataDir, 'notify.json'));
});

test('app password surface is status only: no hash, salt or password ever appears in a settings reply', () => {
  const { dataDir, previewDir } = scratch();
  const file = path.join(dataDir, 'security.json');
  const sec = createSecurity(file);
  const s = SC.createSettings({ dataDir, previewDir, securityStatus: () => sec.status() });
  assert.deepEqual(s.read().security, { known: true, setupRequired: true, locked: false });
  assert.equal(sec.setPassword('correct horse battery').ok, true);
  const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
  const reply = JSON.stringify(s.read());
  assert.ok(!reply.includes(rec.hash), 'hash not in reply');
  assert.ok(!reply.includes(rec.salt), 'salt not in reply');
  assert.ok(!reply.includes('correct horse battery'));
  assert.deepEqual(s.read().security, { known: true, setupRequired: false, locked: false });
  // A fresh security instance (next app start) is locked until unlocked.
  const s2 = SC.createSettings({ dataDir, previewDir, securityStatus: () => createSecurity(file).status() });
  assert.deepEqual(s2.read().security, { known: true, setupRequired: false, locked: true });
  // A throwing status source is reported as unknown, never as unlocked.
  const s3 = SC.createSettings({ dataDir, previewDir, securityStatus: () => { throw Error('boom'); } });
  assert.deepEqual(s3.read().security, { known: false, setupRequired: null, locked: null });
});

test('cc:settings IPC: reads allowed while locked, the preference write is lock-gated, unknown ops refused', async () => {
  const { dataDir, previewDir } = scratch();
  const ipc = fakeIpc();
  let locked = true;
  SC.registerSettingsIpc({ ipcMain: ipc, isLocked: () => locked, lockedReply: () => ({ ok: false, error: 'locked', locked: true }), settings: SC.createSettings({ dataDir, previewDir }) });
  assert.equal((await ipc.call('cc:settings', 'read')).ok, true);
  const w = await ipc.call('cc:settings', 'setPreview', 'soft');
  assert.equal(w.locked, true);
  assert.equal(pref.readPreference(previewDir).maxLevel, 'adult', 'locked write did not persist');
  locked = false;
  assert.equal((await ipc.call('cc:settings', 'setPreview', 'soft')).preview.maxLevel, 'soft');
  assert.equal((await ipc.call('cc:settings', 'delete')).ok, false);
});

test('bridge wiring: preload allowlist matches settings-core ops and main registers cc:settings', () => {
  const preload = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
  const m = preload.match(/settings: \(op, arg\) => \((\[[^\]]*\])\.includes\(op\) \? ipcRenderer\.invoke\('cc:settings'/);
  assert.ok(m, 'preload exposes cc.settings through an allowlist');
  assert.deepEqual(JSON.parse(m[1].replace(/'/g, '"')), SC.OPS);
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.match(main, /require\('\.\/settings-core\.cjs'\)[^\n]*registerSettingsIpc\([^\n]*previewDir: P\.STUDIO_DIR/);
});
