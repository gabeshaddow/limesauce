'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../editor-raw.cjs');
const G = require('../editor-graph.cjs');

const W = (w, s, e) => ({ w, s, e });
const words = [W('So', 0.5, 0.7), W('I', 0.75, 0.8), W('went', 0.85, 1.1), W('down', 1.15, 1.4), W('to', 1.45, 1.5), W('Houston.', 1.55, 2.0),
  W('The', 3.4, 3.5), W('studio', 3.55, 3.9), W('was', 3.95, 4.1), W('packed.', 4.15, 4.6), W('Then', 8.0, 8.2), W('we', 8.25, 8.4), W('recorded', 8.45, 9.0)];

test('pauses longer than the gap are cut, a little air is kept, overlaps merge', () => {
  const segs = R.keepSegments(words, 10, { gap: 0.55, pad: 0.12 });
  assert.deepEqual(segs, [{ s: 0.38, e: 2.12 }, { s: 3.28, e: 4.72 }, { s: 7.88, e: 9.12 }]);
  const st = R.cutStats(segs, 10);
  assert.equal(st.cuts, 2); assert.equal(st.keptSec, 4.42); assert.equal(st.cutSec, 5.58);
  // A small gap stays: gap 2 keeps 0.5 to 4.6 as one piece.
  assert.equal(R.keepSegments(words, 10, { gap: 2 }).length, 2);
  assert.deepEqual(R.keepSegments([], 5), [{ s: 0, e: 5 }]);
});

test('timeline mapping: source time lands back to back; cut moments map to null', () => {
  const placed = R.onTimeline(R.keepSegments(words, 10));
  assert.deepEqual(placed.map((g) => g.start), [0, 1.74, 3.18]);
  assert.equal(R.toTimeline(3.5, placed), 1.96);
  assert.equal(R.toTimeline(6, placed), null);
});

test('auto grade pulls a red, dark cast back toward neutral, gently, and the graph draws it', () => {
  const g = R.gradeFrom([{ y: 80, u: 120, v: 140 }, { y: 84, u: 122, v: 138 }]);
  assert.ok(g.brightness > 0 && g.brightness <= 0.08);
  assert.ok(g.rm < 0, 'less red'); assert.ok(g.bm > 0, 'a touch more blue');
  assert.ok(Math.abs(g.rm) <= 0.12 && Math.abs(g.bm) <= 0.12);
  const neutral = R.gradeFrom({ y: 112, u: 128, v: 128 });
  assert.equal(neutral.rm, 0); assert.equal(neutral.brightness, 0);
  assert.deepEqual(G.gradeFilters(g)[0].split('=')[0], 'eq');
  assert.match(G.gradeFilters(g).join(','), /colorbalance=rm=-/);
  assert.deepEqual(G.gradeFilters(null), []);
  assert.equal(G.cleanGrade({ brightness: 0, contrast: 1, saturation: 1, gamma: 1 }), null, 'no-op grade is dropped');
  assert.equal(G.cleanGrade({ brightness: 5 }).brightness, 0.2, 'clamped');
});

test('signalstats parse reads one record per frame', () => {
  const err = 'x\n[Parsed_metadata_2 @ 0] lavfi.signalstats.YAVG=81.2\nlavfi.signalstats.UAVG=121.5\nlavfi.signalstats.VAVG=139.9\nlavfi.signalstats.YAVG=90\nlavfi.signalstats.UAVG=128\nlavfi.signalstats.VAVG=128\n';
  assert.deepEqual(R.parseSignalstats(err), [{ y: 81.2, u: 121.5, v: 139.9 }, { y: 90, u: 128, v: 128 }]);
});

test('B-roll: the 27B answer is parsed and placed in kept speech without overlaps', () => {
  const shots = R.parseShots('ok {"shots":[{"at":1.6,"query":"Houston skyline at dusk","prompt":"Houston skyline at dusk, slow pan"},{"at":3.6,"query":"packed recording studio","prompt":"x"},{"at":6,"query":"empty street","prompt":"y"},{"at":99,"query":"late","prompt":"z"}]}', { n: 3, duration: 10 });
  assert.equal(shots.length, 3);
  const placed = R.onTimeline(R.keepSegments(words, 10));
  const slots = R.placeShots(shots, placed, { len: 1.0, minGap: 0.2, head: 0.5, total: 4.42 });
  assert.deepEqual(slots.map((s) => [s.query, s.start]), [['Houston skyline at dusk', 1.22], ['packed recording studio', 2.42]]);
  const fb = R.fallbackShots(words, 2, { duration: 10 });
  assert.ok(fb.length >= 1 && fb.every((s) => s.query && !/\u2014/.test(s.prompt)));
});

test('the Editor project: graded speech on Video, B-roll muted on Overlay, captions in the chosen style', () => {
  const segs = R.keepSegments(words, 10);
  const p = R.buildProject({ name: 'Raw edit: talk', source: 'C:/v/talk.mp4', info: { w: 1920, h: 1080, fps: 29.97, duration: 10, audio: true }, segs, grade: R.gradeFrom({ y: 80, u: 120, v: 140 }),
    shots: [{ file: 'C:/b/1.mp4', query: 'Houston skyline', start: 1.22, len: 2.6, from: 'your media' }, { query: 'none', from: 'missing' }], words, styleId: 'hormozi-education', now: 1700000000000 });
  const m = G.migrate(p);
  assert.equal(p.width, 1920); assert.equal(p.height, 1080); assert.equal(p.loudness, -14);
  assert.equal(m.items.filter((it) => it.track === 'v1').length, 3);
  assert.ok(m.items.filter((it) => it.track === 'v1').every((it) => it.grade && it.grade.rm < 0));
  const ov = m.items.filter((it) => it.track === 'v2');
  assert.equal(ov.length, 1); assert.equal(ov[0].muted, true); assert.equal(ov[0].start, 1.22);
  assert.equal(p.captions.styleId, 'hormozi-education'); assert.equal(p.captions.words.length, words.length);
  assert.equal(p.captions.words[6].s, 1.86, 'the first word after a cut moves up the timeline');
  const r = G.buildRender(m, { mode: 'export', output: 'o.mp4' });
  const fc = r.args[r.args.indexOf('-filter_complex') + 1];
  assert.match(fc, /eq=brightness=/); assert.match(fc, /colorbalance=rm=/);
  assert.equal((fc.match(/\[\d+:a\]/g) || []).length, 3, 'only the speech carries sound');
});

test('shot args: a still becomes a slow push-in clip, a video a canvas-sized muted cut', () => {
  const a = R.shotArgs({ file: 'C:/x.png', kind: 'image', W: 1920, H: 1080, len: 2.6, out: 'o.mp4' });
  assert.ok(a.includes('-loop') && a.join(' ').includes('zoompan') && a.includes('-an'));
  const b = R.shotArgs({ file: 'C:/x.mp4', kind: 'video', W: 1080, H: 1920, len: 2.6, at: 3, out: 'o.mp4' });
  assert.ok(b.join(' ').includes('crop=1080:1920') && b.includes('-an') && b[b.indexOf('-ss') + 1] === '3');
});

test('generate waits for an empty queue, never cancels, and skips when the GPU stays busy', async () => {
  const calls = [];
  let busyFor = 2;
  const comfy = { queue: async () => { calls.push('queue'); return busyFor-- > 0 ? { running: [['x']], pending: [] } : { running: [], pending: [] }; }, submit: async () => { calls.push('submit'); return 'p' + calls.length; }, wait: async () => ({}), files: () => [], checkpoints: async () => ['sample_realistic.safetensors'], upload: async () => 'u.png', interrupt: () => calls.push('interrupt') };
  const eng = R.createRawEdit({ cacheDir: require('node:os').tmpdir(), comfy, vramFree: async () => 30000, gpuWaitMs: 60000, pollMs: 1, sleep: async () => {} });
  const r = await eng.generate({ prompt: 'a skyline' }, 1920, 1080);
  assert.equal(calls.filter((c) => c === 'queue').length, 3);
  assert.equal(calls.includes('interrupt'), false);
  assert.equal(r.ok, false); assert.match(r.reason, /still did not render/);
  const none = await R.createRawEdit({ cacheDir: require('node:os').tmpdir(), comfy: { ...comfy, checkpoints: async () => ['sample_anime.safetensors'] }, vramFree: async () => 30000, gpuWaitMs: 60000, pollMs: 1, sleep: async () => {} }).generate({ prompt: 'x' }, 1920, 1080);
  assert.equal(none.ok, false); assert.match(none.reason, /no realistic picture model/);
  const busy = { ...comfy, queue: async () => ({ running: [['x']], pending: [['y']] }) };
  const r2 = await R.createRawEdit({ cacheDir: require('node:os').tmpdir(), comfy: busy, gpuWaitMs: 0, pollMs: 1, sleep: async () => {} }).generate({ prompt: 'x' }, 1920, 1080);
  assert.equal(r2.ok, false); assert.match(r2.reason, /stayed busy/);
  const low = R.createRawEdit({ cacheDir: require('node:os').tmpdir(), comfy, vramFree: async () => 3000, llmGuard: null, gpuWaitMs: 0, sleep: async () => {} });
  busyFor = 0;
  assert.match((await low.generate({ prompt: 'x' }, 1920, 1080)).reason, /VRAM/);
  let restored = 0;
  const guard = { freeFor: async () => ({ freeMb: 25000, unloaded: true }), restore: async () => { restored++; } };
  await R.createRawEdit({ cacheDir: require('node:os').tmpdir(), comfy, vramFree: async () => 3000, llmGuard: guard, gpuWaitMs: 0, sleep: async () => {} }).generate({ prompt: 'x' }, 1920, 1080);
  assert.equal(restored, 1, 'the LLM is loaded back after a guarded unload');
});

test('own media first: Studio IQ hits under the score floor or the source itself are skipped', async () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const f = path.join(os.tmpdir(), 'raw-edit-own.png'); fs.writeFileSync(f, 'x');
  const g = path.join(os.tmpdir(), 'raw-edit-adult.png'); fs.writeFileSync(g, 'x');
  const siq = { call: async (op, a) => ({ ok: true, library: 9, hits: [{ file: 'C:/src.mp4', score: 100, kind: 'video', hits: ['city', 'skyline'] }, { file: g, score: 100, kind: 'image', caption: 'city skyline, topless woman', hits: ['city', 'skyline'] },
    { file: f, score: 75, kind: 'image', caption: 'city skyline at dusk', hits: ['city', 'skyline'] }, { file: f, score: 67, kind: 'image', caption: 'a city', hits: ['city'] }, { file: f, score: 20, kind: 'video', hits: [] }] }) };
  const eng = R.createRawEdit({ cacheDir: os.tmpdir(), siq });
  const own = await eng.findOwn({ query: 'city skyline night' }, { exclude: ['C:/src.mp4'] });
  assert.equal(own.file, f); assert.equal(own.score, 75, 'the source, the adult render and one-word hits are skipped');
  assert.equal(await R.createRawEdit({ cacheDir: os.tmpdir(), siq: { call: async () => ({ ok: true, hits: [] }) } }).findOwn({ query: 'x' }), null);
  const bad = await R.createRawEdit({ cacheDir: os.tmpdir(), siq: { call: async () => ({ ok: false, error: 'Wrong or missing Studio IQ token.' }) } }).searchOwn({ query: 'x' });
  assert.equal(bad.hit, null); assert.match(bad.error, /token/, 'a failed search is reported, not hidden');
  assert.ok(R.ADULT.test('huge tits') && !R.ADULT.test('a class of students'));
});
