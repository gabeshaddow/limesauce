'use strict';
// Gathers the licence text of everything made by other people that is built into the screens (renderer2) or loaded by
// the app itself (package.json dependencies) into one file that ships with LimeSauce: THIRD-PARTY-LICENSES.txt.
// Run it alone with: node scripts/collect-licences.cjs. "npm run build:ui" runs it after the screens are built.
// It goes through the installed packages only and never goes online. It stops with an error, and writes nothing, when a
// package has no licence it can show, or is under the GPL or AGPL: that code may not be built into LimeSauce. tests/third-party-licences.test.cjs compares the file with a real vite build.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const TEXTS = path.join(__dirname, 'licence-texts');
const OUT = path.join(ROOT, 'THIRD-PARTY-LICENSES.txt');
// Build tools that leave a little of themselves in the built screens: Tailwind's base styles and Vite's loader.
const BUILD_TOOLS = ['tailwindcss', 'vite'];
// Asked for by a package, but never built in: renderer2/vite.config.ts puts an empty file in its place.
const REPLACED = ['rvfc-polyfill'];
const LICENCE_FILE = /^(licen[cs]e|copying|copyright|notice)([-_.]?\w+)*$/i;

const clean = (s) => String(s).replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').replace(/^\n+|\n+$/g, '');
const read = (f) => clean(fs.readFileSync(f, 'utf8'));
const shared = (name) => read(path.join(TEXTS, name));

/** The folder of package `name` as Node finds it from `from`: the nearest node_modules on the way up. */
function findPackage(from, name) {
  for (let d = from; ; d = path.dirname(d)) {
    const p = path.join(d, 'node_modules', name);
    if (fs.existsSync(path.join(p, 'package.json'))) return p;
    if (path.dirname(d) === d) return null;
  }
}

/** Every package `base` needs to run, direct and through others, as folders. `extra` adds packages by name, `skip` leaves some out. */
function closure(base, extra = [], skip = []) {
  const seen = new Set();
  const visit = (from, names, optional = false) => {
    for (const name of names) {
      if (skip.includes(name)) continue;
      const dir = findPackage(from, name);
      if (!dir) { if (optional) continue; throw new Error(`${name} is not installed. Run npm install first.`); }
      if (seen.has(dir)) continue;
      seen.add(dir);
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
      visit(dir, Object.keys(pkg.dependencies || {}));
      visit(dir, Object.keys(pkg.optionalDependencies || {}), true);
    }
  };
  visit(base, Object.keys(JSON.parse(fs.readFileSync(path.join(base, 'package.json'), 'utf8')).dependencies || {}));
  for (const name of extra) { const dir = findPackage(base, name); if (!dir) throw new Error(`${name} is not installed. Run npm install first.`); seen.add(dir); }
  return [...seen];
}

const personName = (a) => (typeof a === 'string' ? a.replace(/\s*[<(].*$/, '').trim() : a && a.name ? String(a.name).trim() : '');
const licenceName = (pkg) => (typeof pkg.license === 'string' ? pkg.license : pkg.license && pkg.license.type) || (Array.isArray(pkg.licenses) ? pkg.licenses.map((l) => l.type || l).join(' OR ') : '');

/** Is this under the GPL or AGPL, with no other licence to pick? "MIT OR GPL-3.0" leaves a choice, the LGPL is another licence. */
function isGpl(licence, text = '') {
  const gpl = (s) => /\bA?GPL\b|(?<!LESSER |LIBRARY )GENERAL PUBLIC LICEN[CS]E/i.test(s.replace(/[-_]?v?\d[\w.+]*/gi, ' '));
  if (licence.replace(/[()]/g, ' ').split(/\s+OR\s+/i).every(gpl)) return true;
  // The text says it when the name does not. A package with a choice, or under the LGPL, may carry the GPL text as well.
  if (/\sOR\s|\bLGPL|LESSER GENERAL/i.test(licence)) return false;
  return /^\W*GNU (AFFERO )?GENERAL PUBLIC LICENSE\W*$/im.test(text);
}
function refuseGpl(name, licence, text) {
  if (isGpl(licence, text)) throw new Error(`${name} is under the GPL or AGPL (${licence || 'its licence file says so'}). That code may not be built into LimeSauce. Take it out, or put something else in its place in renderer2/vite.config.ts.`);
}

/** One package -> { name, version, licence, text }. No licence file: the standard text its licence field names. */
function describe(dir) {
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const licence = licenceName(pkg);
  const files = fs.readdirSync(dir).filter((f) => LICENCE_FILE.test(f) && fs.statSync(path.join(dir, f)).isFile()).sort();
  const texts = files.map((f) => read(path.join(dir, f))).filter(Boolean);
  let text;
  if (texts.length) text = [...new Set(texts)].join('\n\n');
  else {
    const holder = personName(pkg.author);
    const why = `This package has no licence file of its own. Its package.json says: ${licence || 'nothing'}.`;
    const who = holder ? '' : ' It does not name a copyright holder.';
    if (licence === 'MIT') text = `${why}${who}\n\nMIT License\n\n${holder ? `Copyright (c) ${holder}\n\n` : ''}${shared('MIT.txt')}`;
    else if (licence === 'Apache-2.0') text = `${why}${who}\n\n${holder ? `Copyright ${holder}\n\n` : ''}${shared('Apache-2.0.txt')}`;
    else throw new Error(`${pkg.name} ${pkg.version} has no licence file, and there is no standard text here for "${licence || 'no licence'}". Look at the package and decide before it ships.`);
  }
  refuseGpl(`${pkg.name} ${pkg.version}`, licence, text);
  if (pkg.name === 'vite') text = viteText(text);
  return { name: pkg.name, version: pkg.version, licence: licence || 'see the text', text };
}

/** Vite's file also lists the tools packed inside Vite, which never reach the screens. Kept: Vite's own licence and that of
    the Rollup CommonJS plugin, whose small helper is written into the built code. */
function viteText(all) {
  const own = all.split(/^# Licenses of bundled dependencies/m)[0];
  const part = all.split(/^## /m).find((s) => s.split('\n')[0].includes('@rollup/plugin-commonjs'));
  if (own === all || !part) throw new Error('The licence file of vite looks different now. Check viteText in collect-licences.cjs.');
  return clean(own) + '\n\n@rollup/plugin-commonjs (its helper code)\n\n' + clean(part.split('\n').filter((l) => l.startsWith('>')).map((l) => l.replace(/^> ?/, '')).join('\n'));
}

/** What is compiled into JASSUB's wasm files. Its package holds only JASSUB's own licence, so these texts are kept here. */
function jassubParts(version) {
  const s = JSON.parse(fs.readFileSync(path.join(TEXTS, 'jassub', 'sources.json'), 'utf8'));
  if (s.version !== version) throw new Error(`jassub is ${version}, but scripts/licence-texts/jassub describes ${s.version}. Update sources.json and the texts first.`);
  return s;
}

const LINE = '='.repeat(100);
const THIN = '-'.repeat(100);

function collect({ root = ROOT, ui = path.join(root, 'renderer2'), tools = BUILD_TOOLS } = {}) {
  const byKey = new Map();
  // Left out only while the screens really build without it.
  const config = path.join(ui, 'vite.config.ts');
  const lines = fs.existsSync(config) ? fs.readFileSync(config, 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)) : [];
  const skip = REPLACED.filter((n) => lines.some((l) => l.includes(`/^${n}$/`) && l.includes('replacement:')));
  for (const dir of [...closure(ui, tools, skip), ...closure(root)]) { const d = describe(dir); byKey.set(d.name + ' ' + d.version, d); }
  const packages = [...byKey.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1));
  // Many packages share the very same text (Radix alone is about sixty): each text is written once, under all its names.
  const groups = new Map();
  for (const p of packages) groups.set(p.text, [...(groups.get(p.text) || []), p]);
  const out = [
    'THIRD-PARTY LICENCES',
    '',
    'LimeSauce uses code and fonts made by other people. This file holds their copyright lines and full licence texts.',
    'Each part belongs to its makers and keeps its own licence. LimeSauce\'s own licence (LICENSE.md) does not change that.',
    '',
    'Who made what, and everything LimeSauce runs or downloads but does not ship: THIRD-PARTY-NOTICES.md.',
    'Electron and Chromium: LICENSE.electron.txt and LICENSES.chromium.html, in the folder LimeSauce is installed in.',
    'Fonts for lyric videos, the face finder and the YuE2 score tools have their licence file next to them.',
    '',
    'Made by scripts/collect-licences.cjs from the installed packages. Do not edit it by hand.',
  ];
  for (const [text, list] of groups) out.push('', LINE, ...list.map((p) => `* ${p.name} ${p.version} (${p.licence})`), LINE, '', text);
  const jassub = packages.find((p) => p.name === 'jassub');
  if (jassub) {
    const s = jassubParts(jassub.version);
    out.push('', LINE, `* Inside JASSUB ${s.version}: the libraries in jassub-worker.wasm and jassub-worker-modern.wasm, and its spare font`, LINE, '',
      'JASSUB draws styled captions over video. Its two wasm files are separate files in resources/app/renderer2/dist/assets,',
      'so you can put your own build of the same version in their place. LimeSauce did not change them.',
      '', 'Source code of this exact version, with the exact version of every library in it (git submodules):', '  ' + s.source,
      'The package as it was published, with its TypeScript source:', '  ' + s.archive);
    for (const p of s.parts) refuseGpl(p.name, p.licence.replace(/\s*\(.*$/, ''));
    for (const p of s.parts) out.push('', THIN, `* ${p.name} (${p.licence})`, `  Source: ${p.source}`, THIN, '', ...(p.note ? [p.note, ''] : []), ...(p.copyright ? [...p.copyright, ''] : []), shared(p.text));
  }
  return { packages, text: out.join('\n') + '\n' };
}

if (require.main === module) {
  if (process.argv.length > 2) { console.log('Writes THIRD-PARTY-LICENSES.txt again. It takes no options, so nothing was done.'); process.exit(process.argv[2] === '--help' ? 0 : 1); }
  try {
    const { packages, text } = collect();
    fs.writeFileSync(OUT, text.replace(/\n/g, '\r\n'));
    console.log(`Licences of ${packages.length} packages written to ${path.basename(OUT)}.`);
  } catch (e) { console.error('Licences not collected: ' + e.message); process.exit(1); }
}

module.exports = { collect, describe, closure, isGpl, REPLACED, OUT };
