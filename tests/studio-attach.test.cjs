'use strict';
// Studio engine side: a picked earlier result reaches ComfyUI, an unreadable one stops the run, and runs the last
// session left behind are settled by ComfyUI's own answer. Fake ComfyUI, scratch folders: no real job is ever sent.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-attach-'));
process.env.CC_MODELS_ROOT = path.join(dir, 'models');
process.env.CC_COMFY_ROOT = path.join(dir, 'ComfyUI');
process.env.CC_DATA_DIR = path.join(dir, 'data');
process.env.CC_MEDIA_PORT = String(38200 + Math.floor(Math.random() * 500));
const OUT = path.join(dir, 'ComfyUI', 'output'), LOG = path.join(dir, 'models', '_model_browser', 'studio-generations.json');
for (const d of [OUT, path.dirname(LOG), path.join(dir, 'ComfyUI', 'models')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(OUT, 'Studio_1.png'), 'picture-bytes');
fs.writeFileSync(path.join(OUT, 'Clip_1.mp4'), 'clip-bytes');
fs.writeFileSync(path.join(dir, 'ComfyUI', 'secret.png'), 'outside');
const saved = () => JSON.parse(fs.readFileSync(LOG, 'utf8'));

// The model list and the ComfyUI start are not under test.
const swap = (file, patch) => { const id = require.resolve(file); require(id); Object.assign(require.cache[id].exports, patch); };
swap('../local-models/catalog.cjs', { buildCatalog: () => [{ id: 'wan', name: 'wan2.2_animate.safetensors', title: 'Wan', base: 'Wan 2.2', action: 'load', compatible: true }] });
swap('../comfy-start.cjs', { ensureComfy: async () => {} });
const uploads = [];
let busy = false;
let queue = { queue_running: [], queue_pending: [] }, done = {};
const posts = [];
globalThis.fetch = async (url, o = {}) => {
  const u = new URL(String(url)), json = (v) => new Response(JSON.stringify(v));
  if (u.pathname === '/upload/image') { const f = o.body.get('image'); uploads.push({ name: f.name, text: await f.text() }); return json({ name: f.name }); }
  if (busy) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  if (u.pathname === '/queue' && o.method !== 'POST') return json(queue);
  if (u.pathname.startsWith('/history/')) { const id = u.pathname.split('/').pop(); return json(done[id] ? { [id]: done[id] } : {}); }
  if (o.method === 'POST') { posts.push([u.pathname, JSON.parse(o.body)]); return json({}); }
  return json({});
};
const finished = (filename) => ({ status: { status_str: 'success' }, outputs: { 9: { images: [{ type: 'output', filename, subfolder: '' }] } } });
const left = (id, over = {}) => ({ id: 'p-' + id, jobId: id, ts: 1000, modelId: 'wan', modelName: 'Wan', prompt: id, media: [], status: 'running', ...over });
fs.writeFileSync(LOG, JSON.stringify(['finished', 'broken', 'going', 'stopme'].map((id) => left(id))));
queue = { queue_running: [[0, 'p-going']], queue_pending: [[1, 'p-stopme']] };
done = { 'p-finished': finished('Studio_1.png') };

const { createModelBridge, idFor } = require('../local-models.cjs');
const bridge = createModelBridge(dir);
test.after(() => bridge.close());
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp folder */ } });
const key = (name) => 'http://127.0.0.1:1/output-' + idFor(path.join(OUT, name)) + path.extname(name);
const view = (name, sub = '') => `${require('../comfy-address.cjs').BASE}/view?filename=${encodeURIComponent(name)}&subfolder=${encodeURIComponent(sub)}&type=output`;
// The run stops later (this fake ComfyUI has no video nodes); the uploads are what counts here.
const attach = async (image, video) => { uploads.length = 0; const r = await bridge.generate({ id: 'wan', prompt: 'p', image, video }); return { r, texts: uploads.map((x) => x.text) }; };
const statusOf = () => Object.fromEntries(bridge.history().filter((r) => r.jobId).map((r) => [r.jobId, r.status]));

test('runs left by the last session: waiting until ComfyUI answers, then done, failed or still rendering', async () => {
  assert.deepStrictEqual(statusOf(), { finished: 'running', broken: 'running', going: 'running', stopme: 'running' }, 'not called failed before ComfyUI was asked');
  await bridge.repairFailed({ force: true });
  assert.deepStrictEqual(statusOf(), { finished: 'success', broken: 'error', going: 'running', stopme: 'running' });
});

test('a run the last session left rendering can be cancelled, by its own id only', async () => {
  assert.deepStrictEqual(await bridge.cancelJob('stopme'), { ok: true, state: 'removed' });
  assert.deepStrictEqual(posts, [['/queue', { delete: ['p-stopme'] }]]);
  assert.strictEqual(saved().find((r) => r.jobId === 'stopme').error, 'Cancelled.');
  assert.strictEqual(statusOf().stopme, 'error');
  assert.strictEqual((await bridge.cancelJob('nobody')).ok, false);
});

test('it is settled once ComfyUI has finished it', async () => {
  queue = { queue_running: [], queue_pending: [] }; done['p-going'] = finished('Studio_1.png');
  await bridge.repairFailed({ force: true });
  assert.strictEqual(statusOf().going, 'success');
});

test('a run still going is not called failed when ComfyUI is too busy to answer, or when the app closed twice', async () => {
  fs.writeFileSync(LOG, JSON.stringify([left('long', { ts: Date.now() })]));
  queue = { queue_running: [[0, 'p-long']], queue_pending: [] };
  createModelBridge(dir).close(); // first restart: marked on disk
  const again = createModelBridge(dir);
  test.after(() => again.close());
  const long = () => again.history().find((r) => r.jobId === 'long').status;
  assert.strictEqual(long(), 'running');
  busy = true;
  try { await again.repairFailed({ force: true }); await again.repairFailed({ force: true }); assert.strictEqual(long(), 'running'); } finally { busy = false; }
  await again.repairFailed({ force: true });
  assert.strictEqual(long(), 'running');
  queue = { queue_running: [], queue_pending: [] };
  await again.repairFailed({ force: true });
  assert.strictEqual(long(), 'error', 'no longer in ComfyUI: it does not wait forever');
});

test('a result moved to an archive while the app is open is still found', async () => {
  const from = path.join(OUT, 'Moved_1.png');
  fs.writeFileSync(from, 'moved-bytes');
  assert.deepStrictEqual((await attach({ url: key('Moved_1.png') }, null)).texts, ['moved-bytes']);
  const index = require('../output-index.cjs'), build = index.buildOutputIndex;
  const to = path.join(dir, 'archive', 'Moved_1.png');
  fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(from, to);
  index.buildOutputIndex = (root) => build(root, { archives: [path.dirname(to)] });
  const now = Date.now; Date.now = () => now() + 6000; // the folder list is read again after 5 seconds
  try { assert.deepStrictEqual((await attach({ url: key('Moved_1.png') }, null)).texts, ['moved-bytes']); } finally { Date.now = now; index.buildOutputIndex = build; }
});

test('links of earlier results are read from the output folder and uploaded', async () => {
  assert.deepStrictEqual((await attach({ url: key('Studio_1.png') }, { url: key('Clip_1.mp4') })).texts, ['picture-bytes', 'clip-bytes']);
  assert.deepStrictEqual((await attach({ url: view('Studio_1.png') }, { url: view('Clip_1.mp4') })).texts, ['picture-bytes', 'clip-bytes']);
  const { r, texts } = await attach({ name: 'up.png', dataBase64: Buffer.from('upload').toString('base64') }, null);
  assert.deepStrictEqual(texts, ['upload']);
  assert.strictEqual(r.record.usedImage, true);
});

test('an attachment that cannot be read stops the run before anything is uploaded', async () => {
  const bad = [{ url: key('Gone.png') }, { url: view('Gone.png') }, { url: view('secret.png', '..') }, { url: view('../secret.png') }, { url: 'https://example.com/a.png' }, { url: 'file:///C:/Windows/win.ini' }, { url: key('Clip_1.mp4') }, { name: 'empty.png', dataBase64: '' }];
  for (const image of bad) {
    const { r, texts } = await attach(image, { url: key('Clip_1.mp4') });
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /^The attached picture could not be read, so nothing was made/, JSON.stringify(image));
    assert.deepStrictEqual(texts, []);
  }
  assert.match((await attach(null, { url: key('Studio_1.png') })).r.error, /^The attached video could not be read/);
});

test('the running list says what each run makes; one cancelled before the engine had it is logged for its tile', async () => {
  const J = bridge.studioJobs;
  J.begin('early', { modelId: 'wan', modelTitle: 'Picture or video', prompt: 'a barn' }); J.begin('song', { modelId: 'music-yue2', modelTitle: 'YuE2 Music' });
  const list = await bridge.activeForPages();
  assert.deepStrictEqual(list.map((j) => [j.jobId, j.kind, j.modelTitle]), [['early', 'video', 'Wan'], ['song', 'audio', 'YuE2 Music']]);
  await J.cancel('early'); await J.cancel('song'); J.end('early'); J.end('song');
  const rec = bridge.history().find((r) => r.jobId === 'early');
  assert.deepStrictEqual([rec.status, rec.error, rec.prompt], ['error', 'Cancelled.', 'a barn']);
  assert.ok(!saved().some((r) => r.jobId === 'song'));
});

test('a run that fails before ComfyUI has it is still logged under its job id', async () => {
  await bridge.generate({ id: 'gone', prompt: 'p', jobId: 'nomodel' });
  assert.match(bridge.history().find((r) => r.jobId === 'nomodel').error, /not in the list/);
});
