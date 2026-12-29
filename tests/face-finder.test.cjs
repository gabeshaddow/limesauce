'use strict';
// Where the faces are in parts of a video (face-finder.cjs): the moments looked at, the cuts, and real ffmpeg runs over a drawn video.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const FF = require('../face-finder.cjs');
const { drawnFaces } = require('./drawn-face.cjs');
const DIR = require('../paths.cjs').FFMPEG_DIR || '', ffmpeg = path.join(DIR, 'ffmpeg.exe'), HAVE = fs.existsSync(ffmpeg);

test('about one look a second, never fewer than 8 or more than 600, and one at each edge', () => {
  const t = FF.sampleTimes(10, 40);
  assert.equal(t.length, 32); assert.equal(t[0], 10.05); assert.equal(t[1], 10.5); assert.equal(t[30], 39.5); assert.equal(t[31], 39.85);
  assert.equal(FF.sampleTimes(0, 3).length, 10); assert.equal(FF.sampleTimes(0, 180).length, 182, 'a long clip gets a look a second too'); assert.equal(FF.sampleTimes(0, 5000).length, 602);
  assert.ok(FF.sampleTimes(5, 5.1).every((x) => x >= 5 && x <= 5.1));
});

test('a turned phone video has the size it is shown in, cover art is no video, uneven frames go on a fine grid', () => {
  const v = (o) => FF.readVideo(JSON.stringify({ streams: [{ index: 0, codec_type: 'audio' }, { index: 1, codec_type: 'video', width: 600, height: 600, disposition: { attached_pic: 1 } }, { index: 2, codec_type: 'video', width: 1920, height: 1080, r_frame_rate: '30/1', avg_frame_rate: '30/1', ...o }] }));
  assert.deepEqual(v({}), { index: 2, w: 1920, h: 1080, even: true, fps: 30 });
  assert.deepEqual([v({ side_data_list: [{ rotation: -90 }] }).w, v({ tags: { rotate: '270' } }).w, v({ side_data_list: [{ rotation: 180 }] }).w], [1080, 1080, 1920]);
  assert.deepEqual([v({ r_frame_rate: '60/1', avg_frame_rate: '2997/125' }).even, v({ r_frame_rate: '90000/1' }).fps], [false, 60]);
  assert.equal(v({ width: 0 }), null); assert.equal(FF.readVideo('nothing'), null); assert.equal(FF.readVideo('{"streams":[]}'), null);
});

test('each moment gets the frame nearest to it, wherever the part starts', () => {
  for (const fps of [30, 25, 24000 / 1001, 60000 / 1001]) for (const start of [0, 0.02, 7.33, 100.017]) {
    const p = FF.partPlan({ file: 'v.mp4', video: { index: 0, w: 3840, h: 2160, fps }, start, end: start + 21 });
    assert.deepEqual([p.w, p.h], [960, 540]);
    const picks = [...p.args[p.args.indexOf('-filter_complex') + 1].matchAll(/eq\(n\\,(\d+)\)/g)].map((m) => Number(m[1]));
    assert.equal(picks.length, p.pictures);
    const first = p.from === 0 ? 0 : Math.round(p.from * fps + 0.25);
    p.times.forEach((t, i) => assert.equal(first + picks[p.which[i]], Math.round(t * fps), `${fps} ${start} ${t}`));
  }
  const tiny = FF.partPlan({ file: 'v.mp4', video: { index: 0, w: 641, h: 481, fps: 10 }, start: 0, end: 1 });
  assert.deepEqual([tiny.w, tiny.h], [641, 481], 'a small video is not made bigger'); assert.ok(tiny.pictures < tiny.times.length, 'two looks may share a frame');
});

/** What the watcher finds when frame i of a video at 30 frames a second is a plain grey of f(i). */
const watch = (f, n = 90) => { const w = FF.cutWatcher(); for (let i = 0; i < n; i++) w.push(i / 30, new Uint8Array(64 * 36).fill(f(i))); return w.end().cuts; };
test('every cut is found, also two next to each other; a pan, a busy picture, a flash and a small change are none', () => {
  assert.deepEqual(watch((i) => (i < 20 ? 40 : i < 35 ? 90 : i < 70 ? 160 : 60)), [0.657, 1.157, 2.323]);
  assert.deepEqual(watch((i) => (i * 11) % 250 > 125 ? 250 - (i * 11) % 250 : (i * 11) % 250), [], 'all the time a bit');
  assert.deepEqual(watch((i) => (i === 40 || i === 41 ? 250 : 60)), [], 'a flash');
  assert.deepEqual(watch((i) => (i < 40 ? 60 : 66)), [], 'too small to be another picture');
  assert.deepEqual(watch((i) => (i < 40 ? 40 : i === 40 ? 80 : 120)), [1.357], 'a cut blended over two frames is one cut');
  assert.deepEqual(watch(() => 50, 0), []);
});

const look = (t, cx, more = {}) => ({ t, faces: cx == null ? [] : [{ cx, cy: 0.4, fw: 0.1, fh: 0.2, s: 0.9 }], ...more });
test('looks closer where somebody moves fast and in shots nobody saw, and nowhere else', () => {
  const still = [0.05, 0.5, 1.5, 2.5, 3.5, 4.5, 4.85].map((t) => look(t, 0.5 + 0.02 * Math.sin(t)));
  assert.deepEqual(FF.closerTimes(still, [], 0, 5), []);
  const walk = still.map((s) => look(s.t, s.t < 1.6 ? 0.2 : s.t < 2.6 ? 0.45 : 0.7));
  assert.deepEqual(FF.closerTimes(walk, [], 0, 5), [1.75, 2, 2.25, 2.75, 3, 3.25]);
  assert.deepEqual(FF.closerTimes(still, [1.69, 1.99], 0, 5), [1.82], 'a short shot between two looks gets one');
  const long = Array.from({ length: 600 }, (_, i) => look(i + 0.5, i % 2 ? 0.2 : 0.8)), many = FF.closerTimes(long, [], 0, 600);
  assert.ok(many.length > 590 && many.length <= 1000, 'a long clip full of moves stays in bounds: ' + many.length);
  assert.deepEqual(FF.closerRuns([1, 2, 3, 20, 21, 60]), [[1, 2, 3], [20, 21], [60]]);
});
test('a cut is marked on the look after it, unless the person did not move; a small cut in the same room is found too', () => {
  const cutsOf = (list, cuts, steps) => { FF.markCuts(list, cuts, steps); return list.map((s) => s.cut ?? null); };
  assert.deepEqual(cutsOf([look(1, 0.2), look(2, 0.7), look(3, 0.7), look(4, null), look(5, 0.3)], [1.5, 2.5, 3.2, 4.4]), [null, 1.5, null, 3.2, 4.4]);
  const steps = Array.from({ length: 30 }, (_, i) => ({ t: 1 + i / 30, d: i === 4 ? 3 : 0.4 }));
  assert.deepEqual(cutsOf([look(1, 0.4), look(1.25, 0.6)], [], steps), [null, 1.123]);
  assert.deepEqual(cutsOf([look(1, 0.4), look(1.25, 0.6)], [], steps.map((s) => ({ ...s, d: 2 }))), [null, null], 'a run');
});

test('a small PC keeps most of itself, a big one is not filled up', () => {
  assert.deepEqual([2, 4, 8, 32].map((n) => FF.share(n)), [{ workers: 1, threads: 1 }, { workers: 1, threads: 2 }, { workers: 2, threads: 4 }, { workers: 4, threads: 8 }]);
});

// ---------- real runs ----------
const L = 0.25, R = 0.7, FPS = 25, CUT = 61; // the head jumps from left to right on frame 61, 2.44 s
let made = null;
function videos() {
  if (made) return made;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'face-finder-test-')), W = 640, H = 360;
  process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  const a = drawnFaces(W, H, [[L * W, 170, 150]]), b = drawnFaces(W, H, [[R * W, 170, 150]]).map((v, i) => (i % 3 ? v : Math.min(255, v + 60)));
  const go = (args, input) => { const r = spawnSync(ffmpeg, ['-v', 'error', '-y', ...args], { input, maxBuffer: 1e9, windowsHide: true }); assert.equal(r.status, 0, String(r.stderr)); };
  const talk = path.join(dir, 'talk.mp4');
  go(['-f', 'rawvideo', '-pix_fmt', 'bgr24', '-s', `${W}x${H}`, '-r', String(FPS), '-i', '-', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', talk], Buffer.concat(Array.from({ length: 125 }, (_, i) => (i < CUT ? a : b))));
  const other = (name, ...args) => { const f = path.join(dir, name); go([...args, f]); return f; };
  made = {
    dir, talk, late: other('late.mkv', '-f', 'lavfi', '-i', 'sine=d=6', '-itsoffset', '1', '-i', talk, '-map', '0', '-map', '1', '-c:v', 'copy'),
    turned: other('turned.mp4', '-display_rotation', '90', '-i', other('side.mp4', '-i', talk, '-vf', 'transpose=1', '-c:v', 'libx264', '-preset', 'ultrafast'), '-c', 'copy'),
    uneven: other('uneven.mp4', '-i', talk, '-vf', "select='not(between(n\\,20\\,45))*not(eq(mod(n\\,5)\\,2))'", '-fps_mode', 'vfr', '-c:v', 'libx264', '-preset', 'ultrafast'),
  };
  made.broken = path.join(dir, 'broken.mp4'); fs.writeFileSync(made.broken, 'this is no video at all');
  return made;
}
const main = (s) => (s.faces.length ? s.faces[0].cx : null);
function follows(samples, cut, what) {
  for (const s of samples) { assert.equal(s.faces.length, 1, `${what} ${s.t}`); assert.ok(Math.abs(main(s) - (s.t < cut ? L : R)) < 0.03, `${what} ${s.t} ${main(s)}`); }
  const cuts = samples.filter((s) => s.cut != null); assert.equal(cuts.length, 1, what);
  assert.ok(cuts[0].cut <= cut + 0.001 && cuts[0].cut > cut - 1 / FPS, `${what}: cut at ${cuts[0].cut}, the new picture starts at ${cut}`);
}

test('a drawn head is found where it is and the cut is found to the frame, also turned, late or with uneven frames', { skip: !HAVE }, async () => {
  const v = videos(), f = FF.createFaceFinder({ ffmpeg }), at = CUT / FPS, seen = [];
  assert.equal(f.ready(), true);
  const r = await f.look(v.talk, [{ start: 0, end: 5 }, { start: 1.3, end: 4.1 }, { start: 3, end: 4 }], { onStep: (n, of) => seen.push([n, of]) });
  assert.deepEqual([r.w, r.h, r.spans.length], [640, 360, 3]); assert.deepEqual([r.spans[1].start, r.spans[1].end], [1.3, 4.1]);
  follows(r.spans[0].samples, at, 'whole'); follows(r.spans[1].samples, at, 'part');
  assert.ok(r.spans[2].samples.every((s) => s.cut == null && Math.abs(main(s) - R) < 0.03));
  assert.ok(r.spans.every((s) => s.close));
  assert.deepEqual(seen.at(-1), [30, 30]); assert.ok(seen.every((x, i) => !i || x[0] >= seen[i - 1][0]));
  const t = await f.look(v.turned, [{ start: 0, end: 5 }]); assert.deepEqual([t.w, t.h], [640, 360]); follows(t.spans[0].samples, at, 'turned');
  follows((await f.look(v.uneven, [{ start: 0, end: 4.8 }])).spans[0].samples, at, 'uneven');
  const l = await f.look(v.late, [{ start: 1, end: 5.8 }]); follows(l.spans[0].samples, at + 1, 'late');
});
test('the plain loops give the same looks as the fast ones', { skip: !HAVE }, async () => {
  const v = videos(), part = [{ start: 1.5, end: 3.5 }];
  assert.deepEqual(await FF.createFaceFinder({ ffmpeg, simd: false, workers: 2 }).look(v.talk, part), await FF.createFaceFinder({ ffmpeg, workers: 1 }).look(v.talk, part));
});
test('past the end of the video there is nothing to see; no video at all says so', { skip: !HAVE }, async () => {
  const v = videos(), f = FF.createFaceFinder({ ffmpeg });
  const r = await f.look(v.talk, [{ start: 4, end: 12 }, { start: 20, end: 25 }]);
  assert.ok(r.spans[0].samples.length >= 1 && r.spans[0].samples.every((s) => s.t < 5.05)); assert.deepEqual(r.spans[1].samples, []);
  await assert.rejects(f.look(v.broken, [{ start: 0, end: 5 }]), /could not be opened/);
  assert.equal(FF.createFaceFinder({ ffmpeg: path.join(v.dir, 'none.exe') }).ready(), false);
  assert.equal(FF.createFaceFinder({ ffmpeg, model: path.join(v.dir, 'none.onnx') }).ready(), false);
});
test('somebody who runs across the picture is seen on the way, not only at both ends', { skip: !HAVE }, async () => {
  const v = videos(), W = 640, H = 360, file = path.join(v.dir, 'run.mp4'), xAt = (t) => 0.15 + 0.7 * Math.max(0, Math.min(1, (t - 1) / 2));
  const r0 = spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-s', `${W}x${H}`, '-r', '10', '-i', '-', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file], { input: Buffer.concat(Array.from({ length: 40 }, (_, i) => drawnFaces(W, H, [[xAt(i / 10) * W, 170, 150]]))), maxBuffer: 1e9, windowsHide: true });
  assert.equal(r0.status, 0, String(r0.stderr));
  const s = (await FF.createFaceFinder({ ffmpeg }).look(file, [{ start: 0, end: 4 }])).spans[0].samples, way = s.filter((x) => x.t > 1 && x.t < 3);
  assert.ok(s.some((x) => x.extra) && way.length >= 6, way.length + ' looks on the way'); assert.ok(s.every((x) => x.cut == null));
  for (const x of s) if (main(x) != null) assert.ok(Math.abs(main(x) - xAt(x.t)) < 0.05, `${x.t} ${main(x)}`);
});
test('a video that changes its size half way keeps every look on its own moment', { skip: !HAVE }, async () => {
  const v = videos(), at = (n) => path.join(v.dir, n), go = (...a) => { const r = spawnSync(ffmpeg, ['-v', 'error', '-y', '-nostdin', ...a], { windowsHide: true }); assert.equal(r.status, 0, String(r.stderr)); };
  // left head for 2 s in one size, then right head for 1 s and left again in another size
  go('-i', v.talk, '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast', at('a.ts'));
  go('-ss', '3', '-t', '1', '-i', v.talk, '-t', '2', '-i', v.talk, '-filter_complex', '[0:v][1:v]concat,scale=960:540', '-c:v', 'libx264', '-preset', 'ultrafast', at('b.ts'));
  fs.writeFileSync(at('list.txt'), "file 'a.ts'\nfile 'b.ts'\n"); go('-f', 'concat', '-i', at('list.txt'), '-c', 'copy', at('sizes.ts'));
  const s = (await FF.createFaceFinder({ ffmpeg }).look(at('sizes.ts'), [{ start: 0, end: 5 }])).spans[0].samples;
  assert.equal(s.length, 10);
  for (const x of s) assert.ok(Math.abs(main(x) - (x.t >= 2 && x.t < 3 ? R : L)) < 0.03, `${x.t} ${main(x)}`);
  assert.deepEqual(s.filter((x) => x.cut != null).map((x) => x.cut), [1.99, 2.99]);
});
test('a part that cannot be read does not spoil the others; when none can, it says so', { skip: !HAVE }, async () => {
  const v = videos(); let n = 0;
  const f = (bad) => { n = 0; return FF.createFaceFinder({ ffmpeg, spawnFn: (bin, args, o) => spawn(bin, bad(++n) ? ['-v', 'error', '-i', v.broken, '-f', 'null', '-'] : args, o) }); };
  const r = await f((i) => i === 2).look(v.talk, [{ start: 0, end: 2 }, { start: 1, end: 3 }, { start: 3, end: 5 }]);
  assert.deepEqual(r.spans.map((s) => s.samples.length), [10, 0, 10]);
  await assert.rejects(f(() => true).look(v.talk, [{ start: 0, end: 2 }]), /could not be read/);
});
test('a thread that ends by itself is an error, not an endless wait', { skip: !HAVE }, async () => {
  const wt = require('node:worker_threads'), real = wt.Worker, at = require.resolve('../face-finder.cjs'), kept = require.cache[at];
  try {
    wt.Worker = class extends real { constructor() { super("require('node:worker_threads').parentPort.once('message', () => process.exit(0))", { eval: true }); } };
    delete require.cache[at];
    await assert.rejects(require('../face-finder.cjs').createFaceFinder({ ffmpeg }).look(videos().talk, [{ start: 0, end: 5 }]), /stopped by itself/);
  } finally { wt.Worker = real; require.cache[at] = kept; }
});
test('Stop works at once and leaves no program behind, at any moment', { skip: !HAVE }, async () => {
  const v = videos(), kids = [], f = FF.createFaceFinder({ ffmpeg, spawnFn: (...a) => { const c = spawn(...a); kids.push(c); return c; } });
  const parts = Array.from({ length: 40 }, () => ({ start: 0, end: 5 }));
  const stop = async (when) => { let job; const run = f.look(v.talk, parts, { hold: (j) => { job = j; }, onStep: (n) => { if (n === when) job.kill(); } }); if (when === 0) job.kill(); const t = Date.now(); await assert.rejects(run, (e) => e.stopped === true); return Date.now() - t; };
  assert.ok(await stop(0) < 500); await stop(1); await stop(25);
  await Promise.all(kids.map((c) => (c.exitCode !== null || c.signalCode !== null ? null : new Promise((r) => c.once('close', r)))));
  assert.ok(kids.length >= 2 && kids.length < 12, 'nothing new is started after Stop');
});
