'use strict';
// Ship pass, Editor (stage 5c): fades, export choices, the frame strip, the export list, the second sound
// lane and the frame-exact scrub. Pure rules first, then real ffmpeg runs on tiny clips made here.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const G = require('../editor-graph.cjs');
const P = require('../paths.cjs');
const FFDIR = path.join(P.HERMES_TOOLS, 'ffmpeg-9.0.1-win32-x64', 'bin');
const FF = path.join(FFDIR, 'ffmpeg.exe');
const HAVE_FF = fs.existsSync(FF);
const item = (o) => G.cleanItem({ volume: 1, kf: {}, ...o }, 0);

test('fades are kept per item, clamped, and never longer together than the item', () => {
  const it = item({ source: 'a.mp4', inSec: 0, outSec: 4, fadeIn: 1, fadeOut: 99 });
  assert.equal(it.fadeIn, 1); assert.equal(it.fadeOut, G.FADE_MAX);
  assert.deepEqual(G.fadesOf(item({ source: 'a.mp4', inSec: 0, outSec: 4, fadeIn: 1, fadeOut: 2 })), { in: 1, out: 2 });
  const squeezed = G.fadesOf(item({ source: 'a.mp4', inSec: 0, outSec: 2, fadeIn: 3, fadeOut: 1 }));
  assert.ok(Math.abs(squeezed.in + squeezed.out - 2) < 0.01, 'scaled to fit the item'); assert.ok(Math.abs(squeezed.in / squeezed.out - 3) < 0.01, 'in the same proportion');
  const plain = item({ source: 'a.mp4', inSec: 0, outSec: 4 });
  assert.ok(!('fadeIn' in plain) && !('fadeOut' in plain), 'an item with no fade stores none');
  assert.deepEqual(G.fadesOf(plain), { in: 0, out: 0 });
  // Speed changes the item's length, and the fades fit the new length.
  assert.ok(G.fadesOf(item({ source: 'a.mp4', inSec: 0, outSec: 4, speed: 4, fadeIn: 1, fadeOut: 1 })).in <= 0.5);
});

test('a fade is in the picture chain and in the sound, in timeline time', () => {
  const p = { width: 1080, height: 1920, fps: 30, items: [item({ id: 'a', track: 'v1', source: 'C:/x/a.mp4', start: 2, inSec: 0, outSec: 6, fadeIn: 1, fadeOut: 2 }), item({ id: 'm', track: 'a1', source: 'C:/x/m.mp3', start: 0, inSec: 0, outSec: 8, fadeOut: 3 })] };
  const fc = (o) => { const a = G.buildRender(p, o).args; return a[a.indexOf('-filter_complex') + 1]; };
  const whole = fc({ mode: 'export', output: 'o.mp4' });
  assert.match(whole, /fade=t=in:st=2:d=1:alpha=1/); assert.match(whole, /fade=t=out:st=6:d=2:alpha=1/);
  assert.match(whole, /\[0:a\][^;]*volume='\(\(1\)\*clip\(\(t\+0\)\/1,0,1\)\)\*clip\(\(6-\(t\+0\)\)\/2,0,1\)'/, 'the clip sound ramps with the picture');
  assert.match(whole, /\[1:a\][^;]*volume='\(1\)\*clip\(\(8-\(t\+0\)\)\/3,0,1\)'/, 'the music fades out over its last 3 s');
  // A window that starts inside the item still reads the fade from the item's own time (t + what was skipped).
  const win = fc({ mode: 'preview', start: 6.5, seconds: 1.5, output: 'o.mp4' });
  assert.match(win, /clip\(\(6-\(t\+4\.5\)\)\/2,0,1\)/);
  // A frame has no sound chain, and the picture fade is still there.
  const fr = fc({ mode: 'frame', start: 7, seconds: 1 / 30 });
  assert.match(fr, /fade=t=out:st=6:d=2:alpha=1/); assert.ok(!/volume=/.test(fr));
});

test('a second sound lane is a real lane: its items are cleaned, mixed and never lengthen the picture', () => {
  assert.deepEqual(G.TRACKS.filter((t) => t.kind === 'audio').map((t) => t.id), ['a1', 'a2']);
  assert.equal(item({ source: 'a.wav', track: 'a2', inSec: 0, outSec: 2 }).track, 'a2');
  assert.equal(item({ source: 'a.wav', track: 'zz', inSec: 0, outSec: 2 }).track, 'v1', 'an unknown lane falls back to Video');
  const p = { width: 640, height: 360, fps: 30, items: [item({ id: 'v', track: 'v1', source: 'v.mp4', start: 0, inSec: 0, outSec: 3 }), item({ id: 'm', track: 'a1', source: 'm.mp3', start: 0, inSec: 0, outSec: 9 }), item({ id: 's', track: 'a2', source: 's.wav', start: 1, inSec: 0, outSec: 1 })] };
  assert.equal(G.videoTotal(p), 3);
  const r = G.buildRender(p, { mode: 'export', output: 'o.mp4' });
  assert.equal(r.inputs.length, 3); assert.match(r.args[r.args.indexOf('-filter_complex') + 1], /amix=inputs=4/, 'silence bed + clip + music + sound');
});

test('export choices: size from a preset, frame rate and quality are checked against one list', () => {
  const p = { width: 1080, height: 1920, fps: 30 };
  assert.deepEqual(G.exportPlan(p, {}), { preset: null, width: 1080, height: 1920, fps: 30, quality: 'good', crf: 20, x264: 'veryfast' });
  assert.deepEqual(G.exportPlan(p, { preset: '1x1-1080', fps: 60, quality: 'best' }), { preset: '1x1-1080', width: 1080, height: 1080, fps: 60, quality: 'best', crf: 16, x264: 'medium' });
  const odd = G.exportPlan(p, { preset: 'nope', fps: 23, quality: 'ultra' });
  assert.equal(odd.preset, null); assert.equal(odd.fps, 30, 'a frame rate that is not offered falls back to the project'); assert.equal(odd.quality, 'good');
  assert.ok(G.EXPORT_QUALITY.best.crf < G.EXPORT_QUALITY.good.crf && G.EXPORT_QUALITY.good.crf < G.EXPORT_QUALITY.small.crf, 'Best is the cleanest, Small file the smallest');
  for (const id of ['9x16-1080', '1x1-1080', '16x9-1080']) assert.ok(G.PRESETS[id], id);
  // The frame rate and quality reach the encoder.
  const pr = { ...p, items: [item({ id: 'a', track: 'v1', source: 'a.mp4', start: 0, inSec: 0, outSec: 2 })] };
  const a = G.buildRender(pr, { mode: 'export', fps: 60, crf: 16, preset: 'medium', output: 'o.mp4' }).args;
  assert.equal(a[a.indexOf('-r') + 1], '60'); assert.equal(a[a.indexOf('-crf') + 1], '16'); assert.equal(a[a.indexOf('-preset') + 1], 'medium');
  assert.match(a[a.indexOf('-filter_complex') + 1], /color=c=black:s=1080x1920:r=60/); assert.match(a[a.indexOf('-filter_complex') + 1], /fps=60/);
});

test('strip times: evenly spread, inside the file, a sensible count for short and long files', () => {
  assert.deepEqual(G.thumbTimes(10, 5), [1, 3, 5, 7, 9]);
  assert.equal(G.thumbTimes(3).length, 6, 'a short file still gets six frames');
  assert.equal(G.thumbTimes(3600).length, 60, 'a long file is capped');
  assert.equal(G.thumbTimes(30).length, 20);
  for (const d of [0.4, 7.3, 91]) for (const t of G.thumbTimes(d)) assert.ok(t >= 0 && t < d, `${t} inside ${d}`);
  assert.deepEqual(G.thumbTimes(0), [0]); assert.deepEqual(G.thumbTimes(NaN, 4), [0]);
});

test('the canvas starts on the exact frame of the window, and a window inside a clip seeks a hair early', () => {
  const p = { width: 640, height: 360, fps: 30, items: [item({ id: 'a', track: 'v1', source: 'a.mp4', start: 0, inSec: 0, outSec: 8 }), item({ id: 'b', track: 'v1', source: 'b.mp4', start: 8, inSec: 1, outSec: 5 })] };
  // 8.0333 s is frame 241. Cut to three decimals it is 8.033, which is 240.99 frames: it must still be 241.
  const r = G.buildRender(p, { mode: 'frame', start: 241 / 30, seconds: 1 / 30 });
  assert.match(r.args[r.args.indexOf('-filter_complex') + 1], /setpts=N\+241\[base0\]/);
  assert.equal(r.args[r.args.indexOf('-ss') + 1], '1.031', '1.033 less 2 ms, so the frame at 1.0333 s is not skipped');
  // A window that starts with the clip seeks to the clip's own in point, unchanged.
  const s = G.buildRender(p, { mode: 'frame', start: 8, seconds: 1 / 30 });
  assert.equal(s.args[s.args.indexOf('-ss') + 1], '1');
});

function harness(extra = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-ship-'));
  const handlers = {}; const sent = [];
  const fakeWin = { isDestroyed: () => false, webContents: { send: (ch, d) => sent.push(ch === 'cc:bus' ? [d.topic, d.payload] : [ch, d]) } };
  require('../event-stream.cjs').attach(fakeWin);
  const api = require('../editor-ipc.cjs').registerEditorIpc({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, dialog: { showOpenDialog: async () => ({ canceled: true }) }, shell: { showItemInFolder: (f) => sent.push(['reveal', f]) }, getWin: () => fakeWin, isLocked: () => false, lockedReply: () => ({ ok: false, locked: true }), P, dataDir, exportRoot: path.join(dataDir, 'exports'), ...extra });
  return { dataDir, sent, api, call: (ch, ...a) => handlers['cc:editor:' + ch](null, ...a), cleanup: () => fs.rmSync(dataDir, { recursive: true, force: true }) };
}
const mk = (file, args) => { const r = spawnSync(FF, ['-hide_banner', '-v', 'error', '-y', ...args, file]); if (r.status !== 0) throw new Error(String(r.stderr)); return file.replace(/\\/g, '/'); };
/** Average brightness (0-255) of a jpeg data URL or of the frame at t in a file. */
function luma(input, t = null) {
  const args = t == null ? ['-f', 'image2pipe', '-i', '-'] : ['-ss', String(t), '-i', input];
  const r = spawnSync(FF, ['-hide_banner', '-v', 'error', ...args, '-frames:v', '1', '-vf', 'scale=32:32,format=gray', '-f', 'rawvideo', '-'], { input: t == null ? input : undefined, maxBuffer: 1e7 });
  let s = 0; for (const x of r.stdout) s += x; return r.stdout.length ? s / r.stdout.length : -1;
}

test('real: the project keeps its media bin, the list names a cover, and the choices come from one list', { skip: !HAVE_FF }, async () => {
  const h = harness();
  try {
    const a = mk(path.join(h.dataDir, 'a.mp4'), ['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=3', '-f', 'lavfi', '-i', 'sine=f=440:d=3', '-shortest', '-pix_fmt', 'yuv420p']);
    const c = await h.call('create', { name: 'Bin' });
    const s = await h.call('save', { ...c.project, bin: [a, a, 'C:/x/readme.txt', '', 'C:/x/song.mp3'], items: [{ id: 'm', track: 'a2', source: 'C:/x/song.mp3', start: 0, inSec: 0, outSec: 2 }, { id: 'v', track: 'v1', source: a, start: 0, inSec: 0, outSec: 3, fadeIn: 0.5 }] });
    assert.deepEqual(s.project.bin, [a, 'C:/x/song.mp3'], 'no doubles, only video and sound files');
    assert.equal(s.project.items.find((x) => x.id === 'v').fadeIn, 0.5); assert.equal(s.project.items.find((x) => x.id === 'm').track, 'a2');
    const meta = (await h.call('list')).projects[0];
    assert.equal(meta.cover, a, 'the cover is the first picture, not the sound file');
    const ch = await h.call('exportChoices');
    assert.deepEqual(ch.fps, G.EXPORT_FPS); assert.deepEqual(ch.quality.map((q) => q.id), ['best', 'good', 'small']); assert.ok(ch.presets.some((x) => x.id === '9x16-1080' && x.width === 1080 && x.height === 1920));
  } finally { h.cleanup(); }
});

test('real: a strip of frames and a poster are made from the file, cached, and a sound file gets none', { skip: !HAVE_FF }, async () => {
  const h = harness();
  try {
    const a = mk(path.join(h.dataDir, 'a.mp4'), ['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=4', '-pix_fmt', 'yuv420p']);
    const w = mk(path.join(h.dataDir, 'w.wav'), ['-f', 'lavfi', '-i', 'sine=f=440:d=2']);
    const t = await h.call('thumbs', a, 5);
    assert.ok(t.ok); assert.equal(t.frames.length, 5); assert.deepEqual(t.frames.map((x) => x.t), [0.4, 1.2, 2, 2.8, 3.6]);
    for (const fr of t.frames) assert.ok(fs.statSync(fr.file).size > 300, 'a real jpeg');
    const sizes = new Set(t.frames.map((x) => fs.readFileSync(x.file).toString('base64'))); assert.ok(sizes.size >= 4, 'different moments give different pictures');
    const stamp = fs.statSync(t.frames[0].file).mtimeMs;
    const again = await h.call('thumbs', a, 5);
    assert.deepEqual(again.frames, t.frames); assert.equal(fs.statSync(again.frames[0].file).mtimeMs, stamp, 'the second ask reads the cache');
    const po = await h.call('poster', a);
    assert.ok(po.ok && fs.statSync(po.poster).size > 300); assert.equal(po.w, 320); assert.equal(po.duration, 4);
    const snd = await h.call('thumbs', w);
    assert.ok(snd.ok); assert.deepEqual(snd.frames, []); assert.equal(snd.video, false);
    assert.equal((await h.call('poster', w)).poster, null);
    assert.equal((await h.call('thumbs', path.join(h.dataDir, 'gone.mp4'))).ok, false);
    assert.equal((await h.call('thumbs', path.join(h.dataDir, 'a.txt'))).ok, false);
    assert.ok(!fs.readdirSync(path.dirname(t.frames[0].file)).some((n) => /\.part\./.test(n)), 'no half-made pictures are left');
  } finally { h.cleanup(); }
});

test('real: no frame across a cut is black, and each frame is its own moment', { skip: !HAVE_FF }, async () => {
  const h = harness();
  try {
    // White for 2 s, then a clip that is white too: any black frame is the editor's own fault.
    const a = mk(path.join(h.dataDir, 'a.mp4'), ['-f', 'lavfi', '-i', 'color=c=white:s=320x180:r=30:d=3', '-pix_fmt', 'yuv420p']);
    const b = mk(path.join(h.dataDir, 'b.mp4'), ['-f', 'lavfi', '-i', 'color=c=white:s=320x180:r=30:d=3', '-pix_fmt', 'yuv420p']);
    const p = h.api.sanitizeProject({ id: 'x', name: 'x', width: 320, height: 180, fps: 30, items: [{ id: 'a', track: 'v1', source: a, start: 0, inSec: 0, outSec: 2 }, { id: 'b', track: 'v1', source: b, start: 2, inSec: 0.5, outSec: 2.5 }] });
    const dark = [];
    for (let i = 55; i <= 75; i++) { const r = await h.call('frame', p, i / 30, 90); assert.ok(r.ok, r.error); if (luma(Buffer.from(r.dataUrl.split(',')[1], 'base64')) < 200) dark.push(i); }
    assert.deepEqual(dark, [], 'frames that came out dark: ' + dark.join(', '));
  } finally { h.cleanup(); }
});

test('real: an export at a chosen size, frame rate and quality fades in and out, and lands in the export list', { skip: !HAVE_FF }, async () => {
  const h = harness();
  try {
    const a = mk(path.join(h.dataDir, 'a.mp4'), ['-f', 'lavfi', '-i', 'color=c=white:s=320x180:r=30:d=4', '-f', 'lavfi', '-i', 'sine=f=440:d=4', '-shortest', '-pix_fmt', 'yuv420p']);
    const c = await h.call('create', { name: 'Fade run', width: 320, height: 180, fps: 30 });
    await h.call('save', { ...c.project, items: [{ id: 'a', track: 'v1', source: a, start: 0, inSec: 0, outSec: 4, fadeIn: 1, fadeOut: 1 }] });
    const res = await h.api.exportRun(h.api.getProject(c.project.id), { preset: '1x1-1080', fps: 24, quality: 'small' });
    assert.ok(fs.existsSync(res.outPath)); assert.match(path.basename(res.outPath), /1x1-1080 24fps/);
    assert.equal(res.outW, 1080); assert.equal(res.outH, 1080); assert.equal(res.outFps, 24); assert.equal(res.quality, 'small'); assert.ok(res.bytes > 1000);
    assert.ok(Math.abs(res.duration - 4) < 0.1, 'length ' + res.duration);
    // The picture: black at the very start and end, white in the middle (the square frame has black bars above and below).
    const mid = luma(res.outPath, 2), first = luma(res.outPath, 0), half = luma(res.outPath, 0.5), last = luma(res.outPath, 3.9);
    assert.ok(mid > 40, 'middle ' + mid); assert.ok(first < mid * 0.15, 'first frame ' + first); assert.ok(half > mid * 0.3 && half < mid * 0.7, 'half way up at 0.5 s: ' + half); assert.ok(last < mid * 0.2, 'last ' + last);
    // The list: one row with the real numbers and a real poster, pushed to the page, and it can be taken off.
    const list = (await h.call('exports')).exports;
    assert.equal(list.length, 1); assert.equal(list[0].outPath, res.outPath); assert.equal(list[0].missing, false); assert.ok(list[0].poster && fs.statSync(list[0].poster).size > 200); assert.equal(list[0].bytes, fs.statSync(res.outPath).size);
    assert.ok(h.sent.some(([topic]) => topic === 'cc:editor:exports'), 'the list is pushed, the page does not ask again and again');
    assert.equal((await h.call('exportReveal', list[0].id)).ok, true); assert.ok(h.sent.some((x) => x[0] === 'reveal' && x[1] === res.outPath));
    fs.unlinkSync(res.outPath);
    assert.equal((await h.call('exports')).exports[0].missing, true, 'a file that was deleted is shown as missing');
    assert.equal((await h.call('exportReveal', list[0].id)).ok, false);
    assert.deepEqual((await h.call('exportRemove', list[0].id)).exports, []);
  } finally { h.cleanup(); }
});

// Found in review: what the file really holds wins over what the project says.
test('real: a clip marked as having sound whose file has none still exports, and a wrong lane is named in plain words', { skip: !HAVE_FF }, async () => {
  const h = harness();
  try {
    const quiet = mk(path.join(h.dataDir, 'quiet.mp4'), ['-f', 'lavfi', '-i', 'color=c=white:s=320x180:r=30:d=2', '-pix_fmt', 'yuv420p']);
    const tone = mk(path.join(h.dataDir, 'tone.wav'), ['-f', 'lavfi', '-i', 'sine=f=440:d=2']);
    const c = await h.call('create', { name: 'No sound', width: 320, height: 180, fps: 30 });
    // hasAudio is left out, so the project says "has sound" (the default); the file has none.
    const s = await h.call('save', { ...c.project, items: [{ id: 'q', track: 'v1', source: quiet, start: 0, inSec: 0, outSec: 2 }] });
    assert.equal(s.project.items[0].hasAudio, true);
    const res = await h.api.exportRun(h.api.getProject(c.project.id), { fps: 30, quality: 'small' });
    assert.ok(fs.statSync(res.outPath).size > 1000); assert.ok(Math.abs(res.duration - 2) < 0.1);
    const pv = await h.call('preview', s.project, 0, 1, 90); assert.ok(pv.ok, pv.error);
    // A sound file on the Video lane, and a silent video on a sound lane: said plainly, no ffmpeg text.
    const wrongV = await h.call('frame', { ...s.project, items: [{ id: 't', track: 'v1', source: tone, start: 0, inSec: 0, outSec: 2 }] }, 0.5, 90);
    assert.equal(wrongV.ok, false); assert.match(wrongV.error, /tone\.wav has no picture/);
    await h.call('save', { ...s.project, items: [{ id: 'q', track: 'v1', source: quiet, start: 0, inSec: 0, outSec: 2 }, { id: 'm', track: 'a1', source: quiet, start: 0, inSec: 0, outSec: 2 }] });
    const wrongA = await h.call('export', { id: c.project.id });
    assert.equal(wrongA.ok, false); assert.match(wrongA.error, /quiet\.mp4 has no sound/); assert.ok(!/ffmpeg|filter/i.test(wrongA.error));
  } finally { h.cleanup(); }
});

test('real: an edit whose sound is pure silence still plays and exports', { skip: !HAVE_FF }, async () => {
  assert.equal(G.measuredOk({ input_i: '-inf', input_tp: '-inf', input_lra: '0.00', input_thresh: '-70.00', target_offset: 'inf' }), false);
  assert.equal(G.measuredOk({ input_i: '-20.1', input_tp: '-3.2', input_lra: '1.00', input_thresh: '-30.5', target_offset: '0.1' }), true);
  const h = harness();
  try {
    // The file has a sound stream, and every sample in it is zero.
    const hush = mk(path.join(h.dataDir, 'hush.mp4'), ['-f', 'lavfi', '-i', 'color=c=white:s=320x180:r=30:d=3', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-shortest', '-pix_fmt', 'yuv420p']);
    const c = await h.call('create', { name: 'Hush', width: 320, height: 180, fps: 30 });
    const s = await h.call('save', { ...c.project, items: [{ id: 'h', track: 'v1', source: hush, start: 0, inSec: 0, outSec: 3 }] });
    const pv = await h.call('preview', s.project, 0, 1, 90);
    assert.ok(pv.ok, 'a one second window of silence plays: ' + pv.error); assert.ok(fs.statSync(pv.path).size > 500);
    const res = await h.api.exportRun(h.api.getProject(c.project.id), { fps: 30, quality: 'small' });
    assert.ok(fs.statSync(res.outPath).size > 1000); assert.ok(Math.abs(res.duration - 3) < 0.1);
    assert.ok(!fs.readdirSync(path.dirname(res.outPath)).some((n) => /\.part\./.test(n)), 'nothing half-made is left');
  } finally { h.cleanup(); }
});

test('real: a file that is not media is refused in plain words, with none of the video tool\'s own text', { skip: !HAVE_FF }, async () => {
  const h = harness();
  const quiet = console.error; console.error = () => {};
  try {
    const bad = path.join(h.dataDir, 'bad.mp4').replace(/\\/g, '/'); fs.writeFileSync(bad, 'this is not a video');
    for (const ch of ['poster', 'thumbs', 'probe', 'wave']) {
      const r = await h.call(ch, bad);
      assert.equal(r.ok, false, ch); assert.ok(r.error && r.error.length < 120, ch + ': ' + r.error);
      assert.ok(!/moov|atom|Invalid data|\[|ffmpeg|ffprobe|C:\//i.test(r.error), ch + ' says: ' + r.error);
    }
    const c = await h.call('create', { name: 'Bad', width: 320, height: 180, fps: 30 });
    const fr = await h.call('frame', { ...c.project, items: [{ id: 'b', track: 'v1', source: bad, start: 0, inSec: 0, outSec: 2 }] }, 0.5, 90);
    assert.equal(fr.ok, false); assert.match(fr.error, /could not be read as video or sound: bad\.mp4/);
  } finally { console.error = quiet; h.cleanup(); }
});

test('real: a long title is wrapped to fit, so no letter is drawn outside the picture', { skip: !HAVE_FF }, async () => {
  assert.equal(G.wrapText('A title that is quite long so it has to wrap on the picture', { W: 1080, H: 1920, size: 0.06 }), 'A title that is quite\nlong so it has to wrap\non the picture');
  const h = harness();
  try {
    const a = mk(path.join(h.dataDir, 'black.mp4'), ['-f', 'lavfi', '-i', 'color=c=black:s=180x320:r=30:d=2', '-pix_fmt', 'yuv420p']);
    const p = h.api.sanitizeProject({ id: 'x', name: 'x', width: 360, height: 640, fps: 30, items: [{ id: 'a', track: 'v1', source: a, start: 0, inSec: 0, outSec: 2, hasAudio: false }], texts: [{ id: 't', text: 'A title that is quite long so it has to wrap on the picture', startSec: 0, endSec: 2, x: 0.5, y: 0.5, size: 0.08, color: '#ffffff' }] });
    const r = await h.call('frame', p, 1, 640); assert.ok(r.ok, r.error);
    // Brightness of the left and right edge columns (4% each) and of the middle: white letters on black.
    const col = (crop) => { const o = spawnSync(FF, ['-hide_banner', '-v', 'error', '-f', 'image2pipe', '-i', '-', '-frames:v', '1', '-vf', crop + ',scale=8:64,format=gray', '-f', 'rawvideo', '-'], { input: Buffer.from(r.dataUrl.split(',')[1], 'base64'), maxBuffer: 1e7 }); let s = 0; for (const x of o.stdout) s += x; return s / o.stdout.length; };
    assert.ok(col('crop=iw*0.04:ih:0:0') < 3, 'nothing is drawn at the left edge'); assert.ok(col('crop=iw*0.04:ih:iw*0.96:0') < 3, 'nothing is drawn at the right edge');
    assert.ok(col('crop=iw*0.5:ih*0.3:iw*0.25:ih*0.35') > 8, 'the words are in the middle');
  } finally { h.cleanup(); }
});

test('caption looks in the Editor carry no other product\'s name', async () => {
  assert.equal(G.plainLookName('BratCut (Flowstage)'), 'BratCut'); assert.equal(G.plainLookName('Karaoke (word by word)'), 'Karaoke (word by word)'); assert.equal(G.plainLookName(''), 'Look');
  const h = harness();
  try {
    const r = await h.call('styles');
    assert.ok(r.ok && r.styles.length > 5, 'the real list of looks');
    for (const s of r.styles) { assert.ok(!/flowstage|capcut|opus ?clip|handbrake/i.test(JSON.stringify(s)), 'named: ' + JSON.stringify(s)); assert.deepEqual(Object.keys(s), ['id', 'name']); }
    assert.equal(new Set(r.styles.map((s) => s.name)).size, r.styles.length, 'every look still has its own name');
  } finally { h.cleanup(); }
});
