'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const S = require('../civitai-store.cjs');

const IMG = 'https://image.civitai.com/abc/uuid-1/original=true/123.jpeg';
const VID = 'https://image.civitai.com/abc/uuid-2/original=true/456.mp4';

test('thumbnails: images at 450 px, videos as a still jpeg, other hosts refused', () => {
  assert.equal(S.thumbUrl(IMG, 'image'), 'https://image.civitai.com/abc/uuid-1/width=450/123.jpeg');
  assert.equal(S.thumbUrl(VID, 'video'), 'https://image.civitai.com/abc/uuid-2/anim=false,transcode=true,width=450/456.jpeg');
  assert.equal(S.thumbUrl('https://evil.example/x/y/z/a.jpeg', 'image'), null);
});

test('picks the SafeTensor file and says whether a version runs here', () => {
  const files = [{ name: 'a.ckpt', type: 'Model', primary: true, metadata: { format: 'PickleTensor' } }, { name: 'a.safetensors', type: 'Model', metadata: { format: 'SafeTensor' } }];
  assert.equal(S.pickFile(files).name, 'a.safetensors');
  const model = (type, base) => ({ id: 1, name: 'M', type, stats: { downloadCount: 5 }, modelVersions: [{ id: 9, name: 'v1', baseModel: base, files: [{ name: 'm.safetensors', type: 'Model', primary: true, sizeKB: 2048, hashes: { SHA256: 'AB' } }], images: [{ url: IMG, type: 'image', nsfwLevel: 8 }] }] });
  const none = { bases: new Set(), files: new Set() };
  assert.equal(S.mapModel(model('Checkpoint', 'SDXL 1.0'), none).versions[0].runsHere, true);
  assert.equal(S.mapModel(model('Checkpoint', 'Flux.1 D'), none).versions[0].runsHere, false);
  const lora = S.mapModel(model('LORA', 'SD 1.5'), none).versions[0];
  assert.equal(lora.runsHere, false); assert.match(lora.why, /Works with SD 1\.5 models\. You do not have one yet/);
  assert.equal(S.mapModel(model('LORA', 'SD 1.5'), { bases: new Set(['sd15']), files: new Set() }).versions[0].runsHere, true);
  const wan = S.mapModel(model('LORA', 'Wan Video 2.2 I2V-A14B'), { bases: new Set(['wanvideo22i2va14b']), files: new Set() }).versions[0];
  assert.equal(wan.runsHere, false); assert.match(wan.why, /does not know how to run this model/);
  const v = S.mapModel(model('LORA', 'SD 1.5'), { bases: new Set(), files: new Set(['m.safetensors']) }).versions[0];
  assert.equal(v.installed, true); assert.equal(v.images[0].adult, true); assert.equal(v.file.sha256, 'ab'); assert.equal(v.file.sizeMB, 2);
});

function fakeCivitai({ bytes, sha, status = 200, html = false }) {
  const version = { id: 77, modelId: 7, name: 'v2', baseModel: 'SD 1.5', trainedWords: ['tok'], model: { name: 'Detail Tweaker', type: 'LORA', creator: { username: 'maker' } },
    files: [{ name: 'detail.safetensors', type: 'Model', primary: true, sizeKB: bytes.length / 1024, hashes: { SHA256: sha.toUpperCase() }, metadata: { format: 'SafeTensor' }, downloadUrl: 'https://civitai.com/api/download/models/77' }] };
  return async (url) => {
    if (url.includes('/model-versions/77')) return new Response(JSON.stringify(version), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.includes('/api/download/')) return new Response(html ? '<html>' : bytes, { status, headers: { 'content-type': html ? 'text/html' : 'application/octet-stream', 'content-length': String(bytes.length) } });
    throw Error('unexpected ' + url);
  };
}
async function finished(store) { for (let i = 0; i < 200; i++) { const j = store.list()[0]; if (j && ['done', 'error', 'cancelled'].includes(j.state)) return j; await new Promise(r => setTimeout(r, 10)); } throw Error('timeout'); }
function dirs() { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'civ-store-')); const browser = path.join(root, '_model_browser'); return { root, browser }; }

test('a download is checksum-checked, registered with its base and kind, and its preview fetched', async () => {
  const { root, browser } = dirs();
  const bytes = Buffer.from('fake weights '.repeat(1000)); const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  let enriched = null, changed = 0;
  const store = S.createCivitaiStore({ modelsRoot: root, browserDir: browser, fetchImpl: fakeCivitai({ bytes, sha }), onChanged: () => changed++, enrich: async (a) => { enriched = a; return { items: [{}, {}] }; } });
  assert.equal(store.download({ versionId: 77 }).ok, true);
  const j = await finished(store);
  assert.equal(j.state, 'done', j.error); assert.equal(j.previews, 2); assert.ok(changed >= 1);
  const dest = path.join(root, 'detail.safetensors');
  assert.ok(fs.existsSync(dest)); assert.ok(!fs.existsSync(dest + '.part'));
  const index = JSON.parse(fs.readFileSync(path.join(browser, 'sha256-index.json'), 'utf8'));
  assert.equal(index[path.resolve(dest).toLowerCase()].sha256, sha);
  const cache = JSON.parse(fs.readFileSync(path.join(browser, 'cache.json'), 'utf8'))['detail.safetensors'];
  assert.equal(cache.kind, 'LoRA'); assert.equal(cache.civitai.base, 'SD 1.5'); assert.deepEqual(cache.civitai.trained_words, ['tok']);
  assert.equal(enriched.sha256, sha);
  fs.rmSync(root, { recursive: true, force: true });
});

test('a wrong checksum is thrown away, and a sign-in page asks for the key', async () => {
  for (const [opts, re] of [[{ sha: 'f'.repeat(64) }, /checksum/], [{ status: 401 }, /API key/], [{ html: true }, /API key/]]) {
    const { root, browser } = dirs();
    const bytes = Buffer.from('abc'.repeat(100));
    const store = S.createCivitaiStore({ modelsRoot: root, browserDir: browser, fetchImpl: fakeCivitai({ bytes, sha: opts.sha || crypto.createHash('sha256').update(bytes).digest('hex'), ...opts }) });
    store.download({ versionId: 77 });
    const j = await finished(store);
    assert.equal(j.state, 'error'); assert.match(j.error, re);
    assert.deepEqual(fs.readdirSync(root).filter(n => /safetensors/.test(n)), [], 'nothing left behind');
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a disk error ends the download with a plain message, and the same version can be started again', async () => {
  const { Writable } = require('node:stream');
  const { root, browser } = dirs();
  const bytes = Buffer.from('weights '.repeat(5000)); const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  const store = S.createCivitaiStore({ modelsRoot: root, browserDir: browser, fetchImpl: fakeCivitai({ bytes, sha }) });
  const part = path.join(root, 'detail.safetensors.77.part');
  fs.mkdirSync(part); // the file cannot be opened
  const first = store.download({ versionId: 77 }).job;
  assert.equal((await finished(store)).state, 'error');
  fs.rmdirSync(part);
  const real = fs.createWriteStream; // the drive fills up partway
  fs.createWriteStream = () => new Writable({ write(c, e, cb) { cb(Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })); } });
  try {
    const again = store.download({ versionId: 77 }).job;
    assert.notEqual(again.id, first.id, 'a new download, not the stuck one');
    let j; for (let i = 0; i < 200 && !(j && j.endedAt); i++) { await new Promise(r => setTimeout(r, 10)); j = store.list().find(x => x.id === again.id); }
    assert.equal(j.state, 'error'); assert.equal(j.error, 'The model drive is full. Free some space, then try again.');
  } finally { fs.createWriteStream = real; }
  fs.rmSync(root, { recursive: true, force: true });
});

test('Cancel ends a running download and leaves no file', async () => {
  const { root, browser } = dirs();
  const base = fakeCivitai({ bytes: Buffer.from('x'), sha: 'f'.repeat(64) });
  const store = S.createCivitaiStore({ modelsRoot: root, browserDir: browser, fetchImpl: async (url, o) => (url.includes('/api/download/') ? new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(1000)); } }), { status: 200 }) : base(url, o)) });
  const { job } = store.download({ versionId: 77 });
  for (let i = 0; i < 200 && !store.list()[0].received; i++) await new Promise(r => setTimeout(r, 10));
  store.cancel(job.id);
  assert.equal((await finished(store)).state, 'cancelled');
  assert.deepEqual(fs.readdirSync(root), []);
  fs.rmSync(root, { recursive: true, force: true });
});

/** Two creators, one file name: versions 1 and 2 are both style.safetensors with their own weights. */
function twoCreators() {
  const weights = { 1: Buffer.from('first '.repeat(4000)), 2: Buffer.from('second '.repeat(4000)) };
  const shaOf = (b) => crypto.createHash('sha256').update(b).digest('hex');
  const version = (id) => ({ id, modelId: id * 10, name: 'v1', baseModel: 'SD 1.5', model: { name: 'Model ' + id, type: 'LORA' }, files: [{ name: 'style.safetensors', type: 'Model', primary: true, sizeKB: 24, hashes: { SHA256: shaOf(weights[id]).toUpperCase() }, downloadUrl: 'https://civitai.com/api/download/models/' + id }] });
  const seen = [];
  const fetchImpl = async (url) => {
    const id = Number(url.split('/').pop());
    if (url.includes('/api/download/')) { seen.push(id); return new Response(weights[id], { status: 200 }); }
    if (url.includes('/model-versions/')) return new Response(JSON.stringify(version(id)), { status: 200 });
    return new Response(JSON.stringify({ items: [1, 2].map((n) => ({ id: n * 10, name: 'Model ' + n, type: 'LORA', modelVersions: [version(n)] })) }), { status: 200 });
  };
  return { fetchImpl, seen, sha: { 1: shaOf(weights[1]), 2: shaOf(weights[2]) }, shaFile: (f) => shaOf(fs.readFileSync(f)) };
}
async function allDone(store, n) { for (let i = 0; i < 300; i++) { const l = store.list(); if (l.length === n && l.every(j => j.endedAt)) return l; await new Promise(r => setTimeout(r, 10)); } throw Error('timeout'); }

test('two models with the same file name keep their own files, side by side and one after the other', async () => {
  for (const together of [true, false]) {
    const { root, browser } = dirs(); const c = twoCreators();
    const store = S.createCivitaiStore({ modelsRoot: root, browserDir: browser, fetchImpl: c.fetchImpl });
    store.download({ versionId: 1 });
    if (!together) {
      await allDone(store, 1);
      const cards = (await store.search()).items.map((m) => m.versions[0].installed);
      assert.deepEqual(cards, [true, false], 'the other model is not shown as in the library');
    }
    store.download({ versionId: 2 });
    const jobs = await allDone(store, 2);
    for (const j of jobs) { assert.equal(j.state, 'done', j.error); assert.equal(c.shaFile(path.join(root, j.name)), c.sha[j.versionId], 'model ' + j.versionId + ' has its own weights'); }
    assert.equal(new Set(jobs.map((j) => j.name)).size, 2);
    const cache = JSON.parse(fs.readFileSync(path.join(browser, 'cache.json'), 'utf8'));
    for (const j of jobs) { assert.equal(cache[j.name].sha256, c.sha[j.versionId]); assert.equal(cache[j.name].title_local, 'Model ' + j.versionId); }
    const cards = (await store.search()).items.map((m) => m.versions[0]);
    assert.deepEqual(cards.map((v) => v.installed), [true, true]);
    for (const v of cards) assert.equal(v.localFile, jobs.find((j) => j.versionId === v.id).name, 'the card names the file on this PC');
    assert.ok(!fs.readdirSync(root).some((n) => n.endsWith('.part')));
    // Asking again for either one downloads nothing.
    for (const id of [1, 2]) { const n = store.list().length; await new Promise(r => setTimeout(r, 2)); store.download({ versionId: id }); assert.equal((await allDone(store, n + 1)).filter((j) => j.note === 'Already in your library.').length, id); }
    assert.equal(c.seen.length, 2);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a file put in the library by hand is checked by its content, not only its name', async () => {
  const { root, browser } = dirs(); const c = twoCreators();
  const store = S.createCivitaiStore({ modelsRoot: root, browserDir: browser, fetchImpl: c.fetchImpl });
  fs.writeFileSync(path.join(root, 'style.safetensors'), Buffer.from('first '.repeat(4000)));
  store.download({ versionId: 1 }); const [same] = await allDone(store, 1);
  assert.equal(same.note, 'Already in your library.'); assert.deepEqual(c.seen, []);
  store.download({ versionId: 2 }); const other = (await allDone(store, 2)).find((j) => j.versionId === 2);
  assert.equal(other.name, 'style-2.safetensors'); assert.equal(c.shaFile(path.join(root, 'style.safetensors')), c.sha[1], 'the old file is untouched');
  fs.rmSync(root, { recursive: true, force: true });
});

test('license terms read as plain sentences, and no terms says so', () => {
  assert.deepEqual(S.licenseLines({ allowCommercialUse: ['Image', 'RentCivit', 'Rent', 'Sell'], allowNoCredit: true, allowDerivatives: true }), ['You may sell this model and what you make with it.']);
  assert.deepEqual(S.licenseLines({ allowCommercialUse: ['Image'], allowNoCredit: false, allowDerivatives: false }), ['You may sell images and videos you make. You may not sell the model.', 'Credit the creator if you share the model or a merge of it.', 'Do not share merges or retrains of it.']);
  assert.deepEqual(S.licenseLines({ allowCommercialUse: 'None', allowNoCredit: true }), ['No commercial use: personal use only.']);
  assert.match(S.licenseLines({})[0], /does not list license terms/);
  assert.ok(Array.isArray(S.mapModel({ id: 1, name: 'M', type: 'LORA', allowCommercialUse: ['Sell'], modelVersions: [] }).license));
});

test('free space: found from the nearest existing folder, and a download that does not fit is refused before any bytes', async () => {
  const { root, browser } = dirs();
  assert.equal(S.freeBytes(path.join(root, 'not', 'made', 'yet'), (d) => { if (d !== root) throw Error('nope'); return { bavail: 10, bsize: 4096 }; }), 40960);
  const bytes = Buffer.from('w'.repeat(5000)); const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  let downloaded = false;
  const base = fakeCivitai({ bytes, sha });
  const store = S.createCivitaiStore({ modelsRoot: root, browserDir: browser, statfs: () => ({ bavail: 1000, bsize: 4096 }), fetchImpl: async (url, o) => { if (url.includes('/api/download/')) downloaded = true; return base(url, o); } });
  assert.equal(store.space().freeMB, 3);
  store.download({ versionId: 77 });
  const j = await finished(store);
  assert.equal(j.state, 'error'); assert.match(j.error, /Not enough free space/);
  assert.equal(downloaded, false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('searchUrl leaves adult models out only when asked', () => {
  const { searchUrl } = require('../civitai-store.cjs');
  assert.match(searchUrl({ base: 'MiniMax H3' }), /nsfw=true/);
  assert.match(searchUrl({ base: 'MiniMax H3', sfw: true }), /nsfw=false/);
  assert.match(searchUrl({ base: 'MiniMax H3' }), /baseModels=MiniMax\+H3/);
});

test('a search for styles asks for the look tag and for every base whose styles run on the chosen model', () => {
  const q = (o) => new URL(S.searchUrl(o)).searchParams;
  const noob = q({ types: ['LORA'], base: 'NoobAI', fits: true, tag: 'style' });
  assert.deepEqual(noob.getAll('baseModels'), ['NoobAI', 'Illustrious']); assert.equal(noob.get('tag'), 'style');
  assert.deepEqual(q({ base: 'NoobAI' }).getAll('baseModels'), ['NoobAI'], 'a plain base filter stays exact');
  assert.equal(q({}).get('tag'), null);
});

test('"Runs here" is the same answer the Studio gives, for every base', () => {
  const { finalizeCompat, dropDeadEnds } = require('../local-models/routing.cjs'), { routeModel } = require('../model-routing.cjs');
  const helpers = new Set(['qwen3vl_4b_fp8_scaled.safetensors', 'qwen_image_vae.safetensors', 'qwen_3_06b_base.safetensors', 'qwen3vl_8b.safetensors', 'qwen_image_2.1_vae_bf16.safetensors']);
  const card = (base, files) => S.mapModel({ id: 1, name: 'M', type: 'Checkpoint', modelVersions: [{ id: 9, name: 'v', baseModel: base, files: [{ name: 'thing.safetensors', type: 'Model', primary: true }] }] }, { bases: new Set(), files }).versions[0];
  for (const base of ['SD 1.5', 'SD 1.5 LCM', 'SD 1.5 Hyper', 'SDXL 1.0', 'SDXL Lightning', 'SDXL Hyper', 'SDXL Turbo', 'Pony', 'Illustrious', 'NoobAI', 'Krea 2', 'Krea 2 Turbo', 'Anima', 'Qwen 2.1', 'Qwen', 'Flux.1 D', 'Hunyuan Video', 'SD 3.5']) {
    const row = dropDeadEnds(finalizeCompat(routeModel({ name: 'thing.safetensors', path: 'x:/none/thing.safetensors', kind: 'Checkpoint / base model', base })));
    assert.equal(card(base, helpers).runsHere, row.compatible && row.action === 'generate', base);
  }
  for (const base of ['Pony', 'NoobAI', 'SD 1.5 Hyper', 'SD 1.5 LCM', 'Krea 2', 'Anima', 'Qwen 2.1']) assert.equal(card(base, helpers).runsHere, true, base);
  assert.equal(card('Krea 2', new Set()).runsHere, false); assert.match(card('Krea 2', new Set()).why, /2 helper files that are not on this PC/);
  assert.equal(card('Flux.1 D', helpers).runsHere, false);
  assert.equal(require('../local-models/routing.cjs').checkpointFit('SD 1.5').runs, true, 'also before the file name is known');
});

test('first models: only the listed version, with its live size, and only ones that run here', async () => {
  const doc = require('../config/starter-models.json').models;
  assert.equal(doc.filter((m) => m.first).length, 1, 'one clear first pick');
  const { root, browser } = dirs(); let asked = '';
  const store = S.createCivitaiStore({ modelsRoot: root, browserDir: browser, fetchImpl: async (u) => { asked = u; return new Response(JSON.stringify({ items: doc.slice(0, 2).map((m, i) => ({ id: m.modelId, name: 'Live ' + i, type: 'Checkpoint', modelVersions: [{ id: 1, name: 'other', baseModel: 'SD 1.5', files: [] }, { id: m.versionId, name: 'v', baseModel: i ? 'Flux.1 D' : 'SD 1.5', files: [{ name: 'a.safetensors', type: 'Model', primary: true, sizeKB: 2048 * 1024 }] }] })) }), { status: 200 }); } });
  const r = await store.starters();
  assert.equal(new URL(asked).searchParams.getAll('ids').length, doc.length);
  assert.deepEqual(r.items.map((m) => [m.name, m.first, m.versions.length, m.versions[0].id, m.versions[0].file.sizeMB]), [[doc[0].name, true, 1, doc[0].versionId, 2048]]);
  fs.rmSync(root, { recursive: true, force: true });
});

test('no internet is said in plain words, never as "fetch failed"', () => {
  const { civitaiDown } = require('../civitai-client.cjs');
  assert.equal(civitaiDown(new TypeError('fetch failed')).error, 'Could not reach Civitai. Check your internet, then press Try again.');
  assert.match(civitaiDown(new Error('HTTP 503')).error, /HTTP 503/);
});
