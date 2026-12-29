'use strict';
const test = require('node:test');
const assert = require('node:assert');
const pack = require('../personal-pack.cjs');

test('override: has() and read() with fallback', () => {
  pack.useForThisProcess({ 'youtube-research': { competitors: [1] } });
  assert.strictEqual(pack.has(), true);
  assert.deepStrictEqual(pack.read('youtube-research', null), { competitors: [1] });
  assert.strictEqual(pack.read('missing', 'fb'), 'fb');
  pack.useForThisProcess({});
  assert.strictEqual(pack.has(), false);
  pack.useForThisProcess(null);
});

test('rejects names that could leave the folder', () => {
  assert.throws(() => pack.read('../owner'), /bad pack name/);
});
