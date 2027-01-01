'use strict';
// Update now: real git, a made-up LimeSauce and a stand-in for npm. No internet.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync, spawnSync } = require('node:child_process');
const { createSelfUpdate } = require('../self-update.cjs');
const { update } = require('../self-update-run.cjs');
const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'lsupd-')));
const git = (dir, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...a], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (dir, f, t) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); };
const get = (dir, f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return null; } };
const version = (dir, v) => { put(dir, 'package.json', JSON.stringify({ version: v })); put(dir, 'main.js', '// ' + v); put(dir, 'package-lock.json', 'lock ' + v); };
const GONE = 2 ** 22 - 3; // no such program

/** up = GitHub with v1 and v2; here = a clone that has v1. */
function world() {
  const d = tmp(), up = path.join(d, 'maker', 'sauce'), here = path.join(d, 'here'); fs.mkdirSync(up, { recursive: true });
  git(up, 'init', '-q', '-b', 'main'); version(up, '1.0.0'); git(up, 'add', '.'); git(up, 'commit', '-qm', '1'); git(up, 'tag', 'v1.0.0');
  git(d, 'clone', '-q', up.replace(/\\/g, '/'), here);
  version(up, '2.0.0'); put(up, 'sub/new.txt', 'new'); git(up, 'add', '.'); git(up, 'commit', '-qm', '2'); git(up, 'tag', 'v2.0.0');
  return { d, up, here, self: (o = {}) => createSelfUpdate({ dir: here, packaged: false, release: { owner: 'maker', repo: 'sauce' }, platform: 'win32', ...o }) };
}
function bench(dir, { failAt = '' } = {}) {
  const calls = [], opened = []; let failed = false;
  const run = (bin, args) => {
    calls.push([bin, ...args].join(' '));
    if (bin === 'npm') { if (failAt && !failed && args.includes(failAt)) { failed = true; throw new Error('npm did not work'); } return; }
    const r = spawnSync(bin, args, { cwd: dir, encoding: 'utf8' }); if (r.status !== 0) throw new Error(bin + ': ' + r.stderr);
  };
  return { calls, opened, o: { run, say: () => {}, open: (j) => opened.push(get(j.dir, 'main.js')), waitMs: 500 } };
}

test('which copies can update themselves', async () => {
  const w = world();
  assert.deepEqual(await w.self().how(), { way: 'git' });
  put(w.here, 'package-lock.json', 'npm changed this'); assert.equal((await w.self().how()).way, 'git');
  put(w.here, 'main.js', 'my own change'); assert.match((await w.self().how()).why, /You changed/);
  assert.match((await w.self({ release: { owner: 'else', repo: 'sauce' } }).how()).why, /another GitHub page/);
  assert.equal((await w.self({ packaged: true }).how()).way, null); assert.equal((await w.self({ platform: 'darwin' }).how()).way, null);
  const z = tmp(); assert.deepEqual(await w.self({ dir: z }).how(), { way: 'zip' });
  let sent = 0; const s = w.self({ dir: z, open: () => { sent++; } });
  for (const v of ['', null, '2.0', '2.0.0 & calc', '"x']) assert.equal((await s.start(v)).ok, false);
  assert.equal(sent, 0); assert.ok((await s.start('2.0.0')).ok); assert.equal(sent, 1);
});
test('git: gets the new version, installs, builds and opens it', async () => {
  const w = world(), b = bench(w.here); put(w.here, 'package-lock.json', 'npm changed this'); put(w.here, 'mine.txt', 'mine');
  const r = await update({ dir: w.here, slug: 'maker/sauce', version: '2.0.0', way: 'git', pid: GONE }, b.o);
  assert.deepEqual(r, { ok: true }); assert.deepEqual(b.opened, ['// 2.0.0']); assert.equal(get(w.here, 'mine.txt'), 'mine');
  assert.deepEqual(b.calls.filter((c) => c.startsWith('npm')), ['npm install', 'npm --prefix renderer2 install', 'npm run build:ui']);
});
test('git: a build that fails puts the old version back and opens it', async () => {
  const w = world(), b = bench(w.here, { failAt: 'build:ui' });
  const r = await update({ dir: w.here, slug: 'maker/sauce', version: '2.0.0', way: 'git', pid: GONE }, b.o);
  assert.equal(r.ok, false); assert.match(r.error, /old version is open again/); assert.deepEqual(b.opened, ['// 1.0.0']); assert.equal(get(w.here, 'sub/new.txt'), null);
});
test('git: no internet changes nothing and opens LimeSauce again', async () => {
  const w = world(), b = bench(w.here); fs.renameSync(w.up, w.up + '-away');
  const r = await update({ dir: w.here, slug: 'maker/sauce', version: '2.0.0', way: 'git', pid: GONE }, b.o);
  assert.equal(r.ok, false); assert.deepEqual(b.opened, ['// 1.0.0']); assert.ok(!b.calls.some((c) => c.startsWith('npm')));
});
test('ZIP: new files go over the old ones, and back when the build fails', { skip: process.platform !== 'win32' }, async () => {
  const w = world(); const zip = path.join(w.d, 'v2.zip'); git(w.up, 'archive', '--format=zip', '--prefix=sauce-2.0.0/', '-o', zip, 'v2.0.0');
  const srv = http.createServer((q, r) => (q.url === '/maker/sauce/archive/refs/tags/v2.0.0.zip' ? r.end(fs.readFileSync(zip)) : (r.writeHead(404), r.end()))); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const job = (dir, v = '2.0.0') => ({ dir, slug: 'maker/sauce', version: v, way: 'zip', pid: GONE, base: 'http://127.0.0.1:' + srv.address().port });
  const a = tmp(); version(a, '1.0.0'); put(a, 'mine.txt', 'mine'); const good = bench(a);
  assert.deepEqual(await update(job(a), good.o), { ok: true }); assert.deepEqual(good.opened, ['// 2.0.0']); assert.equal(get(a, 'sub/new.txt'), 'new'); assert.equal(get(a, 'mine.txt'), 'mine');
  const c = tmp(); version(c, '1.0.0'); const bad = bench(c, { failAt: 'install' });
  assert.equal((await update(job(c), bad.o)).ok, false); assert.deepEqual(bad.opened, ['// 1.0.0']); assert.equal(get(c, 'sub/new.txt'), null); assert.equal(get(c, 'package-lock.json'), 'lock 1.0.0');
  const n = bench(c); assert.equal((await update(job(c, '3.0.0'), n.o)).ok, false); assert.deepEqual(n.opened, ['// 1.0.0']);
  srv.closeAllConnections(); srv.close();
});
test('LimeSauce still open: nothing is changed', async () => {
  const w = world(), b = bench(w.here); const r = await update({ dir: w.here, slug: 'maker/sauce', version: '2.0.0', way: 'git', pid: process.pid }, b.o);
  assert.equal(r.ok, false); assert.match(r.error, /still open/); assert.deepEqual(b.calls, []);
});
