'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { migrateUserData, MARKER } = require('../userdata-migrate.cjs');

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'ud-mig-')); }
function put(file, text = 'x') { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); }

test('copies browser data once, skips caches and locks, keeps the old folder', () => {
  const root = tmp(), oldDir = path.join(root, 'Command Center'), newDir = path.join(root, 'LimeSauce');
  put(path.join(oldDir, 'Local Storage', 'leveldb', '000003.log'), 'prefs');
  put(path.join(oldDir, 'Partitions', 'yt', 'Cookies'), 'c');
  put(path.join(oldDir, 'Partitions', 'yt', 'Cache', 'data_0'), 'big');
  put(path.join(oldDir, 'Cache', 'data_1'), 'big');
  put(path.join(oldDir, 'SingletonLock'), '');
  const r = migrateUserData({ oldDir, newDir });
  assert.equal(r.migrated, true);
  assert.equal(fs.readFileSync(path.join(newDir, 'Local Storage', 'leveldb', '000003.log'), 'utf8'), 'prefs');
  assert.ok(fs.existsSync(path.join(newDir, 'Partitions', 'yt', 'Cookies')));
  assert.ok(!fs.existsSync(path.join(newDir, 'Cache')));
  assert.ok(!fs.existsSync(path.join(newDir, 'Partitions', 'yt', 'Cache')));
  assert.ok(!fs.existsSync(path.join(newDir, 'SingletonLock')));
  assert.ok(fs.existsSync(path.join(oldDir, 'Cache', 'data_1')), 'old folder untouched');
  assert.ok(fs.existsSync(path.join(newDir, MARKER)));
  // Second run is a no-op, even after the old data changes.
  put(path.join(oldDir, 'Local Storage', 'leveldb', '000003.log'), 'newer');
  assert.equal(migrateUserData({ oldDir, newDir }).reason, 'already done');
  assert.equal(fs.readFileSync(path.join(newDir, 'Local Storage', 'leveldb', '000003.log'), 'utf8'), 'prefs');
});

test('leaves a new folder that is already in use alone', () => {
  const root = tmp(), oldDir = path.join(root, 'old'), newDir = path.join(root, 'new');
  put(path.join(oldDir, 'Preferences'), 'old');
  put(path.join(newDir, 'Preferences'), 'mine');
  const r = migrateUserData({ oldDir, newDir });
  assert.equal(r.migrated, false);
  assert.equal(fs.readFileSync(path.join(newDir, 'Preferences'), 'utf8'), 'mine');
  assert.equal(migrateUserData({ oldDir, newDir }).reason, 'already done');
});

test('does nothing without an old folder or when both are the same', () => {
  const root = tmp();
  assert.equal(migrateUserData({ oldDir: path.join(root, 'none'), newDir: path.join(root, 'new') }).reason, 'nothing to carry over');
  assert.ok(!fs.existsSync(path.join(root, 'new')));
  assert.equal(migrateUserData({ oldDir: root, newDir: root }).reason, 'same folder');
});
