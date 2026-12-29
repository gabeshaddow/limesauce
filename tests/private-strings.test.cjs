'use strict';
// Nothing in the files a stranger gets may belong to one person: names, folders, addresses, ids or keys.
// What a person's own copy needs is read from their data folder instead (personal-pack.cjs, owner-core.cjs, vault-layout.cjs).
//
// The patterns are the ones scripts/public-export.cjs uses. Real names are never written in here: they come from a words
// file outside the repo (CC_PRIVATE_WORDS), and in the maker's own repo also from the name git signs commits with.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { scanText, readWords, wordRe } = require('../scripts/public-export.cjs');
const ROOT = path.join(__dirname, '..');
const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', windowsHide: true, maxBuffer: 1e8, stdio: ['ignore', 'pipe', 'ignore'] });
const yml = fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8').split(/\r?\n/);
const patterns = yml.slice(yml.indexOf('files:') + 1, yml.indexOf('win:')).map((l) => (/^\s+-\s+"?([^"\s]+)"?\s*(?:#.*)?$/.exec(l) || [])[1]).filter(Boolean);
const ships = (rel) => { let yes = false; for (const p of patterns) { const neg = p.startsWith('!'); if (path.posix.matchesGlob(rel, neg ? p.slice(1) : p)) yes = !neg; } return yes; };
const TEXT = /\.(cjs|mjs|js|json|py|ps1|bat|cmd|ya?ml|txt|html|css|md|svg)$/i;

/** Every file that could be published. A copy that was downloaded as a zip has no git: then every file in the folder. */
function repoFiles() {
  try { return git('ls-files', '-co', '--exclude-standard').split('\n').filter((f) => f && fs.existsSync(path.join(ROOT, f))); } catch { /* no git here */ }
  const walk = (at) => fs.readdirSync(path.join(ROOT, at), { withFileTypes: true }).flatMap((e) => (/^(node_modules|dist|\.git|\.cache|proof|__pycache__)$/.test(e.name) ? [] : e.isDirectory() ? walk(at + e.name + '/') : [at + e.name]));
  return walk('');
}
// The pages ship built (renderer2/dist), so their source is read as well: dist is not in git.
const files = repoFiles().filter((f) => !/\/vendor\//.test(f) && ((ships(f) && TEXT.test(f)) || /^renderer2\/src\/.*\.(ts|tsx|css)$/.test(f)));

function privateWords() {
  if (process.env.CC_PRIVATE_WORDS) return readWords(process.env.CC_PRIVATE_WORDS, ROOT).words;
  if (!fs.existsSync(path.join(ROOT, 'docs', 'evolve'))) return []; // not the maker's repo: a stranger's own name is their business
  let name = ''; try { name = git('config', 'user.name').trim(); } catch { /* no name set */ }
  return [name, ...name.split(/\s+/), name.replace(/\s+/g, '')].filter((w) => w.length > 3).map((w) => ({ w, re: wordRe(w) }));
}

test('no file a stranger gets holds anything of one person', () => {
  assert.ok(files.length > 400, 'the list of shipped files was read');
  const words = { words: privateWords(), look: [] };
  const bad = files.flatMap((f) => scanText(fs.readFileSync(path.join(ROOT, f), 'utf8'), f, words)).map((h) => `${h.file}:${h.line} ${h.what}`); // places only, never the text itself
  assert.deepEqual(bad, []);
});

test('the check sees a name on its own, joined and in an id, and leaves other words alone', () => {
  const words = { words: ['Zorblatt', 'Zorblatt Quill'].map((w) => ({ w, re: wordRe(w) })), look: [] };
  for (const s of ["actor: 'zorblatt'", '"author": "Zorblatt Quill",', 'zorblatts-pc', '@zorblatt_1']) assert.ok(scanText(s, 'x', words).length, s);
  assert.deepEqual(scanText('Zorblattian', 'x', words), []);
});

test('the maker\'s own pages are fine in config/maker.json, and nowhere else', () => {
  const words = { words: [{ w: 'Zorblatt', re: wordRe('Zorblatt') }], look: [] }, link = '    { "place": "YouTube", "handle": "@Zorblatt", "url": "https://www.youtube.com/@Zorblatt" },';
  assert.deepEqual(scanText(link + '\n  "coffeeUrl": "https://buymeacoffee.com/zorblatt",', 'config/maker.json', words), []);
  const taste = '  "taste": { "name": "Zorblatt Quill", "url": "https://zorblatt.com/taste/" },';
  assert.deepEqual(scanText(taste, 'config/maker.json', words), []); assert.ok(scanText(taste, 'renderer2/src/x.ts', words).length); assert.ok(scanText(taste.replace('/taste/"', '/home/"'), 'config/maker.json', words).length);
  assert.ok(scanText(link, 'config/other.json', words).length); assert.ok(scanText('  "name": "Zorblatt",', 'config/maker.json', words).length);
  const own = '  "owner": "zorblatt",', hub = '  "github": "zorblatt",\n  "starUrl": "https://github.com/zorblatt/limesauce",';
  assert.deepEqual([scanText(own, 'config/app-release.json', words), scanText(hub, 'config/maker.json', words)], [[], []]);
  assert.ok(scanText(own, 'config/maker.json', words).length); assert.ok(scanText(own, 'package.json', words).length); assert.ok(scanText(hub, 'config/app-release.json', words).length === 2);
  assert.ok(scanText('  "starUrl": "https://github.com/zorblatt/other",', 'config/maker.json', words).length);
  assert.ok(scanText('  "coffeeUrl": "https://buymeacoffee.com/zorblatt", "note": "Zorblatt"', 'config/maker.json', words).length);
});
