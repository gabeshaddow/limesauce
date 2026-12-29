'use strict';
// Faceless thumbnail python and the Hyperframes ffmpeg PATH (Phase 0 hardening, audit #10 and #11).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const HF = require('../hyperframes-render.cjs');
const { defaultPython, createThumbService } = require('../thumb-service.cjs');

test('Hyperframes child gets the Hermes ffmpeg first on PATH, once, and keeps the rest', () => {
  const ff = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-'));
  const env = HF.childEnv({ Path: 'C:\\Windows;C:\\Other', FOO: '1' }, ff);
  assert.equal(env.Path.split(path.delimiter)[0], ff);
  assert.ok(env.Path.endsWith('C:\\Windows;C:\\Other'));
  assert.equal(env.FOO, '1');
  assert.equal(HF.childEnv(env, ff).Path, env.Path, 'not added twice');
  assert.equal(HF.childEnv({ PATH: 'x' }, path.join(ff, 'missing')).PATH, 'x', 'a missing ffmpeg folder is not added');
});

test('Hyperframes spawns the CLI with that env', async () => {
  const calls = [];
  const { EventEmitter } = require('node:events');
  const spawn = (exe, args, opts) => {
    calls.push(opts);
    const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.pid = 1; c.kill = () => {};
    setImmediate(() => c.emit('close', 1));
    return c;
  };
  const ff = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hfd-'));
  const r = HF.createHyperframesRenderer({ dataDir, cli: { exe: 'node', pre: ['hf.mjs'], shell: false, via: 'test' }, spawn, gpuBusy: async () => false, ffmpegDir: ff });
  await r.render({ template: 'title-card', data: { title: 'Hi' }, out: path.join(dataDir, 'o.mp4'), owner: 'test' }).catch(() => {});
  for (let i = 0; i < 50 && !calls.length; i++) await new Promise((res) => setTimeout(res, 20));
  assert.ok(calls.length, 'the CLI was started');
  const key = Object.keys(calls[0].env).find((k) => k.toUpperCase() === 'PATH');
  assert.equal(calls[0].env[key].split(path.delimiter)[0], ff);
});

test('thumbnails never run a bare python: CC_PYTHON, then ComfyUI embedded python', () => {
  const fake = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'py-')), 'python.exe');
  fs.writeFileSync(fake, '');
  assert.equal(defaultPython({ CC_PYTHON: fake }), fake);
  const P = require('../paths.cjs');
  if (fs.existsSync(P.COMFY_PYTHON)) assert.equal(defaultPython({}), P.COMFY_PYTHON);
  assert.ok(createThumbService({}).compositeArgs({ out: 'x.jpg', lines: ['A'] }).length > 0);
});
