// The font for burned-in words: the title font when it can, a Windows font when it cannot.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fontFileFor } = require('../text-font.cjs');
const { dayName, timeName } = require('../safe-stem.cjs');

const TITLE = path.join(__dirname, '..', 'config', 'lyrics-fonts', 'Montserrat-ExtraBold.ttf');
const win = (n) => path.join(process.env.SystemRoot || 'C:/Windows', 'Fonts', n);

test('words the title font can draw stay in the title font', () => {
  for (const t of ['', 'Hello', "It's 100%: d\u00e9j\u00e0 vu\u2026", '\u041f\u0440\u0438\u0432\u0435\u0442']) assert.equal(fontFileFor(TITLE, t), TITLE, t);
  assert.equal(fontFileFor(null, '\u65e5\u672c'), null);
});

test('letters and emoji it lacks get a Windows font that has them', { skip: !fs.existsSync(win('msyhbd.ttc')) || !fs.existsSync(win('seguiemj.ttf')) }, () => {
  assert.equal(path.basename(fontFileFor(TITLE, 'Bread \u65e5\u672c')), 'msyhbd.ttc');
  assert.equal(path.basename(fontFileFor(TITLE, 'Hot \ud83d\udd25')), 'seguiemj.ttf');
});

test('dates in file names follow the clock of this PC', () => {
  const d = new Date(2026, 11, 7, 23, 5, 9);
  assert.equal(dayName(d), '2026-12-07'); assert.equal(timeName(d), '20261207-230509');
});
