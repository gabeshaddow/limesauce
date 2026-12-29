'use strict';
// Wan 2.2 photo to video: its own engine, never the person swap. The graph, the list of models, and what the engine side sends.
// Fake ComfyUI, scratch folders: no real job is ever sent.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wan22-photo-'));
process.env.CC_NOTIFY = 'off';
process.env.CC_MODELS_ROOT = path.join(dir, 'models');
process.env.CC_COMFY_ROOT = path.join(dir, 'ComfyUI');
process.env.CC_DATA_DIR = path.join(dir, 'data');
process.env.CC_MEDIA_PORT = String(39900 + Math.floor(Math.random() * 90));
const OUT = path.join(dir, 'ComfyUI', 'output');
for (const d of [OUT, path.join(dir, 'models', '_model_browser'), path.join(dir, 'ComfyUI', 'models')]) fs.mkdirSync(d, { recursive: true });
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp folder */ } });

const G = require('../local-models/graphs.cjs');
const { videoEngineFor, dropDeadEnds } = require('../local-models/routing.cjs');
const { settleStatus } = require('../local-models/catalog.cjs');
const W = G.WAN22_I2V;
const SWAP = { id: 'swap', name: 'wan2.2_animate_14B_bf16.safetensors', title: 'Swap', base: 'Wan 2.2', action: 'load', compatible: true };
const pair = (names = Object.values(W)) => names.map((name) => ({ id: name, name, title: 'Wan Video 2.2', base: 'Wan Video 2.2 I2V-A14B', action: /lora/.test(name) ? 'lora-load' : 'load', compatible: true }));

let files = [...settleStatus(pair()), SWAP];
const swap = (file, patch) => { const id = require.resolve(file); require(id); Object.assign(require.cache[id].exports, patch); };
swap('../local-models/catalog.cjs', { buildCatalog: () => files });
swap('../comfy-start.cjs', { ensureComfy: async () => {} });
const combo = (field, ...names) => ({ input: { required: { [field]: [names, {}] } } });
const INFO = {
  UNETLoader: combo('unet_name', W.high, W.low), CLIPLoader: combo('clip_name', 'umt5_xxl_fp8_e4m3fn_scaled.safetensors'),
  VAELoader: combo('vae_name', 'wan_2.1_vae.safetensors'), LoraLoaderModelOnly: combo('lora_name', W.highLora, W.lowLora),
};
const posts = [], uploads = [];
globalThis.fetch = async (url, o = {}) => {
  const u = new URL(String(url)), json = (v) => new Response(JSON.stringify(v));
  if (u.pathname === '/upload/image') { const f = o.body.get('image'); uploads.push(f.name); return json({ name: f.name }); }
  if (u.pathname.startsWith('/object_info/')) { const c = u.pathname.split('/').pop(); return json(INFO[c] ? { [c]: INFO[c] } : {}); }
  if (u.pathname === '/prompt') { posts.push(JSON.parse(o.body).prompt); return json({ prompt_id: 'p' + posts.length }); }
  if (u.pathname === '/queue') return json({ queue_running: [], queue_pending: [] });
  if (u.pathname.startsWith('/history/')) {
    const id = u.pathname.split('/').pop(), filename = `Studio_${id}.mp4`;
    fs.writeFileSync(path.join(OUT, filename), 'clip');
    return json({ [id]: { status: { status_str: 'success', completed: true }, outputs: { 34: { gifs: [{ type: 'output', filename, subfolder: '' }] } } } });
  }
  return json({});
};
const { createModelBridge } = require('../local-models.cjs');
const { buildRunners } = require('../automation-runners.cjs');
const bridge = createModelBridge(dir, { chatCard: { waitForRoom: async () => {}, first: () => false, state: async () => null } });
test.after(() => bridge.close());
const pic = (name) => ({ name, dataBase64: Buffer.from(name).toString('base64') });
const make = (over) => { uploads.length = 0; return bridge.generate({ id: W.high, prompt: 'hair moves in the wind', aspectRatio: '9:16', duration: 5, ...over }); };

test('each Wan 2.2 file goes to its own engine, and one with no runner is not offered', () => {
  const at = (name, base = 'Wan 2.2') => videoEngineFor({ name, base });
  assert.strictEqual(at(W.high), 'wan22-i2v');
  assert.strictEqual(at(SWAP.name), 'wan22-animate');
  assert.strictEqual(at('wan2.2_animate_14B_relight_lora_bf16.safetensors'), 'wan22-animate');
  for (const base of ['Wan Video 2.2 I2V-A14B', 'Wan Video 2.2 T2V-A14B', 'Wan Video 2.2 TI2V-5B']) assert.strictEqual(at('sample_LOW.safetensors', base), null, base);
  for (const name of ['retro_wan22.safetensors', 'animated_wan22.safetensors', 'wan2.2_animate_style_lora.safetensors']) assert.strictEqual(at(name, 'Wan Video 2.2 I2V-A14B'), null, name);
  assert.strictEqual(videoEngineFor({ name: 'animate_look.safetensors', base: 'Wan Video 2.2 I2V-A14B', action: 'lora-load' }), null);
  assert.strictEqual(at('retro_h3.safetensors', 'MiniMax H3'), 'h3');
  assert.strictEqual(at('any.safetensors', 'Wan Video 14B i2v 720p'), 'wan');
  assert.strictEqual(at('wan2.1_vace_14B_fp16.safetensors', 'Wan 2.1'), 'wan');
  for (const none of ['wan2.2_t2v_high_noise_14B_fp8_scaled.safetensors', 'wan2.2_ti2v_5B_fp16.safetensors', 'some-style.safetensors', 'wan2.2_i2v_other_build.safetensors']) {
    assert.strictEqual(at(none), null, none);
    assert.strictEqual(dropDeadEnds({ name: none, base: 'Wan 2.2', action: 'load', compatible: true }).compatible, false, none);
  }
});

test('the four files are one entry, and a missing one is named', () => {
  const s = settleStatus(pair());
  assert.deepStrictEqual(s.filter((m) => m.compatible).map((m) => m.name), [W.high]);
  for (const m of s.filter((x) => x.name !== W.high)) assert.deepStrictEqual([m.status, m.partOf, m.action], ['part', 'Wan 2.2 photo to video', undefined]);
  const [one] = settleStatus(pair([W.high, W.highLora, W.lowLora]));
  assert.deepStrictEqual([one.compatible, one.status], [false, 'unusable']);
  assert.ok(one.blocker.includes(W.low) && !one.blocker.includes(W.lowLora), one.blocker);
  const m = bridge.catalog().find((x) => x.name === W.high);
  assert.deepStrictEqual([m.title, m.frames, m.needsPicture], ['Wan 2.2 photo to video', true, true]);
});

test('a photo opens the clip: both halves, two steps each, on the same seed', async () => {
  const r = await make({ image: pic('me.png'), frames: true, seed: 7 });
  assert.strictEqual(r.ok, true, r.error);
  const wf = posts.at(-1), of = (c) => Object.values(wf).filter((n) => n.class_type === c).map((n) => n.inputs);
  for (const [id, n] of Object.entries(wf)) for (const v of Object.values(n.inputs)) if (Array.isArray(v)) assert.ok(wf[v[0]], `node ${id} points to a missing node ${v[0]}`);
  assert.deepStrictEqual(of('UNETLoader').map((i) => i.unet_name), [W.high, W.low]);
  assert.deepStrictEqual(of('LoraLoaderModelOnly').map((i) => i.lora_name), [W.highLora, W.lowLora]);
  assert.deepStrictEqual(of('KSamplerAdvanced').map((i) => [i.model[0], i.start_at_step, i.end_at_step, i.add_noise, i.noise_seed]), [['12', 0, 2, 'enable', 7], ['22', 2, 10000, 'disable', 7]]);
  const [i] = of('WanImageToVideo');
  assert.deepStrictEqual([i.width, i.height, i.length, i.start_image, 'end_image' in i], [720, 1280, 81, ['71', 0], false]);
  assert.doesNotMatch(JSON.stringify(wf), /Animate|Vace|LoadVideo/);
  assert.strictEqual(r.record.modelTitle, 'Wan 2.2 photo to video');
  const again = buildRunners({ modelBridge: bridge }).studio.inputOf(r.record.id);
  const second = await bridge.generate({ ...again.input, rerunOf: r.record.id });
  assert.strictEqual(second.ok, true, second.error);
  assert.deepStrictEqual(posts.at(-1), wf);
});

test('an end picture is where the clip finishes, and a loose picture counts as the start', async () => {
  const both = await make({ image: pic('a.png'), lastImage: pic('b.png'), frames: true });
  assert.strictEqual(both.ok, true, both.error);
  const n = posts.at(-1)['30'];
  assert.deepStrictEqual([n.class_type, n.inputs.start_image, n.inputs.end_image], ['WanFirstLastFrameToVideo', ['71', 0], ['81', 0]]);
  const loose = await make({ image: pic('a.png') });
  assert.strictEqual(loose.ok, true, loose.error);
  assert.deepStrictEqual(posts.at(-1)['30'].inputs.start_image, ['71', 0]);
});

test('without a start picture, or with a clip, it says what to do and sends nothing', async () => {
  const before = posts.length;
  for (const [over, want] of [[{}, /Add a start picture first/], [{ lastImage: pic('b.png') }, /Add a start picture first/], [{ image: pic('a.png'), video: pic('c.mp4') }, /Remove the clip/]]) {
    const r = await make(over);
    assert.strictEqual(r.ok, false);
    assert.match(r.error, want);
    assert.deepStrictEqual(uploads, []);
  }
  assert.strictEqual(posts.length, before);
});

test('lengths stay on what the model learned', () => {
  assert.deepStrictEqual([undefined, 3, 4, 5, 8].map((s) => G.videoLenFor('wan22-i2v', s)), [81, 49, 65, 81, 81]);
  for (const a of ['16:9', '9:16', '1:1', 'odd']) for (const px of G.videoDims('wan22-i2v', a)) assert.strictEqual(px % 16, 0);
});
