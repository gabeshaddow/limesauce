'use strict';
// Two copies of LimeSauce opened together start one picture engine, not two. Real programs, with a stand-in
// engine on a free port: the real ComfyUI is never started, asked or stopped.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.join(__dirname, '..');
const skip = process.platform !== 'win32' && 'the lock is a Windows named pipe';
const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
const until = async (fn, what) => { for (const end = Date.now() + 30000; Date.now() < end;) { if (fn()) return; await new Promise((r) => setTimeout(r, 50)); } throw new Error('timed out: ' + what); };

// The stand-in: notes that it started, takes the port only after a while (like ComfyUI), then says it is ours.
const ENGINE = `
const fs = require('node:fs'); const [, , notes, port, mainPy] = process.argv;
fs.appendFileSync(notes, process.pid + '\\n'); setTimeout(() => process.exit(), 60000);
setTimeout(() => require('node:http').createServer((q, r) => r.end(JSON.stringify({ system: { argv: [mainPy] } }))).on('error', () => process.exit(1)).listen(Number(port), '127.0.0.1'), 2500);`;
// One copy of the app, with the starter's own port check, lock and spawn. It stays open until its input closes.
const COPY = `
const path = require('node:path'); const [, , root, engine, notes] = process.argv;
const { createStarter } = require(path.join(root, 'comfy-start.cjs')); const { PORT } = require(path.join(root, 'comfy-address.cjs'));
const args = [engine, notes, String(PORT), path.join(require(path.join(root, 'paths.cjs')).COMFY_ROOT, 'main.py')];
const s = createStarter({ deaf: async () => false, tries: 20, command: () => ({ noAssetsFlag: true, python: process.execPath, args, cwd: __dirname }) });
s.ensureComfy().then(() => console.log('ready'), (e) => console.log('failed: ' + e.message));
process.stdin.on('end', () => process.exit()).resume();`;

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'comfy-lock-'));
  const f = (n, s) => { const p = path.join(dir, n); fs.writeFileSync(p, s); return p; };
  const engine = f('engine.cjs', ENGINE), copyFile = f('copy.cjs', COPY), notes = f('starts.txt', '');
  const env = { ...process.env, CC_COMFY_PORT: String(await freePort()), CC_DATA_DIR: path.join(dir, 'data') };
  delete env.NODE_TEST_CONTEXT; // the copies use the lock the app uses
  const copies = [];
  const pids = () => fs.readFileSync(notes, 'utf8').split('\n').filter(Boolean).map(Number);
  t.after(async () => {
    await Promise.all(copies.map((c) => { c.p.kill(); return c.ended; }));
    for (const pid of pids()) { try { process.kill(pid); } catch { /* ended with its copy */ } }
    const gone = (pid) => { try { process.kill(pid, 0); return false; } catch { return true; } };
    await until(() => pids().every(gone), 'the stand-ins end'); // Windows keeps their folder until then
    // maxRetries does not cover every EPERM Windows gives while it lets go of the folder.
    await until(() => { try { fs.rmSync(dir, { recursive: true, force: true }); return true; } catch { return false; } }, 'the folder can be removed');
  });
  return { env, pids, copy() {
    const p = spawn(process.execPath, [copyFile, root, engine, notes], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
    const c = { p, out: '' }; c.ended = new Promise((r) => p.on('close', r));
    p.stdout.on('data', (d) => { c.out += d; }); copies.push(c); return c;
  } };
}

test('two copies opened together: one engine starts and both use it', { skip }, async (t) => {
  const e = await setup(t);
  const a = e.copy(), b = e.copy();
  await until(() => a.out && b.out, 'both copies answer');
  assert.deepEqual([a.out.trim(), b.out.trim()], ['ready', 'ready']);
  assert.equal(e.pids().length, 1);
});

test('a copy that ends in the middle of its start does not block the next one', { skip }, async (t) => {
  const e = await setup(t);
  const a = e.copy();
  await until(() => e.pids().length === 1, 'the first start');
  const b = e.copy();
  a.p.kill(); await a.ended;
  try { process.kill(e.pids()[0]); } catch { /* ended with its copy */ }
  await until(() => b.out, 'the second copy answers');
  assert.equal(b.out.trim(), 'ready');
  assert.equal(e.pids().length, 2);
});

test('a copy that hangs with the lock delays the start, never blocks it; stop still ends the wait', async () => {
  const { createStarter } = require('../comfy-start.cjs');
  let starts = 0, waits = 0;
  const base = { deaf: async () => false, exists: () => true, command: () => ({ python: 'py', args: [], cwd: '.' }), lock: async () => null, taken: async () => false, list: async () => [] };
  const s = createStarter({ ...base, tries: 5, sleep: async () => { waits++; }, up: async () => starts > 0, launch: () => { starts++; return { exitCode: null }; } });
  assert.equal(await s.ensureComfy(), true);
  assert.equal(starts, 1); assert.ok(waits >= 5);
  const mainPy = path.join(require('../paths.cjs').COMFY_ROOT, 'main.py');
  const mine = [{ pid: 20, line: `py "${mainPy}" --port ${require('../comfy-address.cjs').PORT}` }];
  const w = createStarter({ ...base, tries: 1e6, sleep: () => new Promise((r) => setImmediate(r)), up: async () => false, list: async () => mine, end: async () => true, launch: () => assert.fail('started') });
  const waiting = assert.rejects(w.ensureComfy(), /was stopped/);
  await new Promise((r) => setImmediate(r));
  assert.equal((await w.stopComfy()).ok, true);
  await waiting;
});

test('the lock: one owner per port, free again after release', { skip }, async () => {
  const { startLock } = require('../comfy-start.cjs');
  const port = await freePort();
  const free = await startLock(port);
  assert.equal(typeof free, 'function');
  assert.equal(await startLock(port), null);
  free();
  let again = null;
  await until(() => { startLock(port).then((r) => { if (r) { if (again) r(); else again = r; } }); return again; }, 'the lock is free');
  again();
});
