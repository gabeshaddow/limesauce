'use strict';
// The installer ships a list of files (electron-builder.yml). This reads every shipped script and checks that each
// local file it requires, or opens next to itself, is on that list, and that private files are not.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { HAS_GIT, repoFiles } = require('./repo-files.cjs');
const ROOT = path.join(__dirname, '..');

const yml = fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8');
const lines = yml.split(/\r?\n/);
const patterns = lines.slice(lines.indexOf('files:') + 1, lines.indexOf('win:')).map((l) => (/^\s+-\s+"?([^"\s]+)"?\s*(?:#.*)?$/.exec(l) || [])[1]).filter(Boolean);
const ships = (rel) => {
  let yes = false;
  for (const p of patterns) { const neg = p.startsWith('!'); if (path.posix.matchesGlob(rel, neg ? p.slice(1) : p)) yes = !neg; }
  return yes;
};
const tracked = repoFiles();
// What git leaves out, and what is committed, only git can say. In a copy without git (a zip) those checks are skipped.
const NO_GIT = HAS_GIT ? false : 'this copy has no git';
const shipped = tracked.filter(ships);

// Opened only when the file happens to be there; the code has its own answer when it is not.
const OPTIONAL = new Set(['config/llm-keys.json', 'config/llama-key.txt', 'config/lyrics-tracks.json', 'renderer2/dist/index.html', 'renderer2']);

test('every local file the shipped code opens is in the installer', () => {
  const missing = [];
  for (const f of shipped.filter((x) => /\.(cjs|js)$/.test(x) && !x.startsWith('studio-iq-extension/') && !/\/vendor\//.test(x))) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/^\s*(\/\/|\*).*$/gm, '');
    const dir = path.posix.dirname(f);
    const want = [];
    for (const m of src.matchAll(/require\(\s*'(\.[^']+)'\s*\)/g)) want.push(path.posix.join(dir, m[1]));
    for (const m of src.matchAll(/path\.join\(\s*__dirname\s*((?:,\s*'[^']*'\s*)+)\)/g)) want.push(path.posix.join(dir, ...[...m[1].matchAll(/'([^']*)'/g)].map((x) => x[1])));
    for (const w of want) {
      if (OPTIONAL.has(w)) continue;
      const hit = [w, w + '.cjs', w + '.js', w + '.json'].some((c) => shipped.includes(c)) || shipped.some((s) => s.startsWith(w + '/'));
      if (!hit && w !== '.' && w !== '..') missing.push(f + ' -> ' + w);
    }
  }
  assert.deepEqual([...new Set(missing)], []);
});

test('Python helpers ship with the modules they import from their own folder', () => {
  const missing = [];
  for (const f of shipped.filter((x) => x.endsWith('.py'))) {
    for (const m of fs.readFileSync(path.join(ROOT, f), 'utf8').matchAll(/^\s*(?:import|from)\s+(\w+)/gm)) {
      const sib = path.posix.join(path.posix.dirname(f), m[1] + '.py');
      if (tracked.includes(sib) && !shipped.includes(sib)) missing.push(f + ' -> ' + sib);
    }
  }
  assert.deepEqual(missing, []);
});

test('the licence ships, and the installer shows the same words', () => {
  assert.ok(shipped.includes('LICENSE.md'));
  const words = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/^\ufeff/, '').replace(/^---$|^#+ /gm, '').replace(/\s+/g, ' ').trim();
  assert.equal(words('brand/licence.txt'), words('LICENSE.md'));
  assert.match(yml, /license: brand\/licence\.txt/);
  assert.match(words('LICENSE.md'), /PolyForm Noncommercial License 1\.0\.0/);
});

test('the face finder ships whole: model, licence, engine and its thread', () => {
  for (const f of ['assets/face-finder/face_detection_yunet_2023mar.onnx', 'assets/face-finder/LICENSE.txt', 'face-finder.cjs', 'face-net.cjs', 'face-simd.cjs', 'face-worker.cjs']) assert.ok(shipped.includes(f), f);
});

test('keys, docs, tests and proof never ship', () => {
  for (const f of ['config/lyrics-tracks.json', 'assets/style-demo/demo_9x16.mp4', 'config/llm-keys.json', 'config/llama-key.txt', 'config/money-keys.json', 'docs/v3/PRUNE.md', 'tests/paths.test.cjs', 'proof/x.png', 'scripts/projects-seed.cjs', '.git/config', 'CHANGELOG.md']) assert.equal(ships(f), false, f);
  assert.ok(ships('main.js') && ships('THIRD-PARTY-NOTICES.md') && ships('renderer2/dist/index.html'));
});

// Git's own answer for files on this disk: which of them does it leave out? Those are private or left over, so they may not ship.
// renderer2/dist is the one exception: it is built, and what is in it comes from files git does know.
const gitLeavesOut = (list) => {
  const r = spawnSync('git', ['check-ignore', '--stdin', '-z'], { cwd: ROOT, encoding: 'utf8', windowsHide: true, maxBuffer: 1e8, input: list.join('\0') });
  assert.ok(r.status === 0 || r.status === 1, r.stderr); // 1: none of them
  return r.stdout.split('\0').filter(Boolean);
};
const onDisk = (base, skip) => {
  const out = [];
  const walk = (rel) => { for (const e of fs.readdirSync(path.join(base, rel), { withFileTypes: true })) { const r = rel ? rel + '/' + e.name : e.name; if (skip(r)) continue; if (e.isDirectory()) walk(r); else out.push(r); } };
  walk(''); return out;
};
const tops = new Set(patterns.filter((p) => !p.startsWith('!') && p.includes('/')).map((p) => p.split('/')[0]));
const elsewhere = (r) => /(^|\/)node_modules$/.test(r) || r === 'renderer2/dist' || (!r.includes('/') && !tops.has(r) && fs.statSync(path.join(ROOT, r)).isDirectory());

test('everything on this disk that would be packed is known to git', { skip: NO_GIT }, () => {
  const packed = onDisk(ROOT, elsewhere).filter(ships);
  assert.ok(packed.length > 300, 'the disk was read');
  assert.deepEqual(gitLeavesOut(packed), []);
});

// Git also calls a file "new" when somebody only put a note or an export in a folder that is packed. A new file that belongs to the
// app is named by the app: another file that git knows, or that is itself new and named, says its name. Before a release that is not
// enough: with LS_RELEASE_CHECK=1 every packed file must be committed (node --test tests/installer-files.test.cjs).
const committed = new Set(HAS_GIT ? execFileSync('git', ['ls-files', '-c', '-z'], { cwd: ROOT, encoding: 'utf8', windowsHide: true }).split('\0').filter(Boolean) : []);
const strays = (packed, { known = committed, release = false, read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8') } = {}) => {
  let fresh = packed.filter((f) => !known.has(f)); if (release || !fresh.length) return fresh;
  const code = (f) => /\.(cjs|js|json|py|ps1|ya?ml|html|css|ts)$/.test(f) && !/\/vendor\//.test(f);
  let say = packed.filter((f) => known.has(f) && code(f)).map(read).join('\n') + '\n' + yml;
  for (;;) {
    const named = fresh.filter((f) => new RegExp('(^|[^\\w.-])' + path.posix.basename(f).replace(/[.*+?^$(){}|[\]\\]/g, '\\$&') + '(?![\\w-])', 'm').test(say));
    if (!named.length) return fresh;
    fresh = fresh.filter((f) => !named.includes(f)); say = named.filter(code).map(read).join('\n');
  }
};
const RELEASE = process.env.LS_RELEASE_CHECK === '1';

test('no stray file is packed: a new one is named by the app' + (RELEASE ? ', and before a release all are committed' : ''), { skip: NO_GIT }, () => {
  assert.deepEqual(strays(onDisk(ROOT, elsewhere).filter(ships), { release: RELEASE }), [], RELEASE ? 'commit these, or take them away' : 'nothing in the app names these files, so they would only slip into the installer');
});

test('that check sees a stray file', () => {
  const files = { 'main.js': "require('./new-part.cjs'); read('config', 'new-list.json')", 'new-part.cjs': "require('./deeper.cjs')", 'deeper.cjs': '// my-private-notes', 'config/new-list.json': '{}', 'config/my-private-notes.json': '{}', 'assets/IMG_2041.jpg': '' };
  const o = { known: new Set(['main.js']), read: (f) => files[f] };
  assert.deepEqual(strays(Object.keys(files), o), ['config/my-private-notes.json', 'assets/IMG_2041.jpg']);
  assert.deepEqual(strays(Object.keys(files), { ...o, release: true }), Object.keys(files).slice(1), 'before a release every new file is named');
  assert.ok(ships('config/my-private-notes.json'), 'it would be packed, so this check is what stops it');
});

test('that check sees a file git leaves out', { skip: NO_GIT }, () => {
  assert.deepEqual(gitLeavesOut(['main.js', 'config/llm-keys.json', 'scripts/yue2/x.log']), ['config/llm-keys.json', 'scripts/yue2/x.log']);
  assert.equal(ships('scripts/yue2/x.log'), true, 'a log left there would be packed, so the check above is what stops it');
});

test('a built app folder holds nothing git leaves out', { skip: NO_GIT }, (t) => {
  const built = ['dist/next/win-unpacked/resources/app', 'dist/win-unpacked/resources/app'].map((d) => path.join(ROOT, d)).filter((d) => fs.existsSync(d));
  if (!built.length) { t.skip('no built app here'); return; }
  for (const d of built) assert.deepEqual(gitLeavesOut(onDisk(d, (r) => r === 'node_modules' || r === 'renderer2/dist')), [], path.relative(ROOT, d));
  if (RELEASE) for (const d of built) assert.deepEqual(strays(onDisk(d, (r) => r === 'node_modules' || r === 'renderer2/dist'), { release: true }), [], path.relative(ROOT, d));
});

test('no shipped file names a folder on one person\'s PC', () => {
  const { scanText } = require('../scripts/public-export.cjs');
  const bad = shipped.filter((f) => /\.(cjs|js|json|py|ps1|yaml|txt|html)$/.test(f) && scanText(fs.readFileSync(path.join(ROOT, f), 'utf8'), f).some((h) => h.what === 'a Windows user folder'));
  assert.deepEqual(bad, []);
});

test('the installer id matches the id the app gives Windows', () => {
  const id = /^appId:\s*(\S+)/m.exec(yml)[1];
  assert.ok(fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8').includes(`setAppUserModelId('${id}')`));
});

test('no shipped file holds a Discord ID (a quoted 17 to 20 digit number)', () => {
  const bad = shipped.filter((f) => /\.(cjs|js|json|py|ps1|ya?ml|txt|html|md|ts)$/.test(f) && !/^renderer2\/dist\/|\/vendor\//.test(f) && /(['"`])\d{17,20}\1/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
  assert.deepEqual(bad, []);
});

test('the page files the health check reads are in the installer', () => {
  const src = fs.readFileSync(path.join(ROOT, 'health-check.cjs'), 'utf8');
  const want = [...src.matchAll(/path\.join\(rendererDir((?:,\s*'[^']*')+)\)/g)].map((m) => path.posix.join('renderer2', ...[...m[1].matchAll(/'([^']*)'/g)].map((x) => x[1])));
  assert.ok(want.length); for (const f of want) assert.ok(shipped.includes(f), f);
});
