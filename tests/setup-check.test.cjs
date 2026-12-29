'use strict';
// First-run setup check: what a new PC still needs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runSetupCheck, countModels, readGpu, gpuNote } = require('../setup-check.cjs');
const O = require('../owner-core.cjs');

function pc({ comfy = false, model = false, ff = false, probe = ff, yt = false, apps = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-'));
  const P = { COMFY_ROOT: path.join(root, 'Comfy', 'ComfyUI'), COMFY_PYTHON: path.join(root, 'Comfy', 'python_embeded', 'python.exe'), MODELS_ROOT: path.join(root, 'models'), FFMPEG_DIR: path.join(root, 'ff'), YTDLP: path.join(root, 'yt', 'yt-dlp.exe'), AGENT_APPS: path.join(root, 'apps'), DATA_DIR: path.join(root, 'data') };
  const touch = (f) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, ''); };
  if (comfy) { touch(path.join(P.COMFY_ROOT, 'main.py')); touch(P.COMFY_PYTHON); }
  if (model) touch(path.join(P.MODELS_ROOT, 'loras', 'a.safetensors'));
  touch(path.join(P.MODELS_ROOT, '_model_browser', 'previews', 'hidden.safetensors'));
  if (ff) touch(path.join(P.FFMPEG_DIR, 'ffmpeg.exe'));
  if (probe) touch(path.join(P.FFMPEG_DIR, 'ffprobe.exe'));
  if (yt) touch(P.YTDLP);
  if (apps) { touch(path.join(P.AGENT_APPS, 'openshorts', 'launch-local.py')); touch(path.join(P.AGENT_APPS, 'viral-edit', '.venv', 'Scripts', 'python.exe')); touch(path.join(P.MODELS_ROOT, 'music', 'ace_step_1.5_turbo_aio.safetensors')); }
  return P;
}
const run = async () => '2026.12.01\n';
const byId = (r) => Object.fromEntries(r.items.map((i) => [i.id, i]));

test('a fresh PC: ComfyUI, a model and ffmpeg are missing, each with a way to fix it', async () => {
  const r = await runSetupCheck({ P: pc(), gpu: async () => null, owner: () => O.BLANK });
  assert.equal(r.ready, false);
  assert.deepEqual(r.missing, ['comfyui', 'models', 'ffmpeg']);
  const i = byId(r);
  assert.equal(i.comfyui.fix.kind, 'folder'); assert.equal(i.comfyui.fix.key, 'comfyRoot'); assert.match(i.comfyui.fix.url, /^https:\/\//);
  assert.equal(i.models.fix.hash, '#/models?get=pictures');
  // What LimeSauce can fetch opens the Get helpers window; picking a folder is the small second choice.
  for (const [id, need, key] of [['ffmpeg', 'ffmpeg', 'ffmpegDir'], ['ytdlp', 'ytdlp', 'ytdlpDir'], ['speech', 'speech', undefined]]) { assert.equal(i[id].fix.kind, 'helpers'); assert.deepEqual(i[id].fix.need, [need]); assert.equal(i[id].fix.key, key); }
  assert.equal(i.ytdlp.need, 'optional'); assert.equal(i.speech.need, 'recommended');
  assert.equal(i.gpu.ok, false); assert.match(i.gpu.text, /^No NVIDIA card.*Clips, the Editor, lyric videos and the tools work without one\. Pictures work too, slowly, with a small model\. Video and songs are made for one/);
  assert.equal(i.profile.ok, false);
  assert.ok(!JSON.stringify(r).includes('—'), 'no em dashes in the copy');
});

test('a set-up PC is ready, and preview folders do not count as models', async () => {
  const P = pc({ comfy: true, model: true, ff: true, yt: true, apps: true });
  const r = await runSetupCheck({ P, run, gpu: async () => ({ name: 'RTX 4090', gb: 24 }), owner: () => O.clean({ name: 'Sam' }) });
  assert.equal(r.ready, true); assert.deepEqual(r.missing, []);
  assert.ok(r.items.every((i) => i.ok));
  const i = byId(r); assert.match(i.models.text, /not checked/); assert.equal(i.ytdlp.text, 'Version 2026.12.01.'); assert.equal(i.profile.text, 'Started. You can add more in Settings.');
  assert.match(i.comfyui.text, /^Files found at .* It starts the first time/);
  assert.equal(countModels(pc().MODELS_ROOT), 0);
});

test('graphics card: read from nvidia-smi, and the size says what fits', async () => {
  assert.deepEqual(await readGpu(async () => 'NVIDIA GeForce RTX 3060, 12288\n'), { name: 'NVIDIA GeForce RTX 3060', gb: 12 });
  assert.equal(await readGpu(async () => { throw Error('not found'); }), null);
  assert.match(gpuNote(24), /video and music/);
  assert.match(gpuNote(12), /short videos/);
  assert.match(gpuNote(6), /Video will not fit/);
});

test('the model line counts what can run, not files', async () => {
  const P = pc({ model: true });
  const line = async (catalog) => byId(await runSetupCheck({ P, run, gpu: async () => null, owner: () => O.BLANK, catalog })).models;
  const lora = { name: 'a', compatible: false, action: 'lora', role: 'lora', modelFamily: 'image' };
  const base = { name: 'b', compatible: true, action: 'generate', role: 'checkpoint', modelFamily: 'image' };
  let m = await line(() => [lora]); assert.equal(m.ok, false); assert.match(m.text, /^1 model file found, but it cannot/);
  m = await line(() => [lora, { ...base, modelFamily: 'music' }, { ...base, role: 'dependency' }, { ...base, action: 'load', name: 'ltx-2' }]); assert.equal(m.ok, false); assert.match(m.text, /^4 model files found, but none/);
  m = await line(() => [lora, base]); assert.equal(m.ok, true); assert.equal(m.text, '1 picture or video model can run here.');
  m = await line(() => [base, { ...base, action: 'load', name: 'wan2.2' }]); assert.match(m.text, /^2 picture or video models can run here/);
  assert.match((await line(() => [])).text, /^No model files on this PC yet/);
  m = await line(() => { throw Error('x'); }); assert.equal(m.ok, true); assert.match(m.text, /Whether they run was not checked/);
});

test('ffmpeg needs ffprobe, and a tool that does not start is not ready; one that starts is asked once', async () => {
  const check = async (P, r) => byId(await runSetupCheck({ P, run: r, gpu: async () => null, owner: () => O.BLANK }));
  let i = await check(pc({ ff: true, probe: false }), run); assert.equal(i.ffmpeg.ok, false); assert.match(i.ffmpeg.text, /One of its two programs is missing/);
  i = await check(pc({ ff: true, yt: true }), async () => { throw Error('bad exe'); });
  assert.equal(i.ffmpeg.ok, false); assert.equal(i.ffmpeg.text, 'It was found but did not start.'); assert.equal(i.ytdlp.ok, false); assert.equal(i.ytdlp.text, 'Found, but it did not start.');
  const P = pc({ ff: true }); let n = 0; const count = async () => { n++; return 'v'; };
  await check(P, count); assert.equal((await check(P, count)).ffmpeg.ok, true); assert.equal(n, 1);
});

test('graphics card: unread is not the same as none, and the largest card counts', async () => {
  const gpu = async (r) => byId(await runSetupCheck({ P: pc(), run: r, owner: () => O.BLANK })).gpu;
  assert.match((await gpu(async () => { throw Error('ENOENT'); })).text, /^Could not read an NVIDIA card/);
  assert.match((await gpu(async () => '\n')).text, /^No NVIDIA card found/);
  assert.match((await gpu(async () => 'Small, 4096\nBig, 24576\n')).text, /^Big, 24 GB/);
});

test('every line the setup window reads is one this check returns, and no line has an em dash', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer2', 'src', 'components', 'WelcomeOverlay.tsx'), 'utf8');
  const wanted = [...src.matchAll(/items\?\.find\(i => i\.id === '([a-z]+)'\)/g)].map((m) => m[1]);
  assert.deepEqual(wanted, ['comfyui', 'models', 'gpu']);
  for (const P of [pc(), pc({ comfy: true, model: true, ff: true, yt: true, apps: true })]) {
    const r = await runSetupCheck({ P, run, owner: () => O.BLANK });
    for (const id of wanted) assert.ok(r.items.some((i) => i.id === id), id);
    assert.doesNotMatch(JSON.stringify(r), /[\u2013\u2014]/);
  }
});

test('ComfyUI that was picked or arrived after the start counts, and says it needs a restart', async () => {
  const P = pc({ comfy: true });
  const item = async (running) => byId(await runSetupCheck({ P, running, run, owner: () => O.BLANK })).comfyui;
  assert.equal((await item(P)).restart, undefined);
  const late = await item({ ...P, COMFY_ROOT: 'Z:/not/there' });
  assert.equal(late.ok, true); assert.equal(late.restart, true); assert.match(late.text, /after a restart/);
});
