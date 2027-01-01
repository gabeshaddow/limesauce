'use strict';
// 0.3.3: keys locked by the OS, jobs that go on after more than one restart, working files that do not grow for ever,
// the Remove text model, one H3 speed add-on per run, the update look-up after a failed one, the size of a chat model.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ls033-'));
const until = async (fn) => { for (let i = 0; i < 300 && !fn(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(fn()); };

// ---- keys ----
const { createLlmKeys } = require('../llm-keys-store.cjs');
const lock = (o = {}) => ({ on: true, isEncryptionAvailable() { return this.on; }, encryptString: (s) => Buffer.from('L' + s).map((b) => b ^ 90), decryptString: (b) => { const s = Buffer.from(b.map((x) => x ^ 90)).toString(); if (s[0] !== 'L') throw new Error('bad'); return s.slice(1); }, ...o });
const keysAt = (d, s) => createLlmKeys({ file: path.join(d, 'llm-keys.bin'), oldFiles: [path.join(d, 'llm-keys.json')], storage: () => s });

test('keys: an old plain file is locked and deleted, and no key is readable on disk', () => {
  const d = tmp(), s = lock(); fs.writeFileSync(path.join(d, 'llm-keys.json'), JSON.stringify({ openai: 'sk-MADEUP-1', anthropic: 'sk-MADEUP-2' }));
  s.on = false; const k = keysAt(d, s);
  assert.equal(k.read().openai, 'sk-MADEUP-1', 'still usable before the app is ready');
  assert.ok(fs.existsSync(path.join(d, 'llm-keys.json')));
  s.on = true; assert.equal(k.read().anthropic, 'sk-MADEUP-2');
  assert.deepEqual(fs.readdirSync(d), ['llm-keys.bin']);
  assert.ok(!fs.readFileSync(path.join(d, 'llm-keys.bin')).includes('MADEUP'));
  assert.ok(k.set('gemini', 'g-MADEUP-3').ok); assert.ok(k.drop('openai').ok);
  assert.deepEqual(keysAt(d, s).read(), { anthropic: 'sk-MADEUP-2', gemini: 'g-MADEUP-3' });
});
test('keys: when locking goes wrong nothing is lost, and a PC that cannot lock refuses', () => {
  const d = tmp(); fs.writeFileSync(path.join(d, 'llm-keys.json'), JSON.stringify({ openai: 'sk-MADEUP-1' }));
  const broken = keysAt(d, lock({ encryptString: () => { throw new Error('no'); } }));
  assert.equal(broken.read().openai, 'sk-MADEUP-1'); assert.ok(fs.existsSync(path.join(d, 'llm-keys.json')));
  const off = lock(); off.on = false; const r = keysAt(tmp(), off).set('openai', 'x'); assert.equal(r.ok, false); assert.match(r.error, /cannot encrypt/);
});
test('keys: a locked file from another PC is put aside, not written over', () => {
  const d = tmp(); fs.writeFileSync(path.join(d, 'llm-keys.bin'), 'from another pc');
  const k = keysAt(d, lock()); assert.deepEqual(k.read(), {}); assert.ok(k.set('openai', 'sk-MADEUP').ok);
  assert.equal(fs.readFileSync(path.join(d, 'llm-keys.bin.unreadable'), 'utf8'), 'from another pc'); assert.equal(k.read().openai, 'sk-MADEUP');
});

// ---- jobs ----
const { createJobsCore } = require('../jobs-core.cjs');
test('a job goes on by itself after every restart, until it is stuck at the same place 3 times', async () => {
  const file = path.join(tmp(), 'jobs.db'); const never = new Promise(() => {});
  let got = 0; // steps that can finish
  const open = () => { const c = createJobsCore({ file, retryDelayMs: () => 1 }); c.define('k', { steps: [0, 1, 2].map((n) => ({ name: 's' + n, deps: n ? ['s' + (n - 1)] : [], run: () => (n < got ? n : never) })) }); return c; };
  let c = open(); const { id } = c.start('k', {}); await new Promise((r) => setTimeout(r, 30)); c.close();
  const again = async () => { c = open(); const r = c.autoResume().find((x) => x.id === id); await new Promise((x) => setTimeout(x, 30)); const j = c.get(id); c.close(); return { went: !!(r && r.resumed), note: j.note, j }; };
  assert.ok((await again()).went); assert.ok((await again()).went, 'a second restart too');
  got = 1; assert.ok((await again()).went); // gets one step further
  for (let i = 0; i < 3; i++) assert.ok((await again()).went, 'it moved, so it has 3 new goes');
  const stuck = await again(); assert.equal(stuck.went, false); assert.match(stuck.note, /3 times at the same place/); assert.equal(stuck.j.status, 'interrupted');
  c = open(); assert.ok(c.resume(id).ok, 'the button still works'); await new Promise((r) => setTimeout(r, 30)); c.close();
  got = 3; c = open(); assert.ok(c.autoResume().some((x) => x.id === id && x.resumed)); await until(() => c.get(id).status === 'done'); c.close();
});
test('old finished jobs leave the list; new ones, recent ones and stopped ones stay', () => {
  const file = path.join(tmp(), 'jobs.db'); const day = (n) => new Date(Date.now() - n * 864e5).toISOString();
  const s = require('../jobs-store-sqlite.cjs').openSqlite(file);
  const put = (id, status, at) => s.apply({ op: 'job', row: { id, kind: 'k', source: 'engine', status, updatedAt: at, title: id } });
  for (let i = 0; i < 505; i++) put('n' + i, 'done', day(i < 250 ? 1 : 100));
  put('old', 'done', day(400)); put('paused', 'paused', day(400)); put('stopped', 'interrupted', day(400)); s.close();
  const c = createJobsCore({ file }); const ids = new Set(c.list({ limit: 1000 }).map((j) => j.id)); c.close();
  assert.equal(ids.has('old'), false); assert.ok(ids.has('paused') && ids.has('stopped') && ids.has('n0')); assert.equal(ids.size, 502);
  const c2 = createJobsCore({ file }); assert.equal(c2.list({ limit: 1000 }).length, 502, 'gone from the file too'); c2.close();
});

// ---- working files ----
test('the sweep takes only old working files of LimeSauce', () => {
  const d = tmp(), t = tmp(), now = Date.now();
  const put = (f, days, n = 10) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.alloc(n)); const a = new Date(now - days * 864e5); fs.utimesSync(f, a, a); fs.utimesSync(path.dirname(f), a, a); };
  put(path.join(t, 'limesauce-clip-AbC123', 'a'), 4); put(path.join(t, 'limesauce-clip-New123', 'a'), 1); put(path.join(t, 'limesauce-clip-notes', 'a'), 90); put(path.join(t, 'other-AbC123', 'a'), 90);
  put(path.join(d, 'upscaler', '_work', 'ups-a', 'f'), 31); put(path.join(d, 'upscaler', '_work', 'ups-b', 'f'), 29); put(path.join(d, 'upscaler', 'done.png'), 400);
  const src = (n) => path.join(d, 'cache', 'clip-sources', n); put(src('1.mp4'), 90, 600); put(src('2.mp4'), 60, 600); put(src('3.mp4'), 5, 600);
  const { sweep } = require('../leftovers-sweep.cjs');
  assert.equal(sweep({ dataDir: d, temp: t, now }).sources, 0, 'under the limit nothing goes');
  assert.deepEqual(fs.readdirSync(t).sort(), ['limesauce-clip-New123', 'limesauce-clip-notes', 'other-AbC123']);
  assert.deepEqual(fs.readdirSync(path.join(d, 'upscaler', '_work')), ['ups-b']); assert.ok(fs.existsSync(path.join(d, 'upscaler', 'done.png')));
  sweep({ dataDir: d, temp: t, now, limits: { sources: 1300 } }); assert.deepEqual(fs.readdirSync(path.join(d, 'cache', 'clip-sources')), ['2.mp4', '3.mp4'], 'longest unused first');
  sweep({ dataDir: d, temp: t, now, limits: { sources: 1 } }); assert.deepEqual(fs.readdirSync(path.join(d, 'cache', 'clip-sources')), ['3.mp4'], 'never one from the last 30 days');
});

// ---- Remove text ----
test('the Remove text model: downloaded, checked, carried on after a stop, a wrong file never used', async () => {
  const body = crypto.randomBytes(300000), d = tmp(), dest = path.join(d, 'lama', 'big-lama.pt'); let hold = true, ranges = [], wrong = false;
  const srv = http.createServer((q, r) => { const m = /bytes=(\d+)-/.exec(q.headers.range || ''), at = m ? +m[1] : 0; ranges.push(at); const b = wrong ? Buffer.alloc(body.length) : body; r.writeHead(at ? 206 : 200, at ? { 'content-range': `bytes ${at}-${b.length - 1}/${b.length}` } : {}); if (hold) r.write(b.subarray(at, 100000)); else r.end(b.subarray(at)); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const file = { id: 'x', bytes: body.length, sha256: crypto.createHash('sha256').update(body).digest('hex'), url: `http://127.0.0.1:${srv.address().port}/m` };
  const { createTextModel } = require('../text-model.cjs'); const M = createTextModel({ dest, python: process.execPath, file, allowHttp: true });
  assert.equal(createTextModel({ dest, python: path.join(d, 'none.exe'), file }).get().ok, false, 'no ComfyUI: says so');
  assert.ok(M.get().ok); await until(() => M.status().got >= 100000); M.stop(); await until(() => M.status().state === 'idle');
  assert.equal(M.ready(), false); hold = false; M.get(); await until(() => M.ready()); await until(() => M.status().state === 'idle');
  assert.ok(ranges[1] > 0, 'it carried on'); assert.deepEqual(fs.readFileSync(dest), body); assert.deepEqual(fs.readdirSync(path.dirname(dest)), ['big-lama.pt']);
  fs.rmSync(dest); wrong = true; M.get(); await until(() => M.status().state === 'failed'); assert.equal(M.ready(), false); assert.match(M.status().error, /thrown away/);
  srv.closeAllConnections(); srv.close();
});
test('Remove text without the text finder: the person draws the boxes', async () => {
  const d = tmp(), img = path.join(d, 'output', 'a.png'); fs.mkdirSync(path.dirname(img)); fs.writeFileSync(img, 'x');
  const make = (ready) => require('../image-text-remove.cjs').createImageTextRemover({ comfyRoot: d, detect: async () => { throw new Error('no such model'); }, model: { ready: () => ready, engine: () => true } });
  assert.equal((await make(false).findText('file:///' + img)).needsModel, true);
  const r = await make(true).findText('file:///' + img); assert.ok(r.ok); assert.equal(r.noFinder, true); assert.deepEqual(r.regions, []);
});
test('the Python tools need no file that is not there', () => {
  const dir = path.join(__dirname, '..', 'inpaint');
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.py'))) for (const m of fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/HERE, "([\w-]+\.py)"/g)) assert.ok(fs.existsSync(path.join(dir, m[1])), f + ' needs ' + m[1]);
});

// ---- H3, updates, sizes ----
test('an H3 run has one speed add-on, with its own number of steps', () => {
  const G = require('../local-models/graphs.cjs'); const loras = (wf) => Object.values(wf).filter((n) => /Lora/.test(n.class_type)).map((n) => n.inputs.lora_name);
  const four = 'minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors', s = G.h3Speed(four);
  assert.deepEqual(s, { kind: 'ref2v', steps: 4 }); assert.equal(G.h3Speed(G.H3_TURBO_FL2V).kind, 'fl2v'); assert.equal(G.h3Speed('my_style.safetensors'), null);
  const base = { prompt: 'x', width: 64, height: 64, length: 22 };
  const wf = G.h3VideoWorkflow({ ...base, turboLora: four, styleLora: four, steps: s.steps }); assert.deepEqual(loras(wf), [four]); assert.equal(wf['23'].inputs.steps, 4);
  assert.deepEqual(loras(G.h3VideoWorkflow({ ...base, styleLora: 'my_style.safetensors' })), [G.H3_TURBO_REF2V, 'my_style.safetensors']);
});
test('a failed look for a new LimeSauce is tried again after 10 minutes, a good one after 6 hours', async () => {
  let t = 1e12, up = false, n = 0;
  const u = require('../updates-check.cjs').createUpdatesCheck({ bins: {}, appVersion: '0.3.2', release: { owner: 'a', repo: 'b' }, now: () => t, run: async () => null, fetchImpl: async (url) => { if (!/a\/b/.test(url)) return { ok: false }; n++; if (!up) throw new Error('offline'); return { ok: true, json: async () => ({ tag_name: 'v0.3.3' }) }; } });
  assert.equal((await u.check()).app.behind, false); up = true; t += 9 * 60000; await u.check(); assert.equal(n, 1);
  t += 2 * 60000; assert.equal((await u.check()).app.behind, true); t += 5 * 3600000; await u.check(); assert.equal(n, 2); t += 2 * 3600000; await u.check(); assert.equal(n, 3);
});
test('a chat model shows the size its maker gives it', async () => {
  const srv = http.createServer((q, r) => r.end(JSON.stringify(q.url === '/api/tags' ? { models: [{ name: 'a', details: { parameter_size: '55.5B' } }, { name: 'b', details: { parameter_size: '8.0B' } }] } : null)));
  const answers = { a: { 'general.size_label': '35B-A3B' }, b: {} };
  srv.removeAllListeners('request'); srv.on('request', (q, r) => { let s = ''; q.on('data', (x) => s += x).on('end', () => r.end(JSON.stringify(q.url === '/api/tags' ? { models: [{ name: 'a', details: { parameter_size: '55.5B' } }, { name: 'b', details: { parameter_size: '8.0B' } }] } : { capabilities: ['completion'], model_info: answers[JSON.parse(s).model] }))); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const rows = await require('../ollama.cjs').createOllama({ base: `http://127.0.0.1:${srv.address().port}`, url: `http://127.0.0.1:${srv.address().port}`, host: `http://127.0.0.1:${srv.address().port}` }).models(); srv.closeAllConnections(); srv.close();
  assert.deepEqual(rows.map((m) => m.params), ['35B', '8.0B']);
});
