'use strict';
// The media server over real sockets: links keep working, and a bad address, a wrong Host or a file that cannot be read
// ends that one request, never the app.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createMediaServer } = require('../local-models/media-server.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-server-'));
const KEY = 'output-0123456789abcdef0123.mp4';
const file = path.join(dir, 'a.mp4'); fs.writeFileSync(file, Buffer.from('0123456789'));
const big = path.join(dir, 'big.wav'); fs.writeFileSync(big, Buffer.alloc(8e6, 7));
const files = { [KEY]: file, 'big.wav': big, 'gone.png': path.join(dir, 'gone.png'), 'dir.png': dir };

let server, port;
test.before(async () => {
  process.env.CC_MEDIA_PORT = String(41000 + Math.floor(Math.random() * 500));
  port = await new Promise((r) => { server = createMediaServer({ resolveKey: (k) => { if (k === 'throws.png') throw new Error('x'); return files[k] || null; }, onPort: r }); });
  delete process.env.CC_MEDIA_PORT;
});
test.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const ask = (p, headers = {}, host = '127.0.0.1') => new Promise((resolve, reject) => {
  http.get({ host, port, path: p, headers }, (res) => { const b = []; res.on('error', reject); res.on('data', (d) => b.push(d)); res.on('end', () => resolve({ code: res.statusCode, headers: res.headers, body: Buffer.concat(b) })); }).on('error', reject);
});

test('every kind of link the app makes still works: whole, part, query, localhost', async () => {
  const whole = await ask('/' + KEY);
  assert.equal(whole.code, 200); assert.equal(whole.body.toString(), '0123456789'); assert.equal(whole.headers['content-type'], 'video/mp4'); assert.equal(whole.headers['accept-ranges'], 'bytes');
  const part = await ask('/' + KEY, { range: 'bytes=2-5' });
  assert.equal(part.code, 206); assert.equal(part.body.toString(), '2345'); assert.equal(part.headers['content-range'], 'bytes 2-5/10');
  assert.equal((await ask('/' + KEY, { range: 'bytes=4-' })).body.toString(), '456789');
  assert.equal((await ask('/' + KEY, { range: 'bytes=99-' })).code, 416);
  assert.equal((await ask('/' + KEY + '?t=1')).code, 200);
  assert.equal((await ask('/' + KEY, { host: 'localhost:' + port })).code, 200);
  assert.equal((await fetch(`http://127.0.0.1:${port}/${KEY}`)).status, 200);
});

test('a bad address is answered with 400 and the server keeps running', async () => {
  for (const p of ['//', '///', '//:0']) assert.equal((await ask(p)).code, 400, p);
  assert.equal((await ask('/' + KEY)).code, 200);
});

test('a request that names another host is refused', async () => {
  for (const host of ['evil.example', 'evil.example:' + port, '127.0.0.1', '127.0.0.1:1', '127.0.0.1.evil.example:' + port]) assert.equal((await ask('/' + KEY, { host })).code, 403, host);
});

test('missing, folder, or a lookup that fails: 404', async () => {
  for (const p of ['/nope.png', '/gone.png', '/dir.png', '/throws.png']) assert.equal((await ask(p)).code, 404, p);
});

test('a file that cannot be opened, or breaks half way, ends that request only', async (t) => {
  const real = fs.createReadStream;
  t.after(() => { fs.createReadStream = real; });
  fs.createReadStream = () => real(path.join(dir, 'vanished.mp4'));
  assert.equal((await ask('/' + KEY)).code, 404);
  fs.createReadStream = (...a) => { const s = real(...a); s.once('data', () => s.destroy(new Error('disk gone'))); return s; };
  await assert.rejects(ask('/big.wav'));
  fs.createReadStream = real;
  assert.equal((await ask('/' + KEY)).code, 200);
});

test('a page that stops listening lets go of the file', async (t) => {
  const real = fs.createReadStream; let stream;
  t.after(() => { fs.createReadStream = real; });
  fs.createReadStream = (...a) => (stream = real(...a));
  await new Promise((resolve) => { const req = http.get({ host: '127.0.0.1', port, path: '/big.wav' }, (res) => { res.once('data', () => { req.destroy(); resolve(); }); }); req.on('error', () => {}); });
  if (!stream.closed) await new Promise((r) => stream.once('close', r));
  assert.equal(stream.destroyed, true);
});
