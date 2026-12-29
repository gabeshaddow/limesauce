'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const { createModelInbox, readHeader, kindOf } = require('../model-inbox.cjs');

const STYLE = ['lora_unet_down_blocks_0.lora_down.weight'], MODEL = ['model.diffusion_model.input_blocks.0.weight'], CHAT = ['model.layers.0.self_attn.q_proj.weight'];
function file(keys, bytes = 64) {
  const j = {}; let at = 0;
  for (const k of keys) { j[k] = { dtype: 'U8', shape: [bytes], data_offsets: [at, at + bytes] }; at += bytes; }
  const h = Buffer.from(JSON.stringify(j)), n = Buffer.alloc(8); n.writeBigUInt64LE(BigInt(h.length));
  return Buffer.concat([n, h, crypto.randomBytes(at)]);
}
function setup(over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-inbox-')), dl = path.join(dir, 'Downloads'), root = path.join(dir, 'models');
  fs.mkdirSync(dl); fs.mkdirSync(root);
  const calls = { register: [], remember: [], enrich: [] };
  const box = createModelInbox({
    settleMs: 0, retryMs: 1, log: () => {}, dirs: [dl], modelsRoot: root, stateFile: path.join(dir, 'data', 'model-inbox.json'),
    place: async (name) => { const dest = path.join(root, name); return { dest, have: fs.existsSync(dest) }; },
    register: (...a) => calls.register.push(a), remember: (...a) => calls.remember.push(a), enrich: async (a) => { calls.enrich.push(a); },
    lookup: async () => ({ id: 7, modelId: 3, name: 'v1', baseModel: 'SDXL 1.0', model: { name: 'Ink', type: 'LORA' } }), ...over,
  });
  return { dir, dl, root, box, calls };
}

test('finds finished models and styles, and nothing else', () => {
  const { dl, box } = setup();
  fs.writeFileSync(path.join(dl, 'ink.safetensors'), file(STYLE));
  fs.writeFileSync(path.join(dl, 'real.safetensors'), file(MODEL));
  fs.writeFileSync(path.join(dl, 'chat.safetensors'), file(CHAT));
  fs.writeFileSync(path.join(dl, 'half.safetensors'), file(MODEL).subarray(0, -10));
  fs.writeFileSync(path.join(dl, 'page.safetensors'), '<html>sign in</html>');
  fs.writeFileSync(path.join(dl, 'old.ckpt'), 'x');
  assert.deepEqual(box.scan().map((f) => [f.name, f.kind]), [['ink.safetensors', 'style'], ['real.safetensors', 'model']]);
  fs.writeFileSync(path.join(dl, 'half.safetensors'), file(MODEL));
  assert.equal(box.scan().length, 3, 'a download that finished later is found');
});

test('one click moves it in, looks it up by checksum and clears it from the list', async () => {
  const { dl, root, box, calls } = setup(), body = file(STYLE);
  fs.writeFileSync(path.join(dl, 'ink.safetensors'), body);
  const r = box.bringIn(box.scan()[0].id);
  assert.ok(r.ok); assert.doesNotThrow(() => structuredClone(r)); assert.equal(r.job.path, undefined);
  await box.wait();
  assert.deepEqual(fs.readFileSync(path.join(root, 'ink.safetensors')), body);
  assert.equal(fs.existsSync(path.join(dl, 'ink.safetensors')), false);
  assert.equal(calls.register[0][1], crypto.createHash('sha256').update(body).digest('hex'));
  assert.equal(calls.register[0][3].type, 'LORA'); assert.equal(calls.enrich.length, 1);
  assert.equal(box.list().jobs[0].state, 'done'); assert.deepEqual(box.list().found, []);
});

const otherDrive = () => { throw Object.assign(new Error('cross-device'), { code: 'EXDEV' }); };
test('from another drive: copied, read back, then taken out of Downloads', async () => {
  const { dl, root, box } = setup({ move: otherDrive }), body = file(MODEL, 200000);
  fs.writeFileSync(path.join(dl, 'real.safetensors'), body);
  box.bringIn(box.scan()[0].id); await box.wait();
  assert.deepEqual(fs.readFileSync(path.join(root, 'real.safetensors')), body);
  assert.deepEqual(fs.readdirSync(dl), []); assert.deepEqual(fs.readdirSync(root), ['real.safetensors']);
});
test('a full drive leaves the file where it was', async () => {
  const { dl, root, box } = setup({ move: otherDrive, freeBytes: () => 10 });
  fs.writeFileSync(path.join(dl, 'real.safetensors'), file(MODEL));
  box.bringIn(box.scan()[0].id); await box.wait();
  assert.match(box.list().jobs[0].error, /Not enough free space/);
  assert.deepEqual(fs.readdirSync(dl), ['real.safetensors']); assert.deepEqual(fs.readdirSync(root), []);
});

test('Civitai down or not knowing the file still brings it in, and says so', async () => {
  for (const [lookup, says] of [[async () => { throw new Error('offline'); }, /did not answer/], [async () => null, /does not know/]]) {
    const { dl, root, box, calls } = setup({ lookup });
    fs.writeFileSync(path.join(dl, 'ink.safetensors'), file(STYLE));
    box.bringIn(box.scan()[0].id); await box.wait();
    assert.match(box.list().jobs[0].note, says); assert.equal(calls.remember.length, 1); assert.equal(calls.register.length, 0);
    assert.ok(fs.existsSync(path.join(root, 'ink.safetensors')));
  }
});
test('a helper file and one you already have stay in Downloads', async () => {
  const a = setup({ lookup: async () => ({ id: 1, model: { type: 'VAE' } }) });
  fs.writeFileSync(path.join(a.dl, 'x.safetensors'), file(MODEL));
  a.box.bringIn(a.box.scan()[0].id); await a.box.wait();
  assert.match(a.box.list().jobs[0].error, /helper file/); assert.ok(fs.existsSync(path.join(a.dl, 'x.safetensors')));
  const b = setup({ place: async () => ({ dest: 'other.safetensors', have: true }) });
  fs.writeFileSync(path.join(b.dl, 'x (1).safetensors'), file(STYLE));
  b.box.bringIn(b.box.scan()[0].id); await b.box.wait();
  assert.match(b.box.list().jobs[0].note, /already have/); assert.ok(fs.existsSync(path.join(b.dl, 'x (1).safetensors'))); assert.deepEqual(b.box.scan(), []);
});
test('Not now is remembered, and only a listed file can be moved', () => {
  const { dir, dl, box } = setup();
  fs.writeFileSync(path.join(dl, 'ink.safetensors'), file(STYLE)); fs.writeFileSync(path.join(dir, 'secret.safetensors'), file(STYLE));
  assert.equal(box.bringIn(path.join(dir, 'secret.safetensors')).ok, false);
  box.notNow(box.scan()[0].id); assert.deepEqual(box.scan(), []);
  assert.ok(fs.existsSync(path.join(dl, 'ink.safetensors')));
});
test('a silly header size is refused', () => {
  const { dl } = setup(), f = path.join(dl, 'a.safetensors'), b = Buffer.alloc(100); b.writeBigUInt64LE(2n ** 60n);
  fs.writeFileSync(f, b); assert.equal(readHeader(f), null);
});

const put = (d, n, b) => fs.writeFileSync(path.join(d, n), b);
test('a file swapped under the same name is never deleted or filed as the old one', async () => {
  const fresh = file(STYLE, 90), old = file(STYLE);
  const a = setup({ lookup: async () => { put(a.dl, 'ink.safetensors', fresh); return null; } });
  put(a.dl, 'ink.safetensors', old); a.box.bringIn(a.box.scan()[0].id); await a.box.wait();
  assert.match(a.box.list().jobs[0].error, /changed while/); assert.deepEqual(fs.readdirSync(a.root), []); assert.deepEqual(fs.readFileSync(path.join(a.dl, 'ink.safetensors')), fresh);
  // Swapped inside the move itself: it goes back.
  let n = 0;
  const b = setup({ move: (from, to) => { if (!n++) fs.writeFileSync(from, fresh); fs.renameSync(from, to); } });
  put(b.dl, 'ink.safetensors', old); b.box.bringIn(b.box.scan()[0].id); await b.box.wait();
  assert.match(b.box.list().jobs[0].error, /changed while/); assert.deepEqual(fs.readdirSync(b.root), []); assert.deepEqual(fs.readFileSync(path.join(b.dl, 'ink.safetensors')), fresh);
  // From another drive, swapped once the copy is there: the checked copy is kept, the new file stays in Downloads.
  const c = setup({ move: otherDrive }), rename = fs.renameSync;
  put(c.dl, 'ink.safetensors', old); const id = c.box.scan()[0].id;
  fs.renameSync = (from, to) => { rename(from, to); if (/\.part$/.test(from)) put(c.dl, 'ink.safetensors', fresh); };
  try { c.box.bringIn(id); await c.box.wait(); } finally { fs.renameSync = rename; }
  assert.match(c.box.list().jobs[0].note, /left alone/); assert.deepEqual(fs.readFileSync(path.join(c.root, 'ink.safetensors')), old); assert.deepEqual(fs.readFileSync(path.join(c.dl, 'ink.safetensors')), fresh);
});
test('once it is in the library it is never called "not moved"', async () => {
  let told = 0;
  const { dl, root, box } = setup({ onChanged: () => { told++; }, register: () => { throw Object.assign(new Error('x'), { code: 'EPERM' }); } });
  put(dl, 'ink.safetensors', file(STYLE)); box.bringIn(box.scan()[0].id); await box.wait();
  const j = box.list().jobs[0]; assert.equal(j.state, 'done'); assert.match(j.note, /details could not be saved/); assert.ok(told > 0); assert.deepEqual(fs.readdirSync(root), ['ink.safetensors']);
});
test('the page never gets a folder name, not even in an error', async () => {
  const { dir, dl, box } = setup({ lookup: async () => { fs.rmSync(path.join(dl, 'ink.safetensors')); return null; } });
  put(dl, 'ink.safetensors', file(STYLE)); const found = box.scan(); box.bringIn(found[0].id); await box.wait();
  assert.match(box.list().jobs[0].error, /not in Downloads any more/);
  assert.equal(JSON.stringify([found, box.list()]).toLowerCase().includes(path.basename(dir).toLowerCase()), false);
});
test('the real library rules: a second download with another name is seen as the same model', async () => {
  const { createCivitaiStore } = require('../civitai-store.cjs');
  const { dir, dl, root } = setup(), body = file(STYLE);
  const store = createCivitaiStore({ modelsRoot: root, browserDir: path.join(dir, 'browser'), fetchImpl: async () => ({ status: 404, ok: false }) });
  const box = createModelInbox({ dirs: [dl], modelsRoot: root, stateFile: path.join(dir, 'data', 'i.json'), settleMs: 0, log: () => {}, ...store.intake });
  put(root, 'ink.safetensors', body); put(dl, 'ink (1).safetensors', body);
  box.bringIn(box.scan()[0].id); await box.wait();
  assert.match(box.list().jobs[0].note, /already have/); assert.deepEqual(fs.readdirSync(root), ['ink.safetensors']); assert.deepEqual(box.scan(), []);
});
test('a name taken while looking is never written over', async () => {
  const other = file(STYLE, 70); let n = 0;
  const { dl, root, box } = setup({ place: async (name) => { if (!n++) { put(root, 'ink.7.safetensors', other); return { dest: path.join(root, 'ink.7.safetensors'), have: false }; } return { dest: path.join(root, 'ink.8.safetensors'), have: false }; } });
  put(dl, 'ink.safetensors', file(STYLE)); box.bringIn(box.scan()[0].id); await box.wait();
  assert.deepEqual(fs.readFileSync(path.join(root, 'ink.7.safetensors')), other); assert.ok(fs.existsSync(path.join(root, 'ink.8.safetensors')));
});
test('many at once: one runs at a time and every waiting one is listed', async () => {
  let now = 0, most = 0;
  const { dl, root, box } = setup({ lookup: async () => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 2)); now--; return null; } });
  for (let i = 0; i < 12; i++) put(dl, `s${i}.safetensors`, file(STYLE));
  for (const f of box.scan()) box.bringIn(f.id);
  assert.equal(box.list().jobs.length, 12); await box.wait();
  assert.equal(most, 1); assert.equal(fs.readdirSync(root).length, 12); assert.equal(box.list().jobs.length, 10);
});
test('a download that is still running is not offered, and helper files are not models', () => {
  const { dl, box } = setup({ settleMs: 5000 }), old = new Date(Date.now() - 60000), f = path.join(dl, 'ink.safetensors');
  put(dl, 'ink.safetensors', file(STYLE)); assert.deepEqual(box.scan(), [], 'written a moment ago');
  fs.utimesSync(f, old, old); fs.writeFileSync(f + '.aria2', ''); assert.deepEqual(box.scan(), []);
  fs.rmSync(f + '.aria2'); assert.equal(box.scan().length, 1);
  assert.equal(kindOf(['down_blocks.0.attn.weight', 'controlnet_down_blocks.0.weight']), '');
  assert.equal(kindOf(['cls_token', 'blocks.0.attn.qkv.weight']), ''); assert.equal(kindOf(['blocks.0.self_attn.q.weight']), 'model');
});
