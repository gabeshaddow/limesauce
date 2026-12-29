'use strict';
// media-thumbs.cjs: the one thumbnail service. Pure parts (kinds, sizes, arguments), the cache rules
// with a stand-in ffmpeg, and a real run on files made here: a video, a see-through picture, a song
// with cover art and a song without.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const T = require('../media-thumbs.cjs');

const DIR = require('../paths.cjs').FFMPEG_DIR || '';
const FFMPEG = path.join(DIR, 'ffmpeg.exe');
const HAVE = fs.existsSync(FFMPEG);
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), n));

test('kinds and sizes', () => {
  assert.equal(T.kindOf('C:/a/b.MOV'), 'video');
  assert.equal(T.kindOf('C:/a/b.png'), 'image');
  assert.equal(T.kindOf('C:/a/b.m4a'), 'audio');
  assert.equal(T.kindOf('C:/a/b.srt'), 'other');
  assert.equal(T.snapSize(100), 160); assert.equal(T.snapSize(321), 480); assert.equal(T.snapSize(4000), 720);
});

test('arguments: a typical frame a moment in, a waveform with a see-through background', () => {
  const f = T.frameArgs({ input: 'in.mp4', at: 1, width: 320, output: 'o.jpg', pick: true });
  assert.deepEqual(f.slice(f.indexOf('-ss'), f.indexOf('-ss') + 2), ['-ss', '1']);
  assert.match(f[f.indexOf('-vf') + 1], /^thumbnail=24,scale='min\(320,iw\)':-2$/);
  assert.equal(T.frameArgs({ input: 'in.mp4', at: 0, output: 'o.jpg' }).includes('-ss'), false);
  assert.match(T.waveArgs({ input: 'a.mp3', width: 320, output: 'w.png' }).join(' '), /showwavespic=s=640x179/);
  assert.deepEqual(T.coverArgs({ input: 'a.mp3', output: 'c.jpg' }).slice(7, 11), ['-an', '-map', '0:v:0', '-frames:v']);
});

test('cache: made once, kept by file identity, a changed file gets a new one, missing and odd files say so', async () => {
  const root = tmp('thumbs-');
  const src = path.join(root, 'clip.mp4'); fs.writeFileSync(src, 'v');
  const runs = [];
  const run = async (bin, args) => { runs.push(args); fs.writeFileSync(args.at(-1), 'jpg'); return true; };
  const s = T.createMediaThumbs({ ffmpeg: 'ffmpeg', cacheDir: path.join(root, 'cache'), run });
  const [a, b] = await Promise.all([s.get(src), s.get(src)]);
  assert.equal(a.ok, true); assert.equal(a.source, 'frame'); assert.equal(fs.existsSync(a.file), true);
  assert.equal(b.file, a.file); assert.equal(runs.length, 1, 'two asks at once make one thumbnail');
  await s.get(src); assert.equal(runs.length, 1, 'the second look is read from disk');
  fs.writeFileSync(src, 'changed'); const later = new Date(Date.now() + 5000); fs.utimesSync(src, later, later);
  const c = await s.get(src); assert.notEqual(c.file, a.file, 'an edited file gets a new thumbnail');
  assert.equal((await s.get(path.join(root, 'gone.mp4'))).error, 'The file is not there any more.');
  assert.deepEqual(await s.get(path.join(root, 'clip.mp4.json').replace('.json', '') + '.txt').then((r) => r.kind), 'other');
  assert.equal((await s.get('relative.mp4')).ok, false, 'only full paths');
  fs.rmSync(root, { recursive: true, force: true });
});

test('cache: a failed frame falls back to the first frame; a song with no cover is remembered and gets its sound wave', async () => {
  const root = tmp('thumbs-');
  const vid = path.join(root, 'short.mp4'); fs.writeFileSync(vid, 'v');
  const song = path.join(root, 'song.mp3'); fs.writeFileSync(song, 'a');
  const runs = [];
  const run = async (bin, args) => {
    runs.push(args.join(' '));
    if (args.includes('-ss')) return false; // too short to seek a second in
    if (args.includes('0:v:0')) return false; // no cover art
    fs.writeFileSync(args.at(-1), 'x'); return true;
  };
  const s = T.createMediaThumbs({ ffmpeg: 'ffmpeg', cacheDir: path.join(root, 'cache'), run });
  assert.equal((await s.get(vid)).source, 'frame');
  const w = await s.get(song, { width: 320 });
  assert.equal(w.source, 'wave'); assert.match(w.file, /\.png$/);
  const before = runs.length;
  await s.get(song, { width: 480 });
  assert.equal(runs.slice(before).some((r) => r.includes('0:v:0')), true, 'a new size asks for the cover once');
  const n = runs.length; await s.get(song, { width: 480 }); assert.equal(runs.length, n);
  fs.rmSync(root, { recursive: true, force: true });
});

test('prune: half-made files go, then the least recently looked at, down to 80% of the limit', () => {
  const root = tmp('thumbs-');
  const cache = path.join(root, 'cache'); fs.mkdirSync(path.join(cache, 'ab'), { recursive: true });
  const old = Date.now() / 1000 - 3600;
  for (let i = 0; i < 10; i++) { const f = path.join(cache, 'ab', `t${i}.jpg`); fs.writeFileSync(f, Buffer.alloc(1000)); fs.utimesSync(f, old + i, old + i); }
  const part = path.join(cache, 'ab', 'x.1.part.jpg'); fs.writeFileSync(part, Buffer.alloc(500)); fs.utimesSync(part, old, old);
  const s = T.createMediaThumbs({ ffmpeg: 'ffmpeg', cacheDir: cache, maxBytes: 6000, run: async () => true });
  const r = s.prune();
  assert.equal(fs.existsSync(part), false);
  assert.ok(r.bytes <= 4800, `trimmed to 80%: ${r.bytes}`);
  assert.equal(fs.existsSync(path.join(cache, 'ab', 't0.jpg')), false, 'oldest first');
  assert.equal(fs.existsSync(path.join(cache, 'ab', 't9.jpg')), true, 'newest kept');
  assert.equal(s.stats().bytes, r.bytes);
  assert.equal(s.clear().removed, r.files); assert.equal(s.stats().files, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('real ffmpeg: a video frame, a see-through picture, cover art and a sound wave', { skip: !HAVE && 'ffmpeg is not on this PC', timeout: 120000 }, async () => {
  const root = tmp('thumbs-real-');
  const ff = (args) => execFileSync(FFMPEG, ['-hide_banner', '-v', 'error', '-y', ...args], { windowsHide: true, timeout: 60000 });
  const vid = path.join(root, 'clip.mp4'), png = path.join(root, 'logo.png'), cover = path.join(root, 'cover.jpg'), withArt = path.join(root, 'with art.mp3'), bare = path.join(root, 'bare.wav');
  ff(['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=4', '-pix_fmt', 'yuv420p', vid]);
  ff(['-f', 'lavfi', '-i', 'color=c=red@0.5:s=800x600,format=rgba', '-frames:v', '1', png]);
  ff(['-f', 'lavfi', '-i', 'testsrc=s=500x500', '-frames:v', '1', cover]);
  ff(['-f', 'lavfi', '-i', 'sine=f=440:d=3', '-i', cover, '-map', '0:a', '-map', '1:v', '-c:v', 'mjpeg', '-disposition:v', 'attached_pic', withArt]);
  ff(['-f', 'lavfi', '-i', 'sine=f=220:d=3', bare]);
  const s = T.createMediaThumbs({ ffmpeg: FFMPEG, cacheDir: path.join(root, 'cache') });
  const t0 = Date.now();
  const [v, p, a, b] = await Promise.all([s.get(vid), s.get(png), s.get(withArt), s.get(bare)]);
  const took = Date.now() - t0;
  assert.equal(v.source, 'frame'); assert.match(v.file, /\.jpg$/);
  assert.equal(p.source, 'image'); assert.match(p.file, /\.png$/, 'a see-through picture stays see-through');
  assert.equal(a.source, 'cover');
  assert.equal(b.source, 'wave');
  for (const r of [v, p, a, b]) assert.ok(fs.statSync(r.file).size > 200, `${r.source} is a real file`);
  const dims = (f) => execFileSync(path.join(DIR, 'ffprobe.exe'), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', f]).toString().trim();
  assert.equal(dims(v.file), '320,180'); assert.equal(dims(p.file), '320,240');
  const t1 = Date.now(); await s.get(vid); assert.ok(Date.now() - t1 < 50, 'the second look is from disk');
  assert.ok(took < 30000, `four thumbnails in ${took} ms`);
  fs.rmSync(root, { recursive: true, force: true });
});

test('still arguments: an exact moment, a set height, an upscale, a tone map, a flattened picture and a coloured sound wave', () => {
  const v = T.stillArgs({ input: 'in.mp4', at: 2, width: 480, upscale: true, q: 3, output: 'o.jpg' });
  assert.deepEqual(v.slice(v.indexOf('-ss'), v.indexOf('-ss') + 4), ['-ss', '2.000', '-i', 'in.mp4']);
  assert.equal(v[v.indexOf('-vf') + 1], 'scale=480:-2'); assert.equal(v[v.indexOf('-q:v') + 1], '3');
  assert.equal(T.stillArgs({ input: 'in.mp4', at: 0, height: 361, output: 'o.jpg' })[T.stillArgs({ input: 'in.mp4', at: 0, height: 361, output: 'o.jpg' }).indexOf('-vf') + 1], 'scale=-2:362');
  assert.equal(T.stillArgs({ input: 'in.mp4', width: 640, output: 'o.jpg' }).find((a) => a.startsWith('scale')), "scale='min(640,iw)':-2", 'never made bigger unless asked');
  assert.match(T.stillArgs({ input: 'in.mp4', width: 960, upscale: true, filter: 'zscale=t=linear', output: 'o.jpg' }).join(' '), /scale=960:-2,zscale=t=linear/);
  const i = T.stillArgs({ input: 'a.png', kind: 'image', width: 960, flatten: true, output: 'o.jpg' });
  assert.match(i[i.indexOf('-vf') + 1], /^scale='min\(960,iw\)':-1:flags=lanczos,split\[a\]\[b\];\[a\]drawbox=c=white/);
  assert.equal(i.includes('-ss'), false); assert.equal(i.at(-2), '1', 'one picture, written in place');
  const p = T.stillArgs({ input: 'a.png', kind: 'image', width: 960, flatten: true, png: true, output: 'o.png' });
  assert.equal(p.includes('-q:v'), false); assert.doesNotMatch(p.join(' '), /drawbox/, 'a PNG keeps its see-through parts');
  assert.match(T.stillArgs({ input: 'a.mp3', kind: 'audio', width: 640, waveColor: '7cb518', waveRatio: 0.3, output: 'w.png' }).join(' '), /showwavespic=s=640x192:colors=0x7cb518/);
});

test('still: kept by file identity and options, in the tool\'s own folder when it asks, one run for two asks, urgent asks go first', async () => {
  const root = tmp('thumbs-still-');
  const src = path.join(root, 'clip.mp4'); fs.writeFileSync(src, 'v');
  const gif = path.join(root, 'made.gif'); fs.writeFileSync(gif, 'g');
  const runs = [];
  let hold = null; const held = new Promise((r) => { hold = r; });
  const run = async (bin, args, o) => { runs.push({ args, o }); if (args.includes('9.000')) await held; fs.writeFileSync(args.at(-1), 'jpg'); return true; };
  const s = T.createMediaThumbs({ ffmpeg: 'ffmpeg', cacheDir: path.join(root, 'cache'), run, concurrency: 1 });
  const own = path.join(root, 'tool-cache');
  const [a, b] = await Promise.all([s.still(src, { at: 2, width: 480, dir: own, timeoutMs: 30000 }), s.still(src, { at: 2, width: 480, dir: own })]);
  assert.equal(a.ok, true); assert.equal(a.at, 2); assert.equal(a.kind, 'video'); assert.equal(b.file, a.file);
  assert.equal(path.dirname(a.file), own, 'kept in the tool\'s own folder'); assert.equal(runs.length, 1); assert.equal(runs[0].o.timeoutMs, 30000);
  await s.still(src, { at: 2, width: 480, dir: own }); assert.equal(runs.length, 1, 'read from disk the second time');
  assert.notEqual((await s.still(src, { at: 3, width: 480, dir: own })).file, a.file, 'another moment is another picture');
  const shared = await s.still(src, { at: 2, width: 480 });
  assert.ok(shared.file.startsWith(path.join(root, 'cache')), 'without a folder it lives in the shared cache');
  const g = await s.still(gif, { kind: 'video', height: 120, q: 5 });
  assert.equal(g.kind, 'video'); assert.ok(runs.at(-1).args.includes('-ss'), 'a GIF can be asked for as a frame');
  // One slot: a slow run holds it; a plain ask then an urgent ask wait, and the urgent one runs first.
  const slow = s.still(src, { at: 9 });
  await new Promise((r) => setImmediate(r));
  const order = [];
  const plain = s.still(src, { at: 10 }).then(() => order.push('plain'));
  const urgent = s.still(src, { at: 11, urgent: true }).then(() => order.push('urgent'));
  hold(); await Promise.all([slow, plain, urgent]);
  assert.deepEqual(order, ['urgent', 'plain']);
  fs.writeFileSync(src, 'changed'); const later = new Date(Date.now() + 5000); fs.utimesSync(src, later, later);
  assert.notEqual((await s.still(src, { at: 2, width: 480, dir: own })).file, a.file, 'an edited file gets a new picture');
  assert.equal((await s.still(path.join(root, 'gone.mp4'))).error, 'The file is not there any more.');
  const failing = T.createMediaThumbs({ ffmpeg: 'ffmpeg', cacheDir: path.join(root, 'c2'), run: async (bin, args) => { fs.writeFileSync(args.at(-1), 'half'); return false; } });
  const f = await failing.still(src, { at: 1 });
  assert.equal(f.ok, false); assert.equal(f.error, 'No picture could be made from this file.');
  assert.equal(fs.readdirSync(path.join(root, 'c2'), { recursive: true }).filter((n) => /\.jpg$/.test(n)).length, 0, 'a failed run leaves no picture behind');
  fs.rmSync(root, { recursive: true, force: true });
});

test('real ffmpeg: still at an exact moment, a set height, a flattened picture and a sound wave', { skip: !HAVE && 'ffmpeg is not on this PC', timeout: 120000 }, async () => {
  const root = tmp('thumbs-still-real-');
  const ff = (args) => execFileSync(FFMPEG, ['-hide_banner', '-v', 'error', '-y', ...args], { windowsHide: true, timeout: 60000 });
  const vid = path.join(root, 'clip.mp4'), png = path.join(root, 'logo.png'), wav = path.join(root, 'tone.wav');
  ff(['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=4', '-pix_fmt', 'yuv420p', vid]);
  ff(['-f', 'lavfi', '-i', 'color=c=red@0.5:s=800x600,format=rgba', '-frames:v', '1', png]);
  ff(['-f', 'lavfi', '-i', 'sine=f=220:d=3', wav]);
  const s = T.createMediaThumbs({ ffmpeg: FFMPEG, cacheDir: path.join(root, 'cache') });
  const dims = (f) => execFileSync(path.join(DIR, 'ffprobe.exe'), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', f]).toString().trim();
  const a = await s.still(vid, { at: 2.5, height: 120, q: 5 });
  assert.equal(a.ok, true); assert.equal(dims(a.file), '214,120');
  const b = await s.still(vid, { at: 1, width: 1600, upscale: true });
  assert.equal(dims(b.file), '1600,900');
  const c = await s.still(png, { kind: 'image', width: 400, flatten: true });
  assert.match(c.file, /\.jpg$/); assert.equal(dims(c.file), '400,300');
  const w = await s.still(wav, { kind: 'audio', width: 640, waveColor: '7cb518', waveRatio: 0.3 });
  assert.match(w.file, /\.png$/); assert.equal(dims(w.file), '640,192');
  fs.rmSync(root, { recursive: true, force: true });
});

test('still: a file that lives only for a moment (a test encode) can be kept by a name the tool gives, not by the passing file', async () => {
  const root = tmp('thumbs-still-name-');
  const runs = [];
  const run = async (bin, args) => { runs.push(args); fs.writeFileSync(args.at(-1), 'jpg'); return true; };
  const s = T.createMediaThumbs({ ffmpeg: 'ffmpeg', cacheDir: path.join(root, 'cache'), run });
  const own = path.join(root, 'tool');
  const piece = (n) => { const d = fs.mkdtempSync(path.join(root, 'work-')); const f = path.join(d, 'piece1.mp4'); fs.writeFileSync(f, 'v'.repeat(n)); return f; };
  const a = await s.still(piece(10), { at: 1, width: 960, upscale: true, q: 2, dir: own, name: 'settings-1' });
  const b = await s.still(piece(12), { at: 1, width: 960, upscale: true, q: 2, dir: own, name: 'settings-1' });
  assert.equal(a.ok, true); assert.equal(b.file, a.file, 'the same name and options are the same picture'); assert.equal(runs.length, 1);
  assert.notEqual((await s.still(piece(10), { at: 1, width: 960, upscale: true, q: 2, dir: own, name: 'settings-2' })).file, a.file, 'another name is another picture');
  assert.notEqual((await s.still(piece(10), { at: 2, width: 960, upscale: true, q: 2, dir: own, name: 'settings-1' })).file, a.file, 'other options are another picture');
  fs.rmSync(root, { recursive: true, force: true });
});
