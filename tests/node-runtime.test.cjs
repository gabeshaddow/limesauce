'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { nodeRuntime, findSystemNode } = require('../node-runtime.cjs');
const APP = 'C:/Apps/LimeSauce/LimeSauce.exe';
const inApp = { versions: { electron: '45' }, execPath: APP };

test('a PC without Node.js runs scripts in the app itself, always with ELECTRON_RUN_AS_NODE', () => {
  for (const sqlite of [true, false]) assert.deepEqual(nodeRuntime({ ...inApp, sqlite, env: {}, exists: () => false }), { bin: APP, env: { ELECTRON_RUN_AS_NODE: '1' } });
});
test('system Node goes first, except for scripts that need node:sqlite', () => {
  const o = { ...inApp, env: {}, exists: (p) => p === 'C:/Program Files/nodejs/node.exe' };
  assert.deepEqual(nodeRuntime(o), { bin: 'C:/Program Files/nodejs/node.exe', env: {} });
  assert.equal(nodeRuntime({ ...o, sqlite: true }).bin, APP);
});
test('CC_SYSTEM_NODE wins over both', () => {
  const o = { ...inApp, env: { CC_SYSTEM_NODE: 'X:/node.exe' }, exists: () => true };
  assert.equal(nodeRuntime(o).bin, 'X:/node.exe');
  assert.equal(nodeRuntime({ ...o, sqlite: true }).bin, 'X:/node.exe');
  assert.equal(findSystemNode({ CC_SYSTEM_NODE: 'X:/node.exe' }, () => false), null);
});
test('the app exe really has node:sqlite when started this way', { skip: process.platform !== 'win32' }, () => {
  const exe = path.join(__dirname, '..', 'node_modules', 'electron', 'dist', 'electron.exe');
  if (!fs.existsSync(exe)) return;
  const out = execFileSync(exe, ['-e', "const {DatabaseSync}=require('node:sqlite');console.log(new DatabaseSync(':memory:').prepare('select 41+1 n').get().n)"], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_NO_WARNINGS: '1' }, encoding: 'utf8', windowsHide: true });
  assert.equal(out.trim(), '42');
});
