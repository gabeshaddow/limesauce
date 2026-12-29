'use strict';
// ComfyUI is started by whichever tool sends work first, once, and never twice.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStarter, startCommand, sageReady } = require('../comfy-start.cjs');
const { buildOutputIndex, archiveOutputs, idFor } = require('../output-index.cjs');
const { titleLines, createThumbService } = require('../thumb-service.cjs');
const quick = { deaf: async () => false, sleep: async () => {}, exists: () => true, command: () => ({ python: 'py', args: [], cwd: '.' }) };

test('a closed ComfyUI is started once for everyone who asks at the same time', async () => {
  let starts = 0, asked = 0;
  const s = createStarter({ ...quick, up: async () => starts > 0 && ++asked > 3, taken: async () => false, launch: () => { starts++; return { exitCode: null }; } });
  await Promise.all([s.ensureComfy(), s.ensureComfy(), s.ensureComfy()]);
  assert.equal(starts, 1);
});

test('a running but busy ComfyUI is waited for, never started again', async () => {
  let n = 0;
  const s = createStarter({ ...quick, up: async () => ++n > 3, taken: async () => true, launch: () => assert.fail('started twice') });
  assert.equal(await s.ensureComfy(), true);
});

test('a deaf ComfyUI that someone else started is left alone; ours starts beside it without the database', async () => {
  const starts = [];
  const s = createStarter({ ...quick, up: async () => starts.length === 2, taken: async () => false, launch: (c) => { starts.push(c.args); return { exitCode: starts.length === 1 ? 1 : null }; } });
  assert.equal(await s.ensureComfy(), true);
  assert.deepEqual(starts, [[], ['--disable-assets']]);
});

test('a deaf one that still holds connections is spotted before the first start', async () => {
  const starts = [];
  const s = createStarter({ ...quick, deaf: async () => true, up: async () => starts.length > 0, taken: async () => false, launch: (c) => { starts.push(c.args); return { exitCode: null }; } });
  await s.ensureComfy();
  assert.deepEqual(starts, [['--disable-assets']]);
});

test('our own ComfyUI that went deaf is closed and started again', async () => {
  let on = false, killed = 0, starts = 0;
  const s = createStarter({ ...quick, up: async () => on, taken: async () => on, launch: () => { starts++; on = true; return { exitCode: null, kill: () => { killed++; } }; } });
  await s.ensureComfy(); on = false; await s.ensureComfy();
  assert.deepEqual([starts, killed], [2, 1]);
});

test('the errors are plain words', async () => {
  const none = createStarter({ ...quick, exists: () => false, up: async () => false, taken: async () => false });
  await assert.rejects(none.ensureComfy(), /not on this PC yet/);
  const dead = createStarter({ ...quick, up: async () => false, taken: async () => false, launch: () => ({ exitCode: 1 }) });
  await assert.rejects(dead.ensureComfy(), /did not start/);
});

test('every tool that sends work to ComfyUI goes through the starter', () => {
  const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  for (const f of ['character-sheet.cjs', 'post-vision.cjs', 'shot-library.cjs', 'media-kit/clients.cjs']) assert.match(src(f), /fetchImpl = require\('\.\.?\/comfy-start\.cjs'\)\.comfyFetch/, f);
  for (const f of ['local-models.cjs', 'source-clean.cjs']) assert.match(src(f), /comfy-start\.cjs/, f);
});

test('a result moved to a cleanup archive is still found by its old link; the live file wins', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oi-'));
  try {
    const comfy = path.join(root, 'ComfyUI'), arch = path.join(root, 'archive-output');
    fs.mkdirSync(path.join(comfy, 'output'), { recursive: true }); fs.mkdirSync(path.join(arch, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(comfy, 'output', 'a.png'), 'live'); fs.writeFileSync(path.join(arch, 'a.png'), 'old'); fs.writeFileSync(path.join(arch, 'sub', 'b.png'), 'old');
    const m = buildOutputIndex(comfy, { archives: [arch] });
    assert.equal(m.get(idFor(path.join(comfy, 'output', 'a.png')) + '.png').archived, false);
    assert.equal(m.get(idFor(path.join(comfy, 'output', 'sub', 'b.png')) + '.png').file, path.join(arch, 'sub', 'b.png'));
    assert.deepEqual(archiveOutputs(path.join(root, 'nowhere')).filter((d) => d.startsWith(root)), []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('thumbnail words are split into even lines', async () => {
  assert.deepEqual(titleLines('Sleep'), ['Sleep']);
  const l = titleLines('How I mixed this vocal in 10 minutes');
  assert.equal(l.join(' '), 'How I mixed this vocal in 10 minutes');
  assert.ok(l.length >= 2 && l.length <= 4 && Math.max(...l.map((x) => x.length)) <= 16, l.join('|'));
  assert.match((await createThumbService().titleCard({ title: ' ' })).error, /Type the words/);
  assert.match((await createThumbService().titleCard({ title: 'x', photo: 'C:/none.png' })).error, /could not be opened/);
});

const tree = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sage-')); const python = path.join(root, 'python_embeded', 'python.exe'); const dataDir = path.join(root, 'data');
  const put = (f, s = '') => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); return f; };
  return { root, python, dataDir, put, init: path.join(root, 'python_embeded', 'Lib', 'site-packages', 'sageattention', '__init__.py') };
};

test('SageAttention: not installed starts nothing; a load that works or fails is remembered until a file changes', async () => {
  const t = tree(); let ran = 0, answer = null; const run = (_p, _a, _o, cb) => { ran++; setImmediate(() => cb(answer)); };
  const ask = () => sageReady({ python: t.python, dataDir: t.dataDir, run });
  try {
    assert.equal(await ask(), false); assert.equal(ran, 0);
    t.put(t.init); assert.equal(await ask(), true); assert.equal(await ask(), true); assert.equal(ran, 1);
    answer = Object.assign(new Error('x'), { killed: true, signal: 'SIGTERM', code: null });
    fs.utimesSync(t.init, 1, 1); assert.equal(await ask(), false); assert.equal(await ask(), false); assert.equal(ran, 3, 'too slow is asked again');
    answer = Object.assign(new Error('x'), { code: 'ENOENT' }); await ask(); await ask(); assert.equal(ran, 5, 'Python did not start: asked again');
    answer = Object.assign(new Error('x'), { code: 1 }); assert.equal(await ask(), false); assert.equal(await ask(), false); assert.equal(ran, 6, 'a failed load is remembered');
  } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});

test('the start command asks for SageAttention only when it works, and only for flags this ComfyUI knows', () => {
  const t = tree(); const P = { COMFY_ROOT: path.join(t.root, 'ComfyUI'), comfyModelPathsFile: () => 'p.yaml' };
  const args = (sage) => startCommand(P, 'c', { sage }).args;
  try {
    assert.ok(!args(false).includes('--use-sage-attention')); assert.ok(args(true).includes('--use-sage-attention')); assert.ok(args(true).includes('--disable-fast-disk'));
    assert.equal(startCommand(P, 'c').noAssetsFlag, false);
    t.put(path.join(P.COMFY_ROOT, 'comfy', 'cli_args.py'), 'parser.add_argument("--use-sage-attention")');
    assert.ok(args(true).includes('--use-sage-attention')); assert.ok(!args(true).includes('--disable-fast-disk')); assert.equal(startCommand(P, 'c').noAssetsFlag, true);
  } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});
