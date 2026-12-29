'use strict';
// LimeSauce's own ComfyUI has its own address, and nothing else on the PC is mistaken for it or stopped.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const A = require('../comfy-address.cjs');
const S = require('../comfy-start.cjs');

const ROOT = path.join(__dirname, '..');
const P = { COMFY_ROOT: 'D:/Portable/ComfyUI' };
const OURS = ['D:\\Portable\\ComfyUI\\main.py', '--port', String(A.PORT)];
const DESKTOP = ['ComfyUI\\main.py', '--enable-assets', '--enable-manager']; // what Comfy Desktop really reports
const stats = (argv) => ({ system: { comfyui_version: '1', argv }, devices: [] });
const reply = (body, status = 200) => async () => ({ ok: status < 400, status, json: async () => body });
const line = (port = A.PORT, main = 'D:\\Portable\\ComfyUI\\main.py') => `"D:\\Portable\\python_embeded\\python.exe" -s ${main} --listen 127.0.0.1 --port ${port} --disable-auto-launch`;
const quick = { P, deaf: async () => false, foreign: async () => false, sleep: async () => {}, exists: () => true, command: () => ({ python: 'py', args: [], cwd: '.' }) };

test('the address: its own port, CC_COMFY_PORT changes it, a bad value does not', () => {
  assert.equal(A.DEFAULT_PORT, 8288);
  assert.deepEqual([A.portFrom('9001'), A.portFrom(''), A.portFrom('abc'), A.portFrom('0'), A.portFrom('99999'), A.portFrom(undefined)], [9001, 8288, 8288, 8288, 8288, 8288]);
  const r = spawnSync(process.execPath, ['-e', "const a=require('./comfy-address.cjs');console.log(a.BASE,a.WS_BASE,require('./freevideo-ipc.cjs').WORKSPACE_URL,require('./comfy-start.cjs').startCommand({COMFY_ROOT:'C:/x/ComfyUI',comfyModelPathsFile:()=>'p.yaml'}).args.join(' '))"], { cwd: ROOT, env: { ...process.env, CC_COMFY_PORT: '9001' }, encoding: 'utf8' });
  assert.match(r.stdout, /^http:\/\/127\.0\.0\.1:9001 ws:\/\/127\.0\.0\.1:9001 http:\/\/127\.0\.0\.1:9001\/\?freevideo=launch .*--port 9001 /, r.stderr);
});

test('old saved result links move to our engine; other addresses are refused', () => {
  assert.equal(A.ownUrl('http://127.0.0.1:8188/view?filename=a.png&type=output'), A.BASE + '/view?filename=a.png&type=output');
  assert.equal(A.ownUrl(A.BASE + '/view?filename=a.png'), A.BASE + '/view?filename=a.png');
  for (const u of ['http://127.0.0.1:8188/queue', 'https://example.com/view?x', A.BASE + '0/view?x', A.BASE + '@evil.test/', '', null]) assert.equal(A.ownUrl(u), '', String(u));
});

test('no code points at the default ComfyUI port, where another program lives', () => {
  const skip = new Set(['comfy-address.cjs', 'comfy-start.cjs', 'outside-gpu.cjs']); // old links, the deaf check of an outside starter, and the look at the other program's queue
  const files = [...fs.readdirSync(ROOT).filter((f) => /\.(cjs|js)$/.test(f)), ...['local-models', 'media-kit'].flatMap((d) => fs.readdirSync(path.join(ROOT, d)).filter((f) => /\.cjs$/.test(f)).map((f) => d + '/' + f))];
  assert.deepEqual(files.filter((f) => !skip.has(f) && /\b8188\b/.test(fs.readFileSync(path.join(ROOT, f), 'utf8'))), []);
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'outside-gpu.cjs'), 'utf8'), /method:|body:|\/prompt|\/interrupt|\/free/, 'it only reads');
});

test('only an answer from our own install counts', async () => {
  const see = (fetchImpl) => S.look({ fetchImpl, P }).then((r) => r.state);
  assert.equal(await see(reply(stats(OURS))), 'ours');
  assert.equal(await see(reply(stats(['d:/portable/comfyui/MAIN.PY']))), 'ours');
  assert.equal(await see(reply(stats(DESKTOP))), 'foreign');
  assert.equal(await see(reply(stats(['C:/Other/ComfyUI/main.py']))), 'foreign');
  assert.equal(await see(reply({ hello: 1 })), 'foreign');
  assert.equal(await see(async () => ({ ok: false, status: 404, json: async () => { throw new SyntaxError('html'); } })), 'foreign');
  assert.equal(await see(async () => { throw new DOMException('slow', 'TimeoutError'); }), 'busy');
  assert.equal(await see(async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); }), 'down');
  assert.match((await S.look({ fetchImpl: reply(stats(DESKTOP)), P })).error, /Another program is using the spot .* Close that program, then try again\./);
});

test('a silent program on our port is told apart by its process', async () => {
  const busy = async () => ({ state: 'busy' });
  const holds = (l) => async () => [{ pid: 1, line: 'python x.py', listens: false }, { pid: 9, line: l, listens: true }];
  assert.equal(await S.portForeign(P, { see: busy, list: holds(line()) }), false, 'ours, busy with a render');
  assert.equal(await S.portForeign(P, { see: busy, list: holds('C:\\Games\\server.exe') }), true);
  assert.equal(await S.portForeign(P, { see: busy, list: async () => null }), false, 'unknown: keep waiting');
  assert.equal(await S.portForeign(P, { see: async () => ({ state: 'foreign' }), list: () => assert.fail('not needed') }), true);
});

test('Comfy Desktop on 8188: ours starts on its own port and Desktop never gets a request', async (t) => {
  // A real web server that says what Comfy Desktop says, standing where our engine is not.
  let hits = 0;
  const desktop = http.createServer((q, r) => { hits++; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(stats(DESKTOP))); });
  await new Promise((r) => desktop.listen(0, '127.0.0.1', r)); t.after(() => desktop.close());
  assert.notEqual(desktop.address().port, A.PORT);
  let on = false, starts = 0; const asked = [];
  const fetchImpl = async (u) => { asked.push(String(u)); if (!on) throw new TypeError('fetch failed'); return reply(stats(OURS))(); };
  const s = S.createStarter({ ...quick, up: async () => (await S.look({ fetchImpl, P })).state === 'ours', taken: async () => on, launch: () => { starts++; on = true; return { exitCode: null }; } });
  assert.equal(await s.ensureComfy(), true);
  assert.deepEqual([starts, hits], [1, 0]);
  assert.ok(asked.every((u) => u.startsWith(A.BASE + '/')), asked.join(' '));
});

test('the wrong program on our port: a plain error at once, nothing is started', async () => {
  const s = S.createStarter({ ...quick, up: async () => false, taken: async () => true, foreign: async () => true, launch: () => assert.fail('started'), sleep: () => assert.fail('waited') });
  await assert.rejects(s.ensureComfy(), new RegExp(`Another program is using the spot .*port ${A.PORT}`));
  assert.match((await s.startComfy()).error, /Another program/);
});

test('the wrong program that takes the port while ours starts is told too', async () => {
  let started = false;
  const s = S.createStarter({ ...quick, up: async () => false, taken: async () => started, foreign: async () => true, launch: () => { started = true; return { exitCode: 1 }; } });
  await assert.rejects(s.ensureComfy(), /Another program/);
});

test('our process is known by its main.py and its port together', () => {
  assert.equal(S.isOurProcess(line(), P), true);
  assert.equal(S.isOurProcess(line().replace('D:\\Portable\\ComfyUI\\main.py', '"D:/Portable/ComfyUI/main.py"'), P), true);
  assert.equal(S.isOurProcess(`py -s "C:\\My Apps\\ComfyUI\\main.py" --port ${A.PORT}`, { COMFY_ROOT: 'C:/My Apps/ComfyUI' }), true);
  for (const l of [line(8188), line(A.PORT + '1'), line(A.PORT, 'ComfyUI\\main.py'), line(A.PORT, 'C:\\Other\\ComfyUI\\main.py'), 'python train.py --port ' + A.PORT, '', null]) assert.equal(S.isOurProcess(l, P), false, String(l));
});

test('stop ends our engine only: not Comfy Desktop, not our install on 8188, not whatever holds the port', async () => {
  const ended = [], list = [{ pid: 11, line: '"C:\\Desktop\\python.exe" ComfyUI\\main.py --enable-assets' }, { pid: 12, line: line(8188) }, { pid: 13, line: 'python train.py' }];
  let held = true;
  const s = S.createStarter({ ...quick, list: async () => list, end: async (pid) => { ended.push(pid); held = false; return true; }, taken: async () => held });
  const other = await s.stopComfy();
  assert.equal(other.ok, false); assert.match(other.error, /left alone/);
  assert.deepEqual(ended, []);
  list.push({ pid: 14, line: line(), listens: true });
  assert.deepEqual(await s.stopComfy(), { ok: true, stopped: 1 });
  assert.deepEqual(ended, [14]);
  list.pop();
  assert.deepEqual(await s.stopComfy(), { ok: true, stopped: 0 });
  const blind = S.createStarter({ ...quick, list: async () => null, end: () => assert.fail('ended'), taken: async () => true });
  assert.equal((await blind.stopComfy()).ok, false);
});

test('stop during a start ends the wait and does not start it again; restart brings up a new one', async () => {
  let starts = 0, alive = false, ready = false; const kids = [];
  const s = S.createStarter({ ...quick, sleep: () => new Promise((r) => setImmediate(r)), tries: 1e6, up: async () => alive && ready, taken: async () => alive && ready,
    launch: () => { starts++; alive = true; const k = { exitCode: null }; kids.push(k); return k; },
    list: async () => (alive ? [{ pid: 20, line: line() }] : []), end: async () => { alive = false; kids.at(-1).exitCode = 1; return true; } });
  const waiting = assert.rejects(s.ensureComfy(), /was stopped/);
  while (!starts) await new Promise((r) => setImmediate(r));
  assert.equal((await s.stopComfy()).ok, true);
  await waiting;
  assert.equal(starts, 1);
  ready = true;
  assert.deepEqual(await s.restartComfy(), { ok: true });
  assert.equal(starts, 2);
});

test('stop while the start is still being prepared means no engine is started', async () => {
  let go; const held = new Promise((r) => { go = r; }); let starts = 0, asked = false;
  const s = S.createStarter({ ...quick, tries: 3, up: async () => false, taken: async () => false, list: async () => [], launch: () => { starts++; return { exitCode: null }; },
    command: async () => { asked = true; await held; return { python: 'py', args: [], cwd: '.' }; } });
  const waiting = assert.rejects(s.ensureComfy(), /was stopped/);
  while (!asked) await new Promise((r) => setImmediate(r));
  assert.deepEqual(await s.stopComfy(), { ok: true, stopped: 0, cancelledStart: true });
  go();
  await waiting;
  assert.equal(starts, 0);
  assert.deepEqual(await s.stopComfy(), { ok: true, stopped: 0 });
});

test('the deaf check reads our port and the default one', () => {
  const row = (port, state) => `  TCP    127.0.0.1:${port}    127.0.0.1:50000    ${state}    1234`;
  assert.equal(S.deafIn(row(A.PORT, 'ESTABLISHED'), [A.PORT, 8188]), true);
  assert.equal(S.deafIn(row(8188, 'ESTABLISHED'), [A.PORT, 8188]), true);
  assert.equal(S.deafIn([row(8188, 'LISTENING'), row(8188, 'ESTABLISHED')].join('\r\n'), [A.PORT, 8188]), false, 'Comfy Desktop, alive');
  assert.equal(S.deafIn(row(50001, 'ESTABLISHED'), [A.PORT, 8188]), false);
});

test('FreeVideo status and start: our engine only, with the page address and plain errors', async () => {
  const src = `
    const A = require('./comfy-address.cjs'), P = require('./paths.cjs'), F = require('./freevideo-ipc.cjs');
    const out = []; let argv = ['ComfyUI\\\\main.py'], calls = [];
    globalThis.fetch = async (u) => { calls.push(String(u).replace(A.BASE, '')); return { ok: true, status: 200, json: async () => /setup/.test(u) ? { discovery: { ready: true } } : { system: { comfyui_version: '1', argv } } }; };
    (async () => { out.push(await F.status(), calls); calls = []; argv = [P.COMFY_ROOT + '/main.py']; out.push(await F.status(), await F.start()); console.log(JSON.stringify(out)); })();`;
  const r = spawnSync(process.execPath, ['-e', src], { cwd: ROOT, encoding: 'utf8' });
  const [wrong, calls, right, start] = JSON.parse(r.stdout || r.stderr);
  assert.equal(wrong.comfy, false); assert.match(wrong.error, /Another program/); assert.deepEqual(calls, ['/system_stats'], 'the wrong program is asked nothing more');
  assert.equal(wrong.workspaceUrl, A.BASE + '/?freevideo=launch');
  assert.deepEqual([right.comfy, right.engine.ready, right.workspaceUrl], [true, true, A.BASE + '/?freevideo=launch']);
  assert.deepEqual(start, { ok: true, version: '1' });
});

test('a real program that holds a port without answering is seen as busy, not ours', async (t) => {
  const srv = net.createServer(() => {}); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => srv.close());
  const port = srv.address().port;
  const r = await S.look({ ms: 200, P, fetchImpl: (u, o) => fetch(String(u).replace(':' + A.PORT, ':' + port), o) });
  assert.equal(r.state, 'busy');
});
