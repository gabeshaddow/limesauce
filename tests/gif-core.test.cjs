'use strict';
// GIF maker rules (gif-core.cjs): clamped settings, the crop and caption layout, the exact ffmpeg
// arguments for GIF (two passes), WebP and MP4, the size estimate maths, the steps taken to fit a
// size limit, and the progress parser. Nothing is run here; the real runs are in CHANGELOG.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const core = require('../gif-core.cjs');

const PROBE = { width: 1280, height: 720, duration: 12, fps: 30 };
const plan = (opts = {}, probe = PROBE) => core.planJob({ input: 'C:/v/in.mp4', probe, opts, outDir: 'C:/o', now: new Date(2026, 11, 7, 10, 20, 30) });
const graph = (args) => args[args.indexOf('-filter_complex') + 1];

test('normalize: defaults, limits, and the older "loop: false"', () => {
  const d = core.normalize();
  assert.deepEqual({ start: d.start, seconds: d.seconds, fps: d.fps, width: d.width, speed: d.speed, loops: d.loops, boomerang: d.boomerang, format: d.format, dither: d.dither, colors: d.colors, targetMB: d.targetMB },
    { start: 0, seconds: 6, fps: 15, width: 480, speed: 1, loops: 0, boomerang: false, format: 'gif', dither: 'soft', colors: 256, targetMB: 0 });
  assert.deepEqual(d.crop, { aspect: 'original', cx: 0.5, cy: 0.5 });
  const x = core.normalize({ start: -3, seconds: 999, fps: 2, width: 5000, speed: 99, loop: false, format: 'exe', dither: 'x', colors: 7, crop: { aspect: '7:3', cx: 9 }, targetMB: 9999 });
  assert.deepEqual([x.start, x.seconds, x.fps, x.width, x.speed, x.loops, x.format, x.dither, x.colors, x.crop.aspect, x.crop.cx, x.targetMB], [0, 60, 5, 1280, 4, 1, 'gif', 'soft', 256, 'original', 1, 100]);
  assert.equal(core.normalize({ width: 481 }).width % 2, 0, 'even width');
  assert.equal(core.normalize({ targetMB: -1 }).targetMB, 0, 'no limit unless one is set');
});

test('normalize: the range stays inside the file', () => {
  const s = core.normalize({ start: 11, seconds: 6 }, PROBE);
  assert.equal(s.start, 11); assert.equal(s.seconds, 1);
  const late = core.normalize({ start: 50, seconds: 6 }, PROBE);
  assert.ok(late.start + late.seconds <= 12 + 1e-9);
  assert.equal(core.normalize({ seconds: 6 }, { ...PROBE, duration: 0.1 }).seconds, 0.1, 'a very short file is used whole');
});

test('normalize: caption text is plain, one line of input, and capped', () => {
  const c = core.normalize({ caption: { text: '  hi\n\tthere  ' + 'x'.repeat(300), position: 'top', size: 'huge' } }).caption;
  assert.ok(c.text.startsWith('hi there x')); assert.equal(c.text.length, core.CAPTION_MAX);
  assert.equal(c.position, 'top'); assert.equal(c.size, 'medium');
});

test('parseProbe: the facts, a turned phone clip swapped, cover art and broken files refused', () => {
  const j = { format: { duration: '12.5' }, streams: [{ codec_type: 'audio' }, { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, avg_frame_rate: '30000/1001' }] };
  const p = core.parseProbe(JSON.stringify(j));
  assert.deepEqual([p.width, p.height, p.duration, p.codec, p.hasAudio], [1920, 1080, 12.5, 'h264', true]);
  assert.ok(Math.abs(p.fps - 29.97) < 0.01);
  const turned = core.parseProbe({ format: { duration: '3' }, streams: [{ codec_type: 'video', width: 1920, height: 1080, side_data_list: [{ rotation: -90 }] }] });
  assert.deepEqual([turned.width, turned.height], [1080, 1920]);
  assert.equal(core.parseProbe({ format: { duration: '3' }, streams: [{ codec_type: 'video', width: 500, height: 500, disposition: { attached_pic: 1 } }] }), null, 'cover art is not a video');
  assert.equal(core.parseProbe('not json'), null);
  assert.equal(core.parseProbe({ format: {}, streams: [{ codec_type: 'video', width: 10, height: 10 }] }), null, 'no length, no GIF');
});

test('cropRect: each shape fits inside the picture, even numbers, and slides with cx / cy', () => {
  assert.deepEqual(core.cropRect(1280, 720), { w: 1280, h: 720, x: 0, y: 0 });
  assert.deepEqual(core.cropRect(1280, 720, '1:1'), { w: 720, h: 720, x: 280, y: 0 });
  assert.deepEqual(core.cropRect(1280, 720, '1:1', 0, 0.5), { w: 720, h: 720, x: 0, y: 0 });
  assert.deepEqual(core.cropRect(1280, 720, '1:1', 1), { w: 720, h: 720, x: 560, y: 0 });
  assert.deepEqual(core.cropRect(1080, 1920, '4:5', 0.5, 0), { w: 1080, h: 1350, x: 0, y: 0 });
  assert.deepEqual(core.cropRect(1080, 1920, '16:9', 0.5, 1), { w: 1080, h: 606, x: 0, y: 1314 });
  const odd = core.cropRect(853, 479, '9:16');
  assert.ok(odd.w % 2 === 0 && odd.h % 2 === 0 && odd.x + odd.w <= 853 && odd.y + odd.h <= 479);
});

test('wrapCaption: at most three lines, smaller letters before a line is lost, long words split', () => {
  assert.deepEqual(core.wrapCaption('', 480), { lines: [], fontSize: 0 });
  const one = core.wrapCaption('hello', 480);
  assert.deepEqual(one.lines, ['hello']); assert.equal(one.fontSize, 41);
  const long = core.wrapCaption('when the render finally works and nobody is around to see it happen at all today', 320, 'large');
  assert.ok(long.lines.length <= 3); assert.ok(long.fontSize < Math.round(320 * 0.115), 'letters got smaller');
  assert.equal(long.lines.join(' '), 'when the render finally works and nobody is around to see it happen at all today', 'no word is lost');
  const word = core.wrapCaption('x'.repeat(40), 240);
  assert.ok(word.lines.every((l) => l.length <= Math.floor((240 * 0.92) / (word.fontSize * 0.6))));
});

test('layout: size, frames and length follow crop, speed and back-and-forth; never wider than the source', () => {
  const a = plan({ start: 2, seconds: 4, width: 480 }).lay;
  assert.deepEqual([a.width, a.height, a.frames, a.outSeconds], [480, 270, 60, 4]);
  const b = plan({ seconds: 6, speed: 2, boomerang: true, crop: { aspect: '1:1' } }).lay;
  assert.deepEqual([b.width, b.height, b.frames, b.outSeconds], [480, 480, 90, 6]);
  const small = plan({ width: 1280, crop: { aspect: '9:16' } });
  assert.equal(small.lay.width, 404, 'the crop is 404 px wide'); assert.match(small.notes[0], /not made wider/);
  const cap = plan({ caption: { text: 'top text', position: 'top' } }).lay.caption;
  assert.ok(cap.ys[0] < 40);
  const bottom = plan({ caption: { text: 'one two three four five six seven eight nine ten eleven twelve' } }).lay;
  assert.ok(bottom.caption.ys.at(-1) + bottom.caption.lineHeight <= bottom.height, 'the last line sits inside the picture');
});

test('GIF: two passes, palettegen then paletteuse, as argument lists', () => {
  const p = plan({ start: 2, seconds: 4, fps: 12, width: 640, dither: 'dots', colors: 128 });
  const a = core.argsPalette(p, 'palette.png');
  assert.deepEqual(a.slice(a.indexOf('-ss'), a.indexOf('-ss') + 6), ['-ss', '2', '-t', '4', '-i', 'C:/v/in.mp4']);
  assert.equal(graph(a), '[0:v]fps=12,scale=640:360:flags=lanczos,setsar=1,palettegen=max_colors=128:stats_mode=diff[p]');
  assert.equal(a.at(-1), 'palette.png');
  const b = core.argsGif(p, 'C:/o/out.gif', 'palette.png');
  assert.deepEqual(b.slice(b.indexOf('-i', b.indexOf('-i') + 1), b.indexOf('-i', b.indexOf('-i') + 1) + 2), ['-i', 'palette.png']);
  assert.equal(graph(b), '[0:v]fps=12,scale=640:360:flags=lanczos,setsar=1[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle[v]');
  assert.ok(b.includes('-progress') && b.includes('-an'));
  assert.equal(b[b.indexOf('-loop') + 1], '0'); assert.equal(b.at(-1), 'C:/o/out.gif');
  assert.deepEqual(core.argsFinal(p, 'C:/o/out.gif'), b);
});

test('loop counts: forever, once, three times, for GIF and WebP', () => {
  const loopOf = (a) => a[a.indexOf('-loop') + 1];
  assert.equal(loopOf(core.argsGif(plan({ loops: 0 }), 'o.gif', 'p.png')), '0');
  assert.equal(loopOf(core.argsGif(plan({ loops: 1 }), 'o.gif', 'p.png')), '-1');
  assert.equal(loopOf(core.argsGif(plan({ loops: 3 }), 'o.gif', 'p.png')), '2');
  assert.equal(loopOf(core.argsWebp(plan({ loops: 3, format: 'webp' }), 'o.webp')), '3');
});

test('chain: crop, speed, caption and back-and-forth in order; user text never enters the filter', () => {
  const evil = "it's 100%: [x];drawtext=evil,'\\";
  const p = plan({ seconds: 4, speed: 2, boomerang: true, crop: { aspect: '1:1' }, caption: { text: evil } });
  const g = core.chain(p);
  assert.match(g, /^\[0:v\]crop=720:720:280:0,setpts=PTS\/2,fps=15,scale=480:480:flags=lanczos,setsar=1,drawtext=fontfile=font\.ttf:textfile=caption0\.txt:expansion=none:/);
  assert.match(g, /,split\[fw\]\[bk\];\[bk\]reverse\[rv\];\[fw\]\[rv\]concat=n=2:v=1$/);
  assert.ok(!g.includes('evil') && !g.includes('100%'), 'the caption is read from a file');
  assert.equal((g.match(/drawtext=/g) || []).length, p.lay.caption.lines.length, 'one drawtext for each line, each centred');
  assert.ok(!core.chain(plan()).includes('crop='), 'no crop step for the whole picture');
});

test('WebP and MP4: quality by word, a bitrate under a size limit, never any sound', () => {
  const w = core.argsFinal(plan({ format: 'webp', quality: 'high' }), 'o.webp');
  assert.deepEqual(w.slice(w.indexOf('-c:v'), w.indexOf('-c:v') + 2), ['-c:v', 'libwebp_anim']);
  assert.equal(w[w.indexOf('-q:v') + 1], '88'); assert.ok(w.includes('-an'));
  assert.equal(core.argsFinal(plan({ format: 'webp' }), 'o.webp', { q: 41 })[w.indexOf('-q:v') + 1], '41');
  const m = core.argsFinal(plan({ format: 'mp4', quality: 'small' }), 'o.mp4');
  assert.deepEqual(m.slice(m.indexOf('-c:v'), m.indexOf('-c:v') + 2), ['-c:v', 'libx264']);
  assert.equal(m[m.indexOf('-crf') + 1], '29'); assert.ok(m.includes('yuv420p') && m.includes('+faststart') && m.includes('-an'));
  const k = core.argsFinal(plan({ format: 'mp4' }), 'o.mp4', { kbps: 300 });
  assert.ok(!k.includes('-crf')); assert.equal(k[k.indexOf('-b:v') + 1], '300k');
  assert.match(plan({ format: 'mp4', loops: 1 }).notes.join(' '), /no loop setting/);
});

test('samplePieces and estimateBytes: a short range is encoded whole, a long one from two pieces', () => {
  const short = core.samplePieces(core.normalize({ start: 2, seconds: 2 }));
  assert.deepEqual(short, { whole: true, pieces: [{ start: 2, seconds: 2, frames: 30 }] });
  const long = core.samplePieces(core.normalize({ start: 3, seconds: 10, fps: 20 }));
  assert.equal(long.whole, false); assert.equal(long.pieces.length, 2);
  for (const p of long.pieces) { assert.equal(p.frames, 15); assert.ok(p.start >= 3 && p.start + p.seconds <= 13 + 1e-9); }
  // One full first frame of 50 KB, then 10 KB for each frame after it.
  const first = 50000, piece = { bytes: 50000 + 14 * 10000, frames: 15 };
  assert.equal(core.estimateBytes({ firstBytes: first, pieces: [piece, piece], frames: 200 }), 50000 + 199 * 10000);
  assert.equal(core.estimateBytes({ firstBytes: 0, pieces: [{ bytes: 777, frames: 30 }], frames: 30, whole: true }), 777);
  assert.equal(core.estimateBytes({ firstBytes: first, pieces: [piece, piece], frames: 400, boomerang: true }), (50000 + 199 * 10000) * 2 - 50000);
  // A still picture: nothing moves, so the whole thing is barely more than one frame.
  assert.equal(core.estimateBytes({ firstBytes: first, pieces: [{ bytes: first, frames: 15 }, { bytes: first, frames: 15 }], frames: 200 }), first);
});

test('nextTry: width first, then frame rate, then width again, then colors, then nothing', () => {
  const asked = core.normalize({ width: 640, fps: 20 });
  const T = 8 * core.MB;
  let cur = { s: asked, tune: {}, asked, outSeconds: 10 };
  const seen = [];
  for (let i = 0; i < 20; i++) { const n = core.nextTry(cur, 100 * core.MB, T); if (!n) break; seen.push(n.changed + ':' + n.s.width + ':' + n.s.fps + ':' + n.s.colors); cur = { ...cur, s: n.s, tune: n.tune }; }
  assert.equal(seen[0], 'width:320:20:256', 'half of the asked width is the first floor');
  assert.equal(seen[1], 'fps:320:10:256');
  assert.match(seen[2], /^width:/); assert.equal(cur.s.width, core.LIMITS.width[0]); assert.equal(cur.s.fps, core.LIMITS.fps[0]); assert.equal(cur.s.colors, 32);
  assert.equal(core.nextTry(cur, 100 * core.MB, T), null, 'nothing smaller is left');
  const near = core.nextTry({ s: asked, tune: {}, asked, outSeconds: 10 }, 8.2 * core.MB, T);
  assert.ok(near.s.width < 640 && near.s.width >= 600, 'a near miss takes a small step, and always a step');
});

test('nextTry and firstTry: WebP lowers quality first, MP4 sets a bitrate; a file already under stays as asked', () => {
  const T = core.MB;
  const w = core.normalize({ format: 'webp', width: 640 });
  const n = core.nextTry({ s: w, tune: {}, asked: w, outSeconds: 10 }, 2 * core.MB, T);
  assert.equal(n.changed, 'quality'); assert.ok(n.tune.q < 72 && n.tune.q >= 30); assert.equal(n.s.width, 640);
  const m = core.normalize({ format: 'mp4', width: 640 });
  const first = core.firstTry({ s: m, asked: m, outSeconds: 10 }, 4 * core.MB, T);
  assert.ok(first.tune.kbps > 0 && first.tune.kbps * 1000 * 10 / 8 <= T, 'the bitrate fits the limit'); assert.equal(first.s.width, 640);
  assert.deepEqual(core.firstTry({ s: m, asked: m, outSeconds: 10 }, 0.3 * core.MB, T).tune, {}, 'under the limit: made by quality, the limit is not spent');
  const g = core.normalize({ width: 640, fps: 20 });
  assert.equal(core.firstTry({ s: g, asked: g, outSeconds: 10 }, 0.5 * core.MB, T).s.width, 640);
  const pre = core.firstTry({ s: g, asked: g, outSeconds: 10 }, 4 * core.MB, T);
  assert.ok(pre.s.width < 640, 'a test that says "over" starts smaller');
  assert.equal(core.kbpsForTarget(8 * core.MB, 10), Math.floor(8 * core.MB * 8 * 0.93 / 10 / 1000));
});

test('fitNote: says what a size limit changed, in plain words', () => {
  const asked = core.normalize({ width: 640, fps: 20 });
  assert.equal(core.fitNote(asked, asked), '');
  assert.equal(core.fitNote(asked, { ...asked, width: 378 }), 'Made at 378 px wide to fit.');
  assert.equal(core.fitNote(asked, { ...asked, width: 316, fps: 10, colors: 128 }), 'Made at 316 px wide, 10 frames a second, 128 colors to fit.');
  assert.equal(core.fitNote(asked, asked, { q: 40 }), 'Made at a lower picture quality to fit.');
});

test('progress: ffmpeg\'s own out_time lines, across chunks, to a percent', () => {
  const seen = [];
  const feed = core.createProgressParser((p) => seen.push(p));
  feed('frame=10\nout_time_us=1500'); feed('000\nprogress=continue\nout_time_ms=4000000\nprogress=end\n');
  assert.deepEqual(seen, [{ seconds: 1.5, done: false }, { seconds: 4, done: true }]);
  assert.equal(core.percentOf(1.5, 6), 25); assert.equal(core.percentOf(99, 6), 99, 'never 100 before the file is weighed');
});

test('outName and outPath: readable, safe, timestamped, the right ending, and never over an old file', () => {
  const at = new Date(2026, 11, 7, 10, 20, 30) /* this PC's clock */;
  assert.equal(core.outName('C:/x/My clip: final?.mp4', at), 'My clip final 20261207-102030.gif');
  assert.equal(core.outName('C:/x/a.mp4', at, 'webp'), 'a 20261207-102030.webp');
  const taken = new Set([path.join('C:/o', 'a 20261207-102030.gif')]);
  assert.equal(core.outPath('C:/o', 'C:/x/a.mp4', 'gif', at, (p) => taken.has(p)), path.join('C:/o', 'a 20261207-102030 (2).gif'));
  assert.ok(plan({ format: 'mp4' }).out.endsWith('.mp4'));
});

test('fontCandidates: bold fonts for each system', () => {
  assert.ok(core.fontCandidates('win32', { WINDIR: 'C:\\Windows' })[0].endsWith('arialbd.ttf'));
  assert.ok(core.fontCandidates('darwin', {}).length > 0 && core.fontCandidates('linux', {}).length > 0);
});

test('back and forth: a part with too many frames to hold in memory is refused in plain words', () => {
  const probe = { width: 1280, height: 720, duration: 60, fps: 30 };
  const plan = (opts) => core.planJob({ input: 'C:/v/in.mp4', probe, opts, outDir: 'C:/out' });
  // 10 s at 1280 x 720, 30 a second: 300 frames, about 415 MB. Fine.
  const fine = plan({ seconds: 10, width: 1280, fps: 30, boomerang: true });
  assert.equal(fine.ok, true);
  assert.equal(core.boomerangBytes(fine.s, fine.lay), 300 * 1280 * 720 * 1.5);
  // A whole minute at quarter speed would be 7200 frames, about 10 GB.
  const big = plan({ seconds: 60, width: 1280, fps: 30, speed: 0.25, boomerang: true });
  assert.equal(big.ok, false);
  assert.match(big.error, /^Back and forth keeps every frame in memory/);
  assert.ok(!/[—–]/.test(big.error));
  // The same part played one way is not held in memory, so it is allowed.
  assert.equal(plan({ seconds: 60, width: 1280, fps: 30, speed: 0.25 }).ok, true);
  // And a small, long one fits.
  assert.equal(plan({ seconds: 60, width: 480, fps: 15, boomerang: true }).ok, true);
});
