'use strict';
// Exact first and last frame on MiniMax H3: the graph, which models take it, and what the engine side sends and keeps.
// Fake ComfyUI, scratch folders: no real job is ever sent.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h3-frames-'));
process.env.CC_NOTIFY = 'off';
process.env.CC_MODELS_ROOT = path.join(dir, 'models');
process.env.CC_COMFY_ROOT = path.join(dir, 'ComfyUI');
process.env.CC_DATA_DIR = path.join(dir, 'data');
process.env.CC_MEDIA_PORT = String(39400 + Math.floor(Math.random() * 500));
const OUT = path.join(dir, 'ComfyUI', 'output');
for (const d of [OUT, path.join(dir, 'models', '_model_browser'), path.join(dir, 'ComfyUI', 'models')]) fs.mkdirSync(d, { recursive: true });

const G = require('../local-models/graphs.cjs');
const { h3TakesFrames } = require('../local-models/routing.cjs');
const TURBO_768 = 'minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors';
const h3 = (id, name, action) => ({ id, name, title: id, base: 'MiniMax H3', action, compatible: true });
const FILES = [
  { ...h3('vdn', 'vdn-minimax-h3', 'load'), runsAs: G.H3_BASE_UNET }, h3('full', G.H3_FL_UNET, 'load'), h3('turbo', G.H3_TURBO_FL2V, 'lora-load'), h3('turbo768', TURBO_768, 'lora-load'),
  h3('style', 'sample_film_minimaxh3.safetensors', 'lora-load'), h3('ref', G.H3_BASE_UNET, 'load'),
];
let files = FILES;
const swap = (file, patch) => { const id = require.resolve(file); require(id); Object.assign(require.cache[id].exports, patch); };
swap('../local-models/catalog.cjs', { buildCatalog: () => files });
swap('../comfy-start.cjs', { ensureComfy: async () => {} });

const combo = (field, ...names) => ({ input: { required: { [field]: [names, {}] } } });
const INFO = {
  UNETLoader: combo('unet_name', G.H3_FL_UNET, G.H3_BASE_UNET), CLIPLoader: combo('clip_name', G.H3_CLIP), VAELoader: combo('vae_name', G.H3_VAE, G.H3_AUDIO_VAE),
  LoraLoaderModelOnly: combo('lora_name', G.H3_TURBO_FL2V, TURBO_768, G.H3_TURBO_REF2V, 'sample_film_minimaxh3.safetensors'),
};
const posts = [], uploads = [];
globalThis.fetch = async (url, o = {}) => {
  const u = new URL(String(url)), json = (v) => new Response(JSON.stringify(v));
  if (u.pathname === '/upload/image') { const f = o.body.get('image'); uploads.push([f.name, await f.text()]); return json({ name: f.name }); }
  if (u.pathname.startsWith('/object_info/')) { const c = u.pathname.split('/').pop(); return json(INFO[c] ? { [c]: INFO[c] } : {}); }
  if (u.pathname === '/prompt') { posts.push(JSON.parse(o.body).prompt); return json({ prompt_id: 'p' + posts.length }); }
  if (u.pathname === '/queue') return json({ queue_running: [], queue_pending: [] });
  if (u.pathname.startsWith('/history/')) {
    const id = u.pathname.split('/').pop(), filename = `Studio_${id}.mp4`;
    fs.writeFileSync(path.join(OUT, filename), 'clip');
    return json({ [id]: { status: { status_str: 'success', completed: true }, outputs: { 31: { gifs: [{ type: 'output', filename, subfolder: '' }] } } } });
  }
  return json({});
};
const { createModelBridge } = require('../local-models.cjs');
const { buildRunners } = require('../automation-runners.cjs');
const newBridge = () => { const b = createModelBridge(dir, { chatCard: { waitForRoom: async () => {}, first: () => false, state: async () => null } }); test.after(() => b.close()); return b; };
const bridge = newBridge();
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp folder */ } });

const size = { prompt: 'a barn', width: 1280, height: 704, length: 124, seed: 7 };
const linksHold = (wf) => { for (const [id, n] of Object.entries(wf)) for (const v of Object.values(n.inputs)) if (Array.isArray(v)) assert.ok(wf[v[0]], `node ${id} points to a missing node ${v[0]}`); };

test('both pictures: cropped to the canvas, on the first and last frame model', () => {
  const wf = G.h3FramesWorkflow({ ...size, firstImage: 'a.png', lastImage: 'b.png' });
  linksHold(wf);
  assert.deepStrictEqual(wf['20'], { class_type: 'MiniMaxH3ImageToVideo', inputs: { clip: ['10', 0], vae: ['11', 0], prompt: 'a barn', width: 1280, height: 704, length: 124, first_frame: ['14', 0], last_frame: ['15', 0] } });
  assert.deepStrictEqual([wf['12'].inputs.image, wf['13'].inputs.image], ['a.png', 'b.png']);
  for (const [id, from] of [['14', '12'], ['15', '13']]) assert.deepStrictEqual(wf[id], { class_type: 'ImageScale', inputs: { image: [from, 0], upscale_method: 'lanczos', width: 1280, height: 704, crop: 'center' } });
  assert.deepStrictEqual([wf['1'].inputs.unet_name, wf['2'].inputs.lora_name, wf['23'].inputs.steps, wf['22'].inputs.sampler_name, wf['23'].inputs.scheduler, wf['21'].inputs.noise_seed], [G.H3_FL_UNET, G.H3_TURBO_FL2V, 8, 'res_multistep', 'simple', 7]);
  assert.doesNotMatch(JSON.stringify(wf), /ref2v|ref_images/);
});

test('one picture leaves the other side out', () => {
  const first = G.h3FramesWorkflow({ ...size, firstImage: 'a.png' }), last = G.h3FramesWorkflow({ ...size, lastImage: 'b.png' });
  for (const wf of [first, last]) { linksHold(wf); assert.strictEqual(Object.values(wf).filter((n) => n.class_type === 'LoadImage').length, 1); }
  assert.deepStrictEqual(['first_frame' in first['20'].inputs, 'last_frame' in first['20'].inputs], [true, false]);
  assert.deepStrictEqual(['first_frame' in last['20'].inputs, 'last_frame' in last['20'].inputs], [false, true]);
});

test('a style add-on sits after the speed add-on; without the speed add-on it takes 20 steps', () => {
  const styled = G.h3FramesWorkflow({ ...size, firstImage: 'a.png', styleLora: 's.safetensors', styleStrength: 0.6 });
  linksHold(styled);
  assert.deepStrictEqual(styled['3'].inputs, { model: ['2', 0], lora_name: 's.safetensors', strength_model: 0.6 });
  assert.deepStrictEqual([styled['23'].inputs.model, styled['24'].inputs.model], [['3', 0], ['3', 0]]);
  const plain = G.h3FramesWorkflow({ ...size, firstImage: 'a.png', turboLora: null });
  linksHold(plain);
  assert.deepStrictEqual([plain['2'], plain['23'].inputs.steps], [undefined, 20]);
});

test('the sound H3 makes is saved with the clip, and without the sound file the clip is still saved', () => {
  for (const wf of [G.h3FramesWorkflow({ ...size, firstImage: 'a.png', audioVae: G.H3_AUDIO_VAE }), G.h3VideoWorkflow({ ...size, styleLora: G.H3_TURBO_REF2V, audioVae: G.H3_AUDIO_VAE })]) {
    linksHold(wf);
    assert.deepStrictEqual([wf['16'].inputs.vae_name, wf['32'].class_type, wf['32'].inputs.samples, wf['33'].inputs, wf['31'].class_type], [G.H3_AUDIO_VAE, 'VAEDecodeAudio', ['25', 0], { images: ['30', 0], audio: ['32', 0], fps: 24 }, 'SaveVideo']);
  }
  const silent = G.h3VideoWorkflow({ ...size, styleLora: G.H3_TURBO_REF2V, audioVae: null });
  linksHold(silent);
  assert.deepStrictEqual([silent['31'].class_type, silent['32']], ['VHS_VideoCombine', undefined]);
});

test('which models take a start and end frame', () => {
  const m = (name, action, base = 'MiniMax H3') => ({ name, action, base });
  for (const yes of FILES.filter((f) => f.id !== 'ref')) assert.strictEqual(h3TakesFrames(yes), true, yes.name);
  for (const no of [m(G.H3_BASE_UNET, 'load'), m(G.H3_TURBO_REF2V, 'lora-load'), m('h3_character_swap_v1.5.safetensors', 'lora-load'), m('sample_faceswap_h3.safetensors', 'lora-load'), m('sample_flex_h3_ref2va.safetensors', 'lora-load'), m('sample_big_h3.safetensors', 'load'), m('sample_full.safetensors', 'load'), m('wan2.2_animate.safetensors', 'load', 'Wan 2.2'), m('krea2.safetensors', 'generate', 'Krea 2'), null]) assert.strictEqual(h3TakesFrames(no), false, no && no.name);
});

const pic = (text) => ({ name: 'same.png', dataBase64: Buffer.from(text).toString('base64') });
const make = (over) => { uploads.length = 0; return bridge.generate({ id: 'vdn', prompt: 'a barn', image: null, video: null, aspectRatio: '9:16', duration: 5, frames: true, ...over }); };

test('two pictures with one name stay two pictures, and Run again repeats the clip', async () => {
  const r = await make({ image: pic('first'), lastImage: pic('last') });
  assert.strictEqual(r.ok, true, r.error);
  assert.deepStrictEqual(uploads, [['same.png', 'first'], ['last-same.png', 'last']]);
  const wf = posts.at(-1);
  assert.deepStrictEqual([wf['12'].inputs.image, wf['13'].inputs.image, wf['20'].inputs.width, wf['20'].inputs.height, wf['20'].inputs.length], ['same.png', 'last-same.png', 704, 1280, 124]);
  assert.strictEqual(r.record.settings.frames, true);
  assert.deepStrictEqual([wf['31'].class_type, wf['32'].class_type], ['SaveVideo', 'VAEDecodeAudio']);
  const again = buildRunners({ modelBridge: bridge }).studio.inputOf(r.record.id);
  assert.strictEqual(again.ok, true, again.error);
  assert.deepStrictEqual([again.input.frames, again.input.image, again.input.lastImage], [true, { comfyName: 'same.png' }, { comfyName: 'last-same.png' }]);
  uploads.length = 0;
  const second = await bridge.generate({ ...again.input, rerunOf: r.record.id });
  assert.strictEqual(second.ok, true, second.error);
  assert.deepStrictEqual([uploads, posts.at(-1)], [[], wf]);
  const lost = buildRunners({ modelBridge: { record: () => ({ usedLastImage: true, request: { id: 'vdn', lastImage: null } }) } }).studio.inputOf('x');
  assert.match(lost.error, /end frame that was not kept/);
});

test('the picked model decides the add-ons', async () => {
  const sent = async (id, over = {}) => { const r = await make({ id, lastImage: pic('l'), ...over }); assert.strictEqual(r.ok, true, r.error); return { wf: posts.at(-1), set: r.record.settings }; };
  const style = await sent('style', { settings: { loraStrength: 0.5 } });
  assert.deepStrictEqual([style.wf['2'].inputs.lora_name, style.wf['3'].inputs.lora_name, style.wf['3'].inputs.strength_model, style.set.loraStrength], [G.H3_TURBO_FL2V, 'sample_film_minimaxh3.safetensors', 0.5, 0.5]);
  const full = await sent('full');
  assert.deepStrictEqual([full.wf['2'], full.wf['3'], full.set.steps], [undefined, undefined, 20]);
  for (const [id, name] of [['turbo', G.H3_TURBO_FL2V], ['turbo768', TURBO_768], ['vdn', G.H3_TURBO_FL2V]]) { const t = await sent(id); assert.deepStrictEqual([t.wf['2'].inputs.lora_name, t.wf['3'], 'loraStrength' in t.set], [name, undefined, false]); }
});

test('what cannot work stops before anything is uploaded or sent', async () => {
  const n = posts.length;
  const why = async (over) => { const r = await make(over); assert.strictEqual(r.ok, false); assert.deepStrictEqual(uploads, []); return r.error; };
  assert.match(await why({ image: pic('a'), lastImage: { url: 'https://example.com/a.png' } }), /^The attached picture could not be read/);
  assert.match(await why({ id: 'ref', image: pic('a') }), /^This model cannot use a start and end frame/);
  assert.match(await why({ image: pic('a'), video: pic('v') }), /^A clip cannot be used together/);
  assert.match(await why({}), /^Add a start frame or an end frame first/);
  assert.strictEqual(posts.length, n);
});

test('a run without frames still uses the reference graph and keeps no frame fields', async () => {
  const r = await make({ frames: false, image: pic('a') });
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(posts.at(-1)['20'].class_type, 'MiniMaxH3ReferenceToVideo');
  assert.deepStrictEqual(['frames' in r.record.request, 'lastImage' in r.record.request, 'usedLastImage' in r.record], [false, false, false]);
});

test('frames are offered only where both files are on the PC', () => {
  assert.deepStrictEqual(bridge.catalog().filter((m) => m.frames).map((m) => m.id), ['vdn', 'full', 'turbo', 'turbo768', 'style']);
  files = FILES.filter((f) => f.id !== 'turbo');
  assert.deepStrictEqual(newBridge().catalog().filter((m) => m.frames), []);
});
