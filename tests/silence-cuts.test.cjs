'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../silence-cuts.cjs');

test('auto-editor v1 timeline to parts to keep, in seconds', () => {
  const j = { version: '1', source: 't.mp4', timebase: '25/1', chunks: [[0, 56, 1.0], [56, 95, 99999.0], [95, 156, 1.0], [156, 200, 99999.0]] };
  assert.deepEqual(S.keepsFromV1(j), [[0, 2.24], [3.8, 6.24]]);
  assert.deepEqual(S.keepsFromV1({ timebase: '30000/1001', chunks: [[0, 30, 1], [30, 60, 1]] }), [[0, 2.002]]);
  assert.throws(() => S.keepsFromV1({ chunks: [] }));
});

test('findKeeps refuses a missing tool or file without running anything', async () => {
  let ran = false;
  const run = () => { ran = true; };
  assert.match((await S.findKeeps(null, __filename, { run })).error, /not installed/);
  assert.match((await S.findKeeps('x.exe', 'C:/nope/none.mp4', { run })).error, /not on this PC/);
  assert.equal(ran, false);
});
