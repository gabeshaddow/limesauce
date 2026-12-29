'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { appFolder } = require('../app-folder.cjs');

test('a new PC saves in LimeSauce; a PC with the old folder keeps it', () => {
  assert.equal(appFolder('C:/u', () => false), 'LimeSauce');
  assert.equal(appFolder('C:/u', (p) => p === path.join('C:/u', 'Downloads', 'Mission Control')), 'Mission Control');
});

test('no module spells the folder name itself, so all of them agree', () => {
  const root = path.join(__dirname, '..');
  const bad = [];
  for (const f of ['main.js', ...fs.readdirSync(root).filter((n) => n.endsWith('.cjs') && n !== 'app-folder.cjs')]) {
    if (/'(Videos|Downloads)', 'Mission Control'|getPath\('videos'\), 'Mission Control'/.test(fs.readFileSync(path.join(root, f), 'utf8'))) bad.push(f);
  }
  assert.deepEqual(bad, []);
});
