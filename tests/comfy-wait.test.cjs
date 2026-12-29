'use strict';
// Heartbeat wait for ComfyUI runs (Phase 0 hardening, issue b) and the repair of finished 'failed' runs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const W = require('../comfy-wait.cjs');

const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

/** A fake ComfyUI driven by a script of states, one per poll, on a fake clock. */
function fakeComfy(script, { vram = [2 * 2 ** 30, 32 * 2 ** 30] } = {}) {
  let i = 0, t = 0;
  const cur = () => script[Math.min(i, script.length - 1)];
  const fetchImpl = async (url) => {
    const s = cur();
    if (url.includes('/history/')) return json(s.history || {});
    if (url.endsWith('/queue')) return s.queue === null ? json({}, 503) : json(s.queue || { queue_running: [], queue_pending: [] });
    if (url.endsWith('/system_stats')) return json({ devices: [{ vram_free: vram[0], vram_total: vram[1] }] });
    return json({}, 404);
  };
  return {
    fetchImpl, now: () => t,
    sleep: async () => { t += (cur().dt || 1500); i++; },
    progress: () => cur().progress || null,
  };
}
const running = (id) => ({ queue_running: [[5, id, {}, {}]], queue_pending: [] });
const pending = (id, ahead) => ({ queue_running: [[1, 'other', {}, {}]], queue_pending: [...Array.from({ length: ahead - 1 }, (_, k) => [2 + k, 'x' + k, {}, {}]), [99, id, {}, {}]] });
const success = (id) => ({ [id]: { status: { status_str: 'success', completed: true, messages: [] }, outputs: { 9: { images: [{ filename: 'Studio_1.png', subfolder: '', type: 'output' }] } } } });

test('queue wait never counts: a run 40 minutes in line still succeeds and reports how many are ahead', async () => {
  const states = [];
  const script = [...Array.from({ length: 40 }, () => ({ queue: pending('P', 9), dt: 60000 })), { queue: running('P'), dt: 1500 }, { history: success('P') }];
  const c = fakeComfy(script);
  const entry = await W.waitForPrompt('P', { ...c, stallMs: 10 * 60000, onState: (s) => states.push(s) });
  assert.equal(entry.outputs[9].images[0].filename, 'Studio_1.png');
  assert.equal(states[0].phase, 'queued'); assert.equal(states[0].ahead, 9);
  assert.ok(states.some((s) => s.phase === 'running'));
});

test('steady progress is a heartbeat; a long run with steps keeps going past the stall window', async () => {
  const script = [];
  for (let k = 0; k < 30; k++) script.push({ queue: running('P'), dt: 60000, progress: { promptId: 'P', phase: 'sampling', node: '3', step: k, max: 30 } });
  script.push({ history: success('P') });
  const c = fakeComfy(script);
  const entry = await W.waitForPrompt('P', { ...c, stallMs: 5 * 60000, workflow: { 3: { class_type: 'KSampler' } } });
  assert.ok(entry);
});

test('no progress while running for the stall window = stalled, with the node and VRAM in the message', async () => {
  const script = [{ queue: running('P'), dt: 1000, progress: { promptId: 'P', phase: 'sampling', node: '3', step: 4, max: 8 } }];
  for (let k = 0; k < 20; k++) script.push({ queue: running('P'), dt: 60000, progress: { promptId: 'P', phase: 'sampling', node: '3', step: 4, max: 8 } });
  const c = fakeComfy(script);
  await assert.rejects(W.waitForPrompt('P', { ...c, stallMs: 10 * 60000, workflow: { 3: { class_type: 'KSampler' } } }), (e) => {
    assert.match(e.message, /^Stalled: no progress for 1\d minutes while running on KSampler \(node 3\), step 4 of 8\. VRAM: 2\.0 of 32\.0 GB free\./);
    assert.match(e.message, /nothing was cancelled/);
    assert.equal(e.detail.kind, 'stalled'); assert.equal(e.detail.nodeType, 'KSampler');
    return true;
  });
});

test('a ComfyUI error shows its own text, node and VRAM', async () => {
  const hist = { P: { status: { status_str: 'error', messages: [['execution_error', { node_id: '12', node_type: 'VAEDecode', exception_type: 'torch.OutOfMemoryError', exception_message: 'Allocation on device' }]] } } };
  const c = fakeComfy([{ queue: running('P') }, { history: hist }]);
  await assert.rejects(W.waitForPrompt('P', c), (e) => {
    assert.equal(e.message, 'Generation error: Allocation on device (VAEDecode, node 12). VRAM: 2.0 of 32.0 GB free');
    assert.equal(e.detail.kind, 'error');
    return true;
  });
});

test('a run ComfyUI forgot (restart) is reported as lost, not as a timeout; cancel still works', async () => {
  const c = fakeComfy([{ queue: { queue_running: [], queue_pending: [] } }]);
  await assert.rejects(W.waitForPrompt('P', c), /no longer has this run/);
  const c2 = fakeComfy([{ queue: pending('P', 2) }]);
  let n = 0;
  await assert.rejects(W.waitForPrompt('P', { ...c2, shouldStop: () => ++n > 3 }), /Cancelled/);
});

test('queuePlace counts the running prompt and earlier pending prompts', () => {
  assert.deepEqual(W.queuePlace(pending('P', 3), 'P'), { state: 'queued', ahead: 3 });
  assert.deepEqual(W.queuePlace(running('P'), 'P'), { state: 'running', ahead: 0 });
  assert.equal(W.queuePlace({}, 'P').state, 'absent');
});

// ---- repair ----
function png(textChunks) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'latin1'), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 0;
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr)];
  for (const [k, v] of Object.entries(textChunks)) parts.push(chunk('tEXt', Buffer.from(k + '\0' + v, 'utf8')));
  parts.push(chunk('IDAT', zlib.deflateSync(Buffer.from([0, 0]))), chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

test('repair: timed-out runs whose history is gone are matched to the output file by seed and prompt (Studio_00159/00160 case)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-'));
  const prompt = 'samplestyle, Create a highly detailed cozy illustrated lo-fi anime-style artwork';
  const graph = (seed) => JSON.stringify({ 3: { class_type: 'KSampler', inputs: { seed, steps: 8 } }, 6: { class_type: 'CLIPTextEncode', inputs: { text: prompt + ' extra' } } });
  fs.writeFileSync(path.join(dir, 'Studio_00159_.png'), png({ prompt: graph(1301319515) }));
  fs.writeFileSync(path.join(dir, 'Studio_00160_.png'), png({ prompt: graph(826490120) }));
  fs.writeFileSync(path.join(dir, 'Studio_00161_.png'), png({ prompt: graph(5) }));
  const t0 = Date.now() - 60000;
  const list = [
    { id: 'd7d7', ts: t0, status: 'error', error: 'Generation timed out after 15 minutes.', prompt, settings: { seed: 1301319515 }, media: [] },
    { id: 'cc52', ts: t0, status: 'error', error: 'Generation timed out after 15 minutes.', prompt, settings: { seed: 826490120 }, media: [] },
    { id: 'val', ts: t0, status: 'error', error: 'ComfyUI rejected the workflow: 400', prompt, settings: { seed: 5 }, media: [] },
    { id: 'can', ts: t0, status: 'error', error: 'Cancelled.', prompt, settings: { seed: 5 }, media: [] },
  ];
  const fetchImpl = async () => json({});
  const r = await W.repairRecords(list, { fetchImpl, outputDir: dir });
  assert.deepEqual(r.repaired.map((x) => [x.id, x.files[0]]), [['d7d7', 'Studio_00159_.png'], ['cc52', 'Studio_00160_.png']]);
  assert.equal(list[0].status, 'success'); assert.equal(list[0].repaired.from, 'Generation timed out after 15 minutes.'); assert.equal(list[0].repaired.by, 'output file');
  assert.equal(list[2].status, 'error', 'a validation failure never ran, so it is not matched to a file');
  assert.equal(list[3].status, 'error', 'cancelled runs stay cancelled');
  // An older record without a seed is matched only when exactly one unused image has its prompt.
  const harbour = 'A quiet harbour at dawn, painted';
  const hg = (seed) => JSON.stringify({ 3: { class_type: 'KSampler', inputs: { seed } }, 6: { class_type: 'CLIPTextEncode', inputs: { text: harbour } } });
  fs.writeFileSync(path.join(dir, 'Studio_00163_.png'), png({ prompt: hg(7) }));
  const solo = [{ id: 'old', ts: t0, status: 'error', error: 'Generation timed out after 15 minutes.', prompt: harbour, media: [] }];
  assert.deepEqual((await W.repairRecords(solo, { fetchImpl, outputDir: dir })).repaired.map((x) => x.files[0]), ['Studio_00163_.png']);
  fs.writeFileSync(path.join(dir, 'Studio_00164_.png'), png({ prompt: hg(8) }));
  const two = [{ id: 'o2', ts: t0, status: 'error', error: 'Generation timed out after 15 minutes.', prompt: harbour, media: [] }];
  assert.equal((await W.repairRecords(two, { fetchImpl, outputDir: dir })).repaired.length, 0, 'two candidates: no guess');
  // A video run's preview PNG points the repair at the video file next to it.
  const fox = 'A red fox walks slowly through fresh snow';
  fs.writeFileSync(path.join(dir, 'Studio_00006.png'), png({ prompt: JSON.stringify({ 1: { class_type: 'WanVaceToVideo', inputs: {} }, 2: { class_type: 'CLIPTextEncode', inputs: { text: fox } }, 3: { class_type: 'VHS_VideoCombine', inputs: {} } }) }));
  fs.writeFileSync(path.join(dir, 'Studio_00006.mp4'), 'v');
  const vace = [{ id: 'v', ts: t0, status: 'error', error: 'Generation timed out after 45 minutes.', prompt: fox, media: [] }];
  await W.repairRecords(vace, { fetchImpl, outputDir: dir });
  assert.deepEqual(vace[0].media, [{ type: 'video', filename: 'Studio_00006.mp4', subfolder: '' }]);
});

test('repair: a failed record whose /history says success takes its outputs', async () => {
  const list = [{ id: 'P', ts: 1, status: 'error', error: 'Generation timed out after 45 minutes.', prompt: 'x', media: [] }];
  const r = await W.repairRecords(list, { fetchImpl: async () => json(success('P')), outputDir: null });
  assert.equal(r.repaired.length, 1);
  assert.deepEqual(list[0].media, [{ type: 'image', filename: 'Studio_1.png', subfolder: '' }]);
  assert.equal(list[0].repaired.by, 'history');
});

test('bug #18: a failed run carries a bounded copy of the ComfyUI log tail, cancel does not', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'comfylog-'));
  const big = Array.from({ length: 2000 }, (_, i) => `line ${i} ` + 'x'.repeat(40)).join('\n') + '\n!!! Exception during processing !!! Allocation on device\n';
  fs.writeFileSync(path.join(dir, `comfyui_${require('../comfy-address.cjs').PORT}.log`), big);
  const t = W.readLogTail({ dir });
  assert.ok(t.bytes <= W.LOG_TAIL_BYTES && t.lines <= 80, JSON.stringify({ b: t.bytes, l: t.lines }));
  assert.match(t.text, /Allocation on device$/);
  assert.match(t.text.split('\n')[0], /^line \d+ x+$/, 'whole lines only');
  const id = 'p1';
  const errEntry = { [id]: { status: { status_str: 'error', messages: [['execution_error', { exception_message: 'Allocation on device', node_type: 'VAEDecode', node_id: '12' }]] } } };
  const c = fakeComfy([{ history: errEntry }]);
  await assert.rejects(W.waitForPrompt(id, { ...c, logTail: () => W.readLogTail({ dir }) }), (e) => { assert.equal(e.detail.kind, 'error'); assert.match(e.detail.logTail.text, /Exception during processing/); return true; });
  await assert.rejects(W.waitForPrompt(id, { ...c, shouldStop: () => true, logTail: () => W.readLogTail({ dir }) }), (e) => { assert.equal(e.detail.kind, 'cancelled'); assert.equal(e.detail.logTail, undefined); return true; });
  assert.equal(W.readLogTail({ dir: path.join(dir, 'none') }), null);
});

test('a video that ComfyUI lists under images is a video, a picture stays a picture', () => {
  const media = W.mediaFromEntry({ outputs: { 9: { images: [{ filename: 'Studio_1.mp4', type: 'output' }, { filename: 'Studio_1.png', type: 'output' }], animated: [true] } } });
  assert.deepEqual(media.map((m) => m.type), ['video', 'image']);
  assert.deepEqual(['A.WEBM', 'a.mov', 'a.mkv', 'a.webp', 'mp4.png', '', undefined].map(W.mediaType), ['video', 'video', 'video', 'image', 'image', 'image', 'image']);
  // The Studio engine labels fresh results, and saved ones on read, with the same helper.
  const src = fs.readFileSync(path.join(__dirname, '..', 'local-models.cjs'), 'utf8');
  assert.match(src, /for \(const img of o\.images[^\n]*type: mediaType\(img\.filename\)/);
  assert.equal((src.match(/return \{ \.\.\.m, type: trueType\(m\),/g) || []).length, 2, 'gallery and history');
});
