'use strict';
// Get helpers (helpers.cjs, zip-safe.cjs): a real little web server stands in for the official ones, and real
// zips and files are fetched from it. The official addresses themselves are only checked for their shape here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { createHelpers, needReply } = require('../helpers.cjs');
const { unpackZip, safeName } = require('../zip-safe.cjs');
const LIST = require('../config/helpers.json');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'helpers-'));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
/** A zip made by hand, so it can also be made wrong. files: [{ name, data, attrs?, store?, crc? }] */
function zip(files) {
  const parts = [], cd = []; let at = 0;
  for (const f of files) {
    const data = Buffer.from(f.data || ''), body = f.store ? data : zlib.deflateRawSync(data), name = Buffer.from(f.name), crc = f.crc ?? zlib.crc32(data);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(f.store ? 0 : 8, 8); l.writeUInt32LE(crc, 14); l.writeUInt32LE(body.length, 18); l.writeUInt32LE(f.size ?? data.length, 22); l.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 6); c.writeUInt16LE(f.store ? 0 : 8, 10); c.writeUInt32LE(crc, 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(f.size ?? data.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(f.attrs || 0, 38); c.writeUInt32LE(at, 42);
    parts.push(l, name, body); cd.push(c, name); at += 30 + name.length + body.length;
  }
  const dir = Buffer.concat(cd), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, dir, end]);
}

const big = crypto.randomBytes(400000);
const FF = zip([{ name: 'ffmpeg-9/bin/ffmpeg.exe', data: big }, { name: 'ffmpeg-9/bin/ffprobe.exe', data: 'probe' }, { name: 'ffmpeg-9/bin/ffplay.exe', data: 'play' }, { name: 'ffmpeg-9/LICENSE', data: 'gpl', store: true }]);
const YT = Buffer.from('yt program'), EN = zip([{ name: 'Release/whisper-cli.exe', data: 'w' }, { name: 'Release/ggml.dll', data: 'd' }]), SMALL = crypto.randomBytes(5000), BETTER = crypto.randomBytes(9000);

/** A server with switches: cut (bytes before it hangs up), noRange, serve (other bytes for a path). */
async function rig({ serve = {}, run, ...opt } = {}) {
  const files = { '/ff.zip': FF, '/yt.exe': YT, '/en.zip': EN, '/small.bin': SMALL, '/better.bin': BETTER, ...serve };
  const state = { cut: 0, noRange: false, asked: [] };
  const srv = http.createServer((q, s) => {
    let b = files[q.url]; state.asked.push(q.url + (q.headers.range ? ' ' + q.headers.range : ''));
    if (!b) { s.writeHead(404); return s.end(); }
    const total = b.length, m = !state.noRange && /bytes=(\d+)-/.exec(q.headers.range || '');
    if (m) { b = b.subarray(Number(m[1])); s.writeHead(206, { 'Content-Length': b.length, 'Content-Range': `bytes ${m[1]}-${total - 1}/${total}` }); } else s.writeHead(200, { 'Content-Length': total });
    if (state.slow) { s.write(b.subarray(0, state.slow)); return; }
    if (state.cut) { const n = state.cut; state.cut = 0; s.write(b.subarray(0, n), () => setTimeout(() => s.destroy(), 30)); return; }
    s.end(b);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + srv.address().port, manifest = JSON.parse(JSON.stringify(LIST));
  const by = Object.fromEntries(manifest.items.map((i) => [i.id, i]));
  const pin = (f, url, b) => Object.assign(f, { url: base + url, bytes: b.length, sha256: sha(b) });
  pin(by.ffmpeg.files[0], '/ff.zip', FF); pin(by.ytdlp.files[0], '/yt.exe', YT); pin(by.speech.files[0], '/en.zip', EN); pin(by.speech.models[0], '/small.bin', SMALL); pin(by.speech.models[1], '/better.bin', BETTER);
  const dataDir = tmp(), root = path.join(dataDir, 'helpers'), sys = tmp();
  for (const n of by.speech.needsWindowsParts) fs.writeFileSync(path.join(sys, n), '');
  const started = [];
  const P = { FFMPEG_DIR: path.join(root, 'ffmpeg', 'bin'), YTDLP: path.join(root, 'ytdlp', 'yt-dlp.exe') };
  const h = createHelpers({ dataDir, P, manifest, allowHttp: true, waitMs: 5, stallMs: 1500, systemDir: sys, run: run || (async (f) => { started.push(path.basename(f)); return { code: fs.existsSync(f) ? 0 : -1, out: '', err: '' }; }), ...opt });
  const settled = () => new Promise((r) => { const off = h.onChange((s) => { if (s.job && s.job.state !== 'running') { off(); r(s); } }); });
  const go = async (a) => { const p = settled(); const r = h.start(a); assert.equal(r.ok, true, r.error); return (await p).job; };
  return { h, go, settled, state, root, sys, started, P, dataDir, manifest, close: () => { srv.closeAllConnections(); srv.close(); } };
}

test('the list: exact versions from the official places, over https, each with a size, a SHA-256 and a licence', () => {
  const homes = { ffmpeg: /^https:\/\/github\.com\/GyanD\/codexffmpeg\/releases\/download\/9\.0\.1\//, ytdlp: /^https:\/\/github\.com\/yt-dlp\/yt-dlp\/releases\/download\/2026\.12\.12\//, speech: /^https:\/\/(github\.com\/ggml-org\/whisper\.cpp\/releases\/download\/v1\.9\.2\/|huggingface\.co\/ggerganov\/whisper\.cpp\/resolve\/[0-9a-f]{40}\/)/ };
  assert.deepEqual(LIST.items.map((i) => i.id), Object.keys(homes));
  for (const it of LIST.items) {
    assert.ok(it.licence && /^https:/.test(it.licenceUrl) && /^https:/.test(it.sourceUrl) && it.what && it.use.length);
    for (const f of [...it.files, ...(it.models || [])]) { assert.match(f.url, homes[it.id]); assert.doesNotMatch(f.url, /latest|main|master/); assert.match(f.sha256, /^[0-9a-f]{64}$/); assert.ok(f.bytes > 1e6); }
  }
  assert.doesNotMatch(JSON.stringify(LIST.items), /[\u2013\u2014]/);
});

test('nothing is asked for until the button is pressed; then only the picked helpers come', async () => {
  const r = await rig(); try {
    assert.equal(r.h.status().items.every((i) => !i.ready), true); assert.deepEqual(r.h.missing(['ffmpeg', 'speech']), ['ffmpeg', 'speech']);
    assert.deepEqual(r.state.asked, []); assert.equal(fs.existsSync(r.root), false, 'not even a folder');
    assert.equal(r.h.start({ need: ['../x'] }).ok, false);
    const job = await r.go({ need: ['ytdlp'] });
    assert.equal(job.state, 'done'); assert.deepEqual(r.state.asked, ['/yt.exe']); assert.equal(r.h.from('ytdlp'), 'app');
    assert.deepEqual(r.h.missing(['ytdlp', 'ffmpeg']), ['ffmpeg']);
  } finally { r.close(); }
});

test('ffmpeg is unpacked flat into the data folder, started once, and only the wanted files are kept', async () => {
  const r = await rig(); try {
    assert.equal((await r.go({ need: ['ffmpeg'] })).state, 'done');
    assert.deepEqual(fs.readdirSync(r.P.FFMPEG_DIR).sort(), ['LICENSE', 'ffmpeg.exe', 'ffprobe.exe']);
    assert.deepEqual(fs.readFileSync(path.join(r.P.FFMPEG_DIR, 'ffmpeg.exe')), big); assert.deepEqual(r.started, ['ffmpeg.exe', 'ffprobe.exe']);
    assert.deepEqual(fs.readdirSync(r.root).sort(), ['.parts', 'ffmpeg']); assert.deepEqual(fs.readdirSync(path.join(r.root, '.parts')), [], 'the zip is not kept');
    r.state.asked.length = 0; assert.equal(r.h.start({ need: ['ffmpeg'] }).already, true); assert.deepEqual(r.state.asked, []);
  } finally { r.close(); }
});

test('a connection that breaks is carried on from where it was, by itself', async () => {
  const r = await rig(); try {
    r.state.cut = 100000;
    assert.equal((await r.go({ need: ['ffmpeg'] })).state, 'done');
    assert.equal(r.state.asked.length, 2); assert.match(r.state.asked[1], /^\/ff\.zip bytes=\d+-$/); assert.ok(Number(/\d+/.exec(r.state.asked[1].split('=')[1])[0]) > 0);
  } finally { r.close(); }
});

test('when plain Node cannot get out (a proxy, a line that is looked into), the second go asks the way Windows is set up', async () => {
  let plain = 0; const r = await rig({ fetchFn: async () => { plain++; throw new TypeError('fetch failed'); }, backupFetch: (...a) => fetch(...a) }); try {
    assert.equal((await r.go({ need: ['ytdlp'] })).state, 'done'); assert.equal(plain, 1);
  } finally { r.close(); }
});

test('Stop works at once while it waits to try again, and copied sound of a crashed run is cleaned', async () => {
  const r = await rig({ waitMs: 60000 }); try {
    r.state.cut = 100000; const p = r.settled(); r.h.start({ need: ['ffmpeg'] });
    while (r.state.cut || !(r.h.status().job.got > 0)) await new Promise((x) => setTimeout(x, 10));
    await new Promise((x) => setTimeout(x, 150)); const t0 = Date.now(); r.h.cancel();
    assert.equal((await p).job.state, 'stopped'); assert.ok(Date.now() - t0 < 2000);
    fs.mkdirSync(path.join(r.root, '.work', 'listen-x'), { recursive: true });
    createHelpers({ dataDir: r.dataDir, P: r.P, manifest: r.manifest, run: async () => ({ code: 0 }) });
    assert.equal(fs.existsSync(path.join(r.root, '.work')), false); assert.equal(r.h.status().items[0].half > 0, true, 'the half download stays');
  } finally { r.close(); }
});

test('a server that cannot carry on starts the file again, and the result is still right', async () => {
  const r = await rig(); try {
    r.state.cut = 100000; r.state.noRange = true;
    assert.equal((await r.go({ need: ['ffmpeg'] })).state, 'done');
    assert.deepEqual(fs.readFileSync(path.join(r.P.FFMPEG_DIR, 'ffmpeg.exe')), big);
  } finally { r.close(); }
});

test('stop keeps what came down; the next press carries on, also after LimeSauce was closed', async () => {
  const r = await rig(); try {
    r.state.slow = 150000;
    const p = r.settled(); assert.equal(r.h.start({ need: ['ffmpeg'] }).ok, true);
    assert.equal(r.h.start({ need: ['ytdlp'] }).ok, false, 'one at a time'); assert.equal((await r.h.remove('ffmpeg')).ok, false);
    while (!(r.h.status().job.got >= 150000)) await new Promise((x) => setTimeout(x, 10));
    r.h.cancel(); const s = await p;
    assert.equal(s.job.state, 'stopped'); assert.equal(s.job.error, ''); assert.equal(s.items[0].half, 150000); assert.equal(r.h.ready('ffmpeg'), false);
    r.state.slow = 0; r.state.asked.length = 0;
    const again = createHelpers({ dataDir: r.dataDir, P: r.P, manifest: r.manifest, allowHttp: true, run: async () => ({ code: 0 }) });
    const done = new Promise((x) => again.onChange((q) => { if (q.job && q.job.state !== 'running') x(q.job); }));
    again.start({ need: ['ffmpeg'] }); assert.equal((await done).state, 'done');
    assert.deepEqual(r.state.asked, ['/ff.zip bytes=150000-']);
  } finally { r.close(); }
});

test('a file with the wrong contents is thrown away and never started', async () => {
  const other = Buffer.from(FF); other[5000] ^= 1;
  const r = await rig({ serve: { '/ff.zip': other } }); try {
    const job = await r.go({ need: ['ffmpeg'] });
    assert.equal(job.state, 'failed'); assert.match(job.error, /not the one LimeSauce knows/);
    assert.deepEqual(r.started, []); assert.equal(fs.existsSync(path.join(r.root, 'ffmpeg')), false); assert.deepEqual(fs.readdirSync(path.join(r.root, '.parts')), []);
  } finally { r.close(); }
});

test('a server that goes quiet, a missing file and a full disk each say what is wrong', async () => {
  let r = await rig({ stallMs: 80, tries: 2 }); try { r.state.slow = 10; const j = await r.go({ need: ['ffmpeg'] }); assert.equal(j.state, 'failed'); assert.match(j.error, /download stopped\. Check your internet/); } finally { r.close(); }
  r = await rig({ serve: { '/yt.exe': null } }); try { assert.match((await r.go({ need: ['ytdlp'] })).error, /not there any more/); assert.equal(r.state.asked.length, 1, 'not asked again'); } finally { r.close(); }
  r = await rig({ free: () => 1e6 }); try { const a = r.h.start({ need: ['ffmpeg'] }); assert.equal(a.ok, false); assert.match(a.error, /MB free/); } finally { r.close(); }
});

test('a disk that fills up half way says so and does not try again by itself', async () => {
  const r = await rig(), open = fs.promises.open; try {
    fs.promises.open = async (...a) => { const h = await open(...a); h.write = async () => { throw Object.assign(new Error('no space'), { code: 'ENOSPC' }); }; return h; };
    const j = await r.go({ need: ['ytdlp'] });
    assert.equal(j.state, 'failed'); assert.match(j.error, /out of space/); assert.equal(r.state.asked.length, 1); assert.equal(r.h.ready('ytdlp'), false);
    fs.promises.open = open; assert.equal((await r.go({ need: ['ytdlp'] })).state, 'done', 'and it works once there is room');
  } finally { fs.promises.open = open; r.close(); }
});

test('a program that does not start is not put in place, and the one that worked before stays', async () => {
  let ok = true;
  const r = await rig({ run: async () => ({ code: ok ? 0 : 1, err: '' }) }); try {
    await r.go({ need: ['ytdlp'] });
    ok = false;
    const j = await r.go({ need: ['ffmpeg'] });
    assert.match(j.error, /does not start on this PC/); assert.equal(r.h.ready('ffmpeg'), false); assert.equal(r.h.ready('ytdlp'), true);
    assert.deepEqual(fs.readdirSync(r.root).filter((n) => /new|old/.test(n)), []);
  } finally { r.close(); }
});

test('the word listener: a model is picked, the better one wins once it is here, and it shows how to run it', async () => {
  const r = await rig(); try {
    await r.go({ need: ['speech'], model: 'small' });
    assert.deepEqual(r.state.asked, ['/en.zip', '/small.bin']);
    assert.equal(r.h.from('speech'), 'app'); assert.equal(r.h.whisper().model.dtw, 'base'); assert.ok(fs.existsSync(r.h.whisper().exe));
    await r.go({ need: ['speech'], model: 'better' });
    assert.deepEqual(r.state.asked.slice(2), ['/better.bin'], 'the program is not fetched twice'); assert.equal(r.h.whisper().model.dtw, 'large.v3.turbo');
  } finally { r.close(); }
});

test('a PC without Microsoft Visual C++ is told where to get it instead of a program that does not start', async () => {
  const r = await rig(); try {
    fs.rmSync(path.join(r.sys, 'vcomp140.dll'));
    const j = await r.go({ need: ['speech'] }); assert.equal(j.state, 'done'); assert.deepEqual(r.started, []);
    const s = r.h.status().items.find((i) => i.id === 'speech');
    assert.equal(s.ready, false); assert.equal(s.fetched, true); assert.match(s.fix.url, /^https:\/\/aka\.ms\//);
    fs.writeFileSync(path.join(r.sys, 'vcomp140.dll'), ''); assert.equal(r.h.ready('speech'), true);
  } finally { r.close(); }
});

test('Remove deletes that helper only, and never a copy that was on the PC before', async () => {
  const r = await rig(); try {
    await r.go({ need: ['ffmpeg', 'ytdlp'] });
    fs.writeFileSync(path.join(r.dataDir, 'mine.txt'), 'x');
    for (const bad of ['..', '../..', '', 'x', null]) assert.equal((await r.h.remove(bad)).ok, false);
    assert.equal((await r.h.remove('ffmpeg')).ok, true);
    assert.equal(r.h.ready('ffmpeg'), false); assert.equal(r.h.ready('ytdlp'), true); assert.ok(fs.existsSync(path.join(r.dataDir, 'mine.txt')));
  } finally { r.close(); }
  const own = tmp(); fs.writeFileSync(path.join(own, 'yt-dlp.exe'), 'mine');
  const h = createHelpers({ dataDir: tmp(), P: { YTDLP: path.join(own, 'yt-dlp.exe') } });
  assert.equal(h.from('ytdlp'), 'pc'); await h.remove('ytdlp'); assert.equal(h.ready('ytdlp'), true);
});

test('only https is used, a redirect included', async () => {
  const mk = (f) => createHelpers({ dataDir: tmp(), P: {}, fetchFn: f, tries: 1, manifest: { items: LIST.items } });
  const run = (h) => new Promise((x) => { h.onChange((s) => { if (s.job.state !== 'running') x(s.job); }); h.start({ need: ['ytdlp'] }); });
  const j = await run(mk(async () => ({ url: 'http://example.com/x', status: 200, ok: true, headers: new Headers(), body: [] })));
  assert.match(j.error, /not safe/);
});

test('zip path tricks: one bad name or link refuses the whole zip and writes nothing outside', async () => {
  for (const n of ['../evil.exe', 'a/../../evil.exe', '..\\evil.exe', '/evil.exe', 'C:\\evil.exe', 'C:evil.exe', 'a/evil.exe.', 'con.exe', 'x\u0000.exe', 'evil.exe:hidden', '']) {
    assert.equal(safeName(n), false, JSON.stringify(n));
    const d = tmp(), f = path.join(d, 'a.zip'); fs.writeFileSync(f, zip([{ name: 'ok.exe', data: 'ok' }, { name: n, data: 'bad' }]));
    await assert.rejects(unpackZip(f, path.join(d, 'out'), ['*.exe']), { code: 'BAD_ZIP' }); assert.deepEqual(fs.readdirSync(d), ['a.zip']);
  }
  const d = tmp(), f = path.join(d, 'a.zip');
  fs.writeFileSync(f, zip([{ name: 'link.exe', data: 'C:/Windows', attrs: (0xa1ff << 16) >>> 0 }])); await assert.rejects(unpackZip(f, path.join(d, 'out'), ['*.exe']), /link/);
  fs.writeFileSync(f, zip([{ name: 'a.exe', data: 'hello', crc: 1 }])); await assert.rejects(unpackZip(f, path.join(d, 'out'), ['*.exe']), /damaged/);
  fs.writeFileSync(f, zip([{ name: 'a.exe', data: 'x'.repeat(5000), size: 10 }])); await assert.rejects(unpackZip(f, path.join(d, 'out'), ['*.exe']), /damaged/, 'a file bigger than it says');
  fs.writeFileSync(f, zip([{ name: 'a.exe', data: 'x'.repeat(5000) }])); await assert.rejects(unpackZip(f, path.join(d, 'out'), ['*.exe'], { maxBytes: 100 }), /bigger/);
  fs.writeFileSync(f, 'not a zip at all, just words here'); await assert.rejects(unpackZip(f, path.join(d, 'out'), ['*.exe']), { code: 'BAD_ZIP' });
});

test('what a page says: plain words and what is needed, no folder or program names', () => {
  for (const id of ['ffmpeg', 'ytdlp', 'speech']) { const r = needReply(id); assert.equal(r.ok, false); assert.deepEqual(r.need, [id]); assert.match(r.error, /Press Get helpers/); assert.doesNotMatch(r.error, /ffmpeg|yt-dlp|whisper|python|venv|ENOENT|[\u2013\u2014]/i); }
});
