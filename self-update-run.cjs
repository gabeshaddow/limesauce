'use strict';
// The update window (opened by self-update.cjs, run by plain Node). Waits for LimeSauce to close, gets the new version, installs
// and builds it, and opens LimeSauce. When a step fails the old version is put back and opened. Work and settings are in other
// folders and are never touched.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const { Readable } = require('node:stream');
const { MADE, VERSION } = require('./self-update.cjs');
const { listZip } = require('./zip-safe.cjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** One program, its words shown in this window. Throws when it fails. */
function shown(dir) {
  return (bin, args) => {
    const r = spawnSync(bin, args, { cwd: dir, stdio: 'inherit', shell: bin === 'npm', env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } });
    if (r.error || r.status !== 0) throw new Error(`${bin} ${args[0]} did not work${r.error ? ': ' + r.error.message : ''}`);
  };
}
const read = (dir, args) => String(spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true }).stdout || '').trim();

/** Git: the released tag, only when it follows on from what is here. Returns how to go back. */
function byGit({ dir, version }, run) {
  const before = read(dir, ['rev-parse', 'HEAD']);
  if (!/^[0-9a-f]{40,64}$/.test(before)) throw new Error('git could not read this copy');
  for (const f of MADE) if (read(dir, ['ls-files', f])) run('git', ['checkout', '--', f]);
  run('git', ['fetch', '--quiet', 'origin', `refs/tags/v${version}:refs/tags/v${version}`]);
  run('git', ['merge', '--quiet', '--ff-only', `refs/tags/v${version}`]);
  return () => { for (const f of MADE) if (read(dir, ['ls-files', f])) run('git', ['checkout', '--', f]); run('git', ['reset', '--quiet', '--keep', before]); };
}

const files = (root, rel = '') => fs.readdirSync(path.join(root, rel), { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(root, path.join(rel, d.name)) : d.isFile() ? [path.join(rel, d.name)] : []));
/** ZIP: the new files go over the old ones. What they replace is kept in a folder until the new version is ready. */
async function byZip({ dir, slug, version, base = 'https://github.com' }, run, tmp) {
  const zip = path.join(tmp, 'new.zip'), out = path.join(tmp, 'new'), old = path.join(tmp, 'old');
  const r = await fetch(`${base}/${slug}/archive/refs/tags/v${version}.zip`, { redirect: 'follow' });
  if (!r.ok || !r.body) throw new Error('GitHub answered ' + r.status);
  await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(zip));
  await listZip(zip); // refuses a zip with a name or a link that leads outside
  fs.mkdirSync(out);
  run(path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', out]);
  const [top] = fs.readdirSync(out), from = path.join(out, top || '');
  const pkg = JSON.parse(fs.readFileSync(path.join(from, 'package.json'), 'utf8'));
  if (pkg.version !== version || !fs.existsSync(path.join(from, 'main.js'))) throw new Error('the download is not LimeSauce ' + version);
  const added = [], replaced = [];
  const back = () => {
    for (const f of added) fs.rmSync(path.join(dir, f), { force: true });
    for (const f of replaced) fs.copyFileSync(path.join(old, f), path.join(dir, f));
  };
  try {
    for (const f of files(from)) {
      const to = path.join(dir, f);
      if (fs.existsSync(to)) { fs.mkdirSync(path.dirname(path.join(old, f)), { recursive: true }); fs.copyFileSync(to, path.join(old, f)); replaced.push(f); } else { fs.mkdirSync(path.dirname(to), { recursive: true }); added.push(f); }
      fs.copyFileSync(path.join(from, f), to);
    }
  } catch (e) { back(); throw e; }
  return back;
}

/** Returns { ok, error }. run, say and open are given by tests. */
async function update(job, { run = shown(job.dir), say = console.log, open = openApp, waitMs = 90000 } = {}) {
  if (!VERSION.test(job.version) || !/^[\w.-]+\/[\w.-]+$/.test(job.slug)) return { ok: false, error: 'wrong order' };
  const build = () => { run('npm', ['install']); run('npm', ['--prefix', 'renderer2', 'install']); run('npm', ['run', 'build:ui']);
    // Electron comes as a small package that fetches the program itself on its first start. Here, so the internet is only needed now.
    const fetchIt = path.join(job.dir, 'node_modules', 'electron', 'install.js');
    if (fs.existsSync(fetchIt)) run(process.execPath, [fetchIt]);
  };
  say(`\nUpdating LimeSauce to ${job.version}. This takes a few minutes. Keep this window open.\n\n1 of 4: closing LimeSauce`);
  for (const end = Date.now() + waitMs; alive(job.pid);) { if (Date.now() > end) return { ok: false, error: 'LimeSauce is still open. Close it, then press Update again.' }; await sleep(300); }
  await sleep(1500);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'limesauce-update-'));
  let back = null;
  try {
    say('2 of 4: getting the new version');
    back = job.way === 'git' ? byGit(job, run) : await byZip(job, run, tmp);
    say('3 of 4: installing and building');
    build();
    say('4 of 4: opening LimeSauce');
    open(job);
    return { ok: true };
  } catch (e) {
    say('\nThe update did not work: ' + e.message + '\nYour work is safe. Putting the old version back.');
    try { if (back) { back(); build(); } open(job); return { ok: false, error: 'The old version is open again. Try the update later.' }; }
    catch (e2) { return { ok: false, error: `The old version could not be opened again: ${e2.message}\nOpen a terminal in ${job.dir} and run: npm.cmd install, npm.cmd --prefix renderer2 install, npm.cmd run build:ui, npm.cmd start` }; }
  } finally { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}
function openApp({ dir, args }) {
  const home = path.join(dir, 'node_modules', 'electron');
  const exe = path.join(home, 'dist', fs.readFileSync(path.join(home, 'path.txt'), 'utf8').trim());
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  if (!fs.existsSync(exe)) throw new Error('Electron is missing');
  spawn(exe, [dir, ...args], { cwd: dir, detached: true, stdio: 'ignore', env }).unref();
}

if (require.main === module) {
  update(JSON.parse(Buffer.from(process.argv[2] || '', 'base64url').toString())).then(async (r) => {
    if (r.ok) { console.log('\nDone. This window closes by itself.'); await sleep(4000); process.exit(0); }
    console.log('\n' + r.error + '\n\nPress Enter to close this window.');
    process.stdin.once('data', () => process.exit(1)); process.stdin.resume();
  });
}
module.exports = { update };
