'use strict';
require('./fixtures/mapped-vault.cjs');
// Kits (kits-core.cjs) and the character sheet graph (character-sheet.cjs).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createKits, todosOf } = require('../kits-core.cjs');
const { panelGraph, panelsFor, waitForEmptyQueue, outputFiles } = require('../character-sheet.cjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kits-'));
test('kits start empty (no seeded kits)', () => {
  const dir = tmp(); const kits = createKits({ dataDir: dir });
  assert.deepEqual(kits.list(), []); assert.equal(fs.existsSync(path.join(dir, 'kits.json')), false);
  assert.equal(kits.create({ name: '  ' }).ok, false);
});

test('character sheet needs a person or an output folder, and a face', async () => {
  const { makeCharacterSheet } = require('../character-sheet.cjs');
  await assert.rejects(makeCharacterSheet({ face: 'x.png', comfyRoot: 'c', python: 'p' }), /person or an output folder/);
  await assert.rejects(makeCharacterSheet({ outDir: tmp(), face: path.join(tmp(), 'missing.png'), comfyRoot: 'c', python: 'p' }), /Pick a face photo/);
});

test('create, save, add a file, todos and README', () => {
  const dir = tmp(); const kits = createKits({ dataDir: dir });
  const c = kits.create({ name: 'Test Artist', kind: 'artist' });
  assert.ok(c.ok); assert.equal(c.kit.id, 'test-artist');
  assert.ok(fs.existsSync(path.join(dir, 'kits.json')));
  for (const sub of ['faces', 'character-sheet', 'brand', 'style-refs']) assert.ok(fs.existsSync(path.join(dir, 'kits', 'test-artist', sub)), sub);
  // a fresh kit is all TODO
  const t0 = c.kit.todo.map((t) => t.where);
  for (const w of ['faces', 'characterSheet', 'brand.colors', 'voice.kokoro', 'backstory', 'defaults.postAccount']) assert.ok(t0.includes(w), w);
  const s = kits.save('test-artist', { voice: { kokoro: 'am_adam' }, brand: { colors: [{ hex: '#f3e6c8', use: 'text' }, { hex: 'red' }] }, defaults: { postAccount: 'samrivera' } });
  assert.equal(s.kit.voice.kokoro, 'am_adam'); assert.deepEqual(s.kit.brand.colors, [{ hex: '#F3E6C8', use: 'text' }]);
  assert.ok(!s.kit.todo.some((t) => t.where === 'voice.kokoro'));
  const img = path.join(dir, 'face src.png'); fs.writeFileSync(img, 'png');
  const a = kits.addFile('test-artist', 'face', img);
  assert.ok(a.ok); assert.equal(a.rel, 'faces/face-src.png'); assert.equal(a.kit.files.faces.length, 1);
  assert.ok(fs.existsSync(img), 'the original is never moved');
  assert.equal(kits.addFile('test-artist', 'face', path.join(dir, 'x.txt')).ok, false);
  const readme = fs.readFileSync(path.join(dir, 'kits', 'test-artist', 'README.md'), 'utf8');
  assert.match(readme, /# Person: Test Artist/); assert.doesNotMatch(readme, /Mission Control|Fireplace|this kit/i); assert.match(readme, /faces\/face-src\.png/); assert.match(readme, /Kokoro voice: am_adam/);
  assert.ok(!readme.includes('\u2014'), 'no em dashes');
  const job = kits.jobText('test-artist');
  assert.match(job, /Folder: .*kits\/test-artist/); assert.match(job, /Uses: skills brandkit, obsidian/);
  assert.deepEqual(kits.recipeInput('test-artist', 'long-to-shorts'), { kitId: 'test-artist', account: 'samrivera' });
  assert.equal(kits.list().length, 1); assert.equal(kits.list()[0].faces, 1);
  const r = kits.removeFile('test-artist', 'faces/face-src.png');
  assert.equal(r.kit.faces.length, 0); assert.ok(fs.existsSync(path.join(dir, 'kits', 'test-artist', 'faces', 'face-src.png')), 'unlisted, not deleted');
  assert.equal(kits.get('../etc'), null);
});

test('character sheet graph: five panels, face as image_1 (dotted autogrow key), official edit settings', () => {
  const ps = panelsFor();
  assert.deepEqual(ps.map((p) => p.id), ['front', 'three-quarter', 'side', 'outfit-1', 'outfit-2']);
  for (const p of ps) assert.match(p.prompt, /same person from <image1>/);
  assert.match(ps[2].prompt, /profile/); assert.match(ps[3].prompt, /full body/);
  assert.match(panelsFor(['a red coat'])[3].prompt, /a red coat/);
  const g = panelGraph({ faceName: 'kit_x_face.png', prompt: ps[0].prompt, seed: 7 });
  assert.deepEqual(g[6].inputs['images.image_1'], ['4', 0]); assert.equal(g[6].inputs.images, undefined);
  assert.equal(g[6].class_type, 'TextEncodeQwenImage21');
  assert.equal(g[1].inputs.unet_name, 'qwen_image_21_bf16.safetensors'); assert.equal(g[2].inputs.type, 'qwen_image');
  assert.equal(g[3].inputs.vae_name, 'qwen_image_2.1_vae_bf16.safetensors');
  assert.deepEqual([g[7].inputs.steps, g[7].inputs.cfg, g[7].inputs.sampler_name, g[7].inputs.scheduler, g[7].inputs.seed], [25, 1, 'euler', 'simple', 7]);
  assert.deepEqual(g[7].inputs.latent_image, ['6', 2]);
  assert.deepEqual(outputFiles({ outputs: { 9: { images: [{ filename: 'a.png', subfolder: '', type: 'output' }, { filename: 't.png', type: 'temp' }] } } }, 'D:/out').map((f) => f.replace(/\\/g, '/')), ['D:/out/a.png']);
});

test('GPU wait: waits on another session, never cancels, skips after the limit', async () => {
  let t = 0; const logs = [];
  const busy = { queue_running: [[1, 'p', {}, { client_id: 'claude-jobs' }]], queue_pending: [] };
  const calls = [];
  const fetchImpl = async (url, o) => { calls.push([url, o && o.method]); return { ok: true, json: async () => busy }; };
  await assert.rejects(waitForEmptyQueue({ base: 'http://x', fetchImpl, maxMs: 60000, pollMs: 1, log: (m) => logs.push(m), now: () => t, sleep: async () => { t += 20000; } }), (e) => e.skipped && /busy for 1 minutes \(claude-jobs\)/.test(e.message));
  assert.ok(calls.every(([u, m]) => u.endsWith('/queue') && !m), 'only GET /queue, no interrupt or delete');
  assert.match(logs[0], /claude-jobs is running/);
  let n = 0;
  const f2 = async (u) => ({ ok: true, json: async () => (String(u).startsWith('http://x') && ++n < 3 ? busy : { queue_running: [], queue_pending: [] }) });
  const r = await waitForEmptyQueue({ base: 'http://x', fetchImpl: f2, pollMs: 1, sleep: async () => {} });
  assert.ok(r.waitedMs >= 0); assert.equal(n, 3);
});

test('todosOf counts a TODO colour note and skips defaults that do not apply', () => {
  const k = { faces: ['f.png'], characterSheet: { sheet: 's.png' }, brand: { colors: [{ hex: '#FFF', note: 'TODO: confirm' }], fonts: ['Inter'], logo: 'brand/l.png' }, styleRefs: ['x'], motionNote: 'm', voice: { kokoro: 'a', tone: 'c' }, backstory: 'b', findings: 'f', defaults: { clipsStyle: 's', fireplaceArtist: null, fireplaceScene: null, studioModel: 'm', studioLora: 'l', postAccount: 'p' } };
  assert.deepEqual(todosOf(k).map((t) => t.where), ['brand.colors.0']);
});

test('recipes read the chosen kit: kit fills account and style, typed input wins, a missing kit is refused', () => {
  const dir = tmp(); const kits = createKits({ dataDir: dir });
  kits.create({ name: 'Proof Account', kind: 'account' });
  kits.save('proof-account', { defaults: { postAccount: 'risingdaily', clipsStyle: 'music-promo' }, voice: { kokoro: 'am_adam' } });
  const { createRecipes } = require('../recipes.cjs');
  const core = { define() {}, start: () => ({ ok: true, id: 'j' }), list: () => [] };
  const r = createRecipes({ core, dataDir: dir, outRoot: dir, kits });
  const a = r.normalize('long-to-shorts', { video: 'https://example.com/v', kitId: 'proof-account' });
  assert.equal(a.input.account, 'risingdaily'); assert.equal(a.input.style, 'music-promo'); assert.equal(a.input.kitId, 'proof-account');
  const b = r.normalize('long-to-shorts', { video: 'https://example.com/v', kitId: 'proof-account', account: 'samrivera' });
  assert.equal(b.input.account, 'samrivera');
  assert.match(r.normalize('long-to-shorts', { video: 'https://example.com/v', kitId: 'gone' }).error, /person is not there/);
  assert.equal(r.normalize('long-to-shorts', { video: 'https://example.com/v' }).input.kitId, undefined);
});

test('kit vault note: written through the vault guard into the agent area only, rewritten on save', () => {
  const dir = tmp(); const vault = tmp();
  const { createVaultGuard } = require('../vault-guard.cjs');
  const guard = createVaultGuard({ vaultRoot: vault }), AGENTS = require('../vault-layout.cjs').names().agents;
  const kits = createKits({ dataDir: dir, vaultGuard: guard });
  const c = kits.create({ name: 'Proof Artist', kind: 'artist' });
  const f = path.join(vault, AGENTS, 'Kits', 'Proof Artist.md');
  assert.ok(fs.existsSync(f));
  const t = fs.readFileSync(f, 'utf8');
  assert.match(t, /type: "kit"/); assert.match(t, /Folder: `.*kits\/proof-artist`/); assert.ok(!t.includes('\u2014'));
  assert.equal(kits.get(c.kit.id).links.kitNote, AGENTS + '/Kits/Proof Artist.md');
  kits.save(c.kit.id, { voice: { tone: 'warm and short' } });
  assert.match(fs.readFileSync(f, 'utf8'), /Voice: warm and short/);
  // a guard that refuses never blocks the kit
  const refusing = { writeFileSync: () => { throw Object.assign(new Error('Refused'), { code: 'VAULT_REFUSED' }); } };
  const k2 = createKits({ dataDir: tmp(), vaultGuard: refusing }).create({ name: 'X' });
  assert.ok(k2.ok);
  assert.deepEqual(fs.readdirSync(vault).sort(), [AGENTS], 'nothing written outside the agent area');
});

test('cc:kits and its neighbours: every reply can be sent to a page, and the every-side button gives back its job id', async () => {
  const dir = tmp(), handlers = {}, sheetModule = require('../character-sheet.cjs'), real = sheetModule.makeCharacterSheet;
  let fail; sheetModule.makeCharacterSheet = () => new Promise((_ok, no) => { fail = no; });
  const core = require('../jobs-core.cjs').createJobsCore({ sleep: async () => {} });
  try {
    const kits = createKits({ dataDir: dir }), kitId = kits.create({ name: 'Ada' }).kit.id;
    const assets = require('../assets-core.cjs').createAssets({ dataDir: dir, sources: {}, exec: async () => '{}' });
    const made = require('../workhorse-ipc.cjs').registerWorkhorseIpc({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, isLocked: () => false, lockedReply: () => ({ ok: false, locked: true }), dataDir: dir, recipesOutRoot: path.join(dir, 'out'), jobsCore: core, kits, assets, shell: { openPath() {} } });
    // structuredClone refuses what Electron refuses: a promise or a function anywhere in the reply.
    const call = async (ch, ...a) => { const r = await handlers[ch]({}, ...a); try { return structuredClone(r); } catch (e) { throw new Error(ch + ' ' + a[0] + ': ' + e.message); } };
    assert.match((await call('cc:kits', 'sheet', kitId)).error, /Add a face photo first/);
    const face = path.join(dir, 'me.png'); fs.writeFileSync(face, 'x');
    assert.equal((await call('cc:kits', 'addFile', kitId, 'face', [face])).ok, true);
    const r = await call('cc:kits', 'sheet', kitId);
    assert.equal(r.ok, true); assert.equal(core.list().find((j) => j.id === r.id).input.kitId, kitId, 'the page can follow this job');
    assert.equal('promise' in r, false);
    for (const op of ['list', 'get', 'jobText', 'reveal']) assert.equal((await call('cc:kits', op, kitId)).ok, true, op);
    assert.equal((await call('cc:kits', 'image', kitId, kits.get(kitId).files.faces[0])).ok, true);
    assert.equal((await call('cc:kits', 'recipeInput', kitId, 'long-to-shorts')).ok, true);
    assert.equal((await call('cc:kits', 'save', kitId, { backstory: 'True.' })).ok, true);
    const p = await call('cc:projects', 'create', { title: 'One', kind: 'song' }); assert.equal(p.ok, true, p.error);
    for (const a of [['cc:projects', 'list'], ['cc:projects', 'get', p.project.id], ['cc:projects', 'attach', p.project.id, { assets: [face] }], ['cc:recipes', 'list'], ['cc:recipes', 'reviews'], ['cc:capabilities', 'list'], ['cc:assets', 'list']]) assert.equal((await call(...a)).ok, true, a.join(' '));
    // Any other tool that starts a job through the registry is covered as well.
    made.capabilities.register('recipe.run', () => ({ ok: true, id: 'j', promise: Promise.reject(new Error('later')) }));
    assert.deepEqual(await call('cc:recipes', 'start', 'long-to-shorts', { video: 'https://example.com/v' }), { ok: true, id: 'j' });
    // A job that fails later is a failed job, not a crash of the app.
    fail(new Error('no card')); for (let i = 0; i < 200 && core.list().find((j) => j.id === r.id).status !== 'error'; i++) await new Promise((k) => setTimeout(k, 5));
    assert.equal(core.list().find((j) => j.id === r.id).status, 'error');
  } finally { sheetModule.makeCharacterSheet = real; if (core.close) core.close(); }
});
