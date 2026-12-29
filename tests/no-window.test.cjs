'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { patchArgs, install } = require('../no-window.cjs');

const H = { windowsHide: true };
const cb = () => {};

test('spawn/execFile shapes get windowsHide', () => {
  assert.deepStrictEqual(patchArgs(['x'], true), ['x', H]);
  assert.deepStrictEqual(patchArgs(['x', ['a']], true), ['x', ['a'], H]);
  assert.deepStrictEqual(patchArgs(['x', ['a'], { cwd: 'c' }], true), ['x', ['a'], { cwd: 'c', windowsHide: true }]);
  assert.deepStrictEqual(patchArgs(['x', ['a'], cb], true), ['x', ['a'], H, cb]);
  assert.deepStrictEqual(patchArgs(['x', ['a'], { timeout: 1 }, cb], true), ['x', ['a'], { timeout: 1, windowsHide: true }, cb]);
  assert.deepStrictEqual(patchArgs(['x', { cwd: 'c' }], true), ['x', { cwd: 'c', windowsHide: true }]);
  assert.deepStrictEqual(patchArgs(['x', cb], true), ['x', H, cb]);
  assert.deepStrictEqual(patchArgs(['x', null, null, cb], true), ['x', null, H, cb]);
});

test('exec shapes get windowsHide', () => {
  assert.deepStrictEqual(patchArgs(['dir'], false), ['dir', H]);
  assert.deepStrictEqual(patchArgs(['dir', cb], false), ['dir', H, cb]);
  assert.deepStrictEqual(patchArgs(['dir', { cwd: 'c' }, cb], false), ['dir', { cwd: 'c', windowsHide: true }, cb]);
});

test('explicit windowsHide:false is respected', () => {
  const o = { windowsHide: false };
  assert.strictEqual(patchArgs(['x', [], o], true)[2], o);
});

test('install wraps a module once and only on win32', () => {
  const calls = [];
  const fake = { spawn: (...a) => calls.push(a), exec: (...a) => calls.push(a) };
  install(fake, 'linux');
  fake.spawn('x', []);
  assert.deepStrictEqual(calls.pop(), ['x', []]);
  install(fake, 'win32'); install(fake, 'win32');
  fake.spawn('x', []);
  assert.deepStrictEqual(calls.pop(), ['x', [], H]);
  fake.exec('dir', cb);
  assert.deepStrictEqual(calls.pop(), ['dir', H, cb]);
});

test('real spawnSync still works through the shim', { skip: process.platform !== 'win32' }, () => {
  const cp = require('child_process');
  install(cp);
  const r = cp.spawnSync(process.execPath, ['-e', 'process.stdout.write("ok")'], { encoding: 'utf8' });
  assert.strictEqual(r.stdout, 'ok');
  const p = require('util').promisify(cp.execFile);
  return p(process.execPath, ['-e', 'process.stdout.write("ok2")']).then((o) => assert.strictEqual(o.stdout, 'ok2'));
});
