'use strict';
// File shrinker engine (file-shrinker.cjs): the queue, live progress, the size limit check with
// its retry, cancel, retry, pause, what survives a restart, and the saved presets.
// ffmpeg and ffprobe are stand-ins here; the real run is recorded in CHANGELOG.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createFileShrinker } = require('../file-shrinker.cjs');
const core = require('../shrink-core.cjs');

const ENCODERS = ' V....D libx264              x (codec h264)\n V....D h264_nvenc           x (codec h264)\n V....D h264_amf             x (codec h264)\n V....D libx265              x (codec hevc)\n A....D aac                  AAC\n A....D libopus              Opus\n V....D mjpeg                MJPEG\n V....D png                  PNG\n V....D libwebp              WebP\n';
const PROBE = { format: { format_name: 'mov,mp4', format_long_name: 'QuickTime / MOV', duration: '20.0', bit_rate: '12000000' }, streams: [{ codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, avg_frame_rate: '30/1' }, { codec_type: 'audio', codec_name: 'aac', channels: 2, bit_rate: '128000' }] };
const tick = (n = 4) => new Promise((r) => { const go = (i) => (i ? setImmediate(() => go(i - 1)) : r()); go(n); });
const until = async (fn, what = 'condition') => { for (let i = 0; i < 400; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 5)); } throw new Error('timed out waiting for ' + what); };

/** A throwaway folder with stand-in ffmpeg/ffprobe files, a source "video", and controllable fake runs. */
/** The looks the shrinker takes before a size limit: short weighed pieces and the two sides of the sound. They are not tries. */
const isLook = (args) => /\.h264$/.test(args.at(-1)) || args.some((x) => /astats/.test(x));
const tries = (r) => r.runs.filter((x) => !isLook(x));

function rig({ weighOf = () => 1000, sizeOf = () => 100000, auto = true, exit = () => 0, nvenc = true, probe = PROBE, bytes = 500000, onCapture = null, errOf = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shrink-'));
  const ffmpeg = path.join(root, 'ffmpeg.exe'); fs.writeFileSync(ffmpeg, '');
  fs.writeFileSync(path.join(root, 'ffprobe.exe'), '');
  const vid = path.join(root, 'in.mp4'); fs.writeFileSync(vid, 'x'.repeat(bytes));
  const runs = [], children = [], captures = [], added = [];
  const capture = async (bin, args) => {
    captures.push(args);
    const own = onCapture ? onCapture(bin, args) : null;
    if (own) return own;
    if (args.includes('-encoders')) return { code: 0, out: ENCODERS, err: '' };
    if (args.includes('lavfi')) return { code: nvenc && args.includes('h264_nvenc') ? 0 : 1, out: '', err: 'no device' };
    if (/ffprobe/.test(bin)) return { code: 0, out: JSON.stringify(probe), err: '' };
    if (args.includes('-frames:v')) { fs.writeFileSync(args.at(-1), 'jpg'); return { code: 0, out: '', err: '' }; }
    return { code: 1, out: '', err: 'unexpected' };
  };
  const spawnFn = (bin, args, opts) => {
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    const out = args.at(-1);
    child.finish = (code = exit(args, runs.length)) => {
      if (child.done) return; child.done = true;
      if (code === 0 && out !== '-') fs.writeFileSync(out, 'y'.repeat(isLook(args) ? weighOf(args) : sizeOf(args, runs.length)));
      if (code !== 0) child.stderr.emit('data', 'ffmpeg version n9\nConversion failed: boom\n');
      else if (errOf) child.stderr.emit('data', errOf(args) || '');
      child.emit('close', code);
    };
    child.kill = () => { child.killed = true; if (out !== '-') fs.writeFileSync(out, 'partial'); child.done = true; child.emit('close', 1); };
    runs.push(args); children.push(child);
    assert.ok(fs.existsSync(opts.cwd), 'runs in its own temp folder, where the two pass logs go');
    if (auto) setImmediate(() => { child.stdout.emit('data', 'frame=300\nfps=120.0\nout_time_us=10000000\nspeed=4.0x\nprogress=continue\n'); setImmediate(() => child.finish()); });
    return child;
  };
  const make = (extra = {}) => createFileShrinker({ ffmpeg, outDir: path.join(root, 'out'), dataDir: path.join(root, 'data'), assets: { add: (f, x) => { added.push([f, x]); return { id: 'a1' }; } }, capture, spawnFn, ...extra });
  const s = make();
  const job = (id) => s.list().find((j) => j.id === id);
  const done = (id) => until(() => !['queued', 'running'].includes(job(id).status), 'job to end');
  return { root, vid, runs, children, captures, added, s, make, job, done };
}

test('status: what this PC can really encode, and nothing when ffmpeg is missing', async () => {
  const r = rig();
  const st = await r.s.status();
  assert.equal(st.available, true);
  assert.deepEqual(st.caps.video.h264, { software: 'libx264', hardware: 'h264_nvenc', rich: true }, 'nvenc passed its test encode, amf did not');
  assert.equal(st.caps.hardwareName, 'NVIDIA NVENC');
  assert.ok(st.presets.some((p) => p.id === 'discord-10') && st.presets.some((p) => p.id === 'archive-hevc') && !st.presets.some((p) => p.id === 'av1-small'), 'no AV1 encoder, no AV1 preset');
  assert.equal(st.defaults.preset, 'balanced');
  assert.equal(r.captures.filter((a) => a.includes('lavfi')).length, 3, 'each listed hardware encoder got one test encode, and the NVIDIA one that works a second with the size-limit settings');
  await r.s.status();
  assert.equal(r.captures.filter((a) => a.includes('-encoders')).length, 1, 'encoders are checked once, not on every open');
  assert.equal((await rig({ nvenc: false }).s.status()).caps.hardwareName, null);
  const none = createFileShrinker({ ffmpeg: path.join(r.root, 'nope.exe'), outDir: r.root, dataDir: path.join(r.root, 'd2') });
  assert.equal(none.available(), false);
  assert.deepEqual(await none.status().then((x) => [x.ok, x.available, x.caps]), [true, false, undefined]);
  assert.match((await none.add([{ file: r.vid, opts: {} }])).error, /helper is not on this PC yet\. Press Get helpers/);
});

test('probe and frame: real files only, read once', async () => {
  const r = rig();
  const notes = path.join(r.root, 'notes.txt'); fs.writeFileSync(notes, 'hi');
  assert.match((await r.s.probe(notes)).error, /Pick a video, audio or picture file/);
  assert.match((await r.s.probe(path.join(r.root, 'gone.mp4'))).error, /not there any more/);
  const p = await r.s.probe(r.vid);
  assert.equal(p.ok, true); assert.equal(p.bytes, 500000); assert.equal(p.probe.video.height, 1080); assert.equal(p.name, 'in.mp4');
  await r.s.probe(r.vid);
  assert.equal(r.captures.filter((a) => a.includes('-show_streams')).length, 1, 'the same unchanged file is not probed twice');
  const f = await r.s.frame(r.vid);
  assert.equal(f.ok, true); assert.equal(f.t, 2, 'the picture comes from a tenth of the way in');
  const args = r.captures.find((a) => a.includes('-frames:v'));
  assert.deepEqual(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 4), ['-ss', '2.000', '-i', r.vid]);
  assert.equal(args[args.indexOf('-vf') + 1], 'scale=640:-2', 'the same frame as before, now from the shared thumbnail service');
  const n = r.captures.length;
  assert.equal((await r.s.frame(r.vid)).file, f.file); assert.equal(r.captures.length, n, 'the frame is cached on disk');
  assert.notEqual((await r.s.frame(r.vid, { t: 7.5, width: 480 })).file, f.file, 'another moment is another picture');
});

test('plan: says what a run would do without running it', async () => {
  const r = rig();
  const p = await r.s.plan(r.vid, core.applyPreset('discord-10'));
  assert.equal(p.ok, true); assert.equal(p.passes, 2); assert.deepEqual(p.estimate, { bytes: 10485760, kind: 'limit' });
  assert.equal(p.encoderLabel, 'x264 (processor)'); assert.match(p.outName, /^in \d{8}-\d{6}-small\.mp4$/); assert.equal(p.inBytes, 500000);
  assert.equal(r.runs.length, 0, 'nothing was encoded');
  assert.match((await r.s.plan(r.vid, { ...core.applyPreset('balanced'), output: { container: 'mp4', dir: path.join(r.root, 'no-such-folder') } })).error, /folder is not there/);
});

test('a job runs to the end: live progress, real sizes, joins the Library, source untouched', async () => {
  const r = rig();
  const seen = [];
  r.s.onChange((jobs) => { const j = jobs[0]; if (j && j.status === 'running' && j.percent) seen.push([j.percent, j.fps, j.eta]); });
  const a = await r.s.add([{ file: r.vid, opts: core.applyPreset('balanced') }]);
  assert.equal(a.ok, true); assert.equal(a.added.length, 1);
  await r.done(a.added[0]);
  const j = r.job(a.added[0]);
  assert.equal(j.status, 'done'); assert.equal(j.inBytes, 500000); assert.equal(j.outBytes, 100000); assert.equal(j.savedPct, 80);
  assert.equal(j.underTarget, null, 'no limit was set, so no limit check is claimed');
  assert.equal(j.encoderLabel, 'x264 (processor)'); assert.equal(j.grew, false); assert.equal(j.assetId, 'a1');
  assert.ok(j.out.startsWith(path.join(r.root, 'out')) && j.out.endsWith('-small.mp4') && fs.existsSync(j.out));
  assert.ok(j.poster && j.outPoster && fs.existsSync(j.outPoster), 'the row has a real frame of the source and of the result');
  assert.deepEqual(seen[0], [50, 120, 3], '10 of 20 seconds at 4x: half done, 3 seconds left');
  assert.equal(r.runs.length, 1); assert.ok(r.runs[0].includes('-crf') && r.runs[0].includes('-progress'));
  assert.equal(r.added[0][1].origin, 'Mission Control');
  assert.equal(fs.readFileSync(r.vid, 'utf8').length, 500000, 'source untouched');
  assert.equal(r.s.outputOf(j.id), j.out);
  assert.ok(!Object.keys(j).some((k) => k[0] === '_'), 'nothing private leaves the main process');
  assert.equal(JSON.parse(fs.readFileSync(path.join(r.root, 'data', 'shrink-jobs.json'), 'utf8')).jobs[0].status, 'done');
});

// "Keep the original when the copy is not smaller" switched off, for the tests of what happens then.
const always = (o) => ({ ...o, output: { ...o.output, skipBigger: false } });

test('a copy that came out bigger says so, when asked to keep it anyway', async () => {
  const r = rig({ sizeOf: () => 600000 });
  const a = await r.s.add([{ file: r.vid, opts: always(core.applyPreset('gentle')) }]);
  await r.done(a.added[0]);
  assert.equal(r.job(a.added[0]).grew, true); assert.equal(r.job(a.added[0]).savedPct, -20);
});

test('keep the original: a copy that is not smaller is thrown away, and the row says what was tried', async () => {
  const r = rig({ sizeOf: () => 600000 });
  const a = await r.s.add([{ file: r.vid, opts: core.applyPreset('gentle') }]);
  await r.done(a.added[0]);
  const j = r.job(a.added[0]);
  assert.equal(j.status, 'skipped'); assert.equal(j.skip, 'bigger'); assert.equal(j.triedBytes, 600000); assert.equal(j.inBytes, 500000);
  assert.equal(j.out, ''); assert.equal(j.outBytes, null);
  assert.deepEqual(fs.readdirSync(path.join(r.root, 'out')), [], 'the bigger copy is not left on disk');
  assert.equal(r.added.length, 0, 'and nothing joins the Library');
  assert.equal(r.s.outputOf(j.id), null);
  assert.equal(fs.readFileSync(r.vid, 'utf8').length, 500000, 'the original is untouched');
  // A change that was asked for (here a trim) is a reason to keep the copy even when it is not smaller.
  const b = await r.s.add([{ file: r.vid, opts: { ...core.applyPreset('gentle'), trim: { start: 2, end: 9 } } }]);
  await r.done(b.added[0]);
  assert.equal(r.job(b.added[0]).status, 'done'); assert.equal(r.job(b.added[0]).grew, true);
  assert.deepEqual(r.job(b.added[0]).changes, ['trim']);
});

test('keep the original: a file already under its size limit is not encoded at all', async () => {
  const light = { ...PROBE, format: { ...PROBE.format, bit_rate: undefined } };
  const r = rig({ probe: light });
  const a = await r.s.add([{ file: r.vid, opts: core.applyPreset('discord-10') }]);
  await r.done(a.added[0]);
  const j = r.job(a.added[0]);
  assert.equal(j.status, 'skipped'); assert.equal(j.skip, 'under'); assert.equal(j.targetBytes, 10485760); assert.equal(j.inBytes, 500000);
  assert.equal(r.runs.length, 0, 'ffmpeg was never started for it');
  assert.equal(fs.existsSync(path.join(r.root, 'out')), false, 'not even the folder is made');
  assert.equal((await r.s.plan(r.vid, core.applyPreset('discord-10'))).skip, 'under', 'and the page is told before the run');
  assert.equal(r.s.retry(j.id).ok, true, 'it can be run again, for example after switching the option off');
});

test('size limit: two passes, checked after, and made again smaller when it is over', async () => {
  // 20 s into 1 MB. The first try lands over the limit; the next one, at a lower bitrate, fits.
  const kb = (args) => Number(args[args.indexOf('-b:v') + 1].replace('k', ''));
  let first = 0;
  const r = rig({ bytes: 5000000, sizeOf: (args) => { if (!first) first = kb(args); return kb(args) === first ? 1100000 : 1000000; } });
  const opts = { ...core.applyPreset('discord-10'), video: { ...core.applyPreset('discord-10').video, targetMB: 1 } };
  const a = await r.s.add([{ file: r.vid, opts }]);
  await r.done(a.added[0]);
  const j = r.job(a.added[0]);
  assert.equal(j.status, 'done'); assert.equal(j.targetBytes, 1048576); assert.equal(j.attempt, 2);
  assert.equal(j.outBytes, 1000000); assert.equal(j.underTarget, true, 'the finished file is under the limit');
  const t = tries(r);
  assert.deepEqual(t.map((x) => x.at(-1) === '-'), [true, false, false], 'two passes, and then only the second again: the first look at the file still holds');
  assert.ok(kb(t[2]) <= kb(t[0]) * 0.95, 'the second try runs lower by what the first was over');
  assert.equal(j.videoKbps, kb(t[2]));
  assert.equal(j.passes, 2);
});

test('size limit: a file that never fits is reported as over, not passed off as fine', async () => {
  const r = rig({ bytes: 5000000, sizeOf: () => 2000000 });
  const opts = { ...core.applyPreset('discord-10'), video: { ...core.applyPreset('discord-10').video, targetMB: 1 } };
  const a = await r.s.add([{ file: r.vid, opts }]);
  await r.done(a.added[0]);
  const j = r.job(a.added[0]);
  assert.equal(j.status, 'done'); assert.equal(j.attempt, 5); assert.equal(j.underTarget, false);
  assert.equal(tries(r).filter((x) => x.at(-1) !== '-').length, 5, 'five tries and then it stops');
  assert.equal(j.tries.length, 5, 'every try is kept with its size');
  // The size never moved, so later tries make the picture smaller and the note says so in plain words.
  const scales = tries(r).filter((x) => x.includes('-vf')).map((x) => x[x.indexOf('-vf') + 1]);
  assert.ok(scales.some((v) => /scale=/.test(v)), 'a later try makes the picture smaller');
});

test('one at a time, in order; cancel stops the program and removes the half-made file; try again works', async () => {
  const r = rig({ auto: false });
  const a = await r.s.add([{ file: r.vid, opts: core.applyPreset('balanced') }, { file: r.vid, opts: core.applyPreset('chat') }]);
  assert.equal(a.added.length, 2);
  await until(() => r.children.length === 1, 'first run');
  assert.deepEqual(r.s.list().map((j) => j.status), ['running', 'queued']);
  r.children[0].stdout.emit('data', 'out_time_us=5000000\nfps=60\nspeed=2x\nprogress=continue\n');
  assert.equal(r.job(a.added[0]).percent, 25);
  const out = r.job(a.added[0]).out;
  assert.equal(r.s.remove(a.added[0]).ok, false, 'a running job is cancelled, not removed');
  assert.equal(r.s.cancel(a.added[0]).ok, true);
  await until(() => r.job(a.added[0]).status === 'cancelled', 'cancel');
  assert.equal(r.children[0].killed, true); assert.equal(fs.existsSync(out), false, 'no half-made file is left behind');
  assert.equal(r.s.outputOf(a.added[0]), null);
  await until(() => r.children.length === 2, 'second run starts by itself');
  assert.ok(r.runs[1].includes('28'), 'the second file runs with its own settings');
  assert.equal(r.s.cancel(a.added[0]).ok, false, 'nothing to cancel twice');
  assert.equal(r.s.retry(a.added[0]).ok, true);
  assert.deepEqual(r.s.list().map((j) => j.status), ['running', 'queued'], 'the retried job goes to the back of the line');
  r.children[1].finish(0);
  await until(() => r.children.length === 3, 'retry run');
  r.children[2].finish(0);
  await r.done(a.added[0]);
  assert.deepEqual(r.s.list().map((j) => j.status), ['done', 'done']);
  assert.notEqual(r.s.list()[0].out, r.s.list()[1].out, 'two copies of one source never share a name');
  assert.equal(r.s.cancel('nope').ok, false);
});

test('a failed run says why in ffmpeg\'s own last line and leaves no file', async () => {
  const r = rig({ exit: () => 1 });
  const a = await r.s.add([{ file: r.vid, opts: core.applyPreset('balanced') }]);
  await r.done(a.added[0]);
  const j = r.job(a.added[0]);
  assert.equal(j.status, 'failed'); assert.equal(j.error, 'ffmpeg could not shrink this file: Conversion failed: boom');
  assert.equal(fs.readdirSync(path.join(r.root, 'out')).length, 0);
  assert.equal(r.added.length, 0, 'nothing joins the Library');
});

test('pause holds the next file; a waiting job can be cancelled', async () => {
  const r = rig({ auto: false });
  r.s.pause(true);
  const a = await r.s.add([{ file: r.vid, opts: core.applyPreset('balanced') }, { file: r.vid, opts: core.applyPreset('balanced') }]);
  await tick(); assert.equal(r.children.length, 0, 'paused: nothing starts');
  assert.equal(r.s.isPaused(), true);
  assert.equal(r.s.cancel(a.added[1]).ok, true); assert.equal(r.job(a.added[1]).status, 'cancelled');
  r.s.pause(false);
  await until(() => r.children.length === 1, 'resume');
  r.children[0].finish(0);
  await r.done(a.added[0]);
  await tick(); assert.equal(r.children.length, 1, 'the cancelled one never ran');
});

test('bad files are reported and the good ones still go in', async () => {
  const r = rig();
  const a = await r.s.add([{ file: path.join(r.root, 'gone.mov'), opts: {} }, { file: r.vid, opts: core.applyPreset('balanced') }, { file: r.vid, opts: { ...core.applyPreset('balanced'), output: { dir: 'Z:/nope/nope' } } }]);
  assert.equal(a.added.length, 1); assert.equal(a.errors.length, 2);
  assert.match(a.errors[0].error, /not there any more/); assert.match(a.errors[1].error, /folder is not there/);
  const none = await r.s.add([{ file: path.join(r.root, 'gone.mov'), opts: {} }]);
  assert.equal(none.ok, false); assert.match(none.error, /not there any more/);
  await r.done(a.added[0]);
});

test('after a restart: finished rows stay, a waiting job says it was stopped and can be started again', async () => {
  const r = rig({ auto: false });
  const a = await r.s.add([{ file: r.vid, opts: core.applyPreset('balanced') }, { file: r.vid, opts: core.applyPreset('balanced') }]);
  await until(() => r.children.length === 1, 'run');
  r.children[0].finish(0);
  await until(() => r.job(a.added[0]).status === 'done', 'first done');
  r.s.shutdown();
  await until(() => r.job(a.added[1]).status !== 'running', 'shutdown stops the running program');
  assert.equal(r.children[1].killed, true);
  // The app was cut off mid-run: one job was waiting, one had a half-made file on disk.
  const half = path.join(r.root, 'out', 'half-small.mp4'); fs.writeFileSync(half, 'partial');
  const kept = r.job(a.added[0]).out;
  fs.writeFileSync(path.join(r.root, 'data', 'shrink-jobs.json'), JSON.stringify({ jobs: [{ ...r.job(a.added[0]) }, { ...r.job(a.added[1]), status: 'queued', error: '' }, { ...r.job(a.added[1]), id: 'cut', status: 'running', out: half }] }));
  const again = r.make();
  const jobs = again.list();
  assert.deepEqual(jobs.map((j) => j.status), ['done', 'cancelled', 'cancelled']);
  assert.equal(jobs[1].error, 'Stopped when LimeSauce closed.');
  assert.equal(fs.existsSync(half), false, 'the half-made copy is removed'); assert.equal(fs.existsSync(kept), true, 'a finished copy is never touched');
  assert.equal(again.remove('cut').ok, true);
  assert.equal(again.remove(jobs[0].id).ok, true); assert.equal(again.list().length, 1);
  assert.equal(again.clear().ok, true); assert.equal(again.list().length, 0);
  assert.equal(again.retry('gone').ok, false);
});

test('saved presets: kept on disk, replaced by name, deleted', async () => {
  const r = rig();
  assert.equal(r.s.savePreset('  ', {}).ok, false);
  const one = r.s.savePreset('My Reels: small', { ...core.applyPreset('chat'), trim: { start: 3, end: 9 }, output: { container: 'mkv', dir: 'D:/x', name: 'n' } });
  assert.equal(one.ok, true); assert.equal(one.id, 'my-my-reels-small');
  assert.deepEqual(one.saved[0].opts.output, { container: 'mkv' }, 'a preset never carries a folder, a name or a trim');
  assert.equal(one.saved[0].opts.trim, undefined); assert.equal(one.saved[0].opts.video.quality, 28);
  assert.equal(r.s.savePreset('my reels small', core.applyPreset('gentle')).saved.length, 1, 'same name replaces');
  assert.equal((await r.make().status()).saved[0].opts.video.quality, 18, 'still there after a restart');
  assert.equal(r.s.deletePreset('my-my-reels-small').saved.length, 0);
});

// ---- found in review ----
test('a work folder that cannot be removed never stops the queue, and old ones are swept', async () => {
  const r = rig();
  const work = path.join(r.root, 'work'); fs.mkdirSync(work);
  const stale = path.join(work, 'limesauce-shrink-old'); fs.mkdirSync(stale); fs.writeFileSync(path.join(stale, 'ffmpeg2pass-0.log'), 'x');
  const fresh = path.join(work, 'limesauce-est-new'); fs.mkdirSync(fresh);
  const other = path.join(work, 'someone-elses'); fs.mkdirSync(other);
  const old = new Date(Date.now() - 5 * 864e5); fs.utimesSync(stale, old, old); fs.utimesSync(other, old, old);
  const realRm = fs.rmSync; let refused = 0;
  // The first job's work folder "cannot" be removed, as happens on Windows right after ffmpeg is stopped.
  fs.rmSync = (p, o) => { if (/limesauce-shrink-/.test(String(p)) && !/old$/.test(String(p)) && refused < 1) { refused++; throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); } return realRm(p, o); };
  try {
    const s = r.make({ workRoot: work });
    const a = await s.add([{ file: r.vid, opts: core.applyPreset('balanced') }, { file: r.vid, opts: core.applyPreset('chat') }]);
    assert.equal(a.added.length, 2);
    await until(() => s.list().every((j) => j.status === 'done'), 'both jobs to finish');
    assert.equal(refused, 1, 'the refusal really happened');
    assert.equal(fs.existsSync(stale), false, 'a days-old work folder of this tool is removed');
    assert.equal(fs.existsSync(fresh), true, 'a new one is left alone: it may be in use');
    assert.equal(fs.existsSync(other), true, 'a folder that is not this tool\'s is never touched');
  } finally { fs.rmSync = realRm; }
});

test('a failed run shows ffmpeg\'s own words without its internal tag', async () => {
  const r = rig({ exit: () => 1 });
  r.children.length = 0;
  const s = r.make({ spawnFn: (bin, args, opts) => {
    const { EventEmitter: E } = require('node:events');
    const c = new E(); c.stdout = new E(); c.stderr = new E(); c.kill = () => {};
    setImmediate(() => { c.stderr.emit('data', '[out#0/mp4 @ 0000023046d3a080] Nothing was written into output file\n'); c.emit('close', 1); });
    return c;
  } });
  const a = await s.add([{ file: r.vid, opts: core.applyPreset('balanced') }]);
  await until(() => s.list()[0].status === 'failed', 'the job to fail');
  assert.equal(s.list().find((j) => j.id === a.added[0]).error, 'ffmpeg could not shrink this file: Nothing was written into output file');
});

test('a size limit above the original: a copy that came out bigger is made again until it is not', async () => {
  // The stand-in source is 500,000 bytes over 20 s, far under 10 MB. The first try "weighs" 560,000.
  const sizes = [560000, 430000];
  const light = { ...PROBE, format: { ...PROBE.format, bit_rate: undefined } }; // no bitrate reported: it is worked out from the real size and length
  const r = rig({ probe: light, sizeOf: (args) => (args.includes('-pass') && args[args.indexOf('-pass') + 1] === '2' ? sizes.shift() : 1) });
  const a = await r.s.add([{ file: r.vid, opts: always(core.applyPreset('discord-10')) }]);
  await r.done(a.added[0]);
  const j = r.job(a.added[0]);
  assert.equal(j.status, 'done'); assert.equal(j.attempt, 2, 'one more try, lower');
  assert.equal(j.outBytes, 430000); assert.equal(j.grew, false); assert.equal(j.underTarget, true);
  const rates = r.runs.filter((x) => x.includes('-b:v')).map((x) => parseInt(x[x.indexOf('-b:v') + 1], 10));
  assert.ok(rates.at(-1) < rates[0], 'the second try asks for a lower bitrate');
  assert.ok(rates[0] * 1000 / 8 * 20 < 500000, 'and even the first try is planned under the original, not at the limit');
});

// ---------- ship pass: filters, pictures, folders, queue order, compare ----------
const PICTURE = { format: { format_name: 'png_pipe' }, streams: [{ codec_type: 'video', codec_name: 'png', width: 1920, height: 1080, pix_fmt: 'rgb24', avg_frame_rate: '25/1' }] };
const pictures = (bin, args) => (/ffprobe/.test(bin) && /\.png$/.test(args.at(-1)) ? { code: 0, out: JSON.stringify(PICTURE), err: '' } : null);

test('a whole folder: every file the shrinker can take, in name order, without hidden folders or its own results', () => {
  const r = rig();
  const dir = path.join(r.root, 'shoot');
  for (const f of ['b10.mp4', 'b2.mp4', 'notes.txt', 'day 2/song.MP3', 'day 2/still.png', '.cache/x.mp4', '$RECYCLE.BIN/y.mp4']) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), 'x'); }
  fs.mkdirSync(path.join(r.root, 'out'), { recursive: true }); fs.writeFileSync(path.join(r.root, 'out', 'old-small.mp4'), 'x');
  const s = r.s.scan([dir, path.join(r.root, 'out'), r.vid, path.join(r.root, 'gone')]);
  assert.deepEqual(s.files.map((f) => path.relative(r.root, f).replace(/\\/g, '/')), ['shoot/b2.mp4', 'shoot/b10.mp4', 'shoot/day 2/song.MP3', 'shoot/day 2/still.png', 'in.mp4']);
  assert.equal(s.skipped, 1, 'the text file is counted as left out'); assert.equal(s.capped, false);
  assert.deepEqual(r.s.scan(null).files, []); assert.deepEqual(r.s.scan([42, '']).files, []);
});

test('queue order: a waiting file can be moved, and the queue runs in the new order', async () => {
  const r = rig();
  r.s.pause(true);
  const a = await r.s.add(['balanced', 'chat', 'gentle'].map((id) => ({ file: r.vid, opts: core.applyPreset(id) })));
  const seen = []; r.s.onChange(() => seen.push(1));
  assert.equal(r.s.move(a.added[2], 0).ok, true);
  assert.deepEqual(r.s.list().map((j) => j.id), [a.added[2], a.added[0], a.added[1]]); assert.ok(seen.length, 'the page is told');
  assert.equal(r.s.move('nope', 0).ok, false);
  r.s.pause(false);
  for (const id of a.added) await r.done(id);
  assert.deepEqual(r.runs.map((x) => x[x.indexOf('-crf') + 1]), ['18', '24', '28'], 'Near original ran first');
  assert.equal(r.s.move(a.added[0], 0).ok, false, 'a finished file has no place in line');
  assert.equal(JSON.parse(fs.readFileSync(path.join(r.root, 'data', 'shrink-jobs.json'), 'utf8')).jobs[0].id, a.added[2], 'the order is kept on disk');
});

test('black bars: found once per file with real cropdetect runs, shown in the plan, used by the run', async () => {
  const log = '[Parsed_cropdetect_0 @ 01] x1:0 x2:1919 y1:140 y2:939 w:1920 h:800 x:0 y:140 pts:3 t:0.1 crop=1920:800:0:140\n';
  const r = rig({ onCapture: (bin, args) => (args.some((x) => /^cropdetect=/.test(x)) ? { code: 0, out: '', err: log } : null) });
  const opts = { ...core.applyPreset('balanced'), filters: { crop: { mode: 'auto' }, rotate: 90 } };
  const p = await r.s.plan(r.vid, opts);
  assert.deepEqual([p.crop.top, p.crop.bottom, p.crop.width, p.crop.height], [140, 140, 1920, 800]);
  assert.deepEqual([p.width, p.height, p.srcWidth, p.srcHeight], [800, 1920, 1920, 1080]); assert.equal(p.sameShape, false);
  const looks = () => r.captures.filter((a) => a.some((x) => /^cropdetect=/.test(x))).length;
  assert.equal(looks(), 4, 'four stretches of the file are looked at');
  assert.equal((await r.s.detectCrop(r.vid)).found, true); assert.equal(looks(), 4, 'and the answer is kept');
  const a = await r.s.add([{ file: r.vid, opts }]);
  await r.done(a.added[0]);
  assert.equal(r.runs[0][r.runs[0].indexOf('-vf') + 1], 'crop=1920:800:0:140,transpose=clock');
  const j = r.job(a.added[0]);
  assert.deepEqual([j.outWidth, j.outHeight, j.changes], [800, 1920, ['crop', 'turn']]);
  // A search that could not look at the file is not remembered as "no bars".
  const blind = rig();
  assert.equal((await blind.s.detectCrop(blind.vid)).looked, 0);
  assert.equal((await blind.s.plan(blind.vid, opts)).crop.active, false);
});

test('the filters still: one real frame through the same filters as the run, made once', async () => {
  const r = rig();
  const opts = { ...core.applyPreset('balanced'), filters: { crop: { mode: 'manual', top: 100, bottom: 100 }, denoise: 'medium', flipH: true } };
  const v = await r.s.preview(r.vid, opts, { t: 5 });
  assert.equal(v.ok, true); assert.ok(fs.existsSync(v.file) && /-view\.jpg$/.test(v.file)); assert.deepEqual([v.t, v.width, v.height], [5, 1920, 880]);
  const made = r.captures.filter((a) => a.at(-1) === v.file);
  assert.equal(made.length, 1);
  assert.equal(made[0][made[0].indexOf('-vf') + 1], 'crop=1920:880:0:100,hflip,hqdn3d=4:3:6:4.5,scale=960:-2');
  assert.ok(made[0].includes('-ss') && !made[0].includes('-c:v'), 'a still, not an encode');
  await r.s.preview(r.vid, opts, { t: 5 });
  assert.equal(r.captures.filter((a) => a.at(-1) === v.file).length, 1, 'the same still is not made twice');
  assert.notEqual((await r.s.preview(r.vid, { ...opts, filters: { ...opts.filters, flipH: false } }, { t: 5 })).file, v.file, 'other filters, another still');
  assert.equal((await r.s.preview(r.vid, core.applyPreset('audio-only'))).ok, false, 'a sound-only copy has no picture');
});

test('a still picture: probed as a picture, made in one run, its size before the run is the real size', async () => {
  const r = rig({ onCapture: pictures, sizeOf: () => 42000 });
  const pic = path.join(r.root, 'shot.png'); fs.writeFileSync(pic, 'p'.repeat(200000));
  const pr = await r.s.probe(pic);
  assert.equal(pr.probe.kind, 'image'); assert.equal(pr.probe.video.width, 1920);
  const opts = core.applyPreset('webp-small');
  const e = await r.s.estimate(pic, opts);
  assert.deepEqual(e.estimate, { bytes: 42000, kind: 'exact' }); assert.equal(e.kind, 'image'); assert.equal(e.formatLabel, 'WebP');
  assert.ok(e.before && e.after && fs.existsSync(e.after) && /\.png$/.test(e.before) && /\.png$/.test(e.after), 'both sides of the compare are read back without loss');
  assert.ok(r.runs[0].includes('libwebp') && !r.runs[0].includes('-progress'));
  const a = await r.s.add([{ file: pic, opts }]);
  assert.equal(a.ok, true);
  await r.done(a.added[0]);
  const j = r.job(a.added[0]);
  assert.deepEqual([j.status, j.kind, j.inBytes, j.outBytes, j.savedPct, j.encoderLabel], ['done', 'image', 200000, 42000, 79, 'WebP']);
  assert.ok(j.out.endsWith('-small.webp') && fs.existsSync(j.out)); assert.equal(r.added.length, 1, 'it joins the Library');
  // The same format again and not smaller: the original is kept.
  const big = rig({ onCapture: pictures, sizeOf: () => 250000 });
  const pic2 = path.join(big.root, 'shot.png'); fs.writeFileSync(pic2, 'p'.repeat(200000));
  const b = await big.s.add([{ file: pic2, opts: core.defaultOptions() }]);
  await big.done(b.added[0]);
  assert.deepEqual([big.job(b.added[0]).status, big.job(b.added[0]).skip, big.job(b.added[0]).triedBytes], ['skipped', 'bigger', 250000]);
});

test('loudness: the sound is measured in its own run first, and the encode is given the measured numbers', async () => {
  const json = '{\n"input_i" : "-38.02",\n"input_tp" : "-18.71",\n"input_lra" : "1.90",\n"input_thresh" : "-48.13",\n"target_offset" : "0.31"\n}\n';
  const r = rig({ errOf: (args) => (args.some((x) => /print_format=json/.test(x)) ? json : '') });
  const opts = { ...core.applyPreset('balanced'), audio: { ...core.applyPreset('balanced').audio, normalize: true } };
  const a = await r.s.add([{ file: r.vid, opts }]);
  await r.done(a.added[0]);
  assert.equal(r.runs.length, 2);
  assert.deepEqual(r.runs[0].slice(-8), ['-map', '0:a:0', '-vn', '-sn', '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-'].slice(-8));
  assert.ok(r.runs[1][r.runs[1].indexOf('-af') + 1].includes('measured_I=-38.02') && r.runs[1].includes('-ar'));
  const j = r.job(a.added[0]);
  assert.deepEqual(j.loudness, { from: -38.02, to: -16, measured: true }); assert.deepEqual(j.changes, ['loudness']); assert.equal(j.note, '');
  // Silence cannot be measured: the run still happens, and the row does not claim a number.
  const quiet = rig();
  const q = await quiet.s.add([{ file: quiet.vid, opts }]);
  await quiet.done(q.added[0]);
  assert.deepEqual(quiet.job(q.added[0]).loudness, { from: null, to: -16, measured: false });
  assert.equal(quiet.runs[1][quiet.runs[1].indexOf('-af') + 1], 'loudnorm=I=-16:TP=-1.5:LRA=11');
});

test('compare after the run: the same moment of the original and of the copy, as two real frames', async () => {
  const r = rig();
  const a = await r.s.add([{ file: r.vid, opts: { ...core.applyPreset('balanced'), trim: { start: 4, end: 12 } } }]);
  await r.done(a.added[0]);
  const j = r.job(a.added[0]);
  const before = r.captures.length;
  const c = await r.s.compare(j.id, { t: 3 });
  assert.equal(c.ok, true); assert.ok(fs.existsSync(c.before) && fs.existsSync(c.after) && c.before !== c.after);
  assert.deepEqual([c.t, c.still, c.sameShape, c.inBytes, c.outBytes], [3, false, true, 500000, 100000]);
  const shots = r.captures.slice(before).filter((x) => x.includes('-frames:v'));
  assert.deepEqual(shots.map((x) => [x[x.indexOf('-ss') + 1], x[x.indexOf('-i') + 1]]).sort(), [['3.000', j.out], ['7.000', r.vid]].sort(), 'three seconds into the copy is seven seconds into the original');
  assert.equal((await r.s.compare('nope')).ok, false);
  fs.rmSync(j.out);
  assert.match((await r.s.compare(j.id)).error, /smaller copy is not there/);
});

test('a saved preset keeps how files are made, never one file\'s crop or turn; a picture preset is its own kind', () => {
  const r = rig();
  const opts = { ...core.applyPreset('chat'), filters: { crop: { mode: 'manual', top: 80 }, rotate: 90, denoise: 'light', sharpen: 'strong', deinterlace: true }, subs: { mode: 'burn', track: 2 } };
  const s = r.s.savePreset('Old tapes', opts);
  assert.deepEqual(s.saved[0].opts.filters, { deinterlace: true, denoise: 'light', sharpen: 'strong' }); assert.deepEqual(s.saved[0].opts.subs, { mode: 'burn' });
  const p = r.s.savePreset('Blog pictures', { image: { format: 'webp', quality: 70, maxSide: 1600, preset: 'x' } }, 'image');
  assert.deepEqual(p.saved[1], { id: 'my-pic-blog-pictures', label: 'Blog pictures', kind: 'image', opts: { image: { format: 'webp', quality: 70, maxSide: 1600, palette: false } } });
  const applied = core.applyPreset('nope', null);
  assert.equal(applied.filters.rotate, 0);
});

// ---- found in review ----
test('a phone photo stored on its side is planned upright, the way ffmpeg turns it, so it is never squashed', async () => {
  // Stored as 4000 x 3000 with EXIF orientation 6: ffmpeg reads it as an upright 3000 x 4000 picture.
  const STORED = { format: { format_name: 'image2' }, streams: [{ codec_type: 'video', codec_name: 'mjpeg', width: 4000, height: 3000, pix_fmt: 'yuvj420p' }] };
  const TURN = { frames: [{ width: 4000, height: 3000, side_data_list: [{ side_data_type: '3x3 displaymatrix', rotation: -90 }, { side_data_type: 'EXIF metadata', size: 14 }] }] };
  const onCapture = (bin, args) => (/ffprobe/.test(bin) && /\.jpg$/.test(args.at(-1)) ? { code: 0, out: JSON.stringify(args.includes('-show_frames') ? TURN : STORED), err: '' } : null);
  const r = rig({ onCapture, sizeOf: () => 50000 });
  const pic = path.join(r.root, 'phone.jpg'); fs.writeFileSync(pic, 'p'.repeat(900000));
  const pr = await r.s.probe(pic);
  assert.deepEqual([pr.probe.video.width, pr.probe.video.height], [3000, 4000]);
  const plan = await r.s.plan(pic, core.applyPreset('photo-web'));
  assert.deepEqual([plan.width, plan.height], [1440, 1920], 'held to 1920 on the long side, still standing up');
  const a = await r.s.add([{ file: pic, opts: core.applyPreset('photo-web') }]);
  await r.done(a.added[0]);
  const vf = r.runs.at(-1)[r.runs.at(-1).indexOf('-vf') + 1];
  assert.match(vf, /scale=1440:1920/);
  // A photo with no turn keeps its stored size.
  const flat = rig({ onCapture: (bin, args) => (/ffprobe/.test(bin) && /\.jpg$/.test(args.at(-1)) ? { code: 0, out: JSON.stringify(args.includes('-show_frames') ? { frames: [{ side_data_list: [] }] } : STORED), err: '' } : null) });
  const pic2 = path.join(flat.root, 'flat.jpg'); fs.writeFileSync(pic2, 'p'.repeat(900000));
  const p2 = await flat.s.probe(pic2);
  assert.deepEqual([p2.probe.video.width, p2.probe.video.height], [4000, 3000]);
});

test('stills from the shared thumbnail service keep every shrinker need: tone mapped HDR, a picture on white or exact, the sound wave in lime', async () => {
  const HDR = { ...PROBE, streams: [{ ...PROBE.streams[0], color_transfer: 'smpte2084' }, PROBE.streams[1]] };
  const SONG = { format: { format_name: 'mp3', duration: '30.0' }, streams: [{ codec_type: 'audio', codec_name: 'mp3', channels: 2 }] };
  const r = rig({ onCapture: (bin, args) => {
    if (!/ffprobe/.test(bin)) return null;
    const f = args.at(-1);
    return /\.png$/.test(f) ? { code: 0, out: JSON.stringify(PICTURE), err: '' } : /\.mp3$/.test(f) ? { code: 0, out: JSON.stringify(SONG), err: '' } : /hdr\.mp4$/.test(f) ? { code: 0, out: JSON.stringify(HDR), err: '' } : null;
  } });
  const mk = (n) => { const f = path.join(r.root, n); fs.writeFileSync(f, 'x'); return f; };
  const grab = () => r.captures.filter((a) => a.includes('-frames:v')).at(-1);
  const hdr = await r.s.frame(mk('hdr.mp4'), { width: 960 });
  assert.equal(hdr.ok, true); assert.match(grab()[grab().indexOf('-vf') + 1], /^scale=960:-2,zscale/, 'an HDR frame is tone mapped');
  const pic = await r.s.frame(mk('still.png'), { width: 640 });
  assert.match(pic.file, /\.jpg$/); assert.match(grab()[grab().indexOf('-vf') + 1], /^scale='min\(640,iw\)':-1:flags=lanczos,split.*drawbox=c=white/, 'see-through parts on white');
  const exact = await r.s.frame(path.join(r.root, 'still.png'), { width: 960, exact: true });
  assert.match(exact.file, /\.png$/); assert.equal(grab().includes('-q:v'), false, 'kept exact for comparing');
  const song = await r.s.frame(mk('song.mp3'), { width: 800 });
  assert.equal(song.kind, 'audio'); assert.match(song.file, /\.png$/); assert.match(grab().join(' '), /showwavespic=s=800x240:colors=0x7cb518/);
  for (const f of [hdr, pic, exact, song]) assert.equal(path.dirname(f.file), path.join(r.root, 'data', 'shrink-cache'), 'kept in the shrinker\'s own folder');
});

test('the estimate\'s after picture comes from the shared thumbnail service too, kept by the settings so a second estimate reuses it', async () => {
  const r = rig();
  const opts = core.applyPreset('balanced');
  const afterGrabs = () => r.captures.filter((a) => a.includes('-frames:v') && /limesauce-est-/.test(a[a.indexOf('-i') + 1]));
  const e = await r.s.estimate(r.vid, opts);
  assert.equal(e.sampled, true);
  assert.ok(e.before && e.after && e.before !== e.after && fs.existsSync(e.after), 'a real before and after');
  assert.equal(path.dirname(e.after), path.join(r.root, 'data', 'shrink-cache'), 'kept in the shrinker\'s own folder');
  assert.match(path.basename(e.after), /-still\.jpg$/, 'made by the shared thumbnail service');
  assert.equal(afterGrabs().length, 1);
  const g = afterGrabs()[0];
  assert.equal(g[g.indexOf('-vf') + 1], 'scale=960:-2'); assert.equal(g[g.indexOf('-q:v') + 1], '2');
  assert.ok(g.indexOf('-ss') < g.indexOf('-i'), 'a fast seek into the test piece');
  const e2 = await r.s.estimate(r.vid, opts);
  assert.equal(e2.after, e.after, 'the same settings give the same after picture');
  assert.equal(afterGrabs().length, 1, 'not made again, though the test piece was a new file in a new work folder');
});

test('a picture\'s after picture comes from the shared thumbnail service, read back as PNG', async () => {
  const r = rig({ onCapture: pictures, sizeOf: () => 42000 });
  const pic = path.join(r.root, 'shot.png'); fs.writeFileSync(pic, 'p'.repeat(200000));
  const e = await r.s.estimate(pic, core.applyPreset('webp-small'));
  assert.ok(/-still\.png$/.test(e.after) && fs.existsSync(e.after), 'made by the shared thumbnail service');
  const g = r.captures.filter((a) => a.includes('-frames:v') && /limesauce-est-/.test(a[a.indexOf('-i') + 1]));
  assert.equal(g.length, 1);
  assert.match(g[0][g[0].indexOf('-vf') + 1], /^scale='min\(\d+,iw\)':-1:flags=lanczos$/, 'never made bigger, no white fill');
  assert.equal(g[0].includes('-q:v'), false);
});
