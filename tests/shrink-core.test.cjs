'use strict';
// File shrinker rules (shrink-core.cjs): encoder detection, presets, size maths, exact ffmpeg
// arguments, and the ffprobe / ffmpeg progress parsers. No program is started here.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const core = require('../shrink-core.cjs');

// Lines copied from a real `ffmpeg -encoders` on this PC (ffmpeg n9.0.1).
const ENCODERS = `Encoders:
 V..... = Video
 ------
 V....D libx264              libx264 H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10 (codec h264)
 V....D h264_nvenc           NVIDIA NVENC H.264 encoder (codec h264)
 V..... h264_qsv             H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10 (Intel Quick Sync Video acceleration) (codec h264)
 V....D h264_amf             AMD AMF H.264 Encoder (codec h264)
 V....D libx265              libx265 H.265 / HEVC (codec hevc)
 V....D hevc_nvenc           NVIDIA NVENC hevc encoder (codec hevc)
 V..... libsvtav1            SVT-AV1(Scalable Video Technology for AV1) encoder (codec av1)
 V....D libvpx-vp9           libvpx VP9 (codec vp9)
 A....D aac                  AAC (Advanced Audio Coding)
 A....D libmp3lame           libmp3lame MP3 (MPEG audio layer 3) (codec mp3)
 A....D libopus              libopus Opus (codec opus)
`;
const listed = core.parseEncoders(ENCODERS);
const CAPS = core.buildCaps(listed, new Set(['h264_nvenc', 'hevc_nvenc']));
const SOFT = core.buildCaps(listed, new Set());

const PROBE = core.parseProbe({
  format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', format_long_name: 'QuickTime / MOV', duration: '20.000000', size: '30837230', bit_rate: '12334892' },
  streams: [
    { codec_type: 'video', codec_name: 'h264', profile: 'High', width: 1920, height: 1080, avg_frame_rate: '30/1', bit_rate: '12196967', pix_fmt: 'yuv420p' },
    { codec_type: 'audio', codec_name: 'aac', channels: 1, channel_layout: 'mono', sample_rate: '44100', bit_rate: '128864' },
  ],
});
const plan = (opts, extra = {}) => core.planJob({ input: 'C:/v/in.mp4', probe: PROBE, opts, caps: CAPS, outDir: 'C:/out', now: new Date(2026, 11, 14, 10, 20, 30), ...extra });

test('parseEncoders: reads names, skips the legend', () => {
  assert.ok(listed.has('libx264') && listed.has('h264_nvenc') && listed.has('libopus'));
  assert.ok(!listed.has('='), 'the legend line is not an encoder');
  assert.equal(listed.size, 11);
});

test('buildCaps: a hardware encoder counts only when its test encode worked', () => {
  assert.deepEqual(core.hardwareCandidates(listed), ['h264_nvenc', 'h264_qsv', 'h264_amf', 'hevc_nvenc']);
  assert.deepEqual(CAPS.video.h264, { software: 'libx264', hardware: 'h264_nvenc' });
  assert.equal(CAPS.video.av1.hardware, null, 'av1_nvenc is not listed, so it is not offered');
  assert.equal(CAPS.hardwareName, 'NVIDIA NVENC');
  assert.equal(SOFT.video.h264.hardware, null, 'listed but failed its test: not offered');
  assert.equal(SOFT.hardwareName, null);
  assert.deepEqual(CAPS.audio, { aac: 'aac', opus: 'libopus', mp3: 'libmp3lame' });
  assert.deepEqual(core.buildCaps(new Set()).video, {}, 'no encoders, no codecs');
  const t = core.hardwareTestArgs('h264_nvenc');
  assert.ok(t.includes('lavfi') && t.includes('h264_nvenc') && t.at(-1) === '-', 'the test is a real encode to nowhere');
});

test('chooseEncoder and its label say which one is used', () => {
  assert.equal(core.chooseEncoder('h264', 'software', CAPS), 'libx264');
  assert.equal(core.chooseEncoder('h264', 'hardware', CAPS), 'h264_nvenc');
  assert.equal(core.chooseEncoder('h264', 'hardware', SOFT), 'libx264', 'falls back to the processor');
  assert.equal(core.chooseEncoder('av1', 'hardware', CAPS), 'libsvtav1');
  assert.equal(core.chooseEncoder('prores', 'software', CAPS), null);
  assert.equal(core.encoderInfo('h264_nvenc').label, 'NVIDIA NVENC (graphics card)');
  assert.equal(core.encoderInfo('libx265').label, 'x265 (processor)');
  assert.ok(core.twoPassCapable('libx264') && core.twoPassCapable('libvpx-vp9') && !core.twoPassCapable('h264_nvenc') && !core.twoPassCapable('libsvtav1'));
});

test('presets: only the ones this ffmpeg can really run are offered', () => {
  const all = core.availablePresets(CAPS).map((p) => p.id);
  for (const id of ['balanced', 'chat', 'gentle', 'fast-1080p', 'web-small', 'discord-20', 'discord-10', 'discord-25', 'discord-50', 'archive-hevc', 'av1-small', 'audio-only']) assert.ok(all.includes(id), id);
  const noHevc = core.buildCaps(new Set(['libx264', 'aac']));
  assert.deepEqual(core.availablePresets(noHevc).map((p) => p.id), ['balanced', 'chat', 'gentle', 'fast-1080p', 'web-small', 'discord-20', 'discord-10', 'discord-25', 'discord-50', 'audio-only']);
  assert.deepEqual(core.availablePresets(core.buildCaps(new Set(['libx264']))).map((p) => p.id), [], 'no audio encoder, no preset that needs one');
  for (const p of core.PRESETS) { assert.ok(!/[\u2014\u2013]/.test(p.label + p.hint), 'no dashes in copy: ' + p.id); assert.ok(core.normalizeOptions(core.applyPreset(p.id), CAPS, PROBE).ok, p.id); }
  // The three presets the tool had before keep their quality and sound numbers.
  assert.deepEqual(['chat', 'balanced', 'gentle'].map((id) => [core.presetById(id).opts.video.quality, core.presetById(id).opts.audio.kbps]), [[28, 96], [24, 160], [18, 192]]);
});

test('applyPreset keeps the trim, folder and name the user set', () => {
  const cur = { ...core.defaultOptions(), trim: { start: 2, end: 9 }, output: { container: 'mkv', dir: 'D:/x', name: 'mine' } };
  const o = core.applyPreset('discord-10', cur);
  assert.deepEqual(o.trim, { start: 2, end: 9 });
  assert.deepEqual(o.output, { container: 'mp4', dir: 'D:/x', name: 'mine', skipBigger: true, location: 'drop' });
  assert.equal(o.video.mode, 'size'); assert.equal(o.video.targetMB, 10);
  assert.equal(core.applyPreset('nope').preset, 'balanced', 'unknown preset falls back to the default');
});

test('parseProbe: real facts only, rotation swaps the size, cover art is not video', () => {
  assert.equal(PROBE.kind, 'video'); assert.equal(PROBE.duration, 20); assert.equal(PROBE.size, 30837230);
  assert.deepEqual([PROBE.video.codec, PROBE.video.width, PROBE.video.height, PROBE.video.fps], ['h264', 1920, 1080, 30]);
  assert.deepEqual([PROBE.audio[0].codec, PROBE.audio[0].channels, PROBE.audio[0].bitrate], ['aac', 1, 128864]);
  const phone = core.parseProbe({ format: { format_name: 'mov', duration: '5' }, streams: [{ codec_type: 'video', codec_name: 'hevc', width: 1920, height: 1080, avg_frame_rate: '30000/1001', side_data_list: [{ rotation: -90 }] }] }, { bytes: 1000000 });
  assert.deepEqual([phone.video.width, phone.video.height, phone.video.fps], [1080, 1920, 29.97]);
  assert.equal(phone.bitrate, 1600000, 'bitrate worked out from the real size and length when ffprobe has none');
  assert.equal(phone.audio.length, 0);
  const song = core.parseProbe(JSON.stringify({ format: { format_name: 'mp3', duration: '180' }, streams: [{ codec_type: 'audio', codec_name: 'mp3', channels: 2 }, { codec_type: 'video', codec_name: 'mjpeg', disposition: { attached_pic: 1 } }] }));
  assert.equal(song.kind, 'audio'); assert.equal(song.video, null);
  assert.equal(core.parseProbe('not json'), null);
  assert.equal(core.parseProbe({ format: {}, streams: [{ codec_type: 'subtitle' }] }), null, 'no picture and no sound');
  assert.equal(core.parseFps('0/0'), 0); assert.equal(core.parseFps('25'), 25);
});

test('size maths: megabytes, savings, scaling', () => {
  assert.equal(core.targetBytes(10), 10485760);
  assert.equal(core.savedPct(500, 100), 80); assert.equal(core.savedPct(0, 100), 0); assert.equal(core.savedPct(100, 150), -50);
  assert.equal(core.savedPct(340162849, 755967), 99, 'never "100% smaller" while the copy has bytes in it');
  assert.deepEqual(core.scaledSize(1920, 1080, 720), { width: 1280, height: 720, scaled: true, trimmed: false });
  assert.deepEqual(core.scaledSize(1080, 1920, 720), { width: 720, height: 1280, scaled: true, trimmed: false }, 'a tall phone video keeps its shape');
  assert.deepEqual(core.scaledSize(1280, 720, 1080), { width: 1280, height: 720, scaled: false, trimmed: false }, 'never scaled up');
  assert.deepEqual(core.scaledSize(853, 479, 0), { width: 852, height: 478, scaled: false, trimmed: true }, 'an odd size loses one row and one column, it is not resampled');
  assert.deepEqual(core.scaledSize(853, 480, 1080), { width: 852, height: 480, scaled: false, trimmed: true });
  assert.equal(core.scaledSize(854, 480, 360).width % 2, 0, 'even sizes only');
  assert.equal(core.scaledSize(0, 0, 720), null);
  assert.equal(core.bitrateBytes(1000, 100, 10), Math.round(1100 * 1000 / 8 * 10 * 1.01));
});

// 10 MB over so many seconds at 30 fps with 96 kbps sound: 98.5% of the limit, less the MP4's own lists (14 bytes a picture, 470 a second of sound, 6 KB).
const sizeKbps = (d) => Math.floor(10485760 * 8 / d / 1000 * 0.985 - (6000 / d + 30 * 14 + 470) * 8 / 1000 - 96);

test('planTargetSize: the budget always fits under the limit', () => {
  for (const [mb, dur] of [[10, 20], [10, 600], [25, 3600], [50, 90], [8, 7200]]) {
    const bytes = core.targetBytes(mb);
    const t = core.planTargetSize({ bytes, duration: dur, audioKbps: 128, width: 1920, height: 1080, fps: 30 });
    assert.ok((t.videoKbps + t.audioKbps) * 1000 / 8 * dur <= bytes || !t.feasible, `${mb} MB over ${dur} s stays under the limit`);
    assert.ok(t.audioKbps <= 128);
  }
  const short = core.planTargetSize({ bytes: core.targetBytes(10), duration: 20, audioKbps: 96, width: 1920, height: 1080, fps: 30 });
  assert.equal(short.audioKbps, 96); assert.equal(short.height, 0, 'plenty of bitrate: the picture keeps its size');
  assert.equal(short.videoKbps, sizeKbps(20));
  const long = core.planTargetSize({ bytes: core.targetBytes(10), duration: 600, audioKbps: 160, width: 1920, height: 1080, fps: 60 });
  assert.ok(long.audioKbps < 160, 'the sound gives way first');
  assert.ok(long.audioKbps <= Math.max(32, long.totalKbps * 0.15));
  assert.ok(long.height > 0 && long.height < 1080, 'then the picture gets smaller');
  assert.equal(long.fps, 30, 'and a small picture drops to 30 fps');
  const hevc = core.planTargetSize({ bytes: core.targetBytes(25), duration: 120, audioKbps: 128, width: 1920, height: 1080, fps: 30, codec: 'hevc' });
  const h264 = core.planTargetSize({ bytes: core.targetBytes(25), duration: 120, audioKbps: 128, width: 1920, height: 1080, fps: 30, codec: 'h264' });
  assert.ok((hevc.height || 1080) >= (h264.height || 1080), 'a better codec keeps more picture at the same size');
  const hours = core.planTargetSize({ bytes: core.targetBytes(8), duration: 7200, audioKbps: 128, width: 1920, height: 1080, fps: 30 });
  assert.equal(hours.feasible, false, 'two hours in 8 MB is flagged, not hidden');
  assert.equal(core.planTargetSize({ bytes: 0, duration: 10 }), null);
  assert.equal(core.planTargetSize({ bytes: 1000, duration: 0 }), null);
  const silent = core.planTargetSize({ bytes: core.targetBytes(10), duration: 20, audioKbps: 128, hasAudio: false, width: 1280, height: 720, fps: 30 });
  assert.equal(silent.audioKbps, 0);
  assert.equal(core.planTargetSize({ bytes: core.targetBytes(10), duration: 300, audioKbps: 96, width: 1920, height: 1080, fps: 30, maxHeight: 480 }).height <= 480, true, 'the user limit is never passed');
});

test('retryVideoKbps: always lower, by at least 5%', () => {
  const next = core.retryVideoKbps({ videoKbps: 4000, actualBytes: 11000000, bytes: 10485760, audioKbps: 96, duration: 20 });
  assert.ok(next < 4000 * 0.951 && next > 3000);
  assert.equal(core.retryVideoKbps({ videoKbps: 4000, actualBytes: 10490000, bytes: 10485760, audioKbps: 96, duration: 20 }) <= 3800, true, 'a near miss still drops 5%');
  assert.equal(core.retryVideoKbps({ videoKbps: 40, actualBytes: 9e9, bytes: 1000, audioKbps: 0, duration: 10 }), 30, 'never below the floor');
});

test('fitStep: cuts by the measured overshoot, swaps a stuck graphics card encoder, then makes the picture smaller', () => {
  const caps = { video: { h264: { software: 'libx264', hardware: 'h264_nvenc' } } };
  const base = { duration: 30, audioKbps: 128, videoKbps: 6500, passes: 2, hasVideo: true, encoder: 'libx264', hardware: false, encoderLabel: 'x', srcWidth: 1920, srcHeight: 1080, width: 1920, height: 1080, fps: 30, scale: null, cut: null, setFps: 0, opts: { video: { codec: 'h264' }, filters: {} } };
  const goal = 26214400;
  // Software, 29.4 MB on the first try (the real noise clip): the bitrate drops by the overshoot, the picture stays.
  const a = core.fitStep({ plan: base, kbps: 6500, actualBytes: 29413954, goal, caps });
  assert.deepEqual(a.changed, []);
  assert.ok(a.kbps < 6500 * 0.9 && a.kbps > 6500 * 0.75, 'cut by the overshoot, not a flat 5%');
  // Graphics card, three times over: the next try runs on the processor at the same picture size.
  const hw = { ...base, encoder: 'h264_nvenc', hardware: true, passes: 1 };
  const b = core.fitStep({ plan: hw, kbps: 6500, actualBytes: 79202238, goal, caps });
  assert.deepEqual(b.changed, ['encoder']);
  assert.equal(b.plan.encoder, 'libx264'); assert.equal(b.plan.passes, 2); assert.equal(b.plan.hardware, false);
  assert.ok(b.kbps >= 6000, 'the processor starts again from about the planned bitrate');
  // Third try still over: one step smaller (720p) and 60 fps is held to 30.
  const c = core.fitStep({ plan: { ...base, fps: 60 }, kbps: 5600, actualBytes: 28898168, goal, prev: { kbps: 6500, bytes: 29413954 }, caps });
  assert.deepEqual(c.changed, ['size', 'fps']);
  assert.deepEqual(c.plan.scale, { width: 1280, height: 720 }); assert.equal(c.plan.setFps, 30);
  // Stuck: the size barely moved after a real bitrate cut.
  const d = core.fitStep({ plan: base, kbps: 3000, actualBytes: 39000000, goal, prev: { kbps: 4000, bytes: 40000000 }, caps });
  assert.equal(d.stuck, true); assert.ok(d.changed.includes('size'));
  assert.match(core.fitNote(['encoder', 'size']), /processor.*smaller/);
  assert.equal(core.fitNote([]), 'a little smaller');
});

test('normalizeOptions: impossible mixes are fixed and each fix is said in plain words', () => {
  const webm = core.normalizeOptions({ video: { codec: 'h264' }, audio: { codec: 'aac' }, output: { container: 'webm' } }, CAPS, PROBE);
  assert.equal(webm.opts.output.container, 'mp4'); assert.match(webm.notes[0], /WebM cannot hold H\.264/);
  const vp9 = core.normalizeOptions({ video: { codec: 'vp9' }, audio: { codec: 'aac' }, output: { container: 'webm' } }, CAPS, PROBE);
  assert.equal(vp9.opts.audio.codec, 'opus'); assert.match(vp9.notes[0], /WebM needs OPUS sound/);
  const noAv1 = core.normalizeOptions({ video: { codec: 'av1', quality: 35 } }, core.buildCaps(new Set(['libx264', 'aac'])), PROBE);
  assert.equal(noAv1.opts.video.codec, 'h264'); assert.match(noAv1.notes[0], /AV1 is not on this PC/);
  const q = core.normalizeOptions({ video: { codec: 'h264', quality: 99, height: 777, fps: 13, speed: 'ludicrous', mode: 'x', encoder: 'gpu' }, audio: { kbps: 9999, track: 7 } }, CAPS, PROBE).opts;
  assert.deepEqual([q.video.quality, q.video.height, q.video.fps, q.video.speed, q.video.mode, q.video.encoder, q.audio.kbps, q.audio.track], [34, 0, 0, 'balanced', 'quality', 'software', 512, 'first']);
  const t = core.normalizeOptions({ trim: { start: 30, end: 5 } }, CAPS, PROBE).opts.trim;
  assert.ok(t.start < 20 && t.end === 0, 'a trim outside the clip is pulled back in');
  const audioOnly = core.normalizeOptions(core.applyPreset('audio-only'), CAPS, PROBE);
  assert.equal(audioOnly.opts.output.container, 'm4a');
  const song = core.parseProbe({ format: { format_name: 'wav', duration: '30' }, streams: [{ codec_type: 'audio', codec_name: 'pcm_s16le', channels: 2 }] });
  const s = core.normalizeOptions(core.applyPreset('balanced'), CAPS, song);
  assert.equal(s.opts.video.codec, 'none'); assert.equal(s.opts.output.container, 'm4a', 'a sound file gets a sound container');
  const mute = core.parseProbe({ format: { format_name: 'mov', duration: '5' }, streams: [{ codec_type: 'video', codec_name: 'h264', width: 640, height: 360, avg_frame_rate: '30/1' }] });
  assert.equal(core.normalizeOptions(core.applyPreset('balanced'), CAPS, mute).opts.audio.codec, 'none');
  assert.equal(core.normalizeOptions(core.applyPreset('audio-only'), CAPS, mute).ok, false, 'audio only from a silent file is refused');
  assert.equal(core.normalizeOptions({ video: { codec: 'none' }, audio: { codec: 'none' } }, CAPS, PROBE).ok, false);
  const pcm = core.parseProbe({ format: { format_name: 'matroska', duration: '5' }, streams: [{ codec_type: 'video', codec_name: 'h264', width: 640, height: 360 }, { codec_type: 'audio', codec_name: 'pcm_s16le' }] });
  const copy = core.normalizeOptions({ video: { codec: 'h264' }, audio: { codec: 'copy' }, output: { container: 'mp4' } }, CAPS, pcm);
  assert.equal(copy.opts.audio.codec, 'aac'); assert.match(copy.notes[0], /cannot hold this file's pcm_s16le sound/);
  assert.equal(core.normalizeOptions({ video: { codec: 'h264' }, audio: { codec: 'copy' }, output: { container: 'mkv' } }, CAPS, pcm).opts.audio.codec, 'copy', 'MKV holds anything');
  assert.equal(core.normalizeOptions(null, core.buildCaps(new Set()), PROBE).ok, false, 'no encoder at all is an error, not a crash');
  const cut = core.normalizeOptions({ ...core.applyPreset('archive-hevc'), trim: { start: 10, end: 15 } }, CAPS, PROBE);
  assert.equal(cut.opts.audio.codec, 'aac'); assert.match(cut.notes.join(' '), /trimmed copy needs its sound made fresh/);
  assert.equal(core.normalizeOptions({ ...core.applyPreset('archive-hevc'), trim: { start: 0, end: 15 } }, CAPS, PROBE).opts.audio.codec, 'copy', 'a cut from the very start can still copy');
});

test('names: readable, safe, never over a file that is there', () => {
  const now = new Date(2026, 11, 14, 10, 20, 30) /* this PC's clock */;
  assert.equal(core.outName('C:/x/My clip: final?.mp4', { container: 'mp4' }, now), 'My clip final 20261214-102030-small.mp4');
  assert.equal(core.outName('C:/x/a.mov', { container: 'mkv', name: 'Wedding: part 1.mp4' }, now), 'Wedding part 1.mkv', 'own name, extension follows the file type');
  assert.equal(core.outName('C:/x/a.mov', { container: 'm4a', name: '..\\..\\evil' }, now), 'evil.m4a', 'a name cannot leave the folder');
  assert.equal(core.outName('C:/x/a.mov', { container: 'mp4', name: 'My: zoom/clip?' }, now), 'My zoom clip.mp4');
  assert.equal(core.outName('', { container: 'mp4' }, now), 'clip 20261214-102030-small.mp4');
  const taken = new Set([path.join('C:/o', 'a.mp4'), path.join('C:/o', 'a (2).mp4')]);
  assert.equal(core.uniquePath('C:/o', 'a.mp4', (f) => taken.has(f)), path.join('C:/o', 'a (3).mp4'));
  assert.equal(core.uniquePath('C:/o', 'b.mp4', () => false), path.join('C:/o', 'b.mp4'));
});

test('planJob + buildArgs: quality preset is one exact x264 pass', () => {
  const p = plan(core.applyPreset('balanced'));
  assert.equal(p.ok, true); assert.equal(p.encoder, 'libx264'); assert.equal(p.passes, 1); assert.equal(p.estimate, null, 'a quality setting has no size to work out');
  assert.equal(p.out, path.join('C:/out', 'in 20261214-102030-small.mp4'));
  assert.deepEqual(core.buildArgs(p), ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-progress', 'pipe:1', '-nostats', '-i', 'C:/v/in.mp4',
    '-map', '0:v:0', '-c:v', 'libx264', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-crf', '24',
    '-map', '0:a:0?', '-c:a', 'aac', '-b:a', '160k', '-sn', '-map_metadata', '0', '-map_chapters', '0', '-movflags', '+faststart', p.out]);
});

test('planJob + buildArgs: a size limit is two passes at a worked-out bitrate', () => {
  const p = plan(core.applyPreset('discord-10'));
  assert.equal(p.passes, 2); assert.equal(p.targetBytes, 10485760); assert.deepEqual(p.estimate, { bytes: 10485760, kind: 'limit' });
  assert.equal(p.videoKbps, sizeKbps(20)); assert.equal(p.audioKbps, 96);
  assert.ok((p.videoKbps + p.audioKbps) * 1000 / 8 * p.duration < p.targetBytes, 'the planned bitrates fit under the limit');
  const one = core.buildArgs(p, { pass: 1 });
  assert.deepEqual(one.slice(-5), ['-an', '-sn', '-f', 'null', '-'], 'pass 1 writes no file');
  assert.ok(one.join(' ').includes('-b:v 4025k -maxrate 8050k -bufsize 16100k -pass 1 -passlogfile ffmpeg2pass'));
  const two = core.buildArgs(p, { pass: 2 });
  assert.ok(two.join(' ').includes('-b:v 4025k -maxrate 8050k -bufsize 16100k -pass 2 -passlogfile ffmpeg2pass') && two.at(-1) === p.out);
  assert.ok(core.buildArgs(p, { pass: 2, videoKbps: 3500 }).includes('3500k'), 'a retry runs at the lower bitrate');
  const long = core.planJob({ input: 'C:/v/in.mp4', probe: { ...PROBE, duration: 900 }, opts: core.applyPreset('discord-10'), caps: CAPS, outDir: 'C:/out' });
  assert.ok(long.scaled && long.height < 1080, 'a long video is made smaller on screen');
  assert.ok(long.notes.some((n) => /so it still looks clean/.test(n)) && long.notes.some((n) => /sound is lowered/.test(n)));
  assert.ok(core.buildArgs(long, { pass: 2 }).join(' ').includes(`scale=${long.width}:${long.height}:flags=lanczos`));
});

test('planJob + buildArgs: hardware, HEVC, AV1, VP9, trim, audio only', () => {
  const fast = plan(core.applyPreset('fast-1080p'));
  assert.equal(fast.encoder, 'h264_nvenc'); assert.equal(fast.hardware, true); assert.equal(fast.scaled, false, '1080p source is not rescaled');
  assert.ok(core.buildArgs(fast).join(' ').includes('-c:v h264_nvenc -preset p2 -pix_fmt yuv420p -rc vbr -cq 23 -b:v 0'));
  const noGpu = plan(core.applyPreset('fast-1080p'), { caps: SOFT });
  assert.equal(noGpu.encoder, 'libx264'); assert.match(noGpu.notes.join(' '), /No working graphics card encoder/);
  const nvSize = plan({ ...core.applyPreset('discord-10'), video: { ...core.applyPreset('discord-10').video, encoder: 'hardware' } });
  assert.equal(nvSize.passes, 1, 'the graphics card encodes once; the size is still checked after');
  assert.ok(core.buildArgs(nvSize).join(' ').includes('-rc vbr -b:v 4025k -maxrate 4428k -bufsize 8050k'));

  const hevc = plan(core.applyPreset('archive-hevc'));
  const h = core.buildArgs(hevc).join(' ');
  assert.ok(h.includes('-c:v libx265 -preset slow -pix_fmt yuv420p -crf 23 -x265-params log-level=error') && h.includes('-map 0:a? -c:a copy') && hevc.out.endsWith('.mkv'));
  assert.ok(!h.includes('hvc1') && !h.includes('faststart'), 'MKV needs neither');
  assert.equal(hevc.audioKbps, 129, 'copied sound shows the source bitrate ffprobe gave');
  const unknown = core.planJob({ input: 'i', probe: { ...PROBE, audio: [{ ...PROBE.audio[0], bitrate: null }] }, opts: core.applyPreset('archive-hevc'), caps: CAPS, outDir: 'C:/out' });
  assert.equal(unknown.audioKbps, 0, 'no bitrate from ffprobe, no number shown');
  const hevcMp4 = plan({ video: { codec: 'hevc', mode: 'size', targetMB: 10 }, audio: { codec: 'aac', kbps: 96 }, output: { container: 'mp4' } });
  assert.ok(core.buildArgs(hevcMp4, { pass: 1 }).join(' ').includes('-x265-params log-level=error:pass=1:stats=ffmpeg2pass.x265 -tag:v hvc1'));
  const av1 = core.buildArgs(plan(core.applyPreset('av1-small'))).join(' ');
  assert.ok(av1.includes('-c:v libsvtav1 -preset 8') && av1.includes('-crf 34') && av1.includes('-c:a libopus -b:a 96k'));
  const vp9 = plan({ video: { codec: 'vp9', mode: 'quality', quality: 32 }, audio: { codec: 'opus', kbps: 96 }, output: { container: 'webm' } });
  const w = core.buildArgs(vp9);
  assert.ok(w.join(' ').includes('-c:v libvpx-vp9 -deadline good -cpu-used 3 -row-mt 1 -pix_fmt yuv420p -crf 32 -b:v 0') && !w.includes('-movflags') && vp9.out.endsWith('.webm'));

  const trim = plan({ ...core.applyPreset('web-small'), trim: { start: 4, end: 12 } });
  assert.equal(trim.duration, 8);
  const t = core.buildArgs(trim);
  assert.deepEqual(t.slice(8, 14), ['-ss', '4', '-i', 'C:/v/in.mp4', '-t', '8'], 'seek before the input, length after it');
  assert.ok(t.join(' ').includes('-vf scale=1280:720:flags=lanczos') && !t.join(' ').includes('fps='), 'a 30 fps source is not re-timed to 30');
  const fps60 = core.planJob({ input: 'i', probe: { ...PROBE, video: { ...PROBE.video, fps: 60 } }, opts: core.applyPreset('web-small'), caps: CAPS, outDir: 'C:/out' });
  assert.ok(core.buildArgs(fps60).join(' ').includes('scale=1280:720:flags=lanczos,fps=30'));

  const audio = plan(core.applyPreset('audio-only'));
  assert.equal(audio.hasVideo, false); assert.ok(audio.out.endsWith('.m4a')); assert.equal(audio.estimate.kind, 'bitrate');
  assert.deepEqual(core.buildArgs(audio).slice(8), ['-i', 'C:/v/in.mp4', '-vn', '-map', '0:a:0?', '-c:a', 'aac', '-b:a', '160k', '-sn', '-map_metadata', '0', '-map_chapters', '0', '-movflags', '+faststart', audio.out]);
  const mute = core.buildArgs(plan({ ...core.applyPreset('balanced'), audio: { codec: 'none' } }));
  assert.ok(mute.includes('-an') && !mute.includes('-c:a'));

  const piece = core.buildArgs(plan(core.applyPreset('balanced')), { output: 'C:/t/piece.mp4', clip: { start: 9, duration: 3 } });
  assert.deepEqual(piece.slice(8, 14), ['-ss', '9', '-i', 'C:/v/in.mp4', '-t', '3']); assert.equal(piece.at(-1), 'C:/t/piece.mp4');
  assert.equal(plan(core.applyPreset('balanced'), { probe: null }).ok, false);
  for (const a of [core.buildArgs(fast), t, w]) assert.ok(a.every((x) => typeof x === 'string'), 'an argument list, never a shell string');
});

test('bitrate mode: the size is plain maths', () => {
  const p = plan({ video: { codec: 'h264', mode: 'bitrate', kbps: 2000, twoPass: true }, audio: { codec: 'aac', kbps: 128 }, output: { container: 'mp4' } });
  assert.equal(p.passes, 2); assert.deepEqual(p.estimate, { bytes: core.bitrateBytes(2000, 128, 20), kind: 'bitrate' });
  const one = plan({ video: { codec: 'h264', mode: 'bitrate', kbps: 2000, twoPass: false }, audio: { codec: 'aac', kbps: 128 } });
  assert.equal(one.passes, 1); assert.ok(core.buildArgs(one).join(' ').includes('-b:v 2000k -maxrate 2200k -bufsize 4000k'));
});

test('progress: ffmpeg -progress blocks in any chunking', () => {
  const blocks = [];
  const feed = core.createProgressParser((b) => blocks.push(b));
  const text = 'frame=120\nfps=59.8\nstream_0_0_q=28.0\nbitrate=1873.4kbits/s\ntotal_size=936448\nout_time_us=4000000\nout_time_ms=4000000\nout_time=00:00:04.000000\ndup_frames=0\nspeed=1.99x\nprogress=continue\nframe=600\nfps=61.0\ntotal_size=4900000\nout_time_us=20000000\nspeed=2.03x\nprogress=end\n';
  for (let i = 0; i < text.length; i += 7) feed(text.slice(i, i + 7));
  assert.equal(blocks.length, 2);
  assert.deepEqual(blocks[0], { outTime: 4, fps: 59.8, speed: 1.99, frame: 120, bytes: 936448, ended: false });
  assert.equal(blocks[1].ended, true);
  assert.deepEqual(core.progressView(blocks[0], { duration: 20 }), { percent: 20, fps: 59.8, speed: 1.99, eta: 8 });
  assert.deepEqual(core.progressView(blocks[0], { duration: 20, pass: 1, passes: 2 }), { percent: 10, fps: 59.8, speed: 1.99, eta: 18 }, 'two passes: the second pass is still to come');
  assert.equal(core.progressView(blocks[0], { duration: 20, pass: 2, passes: 2 }).percent, 60);
  assert.equal(core.progressView(blocks[1], { duration: 20, pass: 2, passes: 2 }).percent, 100);
  const early = core.readProgress({ out_time_us: 'N/A', fps: '0.00', speed: 'N/A' });
  assert.deepEqual([early.outTime, early.fps, early.speed], [null, null, null], 'N/A is not a number');
  assert.deepEqual(core.progressView(early, { duration: 20 }), { percent: 0, fps: null, speed: null, eta: null }, 'no speed yet, no time left shown');
  assert.equal(core.readProgress({ out_time: '00:01:05.500000' }).outTime, 65.5);
  assert.equal(core.progressView({ outTime: 99, speed: 1, fps: 1 }, { duration: 20 }).percent, 100, 'never past 100');
});

test('samplePoints: three short pieces across a long clip, one piece for a short one', () => {
  assert.deepEqual(core.samplePoints(0, 100), [{ start: 13.5, duration: 3 }, { start: 48.5, duration: 3 }, { start: 83.5, duration: 3 }]);
  assert.deepEqual(core.samplePoints(4, 6), [{ start: 4, duration: 6 }]);
  assert.deepEqual(core.samplePoints(0, 0), []);
  const p = core.samplePoints(10, 60);
  assert.ok(p.every((x) => x.start >= 10 && x.start + x.duration <= 70), 'pieces stay inside the trimmed part');
});

test('mapQuality keeps the place on the slider across codecs', () => {
  assert.equal(core.mapQuality(16, 'h264', 'av1'), 22); assert.equal(core.mapQuality(34, 'h264', 'av1'), 48);
  assert.equal(core.mapQuality(25, 'h264', 'hevc'), 27);
  assert.equal(core.mapQuality(25, 'nope', 'hevc'), core.QUALITY.hevc.def);
});

// ---- found in review ----
const probeOf = (o) => core.parseProbe({ format: { format_name: 'matroska,webm', duration: String(o.duration), size: String(o.size), bit_rate: String(Math.round(o.size * 8 / o.duration)) }, streams: [...(o.video === false ? [] : [{ codec_type: 'video', codec_name: 'h264', width: o.width || 1280, height: o.height || 720, avg_frame_rate: '30/1' }]), ...(o.audio === false ? [] : [{ codec_type: 'audio', codec_name: 'aac', channels: 2 }])] });

test('an odd pixel size is cut to even for every encoder, so x264 and x265 do not fail on it', () => {
  const odd = probeOf({ duration: 5, size: 10811403, width: 853, height: 479, audio: false });
  for (const id of ['balanced', 'archive-hevc', 'fast-1080p', 'av1-small', 'discord-10']) {
    const p = core.planJob({ input: 'C:/v/odd.mkv', probe: odd, opts: core.applyPreset(id), caps: CAPS, outDir: 'C:/out' });
    assert.equal(p.ok, true);
    assert.deepEqual([p.width, p.height, p.scaled], [852, 478, false], id);
    const a = core.buildArgs(p, { pass: p.passes > 1 ? 1 : 0 });
    assert.equal(a[a.indexOf('-vf') + 1], 'crop=852:478:0:0', id + ' crops, it does not resample');
  }
  const scaled = core.planJob({ input: 'C:/v/odd.mkv', probe: odd, opts: core.applyPreset('balanced', null), caps: CAPS, outDir: 'C:/out' });
  assert.equal(core.buildArgs(plan(core.applyPreset('balanced'))).includes('-vf'), false, 'an even source gets no filter at all');
  const small = core.planJob({ input: 'C:/v/odd.mkv', probe: probeOf({ duration: 5, size: 9e6, width: 1921, height: 1081 }), opts: { ...core.applyPreset('web-small') }, caps: CAPS, outDir: 'C:/out' });
  assert.match(core.buildArgs(small)[core.buildArgs(small).indexOf('-vf') + 1], /^scale=1280:720:flags=lanczos/, 'a scaled picture is already even, so it is only scaled');
  assert.ok(scaled.ok);
});

test('a size limit never makes a file that is already under it bigger', () => {
  // 10 s at 400 kbps is about 500 KB. A 10 MB limit would allow 8 Mbps: sixteen times the original.
  const tiny = probeOf({ duration: 10, size: 500000 });
  const t = core.planTargetSize({ bytes: core.targetBytes(10), duration: 10, audioKbps: 96, width: 1280, height: 720, fps: 30, sourceKbps: 400 });
  assert.equal(t.capped, true);
  assert.ok(t.videoKbps + t.audioKbps <= 400, 'the budget stops at what the source already uses');
  assert.equal(t.height, 0, 'and the picture is not made smaller for it');
  assert.equal(t.feasible, true);
  const p = core.planJob({ input: 'C:/v/tiny.mkv', probe: tiny, opts: core.applyPreset('discord-10'), caps: CAPS, outDir: 'C:/out' });
  assert.ok((p.videoKbps + p.audioKbps) * 1000 / 8 * 10 <= 500000, 'worked out size is no bigger than the original');
  assert.equal(p.skip, 'under', 'with "keep the original" on, no copy is made at all');
  const forced = core.planJob({ input: 'C:/v/tiny.mkv', probe: tiny, opts: { ...core.applyPreset('discord-10'), output: { container: 'mp4', skipBigger: false } }, caps: CAPS, outDir: 'C:/out' });
  assert.equal(forced.skip, null);
  assert.ok(forced.notes.some((n) => /already under this limit/.test(n)), 'and when a copy is made anyway the page is told why it is kept small');
  assert.equal(p.notes.some((n) => /look rough/.test(n)), false, 'it is not called too long for the limit');
  assert.equal(p.targetBytes, 10485760, 'the limit is still checked after the run');
  // A file over the limit is planned exactly as before.
  const big = core.planTargetSize({ bytes: core.targetBytes(10), duration: 20, audioKbps: 96, width: 1920, height: 1080, fps: 30, sourceKbps: 12000 });
  assert.equal(big.capped, false);
  assert.equal(big.videoKbps, sizeKbps(20));
});

test('a size limit on a sound file lowers the sound to fit, and is checked', () => {
  const fits = core.planAudioTarget({ bytes: core.targetBytes(10), duration: 20, audioKbps: 96 });
  assert.deepEqual(fits, { audioKbps: 96, lowered: false, feasible: true });
  const hour = core.planAudioTarget({ bytes: core.targetBytes(10), duration: 1500, audioKbps: 96 });
  assert.equal(hour.lowered, true); assert.equal(hour.feasible, true);
  assert.ok(hour.audioKbps * 1000 / 8 * 1500 <= 10485760, '25 minutes at the lowered bitrate fits in 10 MB');
  assert.deepEqual(core.planAudioTarget({ bytes: core.targetBytes(1), duration: 3600, audioKbps: 96 }), { audioKbps: 32, lowered: true, feasible: false });
  const song = probeOf({ duration: 1500, size: 60e6, video: false });
  const p = core.planJob({ input: 'C:/a/set.wav', probe: song, opts: core.applyPreset('discord-10'), caps: CAPS, outDir: 'C:/out' });
  assert.equal(p.ok, true); assert.equal(p.hasVideo, false);
  assert.equal(p.targetBytes, 10485760, 'the limit is kept for the check after the run');
  assert.ok(p.estimate.bytes <= 10485760, 'the size shown before the run is under the limit');
  assert.ok(p.audioKbps < 96 && core.buildArgs(p).includes(p.audioKbps + 'k'), 'and that bitrate is what ffmpeg is given');
  assert.ok(p.notes.some((n) => /lowered to \d+ kbps so the file fits under 10 MB/.test(n)));
  const never = core.planJob({ input: 'C:/a/set.wav', probe: probeOf({ duration: 36000, size: 6e9, video: false }), opts: core.applyPreset('discord-10'), caps: CAPS, outDir: 'C:/out' });
  assert.equal(never.feasible, false);
  assert.ok(never.notes.some((n) => /too long to fit under 10 MB/.test(n)), 'ten hours in 10 MB is said, not hidden');
  const plain = core.planJob({ input: 'C:/a/set.wav', probe: song, opts: core.applyPreset('audio-only'), caps: CAPS, outDir: 'C:/out' });
  assert.equal(plain.targetBytes, 0, 'no limit was asked for, so none is checked');
});

test('keeping the sound as it is checks the track that is really kept, and every track when all are kept', () => {
  const two = core.parseProbe({ format: { format_name: 'matroska,webm', duration: '10', size: '9000000' }, streams: [
    { codec_type: 'video', codec_name: 'h264', width: 1280, height: 720, avg_frame_rate: '30/1' },
    { codec_type: 'audio', codec_name: 'aac', channels: 2 }, { codec_type: 'audio', codec_name: 'pcm_s16le', channels: 2 }] });
  const mp4 = (track) => core.normalizeOptions({ video: { codec: 'h264' }, audio: { codec: 'copy', track }, output: { container: 'mp4' } }, CAPS, two);
  assert.equal(mp4('first').opts.audio.codec, 'copy', 'AAC fits in MP4 as it is');
  assert.equal(mp4(1).opts.audio.codec, 'aac', 'the second track is PCM, which MP4 cannot hold, so it is made fresh');
  assert.match(mp4(1).notes.join(' '), /pcm_s16le/);
  assert.equal(mp4('all').opts.audio.codec, 'aac', 'all tracks: one that does not fit is enough');
  assert.equal(core.normalizeOptions({ video: { codec: 'hevc' }, audio: { codec: 'copy', track: 'all' }, output: { container: 'mkv' } }, CAPS, two).opts.audio.codec, 'copy', 'MKV holds anything');
});

test('credits: FFmpeg and every outside encoder library the shrinker can call are in config/credits.json', () => {
  const credits = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'config', 'credits.json'), 'utf8'));
  const names = new Set(credits.groups.flatMap((g) => g.items.map((i) => i.name)));
  // FFmpeg's own encoders (aac, mjpeg, png) and the graphics card ones need no extra credit; each library does.
  const LIB = { libx264: 'x264', libx265: 'x265', libsvtav1: 'SVT-AV1', 'libvpx-vp9': 'libvpx', libopus: 'Opus', libmp3lame: 'LAME', libwebp: 'libwebp', 'libaom-av1': 'libaom' };
  const own = new Set(['aac', 'mjpeg', 'png']);
  const used = [...Object.values(core.SOFTWARE), ...Object.values(core.AUDIO_ENCODERS), ...Object.values(core.IMAGE_FORMATS).map((f) => f.encoder)];
  assert.ok(names.has('FFmpeg'));
  for (const e of used) if (!own.has(e)) assert.ok(LIB[e] && names.has(LIB[e]), e + ' has a credit');
  for (const f of ['zimg', 'libass']) assert.ok(names.has(f), f + ' (HDR mapping and burned-in subtitles) has a credit');
});
