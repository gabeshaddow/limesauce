'use strict';
// Get ComfyUI (comfy-install.cjs). A tiny 7z made here and a web server on this PC stand in for the real download;
// Windows' own tar unpacks it. ComfyUI's Python is only pretended to start. Nothing real is fetched or touched.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { createComfyInstall, pickBuild, checkList, MARK } = require('../comfy-install.cjs');
const { defaultRun } = require('../helpers.cjs');
const F = require('../folders-core.cjs');
const LIST = require('../config/comfy-install.json');

const TAR = path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'tar.exe');
let can = false; try { can = /liblzma/.test(String(execFileSync(TAR, ['--version'], { windowsHide: true }))); } catch { /* not Windows, or an old one */ }
const skip = can ? false : 'needs a Windows whose tar reads 7z';
const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'comfy-get-')));
const put = (f, d = 'x') => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, d); };

/** A small 7z shaped like the real one. */
function archive(extra = {}) {
  const d = tmp(), top = path.join(d, LIST.folder);
  for (const [n, v] of Object.entries({ 'ComfyUI/main.py': '# main', 'ComfyUI/models/checkpoints/put_checkpoints_here': '', 'ComfyUI/output/_output_images_will_be_put_here': '', 'ComfyUI/input/example.png': 'png', 'ComfyUI/custom_nodes/example_node.py.example': '#', 'python_embeded/python.exe': 'py', 'python_embeded/big.bin': crypto.randomBytes(300000), 'run_nvidia_gpu.bat': 'run', ...extra })) if (v != null) put(path.join(top, n), v);
  execFileSync(TAR, ['--format', '7zip', '-cf', 'a.7z', LIST.folder], { cwd: d, windowsHide: true });
  return fs.readFileSync(path.join(d, 'a.7z'));
}
const RTX = { nvidia: [{ name: 'NVIDIA GeForce RTX 4070', gb: 12, cap: 8.9, driver: 600 }], cards: [], drives: [] };

async function rig({ body = archive(), pc = RTX, python = () => ({ code: 0, out: 'ok', err: '' }), root, serve, ...opt } = {}) {
  const state = { asked: [], slow: 0 };
  const srv = http.createServer((q, s) => {
    let b = serve || body; const total = b.length, m = /bytes=(\d+)-/.exec(q.headers.range || ''); state.asked.push(q.headers.range || 'all');
    if (m) { b = b.subarray(Number(m[1])); s.writeHead(206, { 'Content-Length': b.length, 'Content-Range': `bytes ${m[1]}-${total - 1}/${total}` }); } else s.writeHead(200, { 'Content-Length': total });
    if (state.slow) { s.write(b.subarray(0, state.slow)); return; }
    s.end(b);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const dataDir = root || tmp(), manifest = JSON.parse(JSON.stringify(LIST));
  for (const b of manifest.builds) Object.assign(b, { url: `http://127.0.0.1:${srv.address().port}/${b.id}.7z`, bytes: body.length, sha256: crypto.createHash('sha256').update(body).digest('hex'), unpacked: 400000, longest: 60 });
  const usual = path.join(dataDir, 'ComfyUI', 'ComfyUI');
  const P = { COMFY_ROOT: usual, COMFY_PYTHON: path.join(dataDir, 'ComfyUI', 'python_embeded', 'python.exe') };
  const tried = []; let stops = 0;
  const run = async (file, args, o) => (/python\.exe$/.test(file) ? (tried.push(args.join(' ')), python(args, file)) : defaultRun(file, args, o));
  const make = (more = {}) => createComfyInstall({ dataDir, P, manifest, allowHttp: true, waitMs: 5, stallMs: 3000, spare: 0, cloudDirs: [], appDirs: [path.join(dataDir, 'app')], pc: async () => pc, run, stopEngine: async () => { stops++; return { ok: true }; }, ...opt, ...more });
  const c = make();
  const settled = (x = c) => new Promise((r) => { const off = x.onChange((s) => { if (s.job && s.job.state !== 'running') { off(); r(s); } }); });
  const go = async (x = c) => { const r = await x.start(); assert.equal(r.ok, true, r.error); return settled(x); };
  return { c, go, make, settled, state, dataDir, P, tried, stops: () => stops, manifest, close: () => { srv.closeAllConnections(); srv.close(); } };
}

test('the list: one exact release from the official page, each file with its size, SHA-256 and room', () => {
  assert.deepEqual(LIST.builds.map((b) => b.id), ['nvidia', 'nvidia-older', 'amd', 'intel']);
  for (const b of LIST.builds) {
    assert.ok(b.url.startsWith(`https://github.com/Comfy-Org/ComfyUI/releases/download/v${LIST.version}/ComfyUI_windows_portable_`) && b.url.endsWith('.7z'));
    assert.match(b.sha256, /^[0-9a-f]{64}$/); assert.ok(b.bytes > 1e9 && b.unpacked > b.bytes && b.longest > 100);
  }
  assert.match(LIST.licence, /GPL/);
  assert.doesNotMatch(JSON.stringify(LIST), /[\u2013\u2014]|latest/);
});

test('the free space in the README is enough for every build, and no more than a person needs', async () => {
  const says = Number(/ComfyUI, needs up to (\d+) GB while it installs/.exec(fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8'))[1]);
  const pcs = { nvidia: RTX, 'nvidia-older': { ...RTX, nvidia: [{ name: 'NVIDIA GeForce GTX 1080 Ti', gb: 11, cap: 6.1, driver: 560 }] }, amd: { nvidia: [], cards: ['AMD Radeon RX 7800 XT'], drives: [] }, intel: { nvidia: [], cards: ['Intel(R) Arc(TM) B580 Graphics'], drives: [] } };
  // The real list and the real rule: the app itself says whether this much room is enough.
  const plans = (gb) => Promise.all(Object.values(pcs).map((pc) => createComfyInstall({ dataDir: tmp(), P: {}, cloudDirs: [], appDirs: [], pc: async () => pc, free: () => gb * 1e9, run: async () => ({ code: 0, out: 'libarchive liblzma', err: '' }) }).plan()));
  const enough = await plans(says);
  assert.deepEqual(enough.map((p) => p.build), LIST.builds.map((b) => b.id));
  assert.deepEqual(enough.map((p) => p.ok || p.error), [true, true, true, true]);
  assert.ok((await plans(says - 1)).some((p) => !p.ok && /free/.test(p.error)), 'the number in the README is higher than it has to be');
});

test('the build fits the card, and a PC without one is told the truth', () => {
  const nv = (name, cap, driver = 600) => pickBuild({ nvidia: [{ name, gb: 8, cap, driver }] });
  assert.equal(nv('NVIDIA GeForce RTX 5090', 12).id, 'nvidia'); assert.equal(nv('NVIDIA GeForce GTX 1660', 7.5).id, 'nvidia');
  assert.equal(nv('NVIDIA GeForce GTX 1080 Ti', 6.1).id, 'nvidia-older'); assert.equal(nv('NVIDIA GeForce GTX 1060', 0).id, 'nvidia-older', 'an old driver does not say its kind');
  assert.equal(nv('NVIDIA GeForce RTX 3060', 8.6).fix, undefined); assert.match(nv('NVIDIA GeForce RTX 3060', 8.6, 551.2).fix.text, /driver is old/);
  assert.match(pickBuild({ cards: ['NVIDIA GeForce RTX 3060'] }).fix.text, /new driver/);
  const ancient = pickBuild({ nvidia: [{ name: 'NVIDIA GeForce GT 710', gb: 2, cap: 3.5, driver: 475 }], cards: ['NVIDIA GeForce GT 710'] });
  assert.equal(ancient.slow, true, 'too old for every build'); assert.doesNotMatch(ancient.words, /Made for/);
  assert.equal(pickBuild({ cards: ['AMD Radeon RX 7800 XT'] }).id, 'amd'); assert.equal(pickBuild({ cards: ['Intel(R) Arc(TM) B580 Graphics'] }).id, 'intel');
  assert.equal(pickBuild({ ...RTX, cards: ['AMD Radeon RX 7800 XT'] }).id, 'nvidia', 'an NVIDIA card goes first');
  for (const cards of [[], ['Intel(R) UHD Graphics 770'], ['AMD Radeon(TM) Graphics'], ['AMD Radeon RX 580']]) { const r = pickBuild({ cards }); assert.equal(r.id, 'nvidia'); assert.equal(r.slow, true); assert.match(r.words, /minutes/); }
});

test('only a list with one top folder, no way out and no links is unpacked', () => {
  const T = LIST.folder, line = (k, n) => `${k}rw-r--r--  0 0      0          12 Dec 23 14:47 ${n}`;
  const run = (n, k = '-') => checkList([T + '/', n], [line('d', T + '/'), line(k, n)], T);
  assert.deepEqual(run(T + '/a b/c.py'), [12, 12]);
  for (const n of ['../x', T + '/../../x', '/etc/x', 'C:/Windows/x', T + '\\..\\x', 'other/x', T + '/a/./b', T + '//x', T + '/file:stream']) assert.throws(() => run(n), /somewhere else/, n);
  assert.throws(() => run(T + '/l', 'l'), /link/); assert.throws(() => run(T + '/h', 'h'), /link/);
  assert.throws(() => checkList([], [], T)); assert.throws(() => checkList([T + '/'], [], T));
});

test('nothing happens before the button; then it is fetched, checked, unpacked, tried and works without a restart', { skip }, async () => {
  const r = await rig(); try {
    const s0 = await r.c.status();
    assert.equal(s0.here, false); assert.equal(s0.plan.ok, true); assert.equal(s0.plan.build, 'nvidia'); assert.deepEqual(r.state.asked, []); assert.deepEqual(fs.readdirSync(r.dataDir), []);
    const steps = []; r.c.onChange((s) => { if (s.job && s.job.step && steps.at(-1) !== s.job.step) steps.push(s.job.step); });
    const s = await r.go();
    assert.equal(s.job.state, 'done', s.job.error); assert.deepEqual(steps, ['download', 'check', 'unpack', 'try']);
    assert.equal(s.here, true); assert.equal(s.restart, false); assert.equal(s.mine, true);
    assert.deepEqual(r.tried, ['-s --version', '-s -c import torch; print(torch.__version__)']);
    assert.ok(fs.existsSync(r.P.COMFY_ROOT + '/main.py') && fs.existsSync(r.P.COMFY_PYTHON), 'the place this running LimeSauce looks in');
    assert.equal(F.read(r.dataDir).comfyRoot, r.P.COMFY_ROOT.replace(/\\/g, '/'), 'saved like a folder picked by hand');
    assert.deepEqual(fs.readdirSync(r.dataDir).sort(), ['ComfyUI', 'comfy-install.json', 'folders.json'], 'no archive and no half folder stay');
    assert.match((await r.c.start()).error, /already on this PC/);
  } finally { r.close(); }
});

test('Stop keeps the part, and the next go carries on, also after LimeSauce was closed', { skip }, async () => {
  const r = await rig(); try {
    r.state.slow = 100000; const p = r.settled(); assert.equal((await r.c.start()).ok, true);
    assert.equal((await r.c.start()).ok, false, 'one at a time'); assert.match((await r.c.remove()).error, /Stop/);
    while (!((await r.c.status()).job.got >= 100000)) await new Promise((x) => setTimeout(x, 10));
    r.c.cancel(); const s = await p;
    assert.equal(s.job.state, 'stopped'); assert.equal(s.plan.half, 100000);
    r.state.slow = 0; r.state.asked.length = 0;
    const again = r.make(); assert.equal((await again.status()).plan.half, 100000);
    assert.equal((await r.go(again)).job.state, 'done'); assert.deepEqual(r.state.asked, ['bytes=100000-']);
  } finally { r.close(); }
});

test('a half download can be deleted', { skip }, async () => {
  const r = await rig(); try {
    r.state.slow = 100000; const p = r.settled(); await r.c.start();
    while (!((await r.c.status()).job.got >= 100000)) await new Promise((x) => setTimeout(x, 10));
    r.c.cancel(); await p;
    assert.equal((await r.c.remove()).ok, true); assert.equal((await r.c.status()).plan.half, 0); assert.equal(fs.existsSync(path.join(r.dataDir, '.comfy-parts')), false);
  } finally { r.close(); }
});

test('a wrong file is thrown away and nothing is unpacked', { skip }, async () => {
  const body = archive(), bad = Buffer.from(body); bad[500] ^= 1;
  const r = await rig({ body, serve: bad }); try {
    const s = await r.go();
    assert.equal(s.job.state, 'failed'); assert.match(s.job.error, /not the one LimeSauce knows/); assert.deepEqual(r.tried, []); assert.equal(fs.existsSync(path.join(r.dataDir, 'ComfyUI')), false); assert.equal(s.plan.half, 0);
  } finally { r.close(); }
});

test('one that does not start is not put in place, says what to do, and the download is kept for the next go', { skip }, async () => {
  let broken = true;
  const r = await rig({ python: (a) => (broken && a.includes('-c') ? { code: 1, out: '', err: 'OSError: [WinError 126] The specified module could not be found.' } : { code: 0, out: '', err: '' }) }); try {
    const s = await r.go();
    assert.equal(s.job.state, 'failed'); assert.match(s.job.fix.text, /Visual C\+\+/); assert.equal(s.here, false); assert.equal(fs.existsSync(path.join(r.dataDir, 'ComfyUI')), false);
    broken = false; r.state.asked.length = 0;
    assert.equal((await r.go()).job.state, 'done'); assert.deepEqual(r.state.asked, [], 'nothing is fetched twice');
  } finally { r.close(); }
});

test('an archive without the program is refused', { skip }, async () => {
  const r = await rig({ body: archive({ 'python_embeded/python.exe': null }) }); try { const s = await r.go(); assert.equal(s.job.state, 'failed'); assert.match(s.job.error, /files are gone/); } finally { r.close(); }
});

test('a folder with something in it is never written to; the new one gets the next name and asks for a restart', { skip }, async () => {
  const r = await rig(); try {
    put(path.join(r.dataDir, 'ComfyUI', 'mine.txt'), 'keep');
    const s = await r.go();
    assert.equal(s.job.state, 'done'); assert.equal(s.here, true); assert.equal(s.restart, true); assert.match(s.place, /ComfyUI-2$/);
    assert.deepEqual(fs.readdirSync(path.join(r.dataDir, 'ComfyUI')), ['mine.txt']);
  } finally { r.close(); }
});

test('a picked folder: not in the app, not in OneDrive, not on top of a ComfyUI', { skip }, async () => {
  const cloud = tmp(), r = await rig({ cloudDirs: [cloud] }); try {
    const own = tmp(); put(path.join(own, 'ComfyUI', 'main.py')); put(path.join(own, 'python_embeded', 'python.exe'));
    fs.mkdirSync(path.join(r.dataDir, 'app')); fs.mkdirSync(path.join(cloud, 'x'));
    assert.match((await r.c.useFolder(path.join(r.dataDir, 'app'))).error, /LimeSauce itself/);
    assert.match((await r.c.useFolder(path.join(cloud, 'x'))).error, /OneDrive/);
    assert.match((await r.c.useFolder(own)).error, /already have it/); assert.match((await r.c.useFolder(path.join(own, 'ComfyUI'))).error, /already have it/);
    assert.match((await r.c.useFolder('relative')).error, /does not exist/);
    const mine = tmp(); assert.equal((await r.c.useFolder(mine)).ok, true);
    const s = await r.go();
    assert.equal(s.restart, true); assert.ok(fs.existsSync(path.join(mine, 'ComfyUI', 'ComfyUI', 'main.py'))); assert.deepEqual(fs.readdirSync(mine), ['ComfyUI']);
  } finally { r.close(); }
});

test('room and long names are looked at before anything is fetched', { skip }, async () => {
  const small = await rig({ free: () => 1000 }); try { const s = await small.c.status(); assert.equal(s.plan.ok, false); assert.match(s.plan.error, /free/); assert.equal((await small.c.start()).ok, false); assert.deepEqual(small.state.asked, []); } finally { small.close(); }
  const long = await rig(); try { for (const b of long.manifest.builds) b.longest = 250; const s = await long.c.status(); assert.equal(s.plan.ok, false); assert.match(s.plan.error, /too long/);
    // The folder it is unpacked in first has a longer name than the place it ends in.
    for (const b of long.manifest.builds) b.longest = 259 - 1 - path.join(long.dataDir, 'ComfyUI').length; assert.equal((await long.c.status()).plan.ok, false);
    for (const b of long.manifest.builds) b.longest -= 4; assert.equal((await long.c.status()).plan.ok, true); } finally { long.close(); }
});

test('a Windows whose tar cannot read it says so and points at the other way', { skip }, async () => {
  const r = await rig({ run: async () => ({ code: 0, out: 'bsdtar 3.3.2 - libarchive 3.3.2 zlib/1.2.5.f-ipp', err: '' }) }); try {
    const s = await r.c.status(); assert.equal(s.plan.manual, true); assert.match(s.plan.error, /too old/); assert.equal((await r.c.start()).ok, false);
  } finally { r.close(); }
});

test('Remove takes only what was put there, never with a person\'s own files in it, and it can come back', { skip }, async () => {
  const r = await rig(); try {
    await r.go(); const root = r.P.COMFY_ROOT;
    // What ComfyUI writes by itself does not count.
    put(path.join(root, 'user', 'comfyui.db')); put(path.join(root, 'user', 'comfyui_8288.log')); put(path.join(root, '__pycache__', 'a.pyc')); put(path.join(root, 'custom_nodes', '__pycache__', 'b.pyc')); put(path.join(root, 'temp', 't.png'));
    assert.deepEqual(r.c.canRemove(), { ok: true });
    put(path.join(root, 'models', 'loras', 'mine.safetensors')); put(path.join(root, 'output', 'a.png')); put(path.join(root, 'output', 'b.png')); put(path.join(root, 'custom_nodes', 'Cool', 'x.py')); put(path.join(root, 'custom_nodes', 'Cool', 'y.py'));
    assert.equal(r.c.canRemove().holds, '1 model file, 2 things you made and 1 add-on');
    assert.equal((await r.c.remove()).ok, false); assert.equal(r.stops(), 0); assert.ok(fs.existsSync(path.join(root, 'output', 'a.png')));
    for (const f of ['models/loras/mine.safetensors', 'output/a.png', 'output/b.png', 'custom_nodes/Cool']) fs.rmSync(path.join(root, f), { recursive: true });
    // Beside the ComfyUI folder a person's things count whatever they are called.
    put(path.join(r.dataDir, 'ComfyUI', 'temp', 'mine.txt')); assert.equal(r.c.canRemove().holds, '1 other file or folder'); fs.rmSync(path.join(r.dataDir, 'ComfyUI', 'temp'), { recursive: true });
    // LimeSauce watches the models folder for new files; that must not stand in the way.
    const memo = require('../watch-memo.cjs').watchMemo(() => 1, { dirs: [path.join(root, 'models')] }); memo.get(); assert.equal(memo.stats().watching, 1);
    assert.equal((await r.c.remove()).ok, true); assert.equal(r.stops(), 1); memo.close();
    assert.equal(fs.existsSync(path.join(r.dataDir, 'ComfyUI')), false); assert.equal(F.read(r.dataDir).comfyRoot, undefined);
    r.c.clear(); assert.equal((await r.c.status()).here, false); assert.equal((await r.go()).restart, false);
    // One a person put there by hand is theirs, also in the same place.
    fs.rmSync(path.join(r.dataDir, 'ComfyUI', MARK)); assert.match((await r.c.remove()).error, /leaves it alone/); assert.ok(fs.existsSync(root));
  } finally { r.close(); }
});

test('a picture that is finished while the engine stops is not deleted with it', { skip }, async () => {
  let late = () => {};
  const r = await rig({ stopEngine: async () => { late(); return { ok: true }; } }); try {
    await r.go(); const pic = path.join(r.P.COMFY_ROOT, 'output', 'late.png'); late = () => put(pic);
    assert.equal((await r.c.remove()).holds, '1 thing you made'); assert.ok(fs.existsSync(pic));
  } finally { r.close(); }
});

test('Remove of one this LimeSauce does not use yet stops no engine', { skip }, async () => {
  const r = await rig(); try {
    const mine = tmp(); await r.c.useFolder(mine); assert.equal((await r.go()).restart, true);
    assert.equal((await r.c.remove()).ok, true); assert.equal(r.stops(), 0); assert.deepEqual(fs.readdirSync(mine), []);
  } finally { r.close(); }
});

test('Stop while it is unpacking leaves no half folder, and pressing again at once works', { skip }, async () => {
  const r = await rig(); try {
    let once = true; const off = r.c.onChange((s) => { if (once && s.job && s.job.step === 'unpack') { once = false; r.c.cancel(); } });
    const s = await r.go(); off(); assert.equal(s.job.state, 'stopped'); assert.equal(s.plan.half, s.plan.bytes);
    assert.equal((await r.go()).job.state, 'done'); assert.deepEqual(fs.readdirSync(r.dataDir).filter((n) => n.startsWith('.')), []);
  } finally { r.close(); }
});

test('pages that ask at the same time look at the PC once', { skip }, async () => {
  let looks = 0; const r = await rig(); try {
    const c = r.make({ pc: async () => { looks++; return RTX; } }); await Promise.all([c.status(), c.status(), c.status()]); assert.equal(looks, 1);
  } finally { r.close(); }
});

test('a half unpacked folder of a run that was cut off is cleaned, and only that', { skip }, async () => {
  const r = await rig(); try {
    const old = path.join(r.dataDir, '.new-abc123'), keep = path.join(r.dataDir, 'keep'); put(path.join(old, 'x')); put(path.join(keep, 'x'));
    put(path.join(r.dataDir, 'comfy-install.json'), JSON.stringify({ fresh: old })); r.make(); await new Promise((x) => setTimeout(x, 300)); assert.equal(fs.existsSync(old), false);
    put(path.join(r.dataDir, 'comfy-install.json'), JSON.stringify({ fresh: keep })); r.make(); await new Promise((x) => setTimeout(x, 200)); assert.equal(fs.existsSync(keep), true);
  } finally { r.close(); }
});
