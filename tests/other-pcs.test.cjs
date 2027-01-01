// Things that only go wrong on somebody else's PC: smaller cards, other names, a dropped connection.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'other-pc-'));

test('work sized for a big card starts on a small one once the card is free, and waits while it is not', async () => {
  const { createGpuScheduler } = require('../jobs-core.cjs'); let free = 2000, text = '';
  const s = createGpuScheduler({ pollMs: 1, sleep: async () => { free = 7200; }, vram: { free: async () => free, total: async () => 8192 } });
  (await s.acquire('a', { vramGb: 20, onWait: (w) => { text = w.text; } }))();
  assert.match(text, /needs 6 GB.*Close other programs/);
  let asked = 0; const big = createGpuScheduler({ pollMs: 1, sleep: async () => { asked++; free = 30000; }, vram: { free: async () => free, total: async () => 32768 } }); free = 10000;
  (await big.acquire('a', { vramGb: 20 }))(); assert.equal(asked, 1, 'a card that can hold it still waits for the full room');
});

test('a dropped model download goes on where it stopped', async () => {
  const body = crypto.randomBytes(300000), sha = crypto.createHash('sha256').update(body).digest('hex'), ranges = [], root = tmp();
  const srv = http.createServer((q, r) => {
    const from = Number((/bytes=(\d+)-/.exec(q.headers.range || '') || [])[1] || 0); ranges.push(from);
    r.writeHead(from ? 206 : 200, { 'content-length': body.length - from });
    if (ranges.length === 1) r.write(body.subarray(0, 120000), () => { const saved = setInterval(() => { const p = fs.readdirSync(root).find((n) => n.endsWith('.part')); if (p && fs.statSync(path.join(root, p)).size) { clearInterval(saved); r.destroy(); } }, 10); }); else r.end(body.subarray(from));
  }); await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const url = 'http://127.0.0.1:' + srv.address().port + '/f';
  const store = require('../civitai-store.cjs').createCivitaiStore({ modelsRoot: root, browserDir: root, retryMs: 1, statfs: () => ({ bavail: 1e9, bsize: 4096 }),
    fetchImpl: (u, o) => (String(u) === url ? fetch(u, o) : Promise.resolve(new Response(JSON.stringify({ id: 5, modelId: 1, name: 'v', baseModel: 'SD 1.5', model: { name: 'm', type: 'Checkpoint' }, files: [{ name: 'm.safetensors', type: 'Model', primary: true, sizeKB: body.length / 1024, downloadUrl: url, hashes: { SHA256: sha } }] })))) });
  store.download({ versionId: 5 }); for (let i = 0; i < 200 && !['done', 'error'].includes(store.list()[0].state); i++) await new Promise((ok) => setTimeout(ok, 20));
  srv.close(); srv.closeAllConnections(); const j = store.list()[0]; assert.equal(j.state, 'done', j.error); assert.equal(ranges.length, 2); assert.ok(ranges[1] > 0, 'it did not start over');
  const f = fs.readdirSync(root, { recursive: true }).find((n) => /m\.safetensors$/.test(n)); assert.ok(fs.readFileSync(path.join(root, f)).equals(body));
});

test('an older model file is taken only when its scans are clean', () => {
  const { pickFile } = require('../civitai-store.cjs'), f = (x) => [{ name: 'a.ckpt', type: 'Model', primary: true, ...x }];
  assert.equal(pickFile(f({ pickleScanResult: 'Danger', virusScanResult: 'Success' })), null); assert.equal(pickFile(f({})), null);
  assert.ok(pickFile(f({ pickleScanResult: 'Success', virusScanResult: 'Success' })));
});

test('the lyric video renderer never goes through a command shell', () => {
  const c = require('../hyperframes-render.cjs').resolveCli({ npxCache: tmp() }); assert.equal(c.shell, false); assert.doesNotMatch(c.exe, /\.cmd$/i);
});

test('a token with an odd letter is refused, and the app keeps running', async () => {
  const dir = tmp(), b = await require('../agent-bridge.cjs').startAgentBridge({ dataDir: dir, ops: { call: async () => ({ ok: true }) } });
  const info = JSON.parse(fs.readFileSync(b.file, 'utf8')), port = b.port;
  const ask = (t) => new Promise((ok, no) => { const q = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/call/x', agent: false, headers: { 'x-mc-token': t } }, (r) => { r.resume(); ok(r.statusCode); }); q.on('error', no); q.end('{}'); });
  assert.equal(await ask('\u00e9' + 'a'.repeat(47)), 401); assert.equal(await ask(info.token), 200);
  await b.close();
});

test('the answer of Windows is asked for in a form that keeps every letter', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'comfy-start.cjs'), 'utf8'); assert.match(src, /OutputEncoding=\[Text\.Encoding\]::UTF8/); assert.match(src, /'-Command', UTF8 \+ script/);
});
