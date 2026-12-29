// Hardening Phase 6 (one-click automation): job queue with priorities and VRAM, resume after a restart,
// Run again and Save as preset, the shared preset store, the health check and project next steps.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createJobsCore, createGpuScheduler, loadVramEstimates } = require('../jobs-core.cjs');
const { createPresetStore } = require('../presets-store.cjs');
const { createAutomation } = require('../automation-core.cjs');
const { buildRunners } = require('../automation-runners.cjs');
const H = require('../health-check.cjs');
const { createProjects, isRealRun } = require('../projects-core.cjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'p6-'));
const fastSleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5)));
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

test('queue: a high-priority job goes before low ones that were waiting first', async () => {
  const gpu = createGpuScheduler({ pollMs: 5, sleep: fastSleep });
  const order = [];
  const holdRel = await gpu.acquire('x:hold', { label: 'Holder' });
  const low = gpu.acquire('x:low', { label: 'Background', priority: 'low' }).then((rel) => { order.push('low'); rel(); });
  const lowest = gpu.acquire('x:prev', { label: 'Style preview', priority: 'lowest' }).then((rel) => { order.push('lowest'); rel(); });
  await tick(15);
  const high = gpu.acquire('x:high', { label: 'Sam', priority: 'high' }).then((rel) => { order.push('high'); rel(); });
  await tick(15);
  const q = gpu.state().queue;
  assert.deepEqual(q.map((x) => x.label), ['Sam', 'Background', 'Style preview']);
  assert.match(q[1].text, /Queue position 2 of 3: Sam goes first/);
  holdRel();
  await Promise.all([low, lowest, high]);
  assert.deepEqual(order, ['high', 'low', 'lowest']);
});

test('queue: VRAM-aware. A 20 GB job waits with a plain reason, a small one co-runs, two ComfyUI jobs never co-run', async () => {
  let free = 8 * 1024;
  const gpu = createGpuScheduler({ pollMs: 5, sleep: fastSleep, vram: { free: async () => free }, marginMb: 512, loadMs: 0 });
  const relA = await gpu.acquire('a', { label: 'Whisper', vramGb: 5 });
  free = 3 * 1024; // Whisper loaded
  let waits = [];
  let started = false;
  const p = gpu.acquire('b', { label: 'Wan', vramGb: 20, comfy: true, onWait: (w) => waits.push(w.text) }).then((rel) => { started = true; return rel; });
  await tick(30);
  assert.equal(started, false);
  assert.ok(waits.some((t) => /^Waiting: needs 20 GB, 3 GB free\./.test(t)), waits[0]);
  free = 25 * 1024; // the card has room now: it starts next to Whisper
  const relB = await p;
  assert.equal(gpu.state().holders.length, 2);
  waits = [];
  let c = false;
  const pc = gpu.acquire('c', { label: 'Upscale', vramGb: 2, comfy: true, onWait: (w) => waits.push(w.text) }).then((rel) => { c = true; rel(); });
  await tick(30);
  assert.equal(c, false, 'a second ComfyUI job waits for the first');
  assert.match(waits[0], /Wan is using the GPU|Whisper is using the GPU/);
  relB(); relA(); await pc;
  assert.equal(c, true);
});

test('queue: a job without an estimate never co-runs (old one-at-a-time rule)', async () => {
  const gpu = createGpuScheduler({ pollMs: 5, sleep: fastSleep, vram: { free: async () => 30000 } });
  const rel = await gpu.acquire('a', { label: 'Known', vramGb: 2 });
  let s = false; const p = gpu.acquire('b', { label: 'Unknown' }).then((r) => { s = true; r(); });
  await tick(20); assert.equal(s, false); rel(); await p; assert.equal(s, true);
});

test('queue: the resident 27B is freed only through the guarded unload, and only when the job does not fit', async () => {
  let free = 3 * 1024; const calls = [];
  const llm = { status: async () => (free < 20000 ? 'loaded' : 'unloaded'), freeFor: async (need, o) => { calls.push([need, o.maxWaitMs]); free = 31 * 1024; return { unloaded: true }; }, residentMb: 29 * 1024 };
  const gpu = createGpuScheduler({ pollMs: 5, sleep: fastSleep, vram: { free: async () => free }, llm, marginMb: 1024, llmRetryMs: 0 });
  const texts = [];
  const rel = await gpu.acquire('wan', { label: 'Wan', vramGb: 20, comfy: true, onWait: (w) => texts.push(w.text) });
  rel();
  assert.equal(calls.length, 1); assert.equal(calls[0][0], 21 * 1024); assert.equal(calls[0][1], 0);
  assert.match(texts[0], /needs 20 GB, 3 GB free\. The local chat model holds about 29 GB; it is unloaded when it is idle\./);
});

test('engine: the wait reason and queue position land on the step; estimates come from config/vram-estimates.json', async () => {
  const est = loadVramEstimates();
  assert.equal(est.resolve('editor:regen', 'generate').gb, 20);
  assert.equal(est.resolve('recipe:raw-to-edit', 'listen').engine, 'whisperx');
  assert.equal(est.resolve('nothing', 'x'), null);
  let free = 2048;
  const gpu = createGpuScheduler({ pollMs: 5, sleep: fastSleep, vram: { free: async () => free }, marginMb: 0 });
  const core = createJobsCore({ gpu, estimates: est, retryDelayMs: () => 1 });
  core.define('editor:regen', { steps: [{ name: 'generate', gpu: true, run: async () => 'ok' }] });
  const r = core.start('editor:regen', { clip: 1 });
  await tick(30);
  const j = core.get(r.id);
  assert.equal(j.status, 'waiting-gpu');
  assert.equal(j.priority, 'high');
  assert.match(j.steps[0].detail, /^Waiting: needs 20 GB, 2 GB free/);
  assert.equal(j.steps[0].vramGb, 20);
  free = 30000; await r.promise;
  assert.equal(core.get(r.id).status, 'done');
});

test('resume after a restart: interrupted jobs continue or say plainly why they cannot', async () => {
  const dir = tmp(); const file = path.join(dir, 'jobs.db');
  const c1 = createJobsCore({ file, retryDelayMs: () => 1 });
  let release; const gate = new Promise((r) => { release = r; });
  const steps = [{ name: 'a', run: () => 'A' }, { name: 'b', run: () => gate }];
  c1.define('k', { steps }); c1.define('once', { resume: false, noResumeWhy: 'OpenShorts cannot pick up half way.', steps: [{ name: 'x', run: () => gate }] }); c1.define('gone', { steps: [{ name: 'x', run: () => gate }] });
  const a = c1.start('k', { seed: 7 }); const b = c1.start('once'); const g = c1.start('gone');
  await tick(40);
  c1.close();
  // The app is killed here: a second engine on the same file is the relaunch.
  const c2 = createJobsCore({ file, retryDelayMs: () => 1 });
  assert.equal(c2.get(a.id).status, 'interrupted');
  c2.define('k', { steps: [{ name: 'a', run: () => { throw new Error('a must not run again'); } }, { name: 'b', run: () => 'B' }] });
  c2.define('once', { resume: false, noResumeWhy: 'OpenShorts cannot pick up half way.', steps: [{ name: 'x', run: () => 1 }] });
  const out = c2.autoResume();
  assert.equal(out.find((x) => x.id === a.id).resumed, true);
  assert.match(out.find((x) => x.id === b.id).note, /OpenShorts cannot pick up half way/);
  assert.match(out.find((x) => x.id === g.id).note, /not available any more/);
  for (let i = 0; i < 50 && c2.get(a.id).status !== 'done'; i++) await tick(10);
  const j = c2.get(a.id);
  assert.equal(j.status, 'done'); assert.equal(j.steps[0].out, 'A'); assert.equal(j.result, 'B');
  assert.deepEqual(j.input, { seed: 7 }, 'the stored input (seed included) survives the restart');
  assert.equal(c2.autoResume().length, 0, 'runs once');
  void release; c2.close(); // the old run never wakes (it was 'killed'), so it never writes to the closed store
});

test('resume after a restart: adapted modules that opt in continue the way their Resume button does', () => {
  const core = createJobsCore({});
  const resumed = [];
  core.registerAdapter('faceless', { autoResume: true, resume: (id) => { resumed.push(id); return { ok: true }; }, map: (j) => ({ job: { id: j.id, title: 'F', status: j.status, updatedAt: new Date().toISOString() }, steps: [] }) });
  core.registerAdapter('siq', { map: (j) => ({ job: { id: j.id, title: 'S', status: j.status }, steps: [] }) });
  core.mirror('faceless', [{ id: 'fl-1', status: 'interrupted' }, { id: 'fl-2', status: 'done' }]);
  core.mirror('siq', [{ id: 's-1', status: 'interrupted' }]);
  const out = core.autoResume();
  assert.deepEqual(resumed, ['fl-1']);
  assert.deepEqual(out.map((x) => [x.id, x.resumed]), [['faceless:fl-1', true]]);
});

test('Run again: an engine job starts again with an exact copy of its input', async () => {
  const core = createJobsCore({});
  const seen = [];
  core.define('editor:export', { steps: [{ name: 'render', run: (ctx) => { seen.push(ctx.input); return 'f.mp4'; } }] });
  const r = core.start('editor:export', { project: { name: 'Reel' }, preset: '9x16', seed: 123 }); await r.promise;
  const again = core.rerun(r.id); await again.promise;
  assert.notEqual(again.id, r.id);
  assert.deepEqual(seen[1], seen[0]); assert.notEqual(seen[1], seen[0], 'a copy, not the same object');
  assert.equal(core.get(again.id).rerunOf, r.id);
});

test('preset store: a damaged presets.json is copied first, then the save before it comes back', () => {
  const dir = tmp(), file = path.join(dir, 'presets.json'); let t = 1000;
  const errors = [], real = console.error; console.error = (m) => errors.push(m);
  try {
    const st = createPresetStore({ dataDir: dir, now: () => t++ }).view('studio');
    st.save({ name: 'One', input: { a: 1 } }); st.save({ name: 'Two', input: { a: 2 } });
    const broken = fs.readFileSync(file).subarray(0, -3); fs.writeFileSync(file, broken);
    assert.deepEqual(st.list().map((p) => p.name), ['One'], 'back to the save before the last one');
    const kept = () => fs.readdirSync(dir).filter((n) => n.startsWith('presets.json.damaged-'));
    assert.equal(kept().length, 1); assert.deepEqual(fs.readFileSync(path.join(dir, kept()[0])), broken);
    assert.equal(errors.length, 1); assert.ok(errors[0].includes(kept()[0]));
    assert.deepEqual(st.list().map((p) => p.name), ['One']); assert.equal(kept().length, 1, 'repaired once');
    // No good earlier save either: it starts empty, and the damaged file is still kept.
    fs.writeFileSync(file, '{"v":1}'); fs.writeFileSync(file + '.bak', 'also bad');
    assert.deepEqual(st.list(), []); assert.equal(kept().length, 2); assert.equal(fs.readFileSync(file + '.bak', 'utf8'), 'also bad', 'a damaged file never becomes the backup');
    // A file that cannot be read right now is left alone.
    fs.rmSync(file); fs.mkdirSync(file); assert.throws(() => st.list()); assert.ok(fs.statSync(file).isDirectory());
  } finally { console.error = real; }
});

test('preset store: old preset files migrate once into presets.json with a backup; panels see only their own', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'clips-presets.json'), JSON.stringify({ v: 1, presets: [{ id: 'mine', name: 'Mine', account: 'ACC', settings: { clips: 4 }, builtin: false, updatedAt: 5 }] }));
  fs.writeFileSync(path.join(dir, 'studio-presets-user.json'), JSON.stringify([{ id: 'user-x', name: 'X look', engine: 'image', model: 'a.safetensors', settings: { aspectRatio: '9:16' } }]));
  const st = createPresetStore({ dataDir: dir });
  const info = st.info();
  assert.equal(info.counts.clips, 1); assert.equal(info.counts['studio-effects'], 1);
  assert.ok(fs.existsSync(path.join(dir, 'clips-presets.json.bak-phase6')));
  assert.ok(fs.existsSync(path.join(dir, 'studio-presets-user.json')), 'old files are never deleted');
  assert.deepEqual(st.view('clips').list().map((p) => [p.id, p.meta.account, p.input.clips]), [['mine', 'ACC', 4]], 'what the owner saved on the old Clips page is kept');
  assert.equal(st.view('studio-effects').get('user-x').input.model, 'a.safetensors');
  const s = st.view('studio').save({ name: 'Cabin at dusk', input: { id: 'm', prompt: 'cabin', settings: { seed: 42 } }, seed: 42 });
  assert.ok(s.ok); assert.equal(st.view('studio').list()[0].seed, 42);
  assert.equal(st.view('clips').list().some((p) => p.name === 'Cabin at dusk'), false);
});

test('automation: Creative Studio Run again sends the exact request with the same seed; Save as preset stores it', async () => {
  const dir = tmp(); const store = createPresetStore({ dataDir: dir });
  const rec = { id: 'p1', modelId: 'm1', modelTitle: 'Juggernaut', status: 'success', settings: { seed: 991, steps: 20 }, request: { id: 'm1', prompt: 'a cabin', aspectRatio: '1:1', settings: { seed: 991, steps: 20 }, image: null, video: null } };
  const calls = [];
  const bridge = { record: (id) => (id === 'p1' ? rec : null), generate: async (req) => { calls.push(req); return { ok: true }; } };
  const auto = createAutomation({ store, runners: buildRunners({ modelBridge: bridge }) });
  const r = await auto.rerun({ panel: 'studio', id: 'p1' });
  assert.equal(r.ok, true); assert.equal(r.seed, 991); assert.match(r.note, /seed 991/);
  assert.equal(calls[0].settings.seed, 991); assert.equal(calls[0].prompt, 'a cabin'); assert.equal(calls[0].rerunOf, 'p1'); assert.ok(calls[0].jobId);
  const sp = auto.saveFrom({ panel: 'studio', id: 'p1' }, 'Cabin');
  assert.equal(sp.ok, true); assert.equal(sp.preset.seed, 991);
  const rp = await auto.runPreset('studio', sp.preset.id);
  assert.equal(rp.ok, true); assert.equal(calls[1].settings.seed, 991);
  // A run that LimeSauce closed on is failed in History and runs again the same way.
  bridge.record = () => ({ ...rec, status: 'error', interrupted: true, media: [] });
  assert.equal((await auto.rerun({ panel: 'studio', id: 'p1' })).ok, true);
  assert.equal(calls[2].settings.seed, 991);
  // A picture-to-picture run whose picture was not kept says so instead of running without it.
  bridge.record = () => ({ ...rec, usedImage: true, request: { ...rec.request, image: null } });
  assert.match((await auto.rerun({ panel: 'studio', id: 'p1' })).error, /picture that was not kept/);
  // Sounds and songs are made in Music, never by the picture engine.
  for (const modelId of ['music-sfx', 'music-acestep', 'music-yue2']) {
    bridge.record = () => ({ id: 'p1', modelId, status: 'success', settings: {}, request: { prompt: 'rain', seconds: 5 } });
    assert.match((await auto.rerun({ panel: 'studio', id: 'p1' })).error, /Make it again from Music/, modelId);
  }
  assert.equal(calls.length, 3);
});

test('automation: job-engine jobs map to their panel (Clips sends the same source and settings again)', async () => {
  const core = createJobsCore({});
  const started = [];
  const clipsJobs = { list: () => [{ id: 'c1', source: { kind: 'url', url: 'https://youtu.be/abcdefghijk' }, settings: { clips: 3 }, presetName: 'RISINGDAILY' }], start: (a) => { started.push(a); return { ok: true, job: { id: 'c2' } }; }, startFile: () => ({ ok: false }) };
  core.registerAdapter('clips', { map: (j) => ({ job: { id: j.id, title: 'Clips', status: 'done' }, steps: [] }) });
  core.mirror('clips', clipsJobs.list());
  const auto = createAutomation({ store: createPresetStore({ dataDir: tmp() }), core, runners: buildRunners({ clipsJobs, core }) });
  const r = await auto.rerun({ jobId: 'clips:c1' });
  assert.equal(r.ok, true); assert.equal(r.panel, 'clips-run'); assert.match(r.note, /OpenShorts picks the moments again/);
  assert.deepEqual(started[0], { url: 'https://youtu.be/abcdefghijk', settings: { clips: 3 }, presetName: 'RISINGDAILY' });
  // With the Clips page's own maker the same saved run finds and saves the clips there.
  const asked = [];
  const clipMaker = { captionsFor: () => 'yellow', find: async (o) => { asked.push(['find', o.video, o.count]); if (/gone/.test(o.video)) throw new Error('That video is gone.'); o.onStart('p1'); return { id: 'p1', clips: [{ id: 'a' }] }; }, save: async (o) => { asked.push(['save', o.id, o.clipIds, o.captions]); return []; } };
  const R = buildRunners({ clipsJobs, clipMaker, core })['clips-run'];
  const n = await R.run(R.inputOf('c1').input); assert.equal(n.ok, true); assert.equal(n.id, 'p1'); assert.match(n.note, /on the Clips page/);
  await new Promise((x) => setTimeout(x, 5));
  assert.deepEqual(asked, [['find', 'https://youtu.be/abcdefghijk', 3], ['save', 'p1', ['a'], 'yellow']]); assert.equal(started.length, 1, 'the older maker is not asked');
  assert.deepEqual(await R.run({ source: { kind: 'file', path: 'gone.mp4' } }), { ok: false, error: 'That video is gone.' });
});

test('health: a renamed model file is named with the pages it breaks; a missing one too; never deletes', () => {
  const root = tmp(); const comfy = tmp(); const cfg = tmp(); const studio = path.join(root, '_model_browser');
  fs.mkdirSync(studio, { recursive: true }); fs.mkdirSync(path.join(comfy, 'models', 'vae'), { recursive: true });
  fs.writeFileSync(path.join(root, 'style_lora.safetensors'), Buffer.alloc(1234));
  fs.writeFileSync(path.join(comfy, 'models', 'vae', 'qwen_image_vae.safetensors'), Buffer.alloc(10));
  fs.writeFileSync(path.join(cfg, 'model-presets.json'), JSON.stringify({ models: { 'style_lora.safetensors': { role: 'lora' } }, families: { anima: { label: 'Anima', vae: 'qwen_image_vae.safetensors' } } }));
  fs.writeFileSync(path.join(cfg, 'studio-presets.json'), JSON.stringify({ presets: [{ id: 'look', name: 'Film look', model: 'style_lora.safetensors' }] }));
  fs.writeFileSync(path.join(studio, 'cache.json'), JSON.stringify({ k: { file: 'style_lora.safetensors', size: 1234 } }));
  const P = { MODELS_ROOT: root, COMFY_ROOT: comfy, STUDIO_DIR: studio };
  const rdir = tmp(); fs.mkdirSync(path.join(rdir, 'src', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(rdir, 'src', 'lib', 'modelEngines.ts'), "{ id: 'looks', label: 'Looks', kind: 'image', makes: 'x', usedBy: ['Creative Studio', 'Fireplace'],\n parts: ['style_lora'] },");
  assert.equal(H.checkModels({ P, configDir: cfg, rendererDir: rdir }).status, 'ok');
  fs.renameSync(path.join(root, 'style_lora.safetensors'), path.join(root, 'style_lora_v2.safetensors'));
  const r = H.checkModels({ P, configDir: cfg, rendererDir: rdir });
  assert.equal(r.status, 'bad');
  assert.equal(r.details[0].file, 'style_lora.safetensors');
  assert.deepEqual(r.details[0].renamedTo, ['style_lora_v2.safetensors']);
  assert.match(r.details[0].text, /style_lora\.safetensors is missing \(a file of the same size is on disk as style_lora_v2\.safetensors: renamed\?\)\. Needed by: Figgsfield, Effects: Film look, Models, Fireplace\./);
  assert.ok(fs.existsSync(path.join(root, 'style_lora_v2.safetensors')), 'the check only reads');
});

test('health: Fix buttons only start things (our ComfyUI, start-services -Only) or open a page', async () => {
  const calls = [], started = [];
  const engine = { look: (o) => (started.length ? Promise.resolve({ state: 'ours' }) : require('../comfy-start.cjs').look(o)), startComfy: async () => { started.push(1); return { ok: true, ready: false }; } };
  const exec = async (file, args) => { calls.push([path.basename(file), ...args]); return { code: 0, stdout: file.includes('hermes') || args[0] === 'gateway' ? 'Gateway process running (PID: 1)' : 'comfyui started (1)', stderr: '' }; };
  const fetchImpl = async (u) => { if (u.startsWith(require('../comfy-address.cjs').BASE) || /4007/.test(u)) throw new Error('down'); return { status: 200, ok: true }; };
  const ps1 = path.join(tmp(), 'start-services.ps1'); fs.writeFileSync(ps1, '#');
  const hc = H.createHealthCheck({ P: { MODELS_ROOT: tmp(), COMFY_ROOT: tmp() }, configDir: tmp(), rendererDir: tmp(), fetchImpl, exec, engine, startServicesPs1: ps1, hermesBin: 'hermes', services: ['router', 'llm', 'gateway', 'postiz'], sleep: async () => {}, ollama: { base: 'http://127.0.0.1:11434', models: async () => [{ name: 'q:27b', tools: true }], loaded: async () => [] }, nvidiaImpl: async () => ({ totalMb: 32607, usedMb: 6000, freeMb: 26607, util: 3 }), diskImpl: (d) => (d.startsWith('D') ? 10 : 200) });
  const r = await hc.run();
  const by = Object.fromEntries(r.items.map((i) => [i.id, i]));
  assert.deepEqual([by.comfyui.status, by.comfyui.state], ['ok', 'resting'], 'off is not broken: it starts by itself'); assert.equal(by.comfyui.fix.only, 'comfy');
  assert.equal(by.postiz.fix.only, 'wsl'); assert.equal(by.gateway.status, 'ok'); assert.equal(by.chat.status, 'ok');
  assert.equal(by['disk-d'].status, 'bad'); assert.match(by['disk-d'].text, /^10 GB free\. New videos will not fit/); assert.match(by['disk-d'].tech, /under 15 GB/);
  for (const i of r.items) assert.ok(i.name && i.text && ['ok', 'warn', 'bad'].includes(i.status), i.id);
  const f = await hc.fix('comfyui');
  assert.equal(f.ok, true);
  assert.deepEqual([started.length, calls.some((c) => c.includes('comfy'))], [1, false], 'our own starter, not start-services.ps1');
  await hc.fix('postiz');
  assert.deepEqual(calls.find((c) => c[0] === 'powershell.exe').slice(-2), ['-Only', 'wsl']);
  assert.equal(calls.some((c) => c.some((a) => /remove|delete|stop|kill/i.test(String(a)))), false);
});

test('projects: only real runs make projects; every project type has a runnable next step', () => {
  assert.equal(isRealRun({ proof: true }), false); assert.equal(isRealRun({}, { CC_PROOF: '1' }), false); assert.equal(isRealRun({}, {}), true);
  const dir = tmp(); const pj = createProjects({ dataDir: dir });
  assert.equal(pj.forRecipeStart({ recipe: 'long-to-shorts', input: { video: 'https://youtu.be/NiKtZgImdlY' }, jobId: 'j1', title: 'x', env: { CC_PROOF: '1' } }).skipped, true);
  assert.equal(pj.list().length, 0);
  const song = path.join(dir, 'song.mp3'); fs.writeFileSync(song, 'x');
  const pic = path.join(dir, 'face.png'); fs.writeFileSync(pic, 'x');
  const mk = (title, kind, patch = {}) => { const p = pj.create({ title, kind }).project; pj.attach(p.id, patch); return pj.get(p.id); };
  const cases = {
    song: mk('Sam - Night', 'song', { assets: [{ file: song, kind: 'song' }] }),
    fireplace: mk('Cabin', 'fireplace', { refs: ['oneshot:fo-1'] }),
    clips: mk('Archive', 'clips', { refs: ['url:aaaaBBBB_01'] }),
    faceless: mk('Hey beat', 'faceless', { refs: ['outlier:-qhEzxlBBMA'] }),
    character: mk('Nova', 'character', { assets: [{ file: pic, kind: 'image' }] }),
  };
  const want = { song: ['release-song', 'song'], fireplace: ['fireplace-video', 'oneshotId'], clips: ['long-to-shorts', 'video'], character: ['character-reel', 'image'] };
  // A video series kept from before has no recipe any more: its next step is a page that exists, never a dead recipe.
  assert.equal(cases.faceless.next.kind, 'page'); assert.equal(cases.faceless.next.page, 'home'); assert.equal(cases.faceless.kindLabel, 'Video series');
  delete cases.faceless;
  for (const [k, p] of Object.entries(cases)) {
    assert.equal(p.next.kind, 'recipe', k); assert.equal(p.next.label, 'Run next step', k);
    assert.equal(p.next.recipe, want[k][0], k); assert.ok(p.next.input[want[k][1]], `${k} input has ${want[k][1]}`);
    assert.equal(p.next.input.projectId, p.id, k);
  }
  assert.equal(cases.character.next.input.character, 'Nova');
});

test('health: without a personal pack only what the app needs is checked', async () => {
  const fetchImpl = async () => ({ status: 200, ok: true });
  const hc = H.createHealthCheck({ P: { MODELS_ROOT: tmp(), COMFY_ROOT: tmp() }, configDir: tmp(), rendererDir: tmp(), fetchImpl, exec: async () => ({ code: 0, stdout: '', stderr: '' }), services: [], nvidiaImpl: async () => null, diskImpl: () => 100 });
  const ids = (await hc.run()).items.map((i) => i.id);
  for (const id of H.PERSONAL_SERVICES) assert.ok(!ids.includes(id), id);
  assert.ok(ids.includes('comfyui') && ids.includes('studioiq'));
});

test('health: the gateway line does not claim messages arrive when phone updates fail', async () => {
  const H = require('../health-check.cjs'); let sent = null, trouble = { text: 'Discord does not let the bot post in the channel for Failed updates.' };
  const hc = H.createHealthCheck({ P: { MODELS_ROOT: tmp(), COMFY_ROOT: tmp() }, configDir: tmp(), rendererDir: tmp(), fetchImpl: async () => { throw new Error('down'); }, exec: async () => ({ code: 0, stdout: 'Gateway process running (PID: 1)', stderr: '' }), hermesBin: 'hermes', phoneTrouble: () => trouble, lastPhone: () => sent, services: ['gateway'], nvidiaImpl: async () => ({ totalMb: 1, usedMb: 0, freeMb: 1, util: 0 }), diskImpl: () => ({ freeGb: 100, totalGb: 200 }) });
  const line = async () => (await hc.run()).items.find((i) => i.id === 'gateway');
  let g = await line(); assert.equal(g.status, 'warn'); assert.match(g.text, /^Messages do not reach your phone\. Discord does not let/);
  trouble = null; g = await line(); assert.equal(g.status, 'ok'); assert.equal(g.text, 'Ready. No message sent yet.'); assert.match(g.tech, /process 1/);
  sent = { ok: true }; assert.equal((await line()).text, 'Ready. The last message arrived.');
});

const bare = (P, more = {}) => H.createHealthCheck({ P: { MODELS_ROOT: tmp(), COMFY_ROOT: tmp(), ...P }, configDir: path.join(__dirname, '..', 'config'), rendererDir: tmp(), fetchImpl: async () => { throw new Error('down'); }, services: [], nvidiaImpl: async () => null, diskImpl: () => 100, ...more });
const lines = async (hc) => Object.fromEntries((await hc.run()).items.map((i) => [i.id, i]));

test('health: a new PC is told what is not there yet, not that things are broken', async () => {
  const by = await lines(bare({ COMFY_PYTHON: path.join(tmp(), 'python.exe'), AGENT_APPS: tmp() }));
  assert.equal(by.models.status, 'warn'); assert.equal(by.models.text, 'None on this PC yet.'); assert.equal(by.models.fix.label, 'Get models'); assert.deepEqual(by.models.details, []);
  assert.equal(by.comfyui.status, 'warn'); assert.equal(by.comfyui.state, 'missing'); assert.equal(by.comfyui.fix.page, 'setup'); assert.match(by.comfyui.text, /Not on this PC yet/);
  assert.equal(by.openshorts, undefined, 'the setup check covers it');
});

test('health: a support file an installed model needs is missing; a model that was never here is not', () => {
  const root = tmp(), cfg = tmp();
  fs.writeFileSync(path.join(root, 'a.safetensors'), 'x');
  fs.writeFileSync(path.join(cfg, 'model-presets.json'), JSON.stringify({ models: { 'a.safetensors': { family: 'one' }, 'never.safetensors': { family: 'two' } }, families: { one: { label: 'One', vae: 'one_vae.safetensors' }, two: { label: 'Two', vae: 'two_vae.safetensors' } } }));
  const r = H.checkModels({ P: { MODELS_ROOT: root, COMFY_ROOT: tmp() }, configDir: cfg, rendererDir: tmp() });
  assert.deepEqual(r.details.map((d) => d.file), ['one_vae.safetensors']);
  fs.writeFileSync(path.join(root, 'one_vae.safetensors'), 'x');
  const ok = H.checkModels({ P: { MODELS_ROOT: root, COMFY_ROOT: tmp() }, configDir: cfg, rendererDir: tmp() });
  assert.equal(ok.status, 'ok'); assert.match(ok.tech, /Engines were not checked\.$/);
});

test('health: an error answer is not fine; OpenShorts gets a Start button only when its starter is here; every drive in use is read', async () => {
  const apps = tmp(); fs.mkdirSync(path.join(apps, 'openshorts')); fs.writeFileSync(path.join(apps, 'openshorts', 'launch-local.py'), '');
  let by = await lines(bare({ AGENT_APPS: apps }, { fetchImpl: async () => ({ status: 500, ok: false, json: async () => ({}) }) }));
  assert.equal(by.studioiq.status, 'bad'); assert.equal(by.studioiq.text, 'It is on, but it answers with an error.'); assert.match(by.studioiq.tech, /answer 500/);
  by = await lines(bare({ AGENT_APPS: apps, DATA_DIR: 'q:/data' }, { startServicesPs1: path.join(apps, 'none.ps1') }));
  assert.equal(by.openshorts.state, 'missing', 'it cannot start by itself here, so nothing promises that'); assert.equal(by.openshorts.fix, null); assert.ok(by['disk-q']);
});
