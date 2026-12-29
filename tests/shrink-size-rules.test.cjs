'use strict';
// File shrinker, the rules for a size limit: how big the picture stays (measured on the file), the frame rate,
// how much of the limit is used, one-sided sound, the place a video was filmed, and a copy without encoding.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const core = require('../shrink-core.cjs');
const { createFileShrinker } = require('../file-shrinker.cjs');

const CAPS = core.buildCaps(new Set(['libx264', 'libx265', 'libsvtav1', 'h264_nvenc', 'hevc_nvenc', 'aac', 'libopus']), new Set(['h264_nvenc', 'hevc_nvenc']), null, new Set(['h264_nvenc', 'hevc_nvenc']));
const probe = (o = {}) => core.parseProbe({
  format: { format_name: 'mov,mp4', duration: String(o.duration || 60), size: String(o.size || 9e7), bit_rate: String(o.rate || 12e6), tags: o.tags },
  streams: [{ codec_type: 'video', codec_name: o.codec || 'h264', width: o.w || 1920, height: o.h || 1080, avg_frame_rate: `${o.fps || 60}/1`, pix_fmt: 'yuv420p' }, { codec_type: 'audio', codec_name: 'aac', channels: o.channels || 2, bit_rate: '128000' }],
});
const plan = (p, o = {}, more = {}) => core.planJob({ input: 'C:/v/in.mp4', probe: p, opts: { ...core.applyPreset('discord-10'), ...o }, caps: CAPS, outDir: 'C:/out', ...more });

test('Discord: the free limit is 20 MB, and every older preset id still works', () => {
  const p = core.presetById('discord-20');
  assert.equal(p.label, 'Discord 20 MB'); assert.equal(p.opts.video.targetMB, 20);
  for (const [id, mb] of [['discord-10', 10], ['discord-25', 25], ['discord-50', 50]]) assert.equal(core.applyPreset(id).video.targetMB, mb);
  assert.doesNotMatch(core.presetById('discord-10').label + core.presetById('discord-25').label, /Discord/, 'sizes that are not a Discord limit any more are not called one');
});

test('pickSize: the biggest size whose measured demand fits stays', () => {
  const steps = core.sizeSteps(1080);
  assert.deepEqual(steps, [1080, 900, 720, 540, 480, 360, 240]);
  assert.deepEqual(core.sizeSteps(1080, 720), [720, 540, 480, 360, 240], "the user's own limit is where it starts");
  assert.deepEqual(core.sizeSteps(2160).slice(0, 3), [2160, 1440, 1080]);
  // A screen recording: rough demand 358 kbps at full size. Far under 60% of 1300, so it stays 1080p.
  assert.equal(core.pickSize({ demand: { 1080: 358 }, steps, videoKbps: 1300 }).side, 1080);
  // A game: too much at 1080, 900 and 720, fits at 540.
  const game = { 1080: 3455, 900: 1834, 720: 1129, 540: 768 };
  assert.deepEqual(core.pickSize({ demand: game, steps, videoKbps: 1300 }), { side: 540, missing: null, close: 720 });
  assert.equal(core.pickSize({ demand: game, steps, videoKbps: 1900 }).close, 900, 'the next size up is a close call when its rough copy would still fit the whole bitrate');
  assert.equal(core.pickSize({ demand: game, steps, videoKbps: 2600 }).side, 720);
  assert.ok(core.pickSize({ demand: game, steps, videoKbps: 1300, codec: 'av1' }).side > 540, 'a better codec keeps more');
  assert.equal(core.pickSize({ demand: { 1080: 3455 }, steps, videoKbps: 1300 }).missing, 900, 'the first size nobody weighed is named, so it can be');
  assert.equal(core.pickSize({ demand: { 1080: 1e6 }, steps, videoKbps: 100 }).side, 240, 'never smaller than the last step');
});

test('planJob: measured detail decides the size, and a tight limit halves 60 fps only at the very end', () => {
  const src = probe();
  const first = plan(src);
  assert.equal(first.measure.next, 1080, 'before anything is measured the page asks for the full size first');
  const calm = plan(src, {}, { measured: { demand: { 1080: 300 }, sameSides: false } });
  assert.deepEqual([calm.width, calm.height, calm.setFps, calm.measure.next], [1920, 1080, 0, null]);
  const wild = plan(src, {}, { measured: { demand: { 1080: 3455, 900: 1834, 720: 1129, 540: 700 }, sameSides: false } });
  assert.deepEqual([wild.height, wild.fps], [540, 60], 'smaller, but still 60 fps');
  const worst = plan(src, {}, { measured: { demand: { 1080: 20000, 900: 14000, 720: 9000, 540: 5000, 480: 4000, 360: 1000, 240: 500 }, sameSides: false } });
  assert.equal(worst.setFps, 30);
  const own = plan(src, { video: { ...core.applyPreset('discord-10').video, fps: 60 } }, { measured: { demand: { 1080: 20000, 900: 14000, 720: 9000, 540: 5000, 480: 4000, 360: 2000, 240: 900 }, sameSides: false } });
  assert.equal(own.setFps, 0, 'a frame rate the user picked is kept');
  const cap = plan(src, { video: { ...core.applyPreset('discord-10').video, height: 720 } }, { measured: { demand: { 720: 100 }, sameSides: false } });
  assert.equal(cap.height, 720, 'and so is a picture size');
  assert.equal(plan(src, core.applyPreset('balanced')).measure, null, 'a quality setting is not measured');
});

test('a close call between two sizes is tried at the real bitrate, and the answer is remembered', () => {
  const src = probe(), demand = { 1080: 1500, 900: 900, 720: 700 };
  const p = plan(src, {}, { measured: { demand, sameSides: false } });
  assert.equal(p.height, 720); assert.deepEqual(p.measure.tie.sizes, [720, 900]);
  const won = plan(src, {}, { measured: { demand, sameSides: false, settled: { [p.measure.tie.key]: 900 } } });
  assert.equal(won.height, 900); assert.equal(won.measure.tie, null);
  const noScore = core.buildCaps(new Set(['libx264', 'aac']), new Set(), new Set(['scale']));
  assert.equal(plan(src, {}, { measured: { demand, sameSides: false }, caps: noScore }).measure.tie, null, 'an ffmpeg that cannot score keeps the safe size');
  const a = core.demandArgs(p, { side: 900, point: { start: 3, duration: 1.5 }, output: 'x.mkv', kbps: 1300, pass: 2, container: 'matroska' }).join(' ');
  assert.ok(a.includes('scale=1600:900') && /-b:v 1300k .*-pass 2/.test(a));
  const hevc = plan(src, { video: { codec: 'hevc', mode: 'size', targetMB: 10 } }, { measured: { demand: { 1080: 2100, 900: 1800, 720: 1100 }, sameSides: false } });
  assert.notEqual(hevc.measure.tie.key, p.measure.tie.key, 'an answer for one format is not used for another');
  assert.ok(core.demandArgs(hevc, { side: 900, point: { start: 3, duration: 1.5 }, output: 'x.mkv', kbps: 1300, pass: 2, container: 'matroska' }).includes('libx265'), 'and it is tried in the format that was picked');
  assert.match(core.scoreArgs(p, { point: { start: 3, duration: 1.5 }, piece: 'x.mkv' }).join(' '), /scale=1920:1080.*libvmaf/);
  // Measured on the game clip as HEVC: 900 scored 1.3 higher, but only because its pieces came out 10% heavier.
  const of = (score, bytes) => core.trialScore([{ score, bytes }]);
  assert.ok(of(59.1, 1501) < of(57.81, 1360)); assert.ok(of(76.38, 2899) > of(70.55, 2819));
  assert.equal(core.parseScore('VMAF score: 87.25'), 87.25); assert.equal(core.parseScore('no'), null);
});

test('sound that is the same on both sides is saved once, and the picture gets the room', () => {
  const src = probe(), m = { demand: { 1080: 300 } };
  const two = plan(src, {}, { measured: { ...m, sameSides: false } }), one = plan(src, {}, { measured: { ...m, sameSides: true } });
  assert.equal(two.audioKbps, 96); assert.equal(one.audioKbps, 64); assert.equal(one.audio.mixdown, 'mono');
  assert.equal(one.videoKbps, two.videoKbps + 32);
  assert.ok(core.buildArgs(one, { pass: 2 }).join(' ').includes('-ac 1'));
  assert.ok(one.notes.some((n) => /same on both sides/.test(n)));
  assert.equal(plan(probe({ channels: 1 }), {}, { measured: { ...m, sameSides: true } }).audio.mixdown, 'source', 'one channel is already one channel');
  const ch = (rms, peak) => `[Parsed_astats] Channel: 1\n[x] RMS level dB: ${rms}\n[x] RMS peak dB: ${peak}\n`;
  assert.equal(core.parseSides(ch('-20.1', '-12.0') + ch('-inf', '-inf')), true);
  assert.equal(core.parseSides(ch('-20.1', '-12.0') + ch('-46.0', '-38.0')), true);
  assert.equal(core.parseSides(ch('-20.1', '-12.0') + ch('-30.0', '-20.0')), false);
  assert.equal(core.parseSides(ch('-20.1', '-12.0') + ch('-50.0', '-20.0')), false, 'one short moment of real stereo is enough to keep both');
  assert.equal(core.parseSides('nothing'), null);
});

test('fillKbps: one more try only when there is real room, never past 2.5 times', () => {
  const p = { audioKbps: 96, duration: 60 }, goal = 10485760;
  assert.equal(core.fillKbps({ plan: p, kbps: 1300, actualBytes: goal * 0.95, goal }), null);
  assert.equal(core.fillKbps({ plan: p, kbps: 1300, actualBytes: goal * 0.2, goal }), null, 'a still page needs no more');
  const k = core.fillKbps({ plan: p, kbps: 1300, actualBytes: goal * 0.8, goal });
  assert.ok(k > 1300 * 1.15 && k < 1300 * 1.35);
  assert.ok(core.fillKbps({ plan: p, kbps: 1300, actualBytes: goal * 0.34, goal }) <= 3250);
});

test('software encoders under a limit: x264 has a peak limit, AV1 is told 4% less', () => {
  const x = plan(probe()), a = core.buildArgs(x, { pass: 2 }).join(' ');
  assert.ok(a.includes(`-b:v ${x.videoKbps}k -maxrate ${x.videoKbps * 2}k -bufsize ${x.videoKbps * 4}k`), 'a grainy talking head ran to eleven times its bitrate without it');
  const av1 = plan(probe(), { video: { codec: 'av1', mode: 'size', targetMB: 10 } });
  assert.equal(av1.videoKbps, Math.floor(x.videoKbps * 0.96));
  // A second miss by a little lowers the bitrate and leaves the picture size alone.
  const step = core.fitStep({ plan: x, kbps: 1200, actualBytes: 10.7e6, goal: 10485760, prev: { kbps: 1300, bytes: 11.6e6 } });
  assert.deepEqual(step.changed, []); assert.ok(step.kbps < 1200 && step.kbps > 1100);
});

test('graphics card: the better settings under a size limit, only on a card that took them', () => {
  const hw = { video: { ...core.applyPreset('discord-10').video, encoder: 'hardware' } };
  const a = core.buildArgs(plan(probe(), hw)).join(' ');
  assert.match(a, /h264_nvenc .*-tune hq -multipass fullres -rc-lookahead 32 -bf 3 -b_ref_mode middle -b:v/);
  const old = core.planJob({ input: 'i', probe: probe(), opts: { ...core.applyPreset('discord-10'), ...hw }, caps: core.buildCaps(new Set(['libx264', 'h264_nvenc', 'aac']), new Set(['h264_nvenc'])), outDir: 'C:/out' });
  assert.doesNotMatch(core.buildArgs(old).join(' '), /multipass|b_ref_mode/);
  assert.match(core.richTestArgs('hevc_nvenc').join(' '), /-c:v hevc_nvenc -preset p5 .*-temporal-aq 1 .*-f null -$/);
});

test('quality settings are encoded exactly as before', () => {
  const a = core.buildArgs(plan(probe(), core.applyPreset('balanced'))).join(' ');
  assert.ok(a.includes('-c:v libx264 -preset medium -pix_fmt yuv420p -crf 24 -map'));
  assert.ok(core.buildArgs(plan(probe(), core.applyPreset('av1-small'))).join(' ').includes('-preset 8'));
  assert.ok(core.buildArgs(plan(probe(), { video: { codec: 'av1', mode: 'size', targetMB: 10 } })).join(' ').includes('-preset 6'));
});

test('the place a video was filmed is taken out, title and date stay, and it can be kept', () => {
  const tags = { title: 'Beach', creation_time: '2026-08-01', location: '+48.8577+002.2950/', 'com.apple.quicktime.location.ISO6709': '+48.8577+002.2950/' };
  const src = probe({ tags });
  assert.deepEqual(src.location.map((x) => x.key), ['location', 'com.apple.quicktime.location.ISO6709']);
  const a = core.buildArgs(plan(src), { pass: 2 }).join(' ');
  assert.ok(a.includes('-map_metadata 0') && a.includes('-metadata location= -metadata com.apple.quicktime.location.ISO6709='));
  const keep = plan(src, { output: { container: 'mp4', location: 'keep' } });
  assert.ok(!core.buildArgs(keep, { pass: 2 }).includes('location='));
  assert.equal(core.applyPreset('chat', { output: { location: 'keep' } }).output.location, 'keep', "a preset leaves the user's choice alone");
});

test('a file that already fits: left alone, or copied without encoding when it says where it was filmed', () => {
  const small = { size: 4e6, rate: 533333 };
  assert.equal(plan(probe(small)).skip, 'under');
  const p = plan(probe({ ...small, tags: { location: '+1+2/' } }));
  assert.equal(p.skip, null); assert.equal(p.remux, true); assert.equal(p.passes, 1); assert.equal(p.videoKbps, 0); assert.deepEqual(p.changes, ['location']);
  const a = core.buildArgs(p).join(' ');
  assert.ok(a.includes('-c copy') && a.includes('-metadata location=') && !a.includes('libx264'));
  const other = plan(probe({ ...small, codec: 'vp9', tags: { location: '+1+2/' } }));
  assert.equal(other.remux, undefined, 'a codec that was not asked for is not copied'); assert.equal(other.skip, 'under');
});

const DIR = require('../paths.cjs').FFMPEG_DIR || '';
const FF = path.join(DIR, 'ffmpeg.exe'), FP = path.join(DIR, 'ffprobe.exe');
test('real ffmpeg: a tried piece is scored frame against frame, also at 60 fps', { skip: !(fs.existsSync(FF) && fs.existsSync(FP)) && 'ffmpeg is not on this PC', timeout: 60000 }, (t) => {
  if (!/libvmaf/.test(execFileSync(FF, ['-hide_banner', '-filters'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).toString())) return t.skip('this ffmpeg cannot score');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shrink-score-'));
  try {
    // Fast sideways motion, so a frame that is compared with its neighbour scores badly.
    const src = path.join(root, 'fast.mp4'), piece = path.join(root, 'piece.mkv');
    execFileSync(FF, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=60:d=3,scroll=horizontal=0.03', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', src], { windowsHide: true });
    const pr = core.parseProbe(JSON.parse(execFileSync(FP, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', src], { windowsHide: true }).toString()));
    const p = core.planJob({ input: src, probe: pr, opts: core.applyPreset('discord-10'), caps: CAPS, outDir: root }), point = { start: 0.45, duration: 1.5 };
    for (const pass of [1, 2]) execFileSync(FF, core.demandArgs(p, { side: 360, point, output: piece, kbps: 20000, pass, container: 'matroska' }), { cwd: root, windowsHide: true });
    const r = require('node:child_process').spawnSync(FF, core.scoreArgs(p, { point, piece }), { encoding: 'utf8', windowsHide: true });
    assert.ok(core.parseScore(r.stderr) > 90, 'a near perfect piece scores near perfect: ' + core.parseScore(r.stderr));
  } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }); }
});

test('a copy that came out over the limit is planned as an encode, not as nothing to do', () => {
  const small = probe({ size: 4e6, bitrate: 4e6 * 8 / 60, duration: 60, tags: { location: '+1+2/' } });
  const p = plan(small, {}, { canCopy: false });
  assert.equal(p.skip, null); assert.ok(!p.remux); assert.ok(p.videoKbps > 0);
});

test('real ffmpeg: a calm 60 fps clip keeps its full size and rate under a tight limit, sound folded, place gone', { skip: !(fs.existsSync(FF) && fs.existsSync(FP)) && 'ffmpeg is not on this PC', timeout: 120000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shrink-size-'));
  try {
    const src = path.join(root, 'calm.mp4');
    execFileSync(FF, ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=60:d=6', '-f', 'lavfi', '-i', "aevalsrc=0.3*sin(440*2*PI*t)|0.3*sin(440*2*PI*t):s=48000:d=6", '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-metadata', 'location=+48.8577+002.2950/', '-metadata', 'title=Calm', src], { windowsHide: true });
    const s = createFileShrinker({ ffmpeg: FF, ffprobe: FP, outDir: path.join(root, 'out'), dataDir: path.join(root, 'data'), workRoot: root });
    const run = async (mb) => {
      const o = core.applyPreset('discord-10'); o.video = { ...o.video, targetMB: mb };
      const id = (await s.add([{ file: src, opts: o }])).added[0];
      for (;;) { const j = s.list().find((x) => x.id === id); if (!['queued', 'running'].includes(j.status)) return j; await new Promise((r) => setTimeout(r, 50)); }
    };
    // Before anyone looked at the video, the page is told nothing about the picture size. After that it is told what the run makes.
    const o3 = core.applyPreset('discord-10'); o3.video = { ...o3.video, targetMB: 3 };
    const first = await s.plan(src, o3), then = await s.estimate(src, o3);
    assert.deepEqual([first.needsLook, first.width, first.fps, first.videoKbps], [true, null, null, null]); assert.ok(first.estimate && !first.notes.some((n) => /picture is made/.test(n)));
    assert.equal(then.needsLook, undefined);
    const j = await run(3);
    assert.deepEqual([then.width, then.height], [j.outWidth, j.outHeight], 'the size shown is the size made');
    assert.equal(j.status, 'done', j.error);
    assert.ok(j.outBytes <= core.targetBytes(3));
    const read = (f) => JSON.parse(execFileSync(FP, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', f], { windowsHide: true }).toString());
    const out = read(j.out), v = out.streams.find((x) => x.codec_type === 'video'), a = out.streams.find((x) => x.codec_type === 'audio');
    assert.deepEqual([v.width, v.height, v.avg_frame_rate, a.channels], [1920, 1080, '60/1', 1]);
    assert.equal(out.format.tags.title, 'Calm');
    assert.ok(!Object.keys(out.format.tags).some((k) => /location/i.test(k)), 'the place is gone');
    // Already under a big limit: the same picture, not encoded, and the place is gone from it too.
    const c = await run(500);
    assert.equal(c.status, 'done', c.error); assert.equal(c.encoderLabel, 'Copied, not encoded');
    const hash = (f) => execFileSync(FF, ['-v', 'error', '-i', f, '-map', '0:v:0', '-c', 'copy', '-f', 'md5', '-'], { windowsHide: true }).toString();
    assert.equal(hash(c.out), hash(src), 'every picture is the original one');
    assert.ok(!Object.keys(read(c.out).format.tags).some((k) => /location/i.test(k)));
    s.shutdown();
  } finally { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 }); } catch {} }
});
