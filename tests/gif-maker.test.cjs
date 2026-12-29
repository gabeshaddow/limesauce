'use strict';
// GIF maker engine (gif-maker.cjs): the two GIF passes, live progress, the size limit that is
// checked on the finished file and tried again smaller, cancel, the size test, the list of what
// was made, and Copy / Open only ever touching a file this tool made.
// ffmpeg and ffprobe are stand-ins here; the real runs are recorded in CHANGELOG.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createGifMaker } = require('../gif-maker.cjs');
const core = require('../gif-core.cjs');

const PROBE = { format: { duration: '12.0' }, streams: [{ codec_type: 'video', codec_name: 'h264', width: 1280, height: 720, avg_frame_rate: '30/1' }, { codec_type: 'audio', codec_name: 'aac' }] };
const until = async (fn, what = 'condition') => { for (let i = 0; i < 400; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 5)); } throw new Error('timed out waiting for ' + what); };
const widthOf = (args) => Number(/scale=(\d+):/.exec(args[args.indexOf('-filter_complex') + 1])[1]);

/** A throwaway folder with stand-in ffmpeg/ffprobe files, a source "video", and controllable fake runs. */
function rig({ sizeOf = () => 1000, auto = true, exit = () => 0, probe = PROBE, extra = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gif-'));
  const ffmpeg = path.join(root, 'ffmpeg.exe'); fs.writeFileSync(ffmpeg, '');
  fs.writeFileSync(path.join(root, 'ffprobe.exe'), '');
  const font = path.join(root, 'bold.ttf'); fs.writeFileSync(font, 'font');
  const vid = path.join(root, 'in.mp4'); fs.writeFileSync(vid, 'v');
  const runs = [], children = [], captures = [], added = [], copied = [], staged = [];
  const capture = async (bin, args) => {
    captures.push(args);
    if (/ffprobe/.test(bin)) return { code: 0, out: JSON.stringify(probe), err: '' };
    if (args.includes('-frames:v')) { fs.writeFileSync(args.at(-1), 'jpg'); return { code: 0, out: '', err: '' }; }
    return { code: 1, out: '', err: 'unexpected' };
  };
  const spawnFn = (bin, args, opts) => {
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    const out = path.resolve(opts.cwd, args.at(-1));
    const n = runs.length;
    child.finish = (code = exit(args, n)) => {
      if (child.done) return; child.done = true;
      if (code === 0) fs.writeFileSync(out, 'y'.repeat(sizeOf(args, n)));
      else child.stderr.emit('data', 'ffmpeg version n9\n[gif @ 0000023046d3a080] Conversion failed: boom\n');
      child.emit('close', code);
    };
    child.kill = () => { child.killed = true; fs.writeFileSync(out, 'partial'); child.done = true; child.emit('close', 1); };
    runs.push(args); children.push(child);
    staged.push(fs.readdirSync(opts.cwd).sort());
    if (auto) setImmediate(() => { if (args.includes('-progress')) child.stdout.emit('data', 'out_time_us=2000000\nprogress=continue\n'); setImmediate(() => child.finish()); });
    return child;
  };
  const make = (more = {}) => createGifMaker({ ffmpeg, outDir: path.join(root, 'out'), dataDir: path.join(root, 'data'), workRoot: root, fonts: [font], assets: { add: (f, x) => { added.push([f, x]); return { id: 'a1' }; } }, capture, spawnFn, copyFile: async (f) => { copied.push(f); return { ok: true }; }, ...extra, ...more });
  return { root, vid, runs, children, captures, added, copied, staged, g: make(), make };
}
const isFinal = (a) => a.includes('-progress');

test('status and probe: real facts when ffmpeg is there, plain refusals when it is not', async () => {
  const r = rig();
  const st = r.g.status();
  assert.equal(st.available, true); assert.equal(st.job, null); assert.deepEqual(st.recent, []);
  assert.deepEqual(st.targetChoices, core.TARGET_CHOICES); assert.equal(st.defaults.seconds, 4);
  const p = await r.g.probe(r.vid);
  assert.deepEqual([p.ok, p.probe.width, p.probe.height, p.probe.duration], [true, 1280, 720, 12]);
  await r.g.probe(r.vid);
  assert.equal(r.captures.length, 1, 'the facts of a file are read once');
  assert.equal((await r.g.probe(path.join(r.root, 'notes.txt'))).ok, false);
  assert.equal((await r.g.probe('')).ok, false);
  const none = r.make({ ffmpeg: path.join(r.root, 'nope.exe') });
  assert.equal(none.status().available, false);
  assert.match((await none.make(r.vid)).error, /helper is not on this PC yet\. Press Get helpers/);
});

test('plan: what a run would make, without running anything', async () => {
  const r = rig();
  const p = await r.g.plan(r.vid, { start: 2, seconds: 4, crop: { aspect: '1:1' }, caption: { text: 'hello' } });
  assert.deepEqual([p.ok, p.width, p.height, p.frames, p.seconds], [true, 480, 480, 60, 4]);
  assert.deepEqual(p.crop, { w: 720, h: 720, x: 280, y: 0 }); assert.deepEqual(p.caption.lines, ['hello']);
  assert.match(p.outName, /^in \d{8}-\d{6}\.gif$/);
  assert.equal(r.runs.length, 0);
});

test('make: a GIF takes two passes, reports progress, lands in the list and the Library, source untouched', async () => {
  const r = rig({ sizeOf: (a) => (isFinal(a) ? 4321 : 10) });
  const seen = [];
  r.g.onChange((s) => { if (s.job) seen.push(s.job.stage + ':' + s.job.percent); });
  const res = await r.g.make(r.vid, { start: 2, seconds: 4 });
  assert.equal(res.ok, true);
  assert.deepEqual([res.bytes, res.width, res.height, res.frames, res.seconds, res.format, res.tries, res.assetId], [4321, 480, 270, 60, 4, 'gif', 1, 'a1']);
  assert.equal(r.runs.length, 2);
  assert.equal(r.runs[0].at(-1), 'palette.png'); assert.match(r.runs[0][r.runs[0].indexOf('-filter_complex') + 1], /palettegen/);
  assert.match(r.runs[1][r.runs[1].indexOf('-filter_complex') + 1], /paletteuse/);
  assert.ok(r.runs[1].at(-1).endsWith('result.gif') && !r.runs[1].at(-1).startsWith(path.join(r.root, 'out')), 'made in the work folder, moved into place when whole');
  assert.ok(res.file.startsWith(path.join(r.root, 'out')) && res.file.endsWith('.gif'));
  assert.ok(seen.includes('colors:0') && seen.includes('drawing:50') && seen.includes('finishing:100'), seen.join(' '));
  assert.equal(r.g.state().job, null);
  const list = r.g.list();
  assert.equal(list.length, 1); assert.equal(list[0].id, res.id); assert.equal(list[0].missing, false); assert.ok(list[0].poster && fs.existsSync(list[0].poster), 'the still is cut from the finished file');
  assert.equal(r.added[0][1].origin, 'Mission Control');
  assert.equal(fs.readFileSync(r.vid, 'utf8'), 'v', 'source untouched');
  assert.deepEqual(fs.readdirSync(r.root).filter((n) => /^limesauce-gif-/.test(n)), [], 'the work folder is gone');
  // The list survives a restart, and a file that was deleted is marked, not hidden.
  const again = r.make();
  assert.equal(again.list()[0].id, res.id);
  fs.rmSync(res.file);
  assert.equal(again.list()[0].missing, true);
});

test('make: WebP and MP4 are one run each, with the right ending', async () => {
  const r = rig();
  const w = await r.g.make(r.vid, { format: 'webp' });
  assert.equal(w.ok, true); assert.ok(w.file.endsWith('.webp')); assert.equal(r.runs.length, 1); assert.ok(r.runs[0].includes('libwebp_anim'));
  assert.equal(w.poster, null, 'a moving WebP cannot be read back for a still, so the row shows the file itself');
  const m = await r.g.make(r.vid, { format: 'mp4' });
  assert.equal(m.ok, true); assert.ok(m.file.endsWith('.mp4')); assert.ok(r.runs[1].includes('libx264'));
});

test('make: the caption lines and a font are staged as files; with no font the run says so', async () => {
  const r = rig();
  const res = await r.g.make(r.vid, { caption: { text: "it's 100% done: [x]" } });
  assert.equal(res.ok, true);
  assert.ok(r.staged[0].includes('font.ttf') && r.staged[0].includes('caption0.txt'));
  assert.ok(!r.runs.flat().some((a) => String(a).includes('100%')), 'the text never sits in the arguments');
  const none = r.make({ fonts: [path.join(r.root, 'missing.ttf')] });
  assert.match((await none.make(r.vid, { caption: { text: 'hi' } })).error, /No bold font/);
  assert.equal((await none.make(r.vid, {})).ok, true, 'without a caption no font is needed');
});

test('size limit: weighed first, tried again smaller, and only done when the file is really under', async () => {
  // The stand-in makes a file whose weight follows the picture width, like a real GIF does.
  const weight = (a) => (a.at(-1) === 'palette.png' ? 10 : a.includes('-frames:v') ? 4000 : Math.round(widthOf(a) ** 2 * 12));
  const r = rig({ sizeOf: weight });
  const res = await r.g.make(r.vid, { start: 0, seconds: 10, width: 640, targetMB: 1 });
  assert.equal(res.ok, true);
  assert.ok(res.bytes <= core.MB, 'under the limit: ' + res.bytes);
  assert.equal(res.underTarget, true); assert.equal(res.targetBytes, core.MB);
  assert.ok(res.width < 640); assert.match(res.note, /^Made at \d+ px wide/);
  assert.ok(res.tries >= 2, 'the first real try was over, so it was made again');
  assert.equal(res.settings.width, res.width); assert.equal(res.asked.width, 640);
  assert.equal(fs.statSync(res.file).size, res.bytes);
});

test('size limit: a file already under is made as asked, and one that cannot fit fails and leaves nothing', async () => {
  const small = rig({ sizeOf: () => 500 });
  const ok = await small.g.make(small.vid, { width: 640, targetMB: 1 });
  assert.deepEqual([ok.ok, ok.width, ok.tries, ok.note, ok.underTarget], [true, 640, 1, '', true]);
  const big = rig({ sizeOf: (a) => (a.at(-1) === 'palette.png' ? 10 : 3 * core.MB) });
  const res = await big.g.make(big.vid, { width: 640, targetMB: 1 });
  assert.equal(res.ok, false); assert.match(res.error, /could not be made to fit under 1\.0 MB\. The smallest try was 3\.0 MB/);
  assert.deepEqual(fs.existsSync(path.join(big.root, 'out')) ? fs.readdirSync(path.join(big.root, 'out')) : [], [], 'no over-the-limit file is left behind');
  assert.deepEqual(big.g.list(), []);
});

test('one at a time, cancel removes the half-made file, and a failed run says why in plain words', async () => {
  const r = rig({ auto: false });
  const first = r.g.make(r.vid, { format: 'mp4' });
  await until(() => r.children.length === 1, 'the run to start');
  assert.match((await r.g.make(r.vid)).error, /already being made/);
  assert.equal((await r.g.estimate(r.vid, {})).superseded, true, 'no size test while the real work runs');
  assert.equal(r.g.cancel().ok, true);
  const res = await first;
  assert.deepEqual([res.ok, res.cancelled], [false, true]);
  assert.deepEqual(fs.readdirSync(path.join(r.root, 'out')), [], 'a half-made file never reaches the GIFs folder');
  assert.equal(r.g.cancel().ok, false);
  const bad = rig({ exit: () => 1 });
  const f = await bad.g.make(bad.vid, {});
  assert.equal(f.ok, false); assert.equal(f.error, 'ffmpeg could not read the colors: Conversion failed: boom');
});

test('estimate: a short range is encoded whole, a long one from one frame and two pieces; the newest request wins', async () => {
  const r = rig({ sizeOf: (a) => (a[a.indexOf('-frames:v') + 1] === '1' ? 50000 : 50000 + 14 * 10000) });
  const e = await r.g.estimate(r.vid, { start: 1, seconds: 10, fps: 20 });
  assert.equal(e.ok, true); assert.equal(r.runs.length, 3);
  assert.deepEqual(e.estimate, { bytes: 50000 + 199 * 10000, whole: false });
  assert.equal(e.fits, null); assert.deepEqual([e.width, e.height, e.frames], [480, 270, 200]);
  assert.ok(r.runs.every((a) => /split\[a\]\[b\]/.test(a[a.indexOf('-filter_complex') + 1])), 'test pieces are real two-pass GIF encodes');
  const lim = await r.g.estimate(r.vid, { start: 1, seconds: 10, fps: 20, targetMB: 1 });
  assert.equal(lim.fits, false);
  const short = rig({ sizeOf: () => 777 });
  const s = await short.g.estimate(short.vid, { seconds: 1.5 });
  assert.deepEqual(s.estimate, { bytes: 777, whole: true }); assert.equal(short.runs.length, 1);
  const slow = rig({ auto: false });
  const a = slow.g.estimate(slow.vid, { seconds: 10 });
  await until(() => slow.children.length === 1, 'the first test to start');
  const b = slow.g.estimate(slow.vid, { seconds: 10, width: 320 });
  assert.equal(slow.children[0].killed, true, 'the older test is stopped');
  assert.equal((await a).superseded, true);
  await until(() => slow.children.length === 2, 'the newer test to start');
  for (let i = 1; i < 4; i++) { await until(() => slow.children.length > i, 'run ' + i); slow.children[i].finish(0); }
  assert.equal((await b).ok, true);
});

test('strip and frame: real frames spread over the file, cached on disk', async () => {
  const r = rig();
  const s = await r.g.strip(r.vid, { count: 8 });
  assert.equal(s.ok, true); assert.equal(s.frames.length, 8);
  assert.ok(s.frames.every((f, i) => fs.existsSync(f.file) && (i === 0 || f.t > s.frames[i - 1].t)));
  assert.equal(s.frames[0].t, 0.75); assert.equal(s.frames.at(-1).t, 11.25);
  const before = r.captures.length;
  await r.g.strip(r.vid, { count: 8 });
  assert.equal(r.captures.length, before, 'the second ask is served from disk');
  const f = await r.g.frame(r.vid, { t: 99 });
  assert.equal(f.ok, true); assert.ok(f.t <= 12);
});

test('copy, open and the list: only files this tool made; removing a row keeps the file', async () => {
  const r = rig();
  const res = await r.g.make(r.vid, {});
  assert.equal(r.g.outputOf(res.id), res.file);
  assert.equal(r.g.outputOf('nope'), null);
  assert.equal(r.g.outputOf(r.vid), null, 'a path is not an id');
  assert.equal((await r.g.copy(res.id)).ok, true); assert.deepEqual(r.copied, [res.file]);
  assert.match((await r.g.copy('nope')).error, /not there any more/);
  assert.equal(r.g.remove(res.id).ok, true);
  assert.deepEqual(r.g.list(), []); assert.ok(fs.existsSync(res.file), 'the file stays');
  await r.g.make(r.vid, { format: 'mp4' });
  assert.equal(r.g.list().length, 1); r.g.clear(); assert.deepEqual(r.g.list(), []);
});

test('cancel before a pass has started stops that pass at once; a refused plan runs nothing', async () => {
  const r = rig({ auto: false });
  let hit = false;
  // The page hears "colors" just before pass 1 is started. Cancel lands right then.
  r.g.onChange((s) => { if (!hit && s.job && s.job.stage === 'colors') { hit = true; r.g.cancel(); } });
  const res = await r.g.make(r.vid, {});
  assert.deepEqual([res.ok, res.cancelled], [false, true]);
  assert.equal(r.children.length, 1); assert.equal(r.children[0].killed, true, 'the pass that started after Cancel is stopped');
  assert.deepEqual(fs.readdirSync(path.join(r.root, 'out')), []);
  // Cancel while the file is still being read: no pass is started at all.
  const q = rig({ auto: false });
  const run = q.g.make(q.vid, { targetMB: 8 });
  assert.equal(q.g.cancel().ok, true);
  assert.equal((await run).cancelled, true);
  assert.equal(q.children.length, 0);
  // Back and forth over too many frames is refused before anything runs.
  const big = rig({ probe: { ...PROBE, format: { duration: '60.0' } } });
  const no = await big.g.make(big.vid, { seconds: 60, width: 1280, fps: 30, speed: 0.25, boomerang: true });
  assert.equal(no.ok, false); assert.match(no.error, /Back and forth keeps every frame in memory/);
  assert.equal(big.runs.length, 0);
  assert.equal((await big.g.plan(big.vid, { seconds: 60, width: 1280, fps: 30, speed: 0.25, boomerang: true })).ok, false);
});
