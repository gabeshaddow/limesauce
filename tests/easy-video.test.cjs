'use strict';
// Easy video engine (easy-video.cjs) against a stand-in FreeVideo on a free port: the queue, a failure, stop,
// a restart, two in a row, lost replies, the picture, the file's name, and the token staying private.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createEasyVideo, freeVideoHome, CLOSED } = require('../easy-video.cjs');

const TOKEN = 'fake-token-for-tests-only-0123456789abcdef';
const until = async (fn, what) => { for (let i = 0; i < 1000; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 5)); } throw new Error('timed out waiting for ' + what); };

/** A stand-in FreeVideo. Jobs stay running until finish()/fail(), unless auto is on. */
async function fakeFreeVideo({ auto = true, ready = true, setupStatus = 200 } = {}) {
  const f = { jobs: new Map(), keys: new Map(), posts: [], uploads: [], released: 0, auto, ready, dropReplies: 0, badAuth: 0, maxBusy: 0 };
  let n = 0;
  const view = (j) => ({ id: j.id, status: j.status, progress: { ...j.progress, remaining_seconds: j.left = Math.max(1, j.left - 1) }, ...(j.status === 'succeeded' ? { result: { video: { url: '/freevideo/agent/v1/library/2026-12-23/' + 'a'.repeat(32) + '/file' } } } : {}), ...(j.error ? { error: j.error } : {}) });
  f.end = (id, status, error) => { const j = f.jobs.get(id); j.status = status; j.error = error; };
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks), url = req.url.replace('/freevideo/agent/v1', '');
    const say = (d, s = 200) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(d)); };
    if (url === '/freevideo/setup') return setupStatus === 200 ? say({ discovery: { ready: f.ready }, task: { status: 'idle' } }) : (res.writeHead(setupStatus), res.end());
    if (req.headers.authorization !== 'Bearer ' + TOKEN) { f.badAuth++; return say({ error: { code: 'unauthorized', message: 'no' } }, 401); }
    if (req.method === 'POST' && url === '/media') { f.uploads.push(raw); return say({ file: 'freevideo/agent/assets/p.png' }, 201); }
    if (req.method === 'POST' && url === '/gpu/release') { f.released++; return say({ released: true }); }
    if (req.method === 'POST' && url === '/jobs') {
      const key = req.headers['idempotency-key'];
      let j = f.jobs.get(f.keys.get(key));
      if (!j) { j = { id: 'j' + String(++n).padStart(12, '0'), status: 'running', left: 60, asked: 0, progress: { phase: 'sampling', fraction: 0.5, step: { done: 3, total: 11 } } }; f.jobs.set(j.id, j); f.keys.set(key, j.id); f.posts.push(JSON.parse(raw)); }
      f.maxBusy = Math.max(f.maxBusy, [...f.jobs.values()].filter((x) => x.status === 'running').length);
      if (f.dropReplies > 0) { f.dropReplies--; return req.socket.destroy(); }
      j.auto = f.auto;
      return say({ job: view(j) }, 201);
    }
    const m = /^\/jobs\/(j\d+)(\/cancel)?$/.exec(url);
    if (m) {
      const j = f.jobs.get(m[1]); if (!j) return say({ error: { code: 'not_found' } }, 404);
      if (m[2]) { j.status = 'cancelling'; setTimeout(() => { j.status = 'cancelled'; }, 15); return say({ job: view(j) }); }
      if (j.auto && j.status === 'running' && ++j.asked > 4) j.status = 'succeeded'; // counted, not timed: a busy PC changes nothing
      return say(view(j));
    }
    if (/^\/library\/.*\/file$/.test(url)) { res.writeHead(200, { 'content-type': 'video/mp4' }); return res.end('MP4DATA'); }
    say({ error: { code: 'not_found' } }, 404);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  f.base = 'http://127.0.0.1:' + server.address().port;
  f.close = () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); };
  return f;
}

const PROBE = { format: { duration: '5.166' }, streams: [{ codec_type: 'video', width: 1344, height: 768 }, { codec_type: 'audio' }] };
function rig(f, more = {}) {
  const root = more.root || fs.mkdtempSync(path.join(os.tmpdir(), 'easyvideo-'));
  const home = path.join(root, 'fv'), addon = path.join(root, 'comfy', 'custom_nodes', 'FreeVideo');
  fs.mkdirSync(path.join(home, 'agent'), { recursive: true }); fs.writeFileSync(path.join(home, 'agent', 'token'), TOKEN + '\n');
  fs.mkdirSync(addon, { recursive: true }); fs.writeFileSync(path.join(addon, '__init__.py'), ''); fs.writeFileSync(path.join(addon, 'comfyui.json'), JSON.stringify({ installation: home }));
  const seen = { starts: 0, added: [], logs: [], events: [], held: 0, holds: 0, maxHeld: 0, freed: 0 };
  let up = !more.off;
  const ev = createEasyVideo({
    base: f.base, comfyRoot: path.join(root, 'comfy'), dataDir: path.join(root, 'data'), outDir: path.join(root, 'Easy videos'), ffprobe: 'ffprobe',
    ensureEngine: async () => { if (more.startFails) throw new Error('ComfyUI did not start. Close other heavy programs, then try again.'); if (!up) { seen.starts++; await new Promise((r) => setTimeout(r, 30)); up = true; } return true; },
    isUp: async () => up,
    acquire: async () => { seen.held++; seen.holds++; seen.maxHeld = Math.max(seen.maxHeld, seen.held); return () => { seen.held--; }; },
    freeCard: async () => { seen.freed++; }, keepCardFree: () => { seen.kept = (seen.kept || 0) + 1; return () => { seen.kept--; }; }, claimCard: () => { seen.claimed = (seen.claimed || 0) + 1; return () => { seen.claimed--; }; },
    assets: { add: (file, o) => { seen.added.push({ file, ...o }); return { id: 'a' }; } }, log: (level, msg, data) => seen.logs.push({ level, msg, data }),
    capture: async () => ({ code: 0, out: JSON.stringify(more.probe || PROBE), err: '' }), pollMs: 5, retryMs: 5, lostMs: 150, settleMs: 500, keepLoadedMs: 20, setupCacheMs: 0, ...(more.opts || {}),
  });
  ev.onChange((l) => seen.events.push(JSON.parse(JSON.stringify(l))));
  const job = (id) => ev.list().find((j) => j.id === id);
  return { ev, seen, root, job, to: (id, s) => until(() => job(id) && job(id).status === s, s + ' (is ' + JSON.stringify(job(id)) + ')'), done: async () => { ev.shutdown(); await f.close(); fs.rmSync(root, { recursive: true, force: true }); } };
}

test('Easy video: words become a checked file in the folder and the Library, and the engine starts by itself', async () => {
  const f = await fakeFreeVideo(), r = rig(f, { off: true });
  assert.equal((await r.ev.status()).engine, 'off');
  const s = r.ev.start({ prompt: 'A red ball rolls down a hill', seconds: 5, shape: 'wide' });
  assert.equal(s.ok, true); assert.equal(r.job(s.id).status, 'queued', 'it answers at once');
  await until(async () => (await r.ev.status()).engine === 'starting', 'starting');
  await r.to(s.id, 'done');
  const j = r.job(s.id);
  assert.equal(r.seen.starts, 1); assert.equal(path.basename(j.file), 'A red ball rolls down a hill.mp4'); assert.equal(fs.readFileSync(j.file, 'utf8'), 'MP4DATA');
  assert.deepEqual([j.width, j.height, j.percent, j.eta], [1344, 768, 100, null]); assert.equal(typeof j.took, 'number');
  assert.equal(r.seen.added[0].file, j.file); assert.equal(r.ev.outputOf(s.id), j.file);
  assert.deepEqual(fs.readdirSync(path.dirname(j.file)), ['A red ball rolls down a hill.mp4'], 'no half files stay');
  assert.ok(r.seen.events.some((l) => l[0] && l[0].percent === 50 && l[0].eta > 0 && l[0].eta < 60), 'real progress was passed on');
  assert.equal(r.seen.freed, 1); await until(() => r.seen.held === 0 && r.seen.claimed === 0 && r.seen.kept === 0, 'the card given back');
  await until(() => f.released === 1, 'the model put away when nothing follows');
  const st = await r.ev.status(); assert.equal(st.engine, 'ready'); assert.match(st.workspaceUrl, /freevideo=launch/);
  await r.done();
});

test('Easy video: two in a row are made one at a time and never share a name', async () => {
  const f = await fakeFreeVideo(), r = rig(f);
  const a = r.ev.start({ prompt: 'Same words' }), b = r.ev.start({ prompt: 'Same words' });
  assert.equal(r.job(b.id).stage, 'Waiting for its turn');
  await r.to(a.id, 'done'); await r.to(b.id, 'done');
  assert.equal(f.maxBusy, 1); assert.equal(r.seen.maxHeld, 1); assert.equal(f.posts.length, 2);
  assert.equal(path.basename(r.job(a.id).file), 'Same words.mp4'); assert.equal(path.basename(r.job(b.id).file), 'Same words (2).mp4');
  await r.done();
});

test('Easy video: a failure is plain words, the details go to the log, and Try again works', async () => {
  const f = await fakeFreeVideo({ auto: false }), r = rig(f);
  const { id } = r.ev.start({ prompt: 'x' });
  await until(() => f.jobs.size === 1, 'the job'); f.end([...f.jobs.keys()][0], 'failed', { code: 'out_of_memory', message: 'CUDA out of memory' });
  await r.to(id, 'failed');
  assert.match(r.job(id).error, /too busy right now/); assert.doesNotMatch(r.job(id).error, /CUDA/); assert.match(JSON.stringify(r.seen.logs), /CUDA/);
  f.auto = true; assert.equal(r.ev.retry(id).ok, true); await r.to(id, 'done');
  assert.equal(r.job(id).error, undefined); assert.equal(f.posts.length, 2); assert.equal(r.ev.retry(id).ok, false);
  await r.done();
});

test('Easy video: Stop reaches FreeVideo before the next one starts, and a waiting one just leaves the line', async () => {
  const f = await fakeFreeVideo({ auto: false }), r = rig(f);
  const a = r.ev.start({ prompt: 'one' }), b = r.ev.start({ prompt: 'two' }), c = r.ev.start({ prompt: 'three' });
  await until(() => r.job(a.id).percent === 50, 'progress');
  assert.equal(r.ev.remove(a.id).ok, false, 'a running one is stopped first');
  r.ev.cancel(b.id); assert.equal(r.job(b.id).status, 'cancelled');
  f.auto = true; r.ev.cancel(a.id); assert.equal(r.job(a.id).stage, 'Stopping');
  await r.to(a.id, 'cancelled'); assert.equal(f.jobs.get('j000000000001').status, 'cancelled'); assert.equal(r.job(a.id).error, undefined);
  await r.to(c.id, 'done'); assert.equal(f.maxBusy, 1); assert.equal(f.posts.length, 2);
  assert.equal(r.ev.cancel(c.id).ok, false);
  const file = r.job(c.id).file; r.ev.remove(c.id); assert.equal(r.job(c.id), undefined); assert.ok(fs.existsSync(file), 'the video stays');
  await r.done();
});

test('Easy video: Cancel works at once while it waits for the graphics card, and a late slot is given back', async () => {
  let give, back = 0; const f = await fakeFreeVideo(), r = rig(f, { opts: { acquire: ({ onWait }) => { onWait({ reason: 'Another ComfyUI on this PC has 1 job running or waiting' }); return new Promise((res) => { give = () => res(() => { back++; }); }); } } });
  const { id } = r.ev.start({ prompt: 'x' });
  await until(() => /^Waiting for other work/.test(r.job(id).stage), 'the wait');
  r.ev.cancel(id); await r.to(id, 'cancelled'); give(); await until(() => back === 1, 'the slot back'); assert.equal(f.posts.length, 0);
  await r.done();
});

test('Easy video: a video cut off by closing says so, and Try again takes the one FreeVideo went on making', async () => {
  const f = await fakeFreeVideo({ auto: false }), r = rig(f);
  const a = r.ev.start({ prompt: 'long one' }), b = r.ev.start({ prompt: 'waiting one' });
  await until(() => r.job(a.id).percent === 50, 'progress');
  r.ev.shutdown(); await new Promise((x) => setTimeout(x, 30));
  assert.equal(f.jobs.get('j000000000001').status, 'running', 'closing does not throw the work away');
  const r2 = rig(f, { root: r.root });
  for (const id of [a.id, b.id]) { assert.equal(r2.job(id).status, 'failed'); assert.equal(r2.job(id).error, CLOSED); }
  await new Promise((x) => setTimeout(x, 30)); assert.equal(f.posts.length, 1, 'nothing starts by itself');
  f.end('j000000000001', 'succeeded'); f.auto = true;
  r2.ev.retry(a.id); await r2.to(a.id, 'done'); assert.equal(f.posts.length, 1, 'the finished one was used');
  r2.ev.retry(b.id); await r2.to(b.id, 'done'); assert.equal(f.posts.length, 2);
  await r2.done();
});

test('Easy video: killed without a goodbye is the same as closed', async () => {
  const f = await fakeFreeVideo(), r = rig(f);
  fs.mkdirSync(path.join(r.root, 'data'), { recursive: true }); fs.mkdirSync(path.join(r.root, 'Easy videos'), { recursive: true });
  fs.writeFileSync(path.join(r.root, 'Easy videos', '.easy-0123456789ab.part.mp4'), 'half');
  fs.writeFileSync(path.join(r.root, 'data', 'easy-video.json'), JSON.stringify({ jobs: [{ id: 'k', prompt: 'x', status: 'running', seconds: 5, shape: 'wide', quality: 'fast', remote: 'j000000000099' }] }));
  assert.equal(r.job('k').error, CLOSED); assert.equal(r.job('k').remote, undefined); assert.deepEqual(fs.readdirSync(path.join(r.root, 'Easy videos')), []);
  r.ev.retry('k'); await r.to('k', 'done'); assert.equal(f.posts.length, 1, 'FreeVideo no longer knew it, so it was made again');
  await r.done();
});

test('Easy video: a lost reply never makes two videos', async () => {
  const f = await fakeFreeVideo(), r = rig(f); f.dropReplies = 2;
  const { id } = r.ev.start({ prompt: 'x' }); await r.to(id, 'done'); assert.equal(f.posts.length, 1);
  await r.done();
});

test('Easy video: an engine that dies is noticed', async () => {
  const f = await fakeFreeVideo({ auto: false }), r = rig(f);
  const { id } = r.ev.start({ prompt: 'x' }); await until(() => r.job(id).percent === 50, 'progress');
  await f.close(); await r.to(id, 'failed'); assert.match(r.job(id).error, /stopped before your video was ready/);
  r.ev.shutdown(); fs.rmSync(r.root, { recursive: true, force: true });
});

test('Easy video: a picture is sent as the first frame, without its own name', async () => {
  const f = await fakeFreeVideo(), r = rig(f), pic = path.join(r.root, 'my private name.png'); fs.writeFileSync(pic, 'PNGDATA');
  const { id } = r.ev.start({ prompt: 'It waves', picture: pic }); await r.to(id, 'done');
  assert.deepEqual(f.posts[0].media, { first: { file: 'freevideo/agent/assets/p.png' } });
  assert.match(f.uploads[0].toString(), /PNGDATA/); assert.doesNotMatch(f.uploads[0].toString(), /private/);
  assert.equal(r.ev.start({ prompt: 'x', picture: path.join(r.root, 'gone.png') }).ok, false);
  await r.done();
});

test('Easy video: a file that is too short is not called done', async () => {
  const f = await fakeFreeVideo(), r = rig(f, { probe: { format: { duration: '0.5' }, streams: PROBE.streams } });
  const { id } = r.ev.start({ prompt: 'x' }); await r.to(id, 'failed');
  assert.equal(r.seen.added.length, 0); assert.deepEqual(fs.readdirSync(path.join(r.root, 'Easy videos')), []);
  await r.done();
});

test('Easy video: not set up, not installed and an engine that will not start are said plainly', async () => {
  let f = await fakeFreeVideo({ ready: false }), r = rig(f);
  let st = await r.ev.status(); assert.equal(st.engine, 'setup'); assert.match(st.text, /finish setting up/);
  let s = r.ev.start({ prompt: 'x' }); await r.to(s.id, 'failed'); assert.match(r.job(s.id).error, /finish setting up/); await r.done();
  f = await fakeFreeVideo({ setupStatus: 404 }); r = rig(f); assert.equal((await r.ev.status()).engine, 'setup'); await r.done();
  f = await fakeFreeVideo(); r = rig(f, { off: true, startFails: true });
  s = r.ev.start({ prompt: 'x' }); await r.to(s.id, 'failed'); assert.match(r.job(s.id).error, /did not start/); assert.doesNotMatch(r.job(s.id).error, /ComfyUI/);
  fs.rmSync(path.join(r.root, 'comfy'), { recursive: true }); assert.equal((await r.ev.status()).engine, 'setup'); assert.equal(r.ev.start({ prompt: 'x' }).ok, false);
  assert.equal(freeVideoHome(path.join(r.root, 'comfy'), {}), ''); await r.done();
});

test('Easy video: the FreeVideo token never leaves in a reply, an event, the log or a file', async () => {
  const f = await fakeFreeVideo(), r = rig(f);
  const { id } = r.ev.start({ prompt: 'x' }); await r.to(id, 'done');
  f.end([...f.jobs.keys()][0], 'failed', { code: 'x' });
  const all = JSON.stringify([await r.ev.status(), r.seen.events, r.seen.logs]) + fs.readFileSync(path.join(r.root, 'data', 'easy-video.json'), 'utf8');
  assert.doesNotMatch(all, new RegExp(TOKEN)); assert.equal(f.badAuth, 0); assert.doesNotMatch(all, /"_/);
  await r.done();
});
