'use strict';
// Change a picture by typing: the graph that is sent, what is saved about it, and everything that stops it first.
// Fake ComfyUI, scratch folders: no real job is ever sent.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-edit-'));
process.env.CC_NOTIFY = 'off';
process.env.CC_MODELS_ROOT = path.join(dir, 'models');
process.env.CC_COMFY_ROOT = path.join(dir, 'ComfyUI');
process.env.CC_DATA_DIR = path.join(dir, 'data');
process.env.CC_MEDIA_PORT = String(38800 + Math.floor(Math.random() * 500));
const OUT = path.join(dir, 'ComfyUI', 'output'), LOG = path.join(dir, 'models', '_model_browser', 'studio-generations.json');
for (const d of [path.join(OUT, 'day'), path.dirname(LOG), path.join(dir, 'ComfyUI', 'models')]) fs.mkdirSync(d, { recursive: true });
const ORIGINAL = path.join(OUT, 'day', 'Studio_1.png');
fs.writeFileSync(ORIGINAL, 'original-bytes');

const swap = (file, patch) => { const id = require.resolve(file); require(id); Object.assign(require.cache[id].exports, patch); };
swap('../local-models/catalog.cjs', { buildCatalog: () => [
  { id: 'qwen', name: 'qwen_image_21_bf16.safetensors', title: 'Qwen', base: 'Qwen 2.1', action: 'generate', compatible: true },
  { id: 'qwen-old', name: 'qwen_image_edit_2509_fp8.safetensors', title: 'Older Qwen', base: 'Qwen', action: 'generate', compatible: true },
  { id: 'krea', name: 'krea2_turbo_fp8_scaled.safetensors', title: 'Krea', base: 'Krea 2', action: 'generate', compatible: true },
  { id: 'wan', name: 'wan2.2_animate.safetensors', title: 'Wan', base: 'Wan 2.2', action: 'load', compatible: true },
] });
let started = 0;
swap('../comfy-start.cjs', { ensureComfy: async () => { started++; } });

const node = (required, optional = {}) => ({ input: { required, optional } });
const INFO = {
  UNETLoader: node({ unet_name: [['qwen_image_21_bf16.safetensors'], {}], weight_dtype: [['default'], {}] }),
  CLIPLoader: node({ clip_name: [['qwen3vl_8b.safetensors'], {}], type: [['qwen_image'], {}] }),
  VAELoader: node({ vae_name: [['qwen_image_2.1_vae_bf16.safetensors'], {}] }),
  LoadImage: node({ image: [['an-older-picture.png'], { image_upload: true }] }),
  QwenImage21Cache: node({ model: ['MODEL', {}], device: ['COMBO', { options: ['auto', 'off'] }], dtype: ['COMBO', { options: ['default'] }] }),
  TextEncodeQwenImage21: node({ clip: ['CLIP', {}], prompt: ['STRING', {}], negative_prompt: ['STRING', {}], resolution: ['INT', { min: 0, max: 4096 }], images: ['COMFY_AUTOGROW_V3', { template: {} }] }, { vae: ['VAE', {}] }),
  GetImageSize: node({ image: ['IMAGE', {}] }),
  ComfyMathExpression: node({ expression: ['STRING', {}], values: ['COMFY_AUTOGROW_V3', { template: {} }] }),
  ImageScale: node({ image: ['IMAGE', {}], upscale_method: [['bicubic', 'lanczos']], width: ['INT', { min: 0, max: 16384 }], height: ['INT', { min: 0, max: 16384 }], crop: [['disabled', 'center']] }),
};
const posts = [], uploads = [];
globalThis.fetch = async (url, o = {}) => {
  const u = new URL(String(url)), json = (v) => new Response(JSON.stringify(v));
  if (u.pathname === '/upload/image') { const f = o.body.get('image'); uploads.push(await f.text()); return json({ name: f.name }); }
  if (u.pathname.startsWith('/object_info/')) { const c = u.pathname.split('/').pop(); return json(INFO[c] ? { [c]: INFO[c] } : {}); }
  if (u.pathname === '/prompt') { posts.push(JSON.parse(o.body).prompt); return json({ prompt_id: 'p' + posts.length }); }
  if (u.pathname === '/queue') return json({ queue_running: [], queue_pending: [] });
  if (u.pathname.startsWith('/history/')) {
    const id = u.pathname.split('/').pop(), filename = `StudioEdit_${id}.png`;
    fs.writeFileSync(path.join(OUT, filename), 'edited');
    return json({ [id]: { status: { status_str: 'success', completed: true }, outputs: { 9: { images: [{ type: 'output', filename, subfolder: '' }] } } } });
  }
  return json({});
};

const { createModelBridge, idFor } = require('../local-models.cjs');
const { editInstruction, qwenEditWorkflow } = require('../local-models/graphs.cjs');
const bridge = createModelBridge(dir, { chatCard: { waitForRoom: async () => {}, first: () => false, state: async () => null } });
test.after(() => bridge.close());
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp folder */ } });
const link = 'http://127.0.0.1:1/output-' + idFor(ORIGINAL) + '.png';
const ask = (over = {}) => bridge.generate({ id: 'qwen', prompt: ' make it night ', image: { url: link }, edit: { of: 'local-a#0', ratio: '1344 / 768' }, ...over });

test('the graph takes the original as a reference, not as noise', () => {
  const wf = qwenEditWorkflow({ unetName: 'u', clipName: 'c', vaeName: 'v', image: 'a.png', instruction: 'x', seed: 7 });
  const k = wf['7'].inputs;
  assert.deepStrictEqual([k.latent_image, k.denoise, k.cfg, k.steps, k.seed], [['6', 2], 1, 1, 25, 7]);
  assert.strictEqual(wf[wf['6'].inputs['images.image_1'][0]].class_type, 'LoadImage');
  assert.ok(wf['6'].inputs.negative_prompt);
  assert.ok(!Object.values(wf).some((n) => /VAEEncode|EmptyLatent|AuraFlow/.test(n.class_type)));
});

test('the result comes back at the size of the original, whole and in its own shape', () => {
  const wf = qwenEditWorkflow({ unetName: 'u', clipName: 'c', vaeName: 'v', image: 'a.png', instruction: 'x', seed: 7 });
  const save = wf[wf['9'].inputs.images[0]], work = wf['6'].inputs.resolution;
  assert.strictEqual(save.class_type, 'ImageScale');
  assert.deepStrictEqual([save.inputs.image, save.inputs.crop, save.inputs.upscale_method], [['8', 0], 'disabled', 'lanczos']);
  // Follows the links the way ComfyUI does. Output 1 of the math node is the whole number.
  const value = ([id, out], w, h) => {
    const n = wf[id];
    if (n.class_type === 'GetImageSize') { assert.strictEqual(wf[n.inputs.image[0]].class_type, 'LoadImage'); return [w, h][out]; }
    assert.deepStrictEqual([n.class_type, out], ['ComfyMathExpression', 1]);
    return new Function('a', 'b', 'min', 'max', 'round', 'sqrt', 'return ' + n.inputs.expression)(value(n.inputs['values.a'], w, h), value(n.inputs['values.b'], w, h), Math.min, Math.max, Math.round, Math.sqrt);
  };
  // TextEncodeQwenImage21's own sum for the size the model works at.
  const works = (r, w, h) => [Math.sqrt(r * r * w / h), Math.sqrt(r * r * h / w)].map((x) => Math.round(x / 32) * 32);
  for (const [w, h, model, saved] of [
    [1024, 1024, [1024, 1024], [1024, 1024]],
    [1920, 1080, [1920, 1088], [1920, 1080]],
    [3000, 4000, [1344, 1760], [3000, 4000]],
    [640, 480, [1184, 896], [1182, 887]],
    [8000, 6000, [1760, 1344], [4096, 3072]],
  ]) {
    assert.deepStrictEqual(works(value(work, w, h), w, h), model, `${w}x${h} model size`);
    assert.deepStrictEqual([value(save.inputs.width, w, h), value(save.inputs.height, w, h)], saved, `${w}x${h} saved size`);
  }
});

test('the keep line is added once, and not over the owner\'s own', () => {
  assert.strictEqual(editInstruction(' make it night '), 'make it night. Keep everything else in the picture exactly the same.');
  assert.strictEqual(editInstruction('Make it night. Keep the cat.'), 'Make it night. Keep the cat.');
});

test('a change is made from the original, and saved with a link back to it', async () => {
  const r = await ask();
  assert.strictEqual(r.ok, true, r.error);
  assert.deepStrictEqual(uploads, ['original-bytes']);
  assert.strictEqual(posts.length, 1);
  assert.match(posts[0]['6'].inputs.prompt, /^make it night\. Keep everything else/);
  const saved = JSON.parse(fs.readFileSync(LOG, 'utf8'))[0];
  assert.strictEqual(saved.prompt, ' make it night ', 'the owner\'s own words');
  assert.strictEqual(saved.usedImage, true);
  assert.strictEqual(saved.ratio, '1344 / 768');
  assert.deepStrictEqual(saved.editOf, { id: 'local-a#0', filename: 'Studio_1.png', subfolder: 'day' });
  assert.deepStrictEqual(saved.request.edit, { of: 'local-a#0', ratio: '1344 / 768', filename: 'Studio_1.png', subfolder: 'day' });
  assert.strictEqual(saved.request.image.comfyName, posts[0]['4'].inputs.image);
  const made = require('../made-with.cjs').madeWith(path.join(OUT, saved.media[0].filename), { generationsFile: LOG });
  assert.deepStrictEqual(made.editOf, { id: 'local-a#0', filename: 'Studio_1.png' });
  assert.strictEqual(require('../studio-cards.cjs').newestOutputFor('qwen_image_21_bf16.safetensors', [saved]), null, 'not shown as an example prompt');
});

test('Run again sends the same graph and seed, and keeps the link', async () => {
  const first = JSON.parse(fs.readFileSync(LOG, 'utf8'))[0], before = uploads.length;
  const r = await bridge.generate({ ...first.request, rerunOf: first.id });
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(uploads.length, before, 'nothing is uploaded again');
  assert.deepStrictEqual(posts.at(-1), posts[0]);
  assert.deepStrictEqual(r.record.editOf, first.editOf);
});

test('what cannot work stops before ComfyUI is started or asked', async () => {
  const n = posts.length, s = started;
  const why = async (over) => { const r = await ask(over); assert.strictEqual(r.ok, false); return r.error; };
  assert.match(await why({ id: 'krea' }), /cannot change a picture/);
  assert.match(await why({ id: 'wan' }), /cannot change a picture/);
  assert.match(await why({ prompt: '  ' }), /^Type what should be different/);
  assert.match(await why({ image: null }), /^The picture to change could not be read/);
  assert.match(await why({ image: { url: 'http://127.0.0.1:1/output-00000000000000000000.png' } }), /^The picture to change could not be read/);
  assert.deepStrictEqual([posts.length, started], [n, s]);
});

test('a photo look is sent as written, saved under its plain name, and Run again repeats it', async () => {
  const words = 'Turn it into a toy. No keep line here';
  assert.strictEqual(editInstruction(words, { exact: true }), words);
  const r = await ask({ prompt: words, edit: { of: 'local-a#0', ratio: '3 / 4', look: 'Toy in a box' } });
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(posts.at(-1)['6'].inputs.prompt, words);
  const saved = JSON.parse(fs.readFileSync(LOG, 'utf8'))[0];
  assert.strictEqual(saved.prompt, 'Toy in a box');
  assert.strictEqual(saved.request.prompt, words);
  assert.deepStrictEqual(saved.editOf, { id: 'local-a#0', filename: 'Studio_1.png', subfolder: 'day' });
  const again = require('../automation-runners.cjs').buildRunners({ modelBridge: bridge }).studio.inputOf(saved.id);
  assert.strictEqual(again.ok, true, again.error);
  const graph = posts.at(-1), r2 = await bridge.generate({ ...again.input, rerunOf: saved.id });
  assert.strictEqual(r2.ok, true, r2.error);
  assert.deepStrictEqual(posts.at(-1), graph);
  assert.strictEqual(r2.record.prompt, 'Toy in a box');
  assert.deepStrictEqual(r2.record.editOf, saved.editOf);
});

test('a photo from disk: History compares with the copy ComfyUI keeps, and an empty file stops the run', async () => {
  const look = { of: '', look: 'Anime' };
  const r = await ask({ image: { name: 'me.jpg', dataBase64: Buffer.from('photo').toString('base64') }, edit: look });
  assert.strictEqual(r.ok, true, r.error);
  assert.deepStrictEqual(r.record.editOf, { id: '', filename: 'me.jpg', subfolder: '', type: 'input' });
  const row = () => bridge.history().find((x) => x.id === r.record.id).editOf.url;
  assert.strictEqual(row(), undefined, 'no link to a copy that is not there');
  fs.mkdirSync(path.join(dir, 'ComfyUI', 'input'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'ComfyUI', 'input', 'me.jpg'), 'photo');
  assert.match(row(), /^http:\/\/127\.0\.0\.1:/);
  const again = await bridge.generate({ ...r.record.request, rerunOf: r.record.id });
  assert.deepStrictEqual(again.record.editOf, r.record.editOf);
  const n = posts.length;
  const empty = await ask({ image: { name: 'me.jpg', dataBase64: '' }, edit: look });
  assert.match(empty.error, /could not be read/);
  assert.strictEqual(posts.length, n);
});

test('the looks are the first Effects cards and run on the picture model that is here', () => {
  const cards = bridge.presets({ builtinFile: path.join(__dirname, '..', 'config', 'studio-presets.json'), userList: () => [] });
  assert.deepStrictEqual(cards.slice(0, 9).map((c) => [c.category, c.status, c.modelId]), Array(9).fill(['Photo looks', 'live', 'qwen']));
  assert.strictEqual(cards[9].id, 'motion-swap');
  assert.ok(cards.slice(9).every((c) => !c.look));
});

test('History links to the original while the file exists, and not after', () => {
  const row = () => bridge.history().find((r) => r.status === 'success' && r.editOf && r.editOf.id);
  assert.match(row().editOf.url, /^http:\/\/127\.0\.0\.1:/);
  fs.rmSync(ORIGINAL);
  assert.strictEqual(row().editOf.url, undefined);
  assert.strictEqual(row().editOf.id, 'local-a#0');
});

test('an older Qwen-Image file is not taken for 2.1', async () => {
  const before = posts.length, r = await ask({ id: 'qwen-old' }).catch((e) => ({ error: e.message }));
  assert.match(r.error, /cannot change a picture from words/); assert.strictEqual(posts.length, before);
  assert.deepStrictEqual(bridge.catalog().filter((m) => m.edits).map((m) => m.id), ['qwen']);
});
