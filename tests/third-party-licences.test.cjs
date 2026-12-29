'use strict';
// THIRD-PARTY-LICENSES.txt ships the licence text of everything built into the screens. It is compared with a real vite
// build (in memory), so a package that starts to ship without its licence text is noticed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { collect, describe, isGpl, REPLACED, OUT } = require('../scripts/collect-licences.cjs');
const { bundledPackages, packageOf } = require('./bundled-packages.cjs');
const ROOT = path.join(__dirname, '..');
const shipped = fs.readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n');
/** The licence text under a package's name in the file. */
const textOf = (name) => { const at = shipped.indexOf(`\n* ${name} `); assert.ok(at >= 0, name + ' is in the file'); const from = shipped.indexOf('\n=====', at); const to = shipped.indexOf('\n=====', from + 5); return shipped.slice(shipped.indexOf('\n', from + 1), to < 0 ? undefined : to).trim(); };

test('the file is there and is what the installed packages say now', () => {
  assert.equal(shipped, collect().text, 'run: node scripts/collect-licences.cjs');
});

test('every package vite really puts in the screens has its licence text in the file', async () => {
  const real = await bundledPackages();
  for (const must of ['react', 'react-dom', 'three', 'jassub', 'tailwindcss', 'vite', '@fontsource-variable/geist', '@fontsource-variable/geist-mono', '@fontsource-variable/space-grotesk']) assert.ok(real.has(must), 'the build was read: ' + must);
  for (const [name] of real) assert.ok(textOf(name).length > 400, name + ' has a licence text');
});

test('no GPL or AGPL package is in the screens, and none of rvfc-polyfill is left in a real build', async () => {
  const real = await bundledPackages(); const nameOf = new Map(collect().packages.map((p) => [p.name, p]));
  for (const [name] of real) { const p = nameOf.get(name); assert.ok(p, name); assert.equal(isGpl(p.licence, p.text), false, name + ' is under ' + p.licence); }
  for (const name of REPLACED) { assert.ok(!real.has(name), name + ' is not built in'); assert.ok(!shipped.includes('* ' + name + ' '), name + ' is not in the file'); }
  // The files as they are written, without squeezing names, so a leftover would be readable.
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-ui-')), ui = path.join(ROOT, 'renderer2');
  try {
    const { build } = await import(require('node:url').pathToFileURL(path.join(ui, 'node_modules/vite/dist/node/index.js')).href);
    await build({ root: ui, configFile: path.join(ui, 'vite.config.ts'), logLevel: 'error', build: { outDir: out, emptyOutDir: true, minify: false } });
    const js = fs.readdirSync(out, { recursive: true }).map(String).filter((f) => /\.(js|html)$/.test(f)).map((f) => fs.readFileSync(path.join(out, f), 'utf8')).join('\n');
    const theirs = fs.readFileSync(path.join(ui, 'node_modules/rvfc-polyfill/index.js'), 'utf8');
    const marks = ['getVideoPlaybackQuality', '_rvfcpolyfillmap']; for (const m of marks) assert.ok(theirs.includes(m), 'a mark of the package: ' + m);
    assert.ok(js.includes('requestVideoFrameCallback'), 'JASSUB is in the build and uses the one built into Electron');
    assert.deepEqual([...marks.filter((m) => new RegExp(m + '\\b').test(js)), ...(/HTMLVideoElement\.prototype\.requestVideoFrameCallback\s*=/.test(js) ? ['sets it'] : [])], []);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('what the app itself loads is in the file too', () => {
  for (const name of Object.keys(require('../package.json').dependencies)) assert.match(textOf(name), /Permission is hereby granted/);
});

test('JASSUB carries the texts of the libraries inside it, for this exact version', () => {
  const version = require('../renderer2/node_modules/jassub/package.json').version;
  const part = shipped.slice(shipped.indexOf(`* Inside JASSUB ${version}`));
  assert.match(part, /https:\/\/github\.com\/ThaUnknown\/jassub\/tree\/[0-9a-f]{40}\n/);
  assert.ok(part.includes(`jassub-${version}.tgz`));
  for (const s of ['GNU LESSER GENERAL PUBLIC LICENSE', 'Version 2.1, February 1999', 'END OF TERMS AND CONDITIONS', 'The FreeType Project LICENSE', 'HarfBuzz is licensed under the so-called "Old MIT" license', 'Copyright (C) 2004 Sharif FarsiWeb, Inc', 'libass contributors', 'Copyright (c) 2012 Red Hat, Inc.']) assert.ok(part.includes(s), s);
});

test('the three screen fonts carry their copyright line and the whole font licence', () => {
  for (const [f, who] of [['geist', 'The Geist Project Authors'], ['geist-mono', 'The Geist Project Authors'], ['space-grotesk', 'The Space Grotesk Project Authors']]) {
    const t = textOf('@fontsource-variable/' + f);
    assert.ok(t.includes(who)); assert.match(t, /SIL OPEN FONT LICENSE Version 1\.1/); assert.match(t, /OTHER DEALINGS IN THE FONT SOFTWARE/);
  }
});

const fake = (pkg, files = {}) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lic-')); fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0', ...pkg })); for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(d, f), t); return d; };

test('a package without a licence file gets the standard text and only the holder it names', () => {
  const mit = describe(fake({ license: 'MIT', author: 'Ann Maker <ann@example.com> (https://x.example)' })).text;
  assert.match(mit, /^Copyright \(c\) Ann Maker$/m); assert.match(mit, /Permission is hereby granted/); assert.ok(!mit.includes('ann@'));
  const nobody = describe(fake({ license: 'Apache-2.0' })).text;
  assert.match(nobody, /does not name a copyright holder/); assert.match(nobody, /Apache License/); assert.ok(!/^Copyright/m.test(nobody));
  assert.equal(describe(fake({ license: 'MIT', author: 'Ann' }, { 'LICENSE.md': 'The words\r\nof Ann' })).text, 'The words\nof Ann');
});

test('a licence nobody looked at stops the build', () => {
  assert.throws(() => describe(fake({ license: 'SEE LICENSE IN EULA' })), /no licence file/);
  assert.throws(() => describe(fake({})), /no licence file/);
});

test('GPL or AGPL code stops the licence file, a choice of licence or the LGPL does not', () => {
  for (const l of ['GPL-3.0', 'GPL-2.0-or-later', 'AGPL-3.0-only', 'GPLv3', '(GPL-2.0 OR AGPL-3.0)', 'MIT AND GPL-3.0', 'GNU General Public License v3']) assert.throws(() => describe(fake({ license: l }, { LICENSE: 'words' })), /under the GPL or AGPL/, l);
  for (const license of [undefined, 'SEE LICENSE IN LICENSE', 'MIT']) assert.throws(() => describe(fake({ license }, { LICENSE: '                    GNU GENERAL PUBLIC LICENSE\n                       Version 3, 29 June 2007\n' })), /under the GPL or AGPL/, String(license));
  for (const l of ['(MIT OR GPL-3.0-or-later)', 'LGPL-2.1-or-later', 'LGPLv3', 'MIT', 'Apache-2.0']) assert.equal(describe(fake({ license: l }, { LICENSE: 'words' })).licence, l);
});

test('a GPL package that a screen package pulls in stops it, and rvfc-polyfill is skipped only while vite leaves it out', () => {
  const root = fake({}), ui = path.join(root, 'renderer2');
  const pkg = (dir, p) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '1.0.0', license: 'MIT', author: 'Ann', ...p })); };
  const config = (t) => fs.writeFileSync(path.join(ui, 'vite.config.ts'), t), go = () => collect({ root, ui, tools: [] }).packages.map((p) => p.name);
  pkg(ui, { dependencies: { a: '1' } }); pkg(path.join(ui, 'node_modules/a'), { name: 'a', dependencies: { 'rvfc-polyfill': '1' } }); pkg(path.join(ui, 'node_modules/rvfc-polyfill'), { name: 'rvfc-polyfill', license: 'GPL-3.0' });
  fs.writeFileSync(path.join(ui, 'node_modules/rvfc-polyfill/LICENSE'), 'words');
  assert.throws(go, /rvfc-polyfill 1\.0\.0 is under the GPL/);
  const line = "resolve: { alias: [{ find: /^rvfc-polyfill$/, replacement: 'x' }] },";
  config('  // ' + line); assert.throws(go, /under the GPL/);
  config('  ' + line); assert.deepEqual(go(), ['a']);
  pkg(path.join(ui, 'node_modules/a'), { name: 'a', dependencies: { b: '1' } }); pkg(path.join(ui, 'node_modules/b'), { name: 'b', license: 'AGPL-3.0' }); fs.writeFileSync(path.join(ui, 'node_modules/b/LICENSE'), 'words');
  assert.throws(go, /b 1\.0\.0 is under the GPL or AGPL/);
});

test('it is on the packaging list, and the screens build makes it', () => {
  const files = fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8').split(/\r?\n/);
  assert.ok(files.slice(files.indexOf('files:'), files.indexOf('win:')).includes('  - ' + path.basename(OUT)));
  assert.match(require('../package.json').scripts['build:ui'], /run build && node scripts\/collect-licences\.cjs$/);
});

test('packageOf reads the package from a path', () => {
  assert.equal(packageOf('C:\\a\\node_modules\\@s\\p\\x.js'), '@s/p'); assert.equal(packageOf('/a/node_modules/b/node_modules/c/i.js?x'), 'c'); assert.equal(packageOf('/a/src/i.js'), null);
});
