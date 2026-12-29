'use strict';
// UI copy rule: no em dashes in anything the app shows. Code comments may use them; strings may not.
// Scans every renderer source file and the main-process files whose strings reach the screen.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SHOWN_MAIN = ['system-health.cjs', 'local-models.cjs', 'lyric-studio.cjs', 'lyric-core.cjs', 'config/lyric-templates.json', 'post-ipc.cjs'];

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(tsx?|css)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

/** Source with comments blanked out: block comments, then line comments that start a line or follow a space or semicolon. */
function code(src) {
  return src.replace(/\r/g, '').replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .split('\n').map((l) => l.replace(/(^|[\s;{}(),])\/\/.*$/, '$1')).join('\n');
}

function dashes(file) {
  const lines = code(fs.readFileSync(file, 'utf8')).split('\n');
  const hits = [];
  lines.forEach((l, i) => { if (l.includes('\u2014')) hits.push(`${path.relative(ROOT, file)}:${i + 1}`); });
  return hits;
}

test('no em dash in renderer strings or styles', () => {
  const hits = walk(path.join(ROOT, 'renderer2', 'src')).flatMap(dashes);
  assert.deepStrictEqual(hits, []);
});

test('no em dash in main-process text that reaches the screen', () => {
  const hits = SHOWN_MAIN.flatMap((f) => dashes(path.join(ROOT, f)));
  assert.deepStrictEqual(hits, []);
});
