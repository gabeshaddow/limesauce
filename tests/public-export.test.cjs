'use strict';
// scripts/public-export.cjs: the copy for publishing. A small made-up repo with a real git index is exported for real.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const X = require('../scripts/public-export.cjs');

const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), 'pubexp-' + n + '-'));
const put = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };

/** Bytes of a git index that lists these paths, as git writes them (version 2, or 4 with shortened names). */
function gitIndex(paths, version = 2) {
  const head = Buffer.alloc(12); head.write('DIRC', 0, 'latin1'); head.writeUInt32BE(version, 4); head.writeUInt32BE(paths.length, 8);
  const parts = [head]; let last = '';
  for (const p of [...paths].sort()) {
    const e = Buffer.alloc(62); e.writeUInt32BE(0o100644, 24); e.writeUInt16BE(Buffer.byteLength(p), 60);
    if (version === 4) {
      let same = 0; while (same < last.length && last[same] === p[same]) same++;
      let drop = last.length - same; const n = [drop & 127]; while (drop >>= 7) n.unshift(128 | (--drop & 127));
      parts.push(e, Buffer.from(n), Buffer.from(p.slice(same) + '\0'));
    } else { const name = Buffer.from(p); parts.push(e, name, Buffer.alloc(((62 + name.length + 8) & ~7) - 62 - name.length)); }
    last = p;
  }
  return Buffer.concat(parts);
}
const CLEAN = {
  'main.js': "require('./core.cjs');\n", 'core.cjs': 'module.exports = 1;\n', 'CHANGELOG.md': 'private diary of Zorblatt\n', 'CHANGELOG-PUBLIC.md': '# What is new\n',
  'docs/v3/DESIGN.md': '# Design\n', 'docs/notes.md': 'Zorblatt said no\n', 'fetch-previews-report.json': '{}', 'scripts/daily-note.cjs': '// day\n', 'scripts/siq-proof.cjs': '// Zorblatt\n',
  'tests/a.test.cjs': '// a\n', 'tests/a-drive.cjs': '// Zorblatt\n', 'tests/fixtures/x.json': '{}', 'renderer2/tests/b.test.ts': '// b\n', 'renderer2/tests/look.html': 'Zorblatt',
};
function repo(files = {}, { version = 2, worktree = false, untracked = {} } = {}) {
  const root = tmp('repo'), all = { ...CLEAN, ...files };
  for (const [rel, text] of Object.entries({ ...all, ...untracked })) put(root, rel, text);
  if (worktree) { const g = tmp('git'); fs.writeFileSync(path.join(root, '.git'), 'gitdir: ' + g.replace(/\\/g, '/') + '\n'); fs.writeFileSync(path.join(g, 'index'), gitIndex(Object.keys(all), version)); } else put(root, '.git/index', gitIndex(Object.keys(all), version));
  return root;
}
const wordsFile = (j = { words: ['Zorblatt', 'Quill Hollow', 'q7Zk_3pLm-9'] }) => { const f = path.join(tmp('words'), 'w.json'); fs.writeFileSync(f, JSON.stringify(j)); return f; };
const run = (root, more = {}) => X.exportPublic({ root, out: path.join(tmp('out'), 'copy'), wordsFile: wordsFile(), ...more });
const tree = (dir, at = '') => fs.readdirSync(path.join(dir, at), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? tree(dir, at + e.name + '/') : [at + e.name])).sort();

test('the copy holds what a stranger needs, and the public changelog under the usual name', () => {
  for (const o of [{}, { version: 4 }, { worktree: true }]) {
    const r = run(repo({}, o));
    assert.deepEqual(r.problems, []); assert.equal(r.ok, true);
    assert.deepEqual(tree(r.out), ['CHANGELOG.md', 'core.cjs', 'docs/v3/DESIGN.md', 'main.js', 'renderer2/tests/b.test.ts', 'scripts/daily-note.cjs', 'tests/a.test.cjs', 'tests/fixtures/x.json']);
    assert.equal(fs.readFileSync(path.join(r.out, 'CHANGELOG.md'), 'utf8'), '# What is new\n');
  }
});

test('it refuses a folder with something in it, and any folder inside the repo or around it', () => {
  const root = repo(), full = tmp('full'); fs.writeFileSync(path.join(full, 'mine.txt'), 'keep me');
  assert.throws(() => run(root, { out: full }), /not empty/); assert.deepEqual(fs.readdirSync(full), ['mine.txt']);
  assert.throws(() => run(root, { out: path.join(root, 'new', 'copy') }), /outside the repo/); assert.equal(fs.existsSync(path.join(root, 'new')), false);
  assert.throws(() => run(root, { out: root }), /outside the repo/);
  assert.throws(() => run(root, { out: path.dirname(root) }), /outside the repo/);
  const link = path.join(tmp('link'), 'door'); fs.symlinkSync(root, link, 'junction');
  assert.throws(() => run(root, { out: path.join(link, 'copy') }), /outside the repo/, 'a link that leads back in');
  assert.throws(() => run(root, { out: '' }), /where the copy goes/);
});

test('the private words come from a file outside the repo, and there have to be some', () => {
  const root = repo(); put(root, 'words.json', '{"words":["x"]}');
  assert.throws(() => run(root, { wordsFile: path.join(root, 'words.json') }), /outside the repo/);
  assert.throws(() => run(root, { wordsFile: '' }), /--words/);
  assert.throws(() => run(root, { wordsFile: wordsFile({ words: [' '] }) }), /no words/);
});

test('a private word stops it: in a text, a file name or a picture, in any case, and the word is not repeated in full', () => {
  const at = (files) => run(repo(files)).problems.map((p) => p.file + ':' + p.line);
  assert.deepEqual(at({ 'core.cjs': 'x\n// ZORBLATT was here\n' }), ['core.cjs:2']);
  assert.deepEqual(at({ 'core.cjs': "const id = 'zorblatt-next', b = 'quill_hollow';\n" }), ['core.cjs:1', 'core.cjs:1']);
  assert.deepEqual(at({ 'core.cjs': "'https://youtu.be/q7Zk_3pLm-9'\n" }), ['core.cjs:1']);
  assert.deepEqual(at({ 'art/zorblatt.txt': 'fine\n' }), ['art/zorblatt.txt:0']);
  assert.deepEqual(at({ 'art/a.png': Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from('made by Zorblatt'), Buffer.from([0])]) }), ['art/a.png:0']);
  assert.deepEqual(at({ 'art/a.png': Buffer.concat([Buffer.from([0, 1]), Buffer.from('C:' + '\\Users\\zz\\a.blend'), Buffer.from([0])]) }), ['art/a.png:0']);
  assert.deepEqual(at({ 'core.cjs': '// Zorblattian is another word\n' }), []);
  assert.doesNotMatch(JSON.stringify(run(repo({ 'core.cjs': 'Zorblatt' })).problems), /zorblatt/i);
});

test('a word to look at is listed and does not stop it', () => {
  const r = run(repo({ 'core.cjs': '// OldName\n' }), { wordsFile: wordsFile({ words: ['Zorblatt'], look: ['OldName'] }) });
  assert.equal(r.ok, true); assert.deepEqual(r.look.map((h) => h.file), ['core.cjs']);
});

test('patterns: real places, addresses, ids and keys are found, made-up ones are fine', () => {
  const what = (l, f = 'a.cjs') => X.scanText(l, f).map((h) => h.what);
  const far = 'C:' + '\\Users\\', at = '@';
  for (const s of [far + 'zz9\\x', 'C:/' + 'Users/zz9/x', "'C:" + '\\\\Users\\\\zz9\\\\x\'', '/home/' + 'zz9/x', 'OneDrive/' + 'Documents/Notes', "'1" + "2 Garden Plans/x'", "Documents', '" + "QQ')", 'http://192.168.' + '7.20:80', 'http://box.' + 'local/', 'write to first.last' + at + 'gmail.com',
    "'98765432109" + "8765432'", 'UC' + 'x9Kq2LmN4pRs6TuV8wYz1A', 'ghp_' + 'a1B2'.repeat(9), '-----BEGIN ' + 'PRIVATE KEY-----']) assert.equal(what(s).length, 1, s + ' -> ' + what(s));
  for (const s of ['C:/Users/you/Videos', 'C:\\Users\\<you>\\x', '/home/bob/x', "'10 Oct 2026'", 'http://127.0.0.1:8188', 'me' + at + 'example.com', "'100000000000000002'", 'UCownerchannel0000000000', '10 projects']) assert.deepEqual(what(s), [], s);
  assert.deepEqual(what('Copyright 2020 A. Author <a.author' + at + 'mail.org>'), []); assert.deepEqual(what('A. Author <a.author' + at + 'mail.org>', 'x/LICENSE.txt'), []);
});

test('patterns: webhook links, bare ids, payment keys and any mail ending are found', () => {
  const what = (l) => X.scanText(l, 'a.cjs').map((h) => h.what), at = '@', id = '98765432109' + '8765432';
  for (const [s, kind] of [
    ['https://discord.' + 'com/api/webhooks/12/abc', 'a Discord webhook link'], ['https://discordapp.' + 'com/api/v10/webhooks/12/abc', 'a Discord webhook link'],
    ['send it to ' + id + '.', 'a Discord id'], ['<' + at + id + '>', 'a Discord id'], ['guild: ' + id + ',', 'a Discord id'],
    ['sk_' + 'live_a1B2c3D4e5F6', 'a key or token'], ['rk_' + 'live_a1B2c3D4e5F6', 'a key or token'], ['whsec_' + 'a1B2c3'.repeat(5), 'a key or token'],
    ['first.last' + at + 'studio.xyz', 'a mail address'], ['first.last' + at + 'mail.ch', 'a mail address'], ['shot.png by first.last' + at + 'mail.photography', 'a mail address'],
  ]) assert.deepEqual(what(s), [kind], kind + ': ' + s.slice(0, 12));
  for (const s of ['"max": 18446744073709552000', '9223372036854775807', 'channel 100000000000000002', '0.12345678901234567', 'logo' + at + '2x.png', 'npm i thing' + at + '1.2.3', 'sk_' + 'live_ keys', 'version 20261227']) assert.deepEqual(what(s), [], s);
});

test('nothing under brand/launch is copied, also not when it is named', () => {
  const root = repo({ 'brand/launch/a.gif': 'x', 'brand/lime.txt': 'x' }, { untracked: { 'brand/launch/b.gif': 'x' } });
  const r = run(root, { also: ['brand/launch', 'brand/launch/b.gif'] });
  assert.equal(r.ok, true); assert.deepEqual(r.copied.filter((f) => f.startsWith('brand/')), ['brand/lime.txt']);
  assert.deepEqual(r.left.filter((l) => l.file.startsWith('brand/')).map((l) => l.file), ['brand/launch/a.gif', 'brand/launch/b.gif']);
});

test('a script nobody decided on, a missing part and a missing public changelog all stop it', () => {
  const why = (r) => r.problems.map((p) => p.file + ' ' + p.what);
  assert.match(why(run(repo({ 'scripts/new-thing.cjs': '' })))[0], /^scripts\/new-thing\.cjs .*keep or the leave list/);
  assert.match(why(run(repo({ 'main.js': "require('./later.cjs')\n" }, { untracked: { 'later.cjs': '' } })))[0], /not in the copy: later\.cjs/);
  assert.match(why(run(repo({ 'package.json': '{"scripts":{"go":"node scripts/siq-proof.cjs"}}' })))[0], /not in the copy: scripts\/siq-proof\.cjs/);
  const root = repo(); fs.rmSync(path.join(root, 'CHANGELOG-PUBLIC.md'));
  assert.match(why(run(root))[0], /public version is not there/);
});

test('files git does not track stay out, unless they are named with --also', () => {
  const root = repo({ 'main.js': "require('./later.cjs')\n" }, { untracked: { 'later.cjs': 'x\n', 'secret.txt': 'x', 'parts/a.txt': 'a' } });
  const r = run(root, { also: ['later.cjs', 'parts'] });
  assert.equal(r.ok, true); assert.ok(r.copied.includes('later.cjs') && r.copied.includes('parts/a.txt') && !r.copied.includes('secret.txt'));
  assert.throws(() => run(root, { also: ['../elsewhere.txt'] }), /inside the repo/);
});

test('the command says no with a code: 1 for something private, 2 for a wrong start', () => {
  const cmd = (...a) => spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'public-export.cjs'), ...a], { encoding: 'utf8', windowsHide: true });
  let r = cmd(path.join(tmp('none'), 'c')); assert.equal(r.status, 2); assert.match(r.stderr, /--words/);
  r = cmd('a', 'b'); assert.equal(r.status, 2); assert.match(r.stderr, /Not understood/);
});
