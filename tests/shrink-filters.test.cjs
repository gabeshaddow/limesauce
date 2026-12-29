'use strict';
// File shrinker, the rules added in the ship pass (shrink-filters.cjs and how shrink-core.cjs uses
// them): crop and black bars, turn and flip, deinterlace, denoise, sharpen, subtitles, mixdown and
// loudness, HDR, still pictures, when the original is kept, and the order of the queue.
// The real runs with real ffmpeg are recorded in CHANGELOG.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const X = require('../shrink-filters.cjs');
const core = require('../shrink-core.cjs');

const LISTED = new Set(['libx264', 'libx265', 'libsvtav1', 'libvpx-vp9', 'h264_nvenc', 'hevc_nvenc', 'h264_qsv', 'hevc_qsv', 'aac', 'libopus', 'libmp3lame', 'mjpeg', 'png', 'libwebp', 'libaom-av1']);
const CAPS = core.buildCaps(LISTED, new Set(['h264_nvenc', 'hevc_nvenc', 'hevc_qsv']));
const stream = (over = {}) => ({ codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, avg_frame_rate: '30/1', pix_fmt: 'yuv420p', ...over });
const SUBS = [{ codec_type: 'subtitle', codec_name: 'subrip', tags: { language: 'eng' } }, { codec_type: 'subtitle', codec_name: 'ass', tags: { language: 'spa', title: 'Signs' } }, { codec_type: 'subtitle', codec_name: 'hdmv_pgs_subtitle', tags: { language: 'und' } }];
const AUDIO = [{ codec_type: 'audio', codec_name: 'aac', channels: 2, sample_rate: '44100', bit_rate: '128000' }, { codec_type: 'audio', codec_name: 'ac3', channels: 6, channel_layout: '5.1(side)', sample_rate: '48000', bit_rate: '448000' }];
const probeOf = ({ v = {}, streams = AUDIO, duration = 20, size = 30000000 } = {}) => core.parseProbe({ format: { format_name: 'matroska,webm', duration: String(duration), size: String(size) }, streams: [stream(v), ...streams] });
const PROBE = probeOf();
const plan = (opts, probe = PROBE, more = {}) => core.planJob({ input: "C:/v/it's in.mkv", probe, opts, caps: CAPS, outDir: 'C:/out', now: new Date('2026-12-19T10:00:00Z'), ...more });
const P = (id, more = {}) => { const o = core.applyPreset(id); for (const k of Object.keys(more)) o[k] = { ...o[k], ...more[k] }; return o; };
const vf = (args) => args[args.indexOf('-vf') + 1];

test('what this ffmpeg can filter and which pictures it can write is read from its own lists', () => {
  const names = core.parseFilters(' T.. crop              V->V       Crop.\n T.. cropdetect        V->V       Auto-detect.\n TS. bwdif             V->V       Deinterlace.\n ... loudnorm          A->A       EBU R128.\n TSC hqdn3d            V->V       Denoise.\nFilters:\n  T.. = Timeline support\n');
  assert.deepEqual([...names], ['crop', 'cropdetect', 'bwdif', 'loudnorm', 'hqdn3d']);
  const c = core.buildCaps(LISTED, new Set(), names);
  assert.deepEqual(c.filters, { score: false, crop: true, turn: false, deinterlace: true, denoise: true, sharpen: false, tonemap: false, loudness: true, burn: false, palette: false });
  assert.deepEqual(c.image, { jpeg: 'mjpeg', png: 'png', webp: 'libwebp', avif: 'libaom-av1' });
  assert.ok(Object.values(CAPS.filters).every(Boolean), 'when the list cannot be read nothing is ruled out');
  assert.deepEqual(core.buildCaps(new Set(['libx264', 'aac'])).image, {});
});

test('filters: any input is made safe, and a filter this ffmpeg lacks is switched off with a sentence', () => {
  assert.deepEqual(X.normalizeFilters(null).filters, X.defaultFilters());
  const junk = X.normalizeFilters({ crop: { mode: 'x', top: -5, left: '12.6' }, rotate: 45, flipH: 'yes', denoise: 'max', sharpen: 'light', deinterlace: 1 }).filters;
  assert.deepEqual(junk, { crop: { mode: 'off', top: 0, bottom: 0, left: 13, right: 0 }, rotate: 0, flipH: false, flipV: false, deinterlace: false, denoise: 'off', sharpen: 'light' });
  const none = { filters: { crop: false, turn: false, deinterlace: false, denoise: false, sharpen: false } };
  const r = X.normalizeFilters({ crop: { mode: 'auto' }, rotate: 90, deinterlace: true, denoise: 'strong', sharpen: 'medium' }, none);
  assert.deepEqual(r.filters, X.defaultFilters());
  assert.equal(r.notes.length, 5); assert.ok(r.notes.every((n) => /^This ffmpeg cannot /.test(n) && !/[\u2014\u2013]/.test(n)));
});

test('black bars: cropdetect is read, several looks are joined, and a dark scene never cuts into the picture', () => {
  const log = '[Parsed_cropdetect_0 @ 0000] x1:0 x2:1919 y1:138 y2:941 w:1920 h:800 x:0 y:140 pts:1 t:0.03 limit:0.094 crop=1920:800:0:140\n[Parsed_cropdetect_0 @ 0000] x1:0 x2:1919 y1:140 y2:939 w:1920 h:800 x:0 y:140 crop=1920:800:0:140\n';
  assert.deepEqual(X.parseCropdetect(log), { w: 1920, h: 800, x: 0, y: 140 });
  assert.equal(X.parseCropdetect('nothing here'), null); assert.equal(X.parseCropdetect('crop=0:0:0:0'), null);
  // One look fell on a dark scene and saw a smaller picture: the widest picture seen wins.
  assert.deepEqual(X.cropFromDetections([{ w: 1920, h: 800, x: 0, y: 140 }, { w: 1200, h: 600, x: 300, y: 240 }, null], 1920, 1080), { found: true, top: 140, bottom: 140, left: 0, right: 0, width: 1920, height: 800 });
  assert.equal(X.cropFromDetections([{ w: 1916, h: 1076, x: 2, y: 2 }], 1920, 1080).found, false, 'a sliver is an edge of the encode, not a bar');
  const dark = X.cropFromDetections([{ w: 400, h: 300, x: 700, y: 400 }], 1920, 1080);
  assert.equal(dark.found, false); assert.equal(dark.doubt, true, 'less than a third of the frame is not believed');
  assert.equal(X.cropFromDetections([], 1920, 1080).found, false);
  assert.deepEqual(X.detectPoints(100), [15, 38, 62, 85]); assert.deepEqual(X.detectPoints(2), [1]); assert.deepEqual(X.detectPoints(0), [0]);
  const a = X.cropdetectArgs('C:/v/in.mkv', 15);
  assert.deepEqual(a.slice(a.indexOf('-ss')), ['-ss', '15', '-i', 'C:/v/in.mkv', '-t', '2', '-vf', 'cropdetect=limit=0.094:round=2:reset=0', '-an', '-sn', '-f', 'null', '-']);
  assert.ok(X.cropdetectArgs('C:/p.jpg', 0, { still: true }).join(' ').includes('-frames:v 1 -vf cropdetect=limit=0.094:round=2:reset=0:skip=0'), 'a still picture has one frame, so none is skipped');
});

test('crop: by hand or from the black bar search, always inside the picture and even for video', () => {
  assert.deepEqual(X.resolveCrop({ mode: 'off', top: 50 }, 1920, 1080), { top: 0, bottom: 0, left: 0, right: 0, width: 1920, height: 1080, active: false, trimmed: false });
  assert.deepEqual(X.resolveCrop({ mode: 'manual', top: 100, bottom: 60, left: 200, right: 40 }, 1920, 1080), { top: 100, bottom: 60, left: 200, right: 40, width: 1680, height: 920, active: true, trimmed: false });
  assert.deepEqual(X.resolveCrop({ mode: 'auto' }, 1920, 1080, { top: 140, bottom: 140, left: 0, right: 0 }), { top: 140, bottom: 140, left: 0, right: 0, width: 1920, height: 800, active: true, trimmed: false });
  assert.equal(X.resolveCrop({ mode: 'auto' }, 1920, 1080, null).active, false, 'nothing found, nothing cropped');
  const odd = X.resolveCrop({ mode: 'manual', left: 3, top: 1 }, 1920, 1080);
  assert.equal(odd.width, 1916); assert.equal(odd.height, 1078); assert.equal(odd.trimmed, true);
  assert.equal(X.resolveCrop({ mode: 'manual', left: 3 }, 1920, 1080, null, { even: false }).width, 1917, 'a picture does not need an even size');
  const greedy = X.resolveCrop({ mode: 'manual', left: 5000, right: 5000, top: 5000, bottom: 5000 }, 1920, 1080);
  assert.ok(greedy.width >= 16 && greedy.height >= 16 && greedy.left + greedy.right + greedy.width <= 1920, 'something is always left');
});

test('turn and flip: a half turn is two flips, and flips that undo each other are left out', () => {
  assert.deepEqual(X.turnFilters(90, false, false), ['transpose=clock']);
  assert.deepEqual(X.turnFilters(270, true, false), ['transpose=cclock', 'hflip']);
  assert.deepEqual(X.turnFilters(180, false, false), ['hflip', 'vflip']);
  assert.deepEqual(X.turnFilters(180, true, false), ['vflip']);
  assert.deepEqual(X.turnFilters(180, true, true), []);
  assert.deepEqual(X.turnFilters(0, false, true), ['vflip']);
  assert.deepEqual(X.turnedSize(1920, 800, 90), { width: 800, height: 1920 }); assert.deepEqual(X.turnedSize(1920, 800, 180), { width: 1920, height: 800 });
});

test('the picture filters run in a fixed order, and a file name is safe inside one', () => {
  assert.equal(X.filterPath("C:\\My Videos\\it's [1].mkv"), "'C\\:/My Videos/it\\'\\''s [1].mkv'");
  const chain = X.videoChain({ deinterlace: true, crop: { width: 1920, height: 800, left: 0, top: 140, active: true }, scale: { width: 1280, height: 534 }, tonemap: true, rotate: 90, flipH: true, denoise: 'medium', sharpen: 'light', burn: { file: 'C:/v/a.mkv', si: 1, start: 4 }, fps: 30 });
  assert.deepEqual(chain, [X.DEINTERLACE, 'crop=1920:800:0:140', 'scale=1280:534:flags=lanczos', X.TONEMAP, 'transpose=clock', 'hflip', X.DENOISE.medium, X.SHARPEN.light, 'setpts=PTS+4/TB', "subtitles=filename='C\\:/v/a.mkv':si=1", 'setpts=PTS-STARTPTS', 'fps=30']);
  assert.deepEqual(X.videoChain({ burn: { file: 'C:/v/a.mkv', si: 0, start: 0 } }), ["subtitles=filename='C\\:/v/a.mkv':si=0"], 'from the start of the file the clock is left alone');
  assert.deepEqual(X.videoChain(), []);
});

test('a video plan with crop, turn and filters: the size on screen follows, and ffmpeg is told exactly that', () => {
  const o = P('balanced', { filters: { crop: { mode: 'manual', top: 140, bottom: 140, left: 0, right: 0 }, rotate: 90, denoise: 'light', sharpen: 'strong', deinterlace: true }, video: { height: 720 }, subs: { mode: 'drop' } });
  const p = plan(o);
  assert.equal(p.width, 720); assert.equal(p.height, 1728, '1920 x 800 with the short side at 720, then turned');
  assert.deepEqual(p.changes, ['crop', 'turn', 'filter']);
  assert.equal(vf(core.buildArgs(p)), [X.DEINTERLACE, 'crop=1920:800:0:140', 'scale=1728:720:flags=lanczos', 'transpose=clock', X.DENOISE.light, X.SHARPEN.strong].join(','));
  // Black bars found for this file are used when the crop is set to find them.
  const auto = plan(P('balanced', { filters: { crop: { mode: 'auto' } } }), PROBE, { autoCrop: { found: true, top: 140, bottom: 140, left: 0, right: 0 } });
  assert.equal(auto.height, 800); assert.ok(vf(core.buildArgs(auto)).startsWith('crop=1920:800:0:140'));
  const none = plan(P('balanced', { filters: { crop: { mode: 'auto' } } }), PROBE, { autoCrop: { found: false, top: 0, bottom: 0, left: 0, right: 0 } });
  assert.ok(none.notes.includes('No black bars were found, so nothing is cropped.')); assert.equal(core.buildArgs(none).includes('-vf'), false);
  // A size limit works from the cropped picture, and sound-only copies have no picture filters.
  const sound = plan(P('audio-only', { filters: { rotate: 90, denoise: 'strong' } }));
  assert.deepEqual(sound.opts.filters, X.defaultFilters()); assert.deepEqual(sound.changes, ['sound only']);
  const pv = core.previewArgs(p, { t: 6, width: 960, output: 'C:/c/v.jpg' });
  assert.deepEqual(pv.slice(0, 7), ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-ss', '6']);
  assert.ok(vf(pv).endsWith(',scale=-2:960') && !vf(pv).includes('fps='), 'a tall still is held to 960 on its long side, not made 1728 high');
  assert.ok(vf(core.previewArgs(auto, { width: 2400, output: 'C:/c/w.jpg' })).endsWith(',scale=1920:-2'), 'and is never made bigger than the copy will be');
});

test('subtitles: each file type keeps what it can hold, one text track can be burned in, the rest is said plainly', () => {
  const tracks = X.parseSubs(SUBS);
  assert.deepEqual(tracks.map((t) => [t.index, t.codec, t.text, t.language, t.title]), [[0, 'subrip', true, 'eng', null], [1, 'ass', true, 'spa', 'Signs'], [2, 'hdmv_pgs_subtitle', false, null, null]]);
  const mp4 = X.planSubs({ subs: { mode: 'keep' }, tracks, container: 'mp4' });
  assert.deepEqual(mp4.keep, [{ si: 0, codec: 'mov_text' }, { si: 1, codec: 'mov_text' }]);
  assert.deepEqual(mp4.notes, ['MP4 cannot hold picture subtitles, so one track is left out. Save as MKV to keep it.']);
  assert.deepEqual(X.subArgs(mp4), ['-map', '0:s:0?', '-map', '0:s:1?', '-c:s:0', 'mov_text', '-c:s:1', 'mov_text']);
  const mkv = X.planSubs({ subs: { mode: 'keep' }, tracks: tracks.concat({ index: 3, codec: 'mov_text', text: true }), container: 'mkv' });
  assert.deepEqual(mkv.keep.map((k) => k.codec), ['copy', 'copy', 'copy', 'srt']); assert.deepEqual(mkv.notes, []);
  assert.deepEqual(X.planSubs({ tracks, container: 'webm' }).keep, [{ si: 0, codec: 'webvtt' }, { si: 1, codec: 'webvtt' }]);
  assert.deepEqual(X.subArgs(X.planSubs({ subs: { mode: 'drop' }, tracks, container: 'mkv' })), ['-sn']);
  assert.deepEqual(X.subArgs(X.planSubs({ tracks: [], container: 'mkv' })), ['-sn']);
  assert.equal(X.planSubs({ tracks, container: 'mp4', hasVideo: false }).mode, 'drop', 'a sound-only copy has nowhere to show them');
  const burn = X.planSubs({ subs: { mode: 'burn', track: 1 }, tracks, container: 'mp4' });
  assert.deepEqual([burn.mode, burn.burn, burn.keep], ['burn', { si: 1 }, []]);
  const pic = X.planSubs({ subs: { mode: 'burn', track: 2 }, tracks, container: 'mkv' });
  assert.equal(pic.mode, 'keep'); assert.match(pic.notes[0], /picture subtitles, which cannot be burned in here/);
  assert.equal(X.planSubs({ subs: { mode: 'burn', track: 0 }, tracks, container: 'mkv', canBurn: false }).mode, 'keep');
  assert.equal(X.planSubs({ subs: { mode: 'burn', track: 99 }, tracks, container: 'mkv' }).burn.si, 0, 'a track that is not there falls back to the first');
  // In the whole plan: kept in MP4 as text, burned in from a trimmed start with the clock put right, dropped for a test piece.
  const withSubs = probeOf({ streams: [...AUDIO, ...SUBS] });
  const kept = core.buildArgs(plan(P('balanced'), withSubs));
  assert.deepEqual(kept.slice(kept.indexOf('160k') + 1, kept.indexOf('-map_metadata')), ['-map', '0:s:0?', '-map', '0:s:1?', '-c:s:0', 'mov_text', '-c:s:1', 'mov_text']);
  const burned = plan({ ...P('balanced', { subs: { mode: 'burn', track: 1 } }), trim: { start: 4, end: 10 } }, withSubs);
  assert.equal(vf(core.buildArgs(burned)), "setpts=PTS+4/TB,subtitles=filename='C\\:/v/it\\'\\''s in.mkv':si=1,setpts=PTS-STARTPTS");
  assert.ok(core.buildArgs(burned).includes('-sn')); assert.deepEqual(burned.changes, ['trim', 'subtitles']);
  const piece = core.buildArgs(plan(P('balanced'), withSubs), { output: 'C:/t/p.mp4', clip: { start: 9, duration: 3 } });
  assert.ok(piece.includes('-sn') && !piece.includes('mov_text'));
  assert.ok(core.buildArgs(plan(P('balanced'))).includes('-sn'), 'a file with no subtitles is written with none');
});

test('sound: mixdown only ever goes down, loudness is measured first, and both make the sound fresh', () => {
  assert.deepEqual(X.soundArgs(), []);
  assert.deepEqual(X.soundArgs({ mixdown: 'stereo' }), ['-ac', '2']);
  assert.deepEqual(X.soundArgs({ mixdown: 'mono', normalize: true, sampleRate: 44100 }), ['-af', 'aformat=channel_layouts=mono,loudnorm=I=-16:TP=-1.5:LRA=11', '-ar', '44100'], 'the mixdown comes before the loudness, so the level is set on what is heard');
  assert.deepEqual(X.loudnessMeasureArgs({ input: 'a.wav', mixdown: 'stereo' }).slice(-4, -3), ['aformat=channel_layouts=stereo,loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json']);
  const log = '[Parsed_loudnorm_0 @ 000001] \n{\n\t"input_i" : "-38.02",\n\t"input_tp" : "-18.71",\n\t"input_lra" : "1.90",\n\t"input_thresh" : "-48.13",\n\t"output_i" : "-16.31",\n\t"output_tp" : "-1.50",\n\t"output_lra" : "1.20",\n\t"output_thresh" : "-26.39",\n\t"normalization_type" : "dynamic",\n\t"target_offset" : "0.31"\n}\n[out#0/null @ 0000] video:0KiB\n';
  const m = X.parseLoudness(log);
  assert.deepEqual(m, { i: -38.02, tp: -18.71, lra: 1.9, thresh: -48.13, offset: 0.31 });
  assert.equal(X.loudnessFilter(m), 'loudnorm=I=-16:TP=-1.5:LRA=11:measured_I=-38.02:measured_TP=-18.71:measured_LRA=1.9:measured_thresh=-48.13:offset=0.31:linear=true');
  assert.equal(X.parseLoudness('{ "input_i" : "-inf", "input_tp" : "-inf", "input_lra" : "0.00", "input_thresh" : "-70.00", "target_offset" : "inf" }'), null, 'silence has no loudness to measure');
  assert.equal(X.parseLoudness('no numbers'), null);
  const ma = X.loudnessMeasureArgs({ input: 'C:/v/in.mkv', start: 2, length: 7, track: 1 });
  assert.deepEqual(ma.slice(ma.indexOf('-ss')), ['-ss', '2', '-i', 'C:/v/in.mkv', '-t', '7', '-map', '0:a:1', '-vn', '-sn', '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-']);
  // In the plan.
  const p = plan(P('balanced', { audio: { track: 1, mixdown: 'stereo', normalize: true } }));
  assert.equal(p.loudTrack, 1); assert.equal(p.soundRate, 48000); assert.ok(p.changes.includes('loudness'));
  const a = core.buildArgs(p, { loudness: m });
  assert.deepEqual(a.slice(a.indexOf('-c:a'), a.indexOf('-sn')), ['-c:a', 'aac', '-b:a', '160k', '-af', 'aformat=channel_layouts=stereo,' + X.loudnessFilter(m), '-ar', '48000']);
  const stereoOfStereo = plan(P('balanced', { audio: { mixdown: 'stereo' } }));
  assert.equal(stereoOfStereo.opts.audio.mixdown, 'source', 'a stereo track asked to be stereo is left as it is');
  const copy = plan(P('archive-hevc', { audio: { codec: 'copy', track: 1, mixdown: 'mono' } }));
  assert.notEqual(copy.opts.audio.codec, 'copy'); assert.ok(copy.notes.some((n) => /^Changing the sound means it has to be made fresh/.test(n)));
  const all = plan(P('balanced', { audio: { track: 'all', normalize: true }, output: { container: 'mkv' } }));
  assert.equal(all.loudTrack, null, 'with every track kept ffmpeg evens each one out as it goes');
  assert.equal(plan(P('balanced', { audio: { codec: 'none', normalize: true } })).opts.audio.normalize, false);
});

test('HDR: mapped to SDR by default, kept as 10-bit HDR10 only where the codec can carry it', () => {
  const side = [{ side_data_type: 'Mastering display metadata', red_x: '34000/50000', red_y: '16000/50000', green_x: '13250/50000', green_y: '34500/50000', blue_x: '7500/50000', blue_y: '3000/50000', white_point_x: '15635/50000', white_point_y: '16450/50000', min_luminance: '50/10000', max_luminance: '10000000/10000' }, { side_data_type: 'Content light level metadata', max_content: 1000, max_average: 400 }];
  const c = X.parseColour({ color_transfer: 'smpte2084', color_primaries: 'bt2020', color_space: 'bt2020nc', side_data_list: side });
  assert.equal(c.hdr, true); assert.equal(c.hdrKind, 'pq'); assert.deepEqual(c.cll, { max: 1000, avg: 400 });
  assert.equal(X.x265Master(c.master), 'G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,50)');
  assert.equal(X.parseColour({ color_transfer: 'arib-std-b67' }).hdrKind, 'hlg'); assert.equal(X.parseColour({ color_transfer: 'bt709' }).hdr, false);
  assert.deepEqual(X.parseFrameSide(JSON.stringify({ frames: [{ side_data_list: side }] })).cll, { max: 1000, avg: 400 });
  assert.deepEqual(X.parseFrameSide('not json'), { master: null, cll: null });
  assert.ok(X.frameSideArgs('C:/v/a.mkv').includes('%+#1'), 'only the first frame is read');
  const hdr = probeOf({ v: { codec_name: 'hevc', pix_fmt: 'yuv420p10le', color_transfer: 'smpte2084', color_primaries: 'bt2020', color_space: 'bt2020nc', side_data_list: side } });
  // Default: tone-mapped, tagged as normal video.
  const sdr = plan(P('balanced'), hdr);
  assert.equal(sdr.hdr.tonemap, true); assert.equal(vf(core.buildArgs(sdr)), X.TONEMAP);
  assert.ok(core.buildArgs(sdr).join(' ').includes('-pix_fmt yuv420p -crf 24 -color_primaries bt709 -color_trc bt709 -colorspace bt709'));
  assert.ok(sdr.notes.some((n) => /^This is an HDR video/.test(n))); assert.ok(X.TONEMAP.includes('sidedata=mode=delete:type=MASTERING_DISPLAY_METADATA'));
  // Kept: x265 gets 10 bits, the HDR10 numbers and the right tags.
  const keep = plan(P('archive-hevc', { video: { hdr: 'keep' } }), hdr);
  const k = core.buildArgs(keep).join(' ');
  assert.equal(keep.hdr.keep, true); assert.equal(core.buildArgs(keep).includes('-vf'), false);
  assert.ok(k.includes('-pix_fmt yuv420p10le') && k.includes('hdr-opt=1:repeat-headers=1:master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,50):max-cll=1000,400'));
  assert.ok(k.includes('-color_primaries bt2020 -color_trc smpte2084 -colorspace bt2020nc'));
  const nv = core.buildArgs(plan(P('archive-hevc', { video: { hdr: 'keep', encoder: 'hardware' } }), hdr)).join(' ');
  assert.ok(nv.includes('-c:v hevc_nvenc') && nv.includes('-pix_fmt p010le') && nv.includes('-profile:v main10'));
  const av1 = core.buildArgs(plan(P('av1-small', { video: { hdr: 'keep' } }), hdr)).join(' ');
  assert.ok(av1.includes('-c:v libsvtav1') && av1.includes('-pix_fmt yuv420p10le') && av1.includes('-color_trc smpte2084'));
  // H.264 cannot carry it, so it is mapped and the page is told.
  const no = plan(P('balanced', { video: { hdr: 'keep' } }), hdr);
  assert.equal(no.hdr.tonemap, true); assert.match(no.notes[0], /^HDR can only be kept in HEVC or AV1/);
  // A graphics card encoder that was not tested with HDR is not trusted with it.
  const qsvOnly = core.buildCaps(LISTED, new Set(['hevc_qsv']));
  const q = core.planJob({ input: 'C:/v/a.mkv', probe: hdr, opts: P('archive-hevc', { video: { hdr: 'keep', encoder: 'hardware' } }), caps: qsvOnly, outDir: 'C:/out' });
  assert.equal(q.encoder, 'libx265'); assert.ok(q.notes.some((n) => /not tested with HDR here/.test(n)));
  // No tone mapping in this ffmpeg: said, not hidden.
  const cant = X.planHdr({ colour: c, want: 'sdr', codec: 'h264', canTonemap: false });
  assert.equal(cant.tonemap, false); assert.match(cant.notes[0], /may look washed out/);
  assert.deepEqual(X.planHdr({ colour: X.parseColour({}), want: 'keep', codec: 'hevc' }), { hdr: false, keep: false, tonemap: false, colour: null, notes: [] });
  // The still on the page is always mapped, even when the copy keeps HDR.
  assert.ok(vf(core.previewArgs(keep, { t: 1, output: 'x.jpg' })).startsWith(X.TONEMAP));
});

const picture = (v = {}) => core.parseProbe({ format: { format_name: 'image2', size: '5462856' }, streams: [stream({ codec_name: 'mjpeg', width: 4000, height: 3000, pix_fmt: 'yuvj420p', avg_frame_rate: '25/1', ...v })] }, { image: true });
const IMG = (image, more = {}) => ({ ...core.defaultOptions(), image, ...more });

test('still pictures: read as pictures, sized by the long side, each format with its own quality number', () => {
  const pr = picture();
  assert.equal(pr.kind, 'image'); assert.equal(pr.duration, null); assert.deepEqual(pr.audio, []);
  assert.equal(core.parseProbe({ format: {}, streams: [] }, { image: true }), null);
  for (const f of ['a.jpg', 'A.JPEG', 'x.png', 'x.webp', 'x.avif', 'x.bmp', 'x.tif', 'x.tiff', 'clip.mp4', 'song.mp3']) assert.ok(core.accepts(f), f);
  for (const f of ['x.gif', 'x.txt', 'x.heic', 'jpg']) assert.ok(!core.accepts(f), f);
  assert.deepEqual(X.scaledLong(4000, 3000, 1920), { width: 1920, height: 1440, scaled: true });
  assert.deepEqual(X.scaledLong(3000, 4000, 1920), { width: 1440, height: 1920, scaled: true });
  assert.deepEqual(X.scaledLong(800, 601, 1920), { width: 800, height: 601, scaled: false });
  assert.deepEqual([X.imageQuality('jpeg', 100), X.imageQuality('jpeg', 80), X.imageQuality('jpeg', 1)], [2, 8, 31]);
  assert.deepEqual([X.imageQuality('webp', 78), X.imageQuality('avif', 60), X.imageQuality('avif', 100)], [78, 30, 8]);
  assert.deepEqual(X.normalizeImage({ format: 'gif', quality: 400, maxSide: 999, palette: 1 }, core.IMAGE_SIDES), { preset: '', format: 'same', quality: 100, maxSide: 0, palette: false });

  const same = plan(IMG({ format: 'same', quality: 78 }), pr);
  assert.equal(same.kind, 'image'); assert.equal(same.format, 'jpeg'); assert.ok(same.out.endsWith('-small.jpg')); assert.deepEqual(same.changes, []);
  assert.deepEqual(core.buildArgs(same), ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-i', "C:/v/it's in.mkv", '-map', '0:v:0', '-frames:v', '1', '-c:v', 'mjpeg', '-q:v', '8', '-huffman', 'optimal', '-pix_fmt', 'yuvj420p', '-update', '1', same.out]);
  const web = plan(core.applyPreset('photo-web'), pr);
  assert.equal(web.width, 1920); assert.equal(web.height, 1440); assert.equal(vf(core.buildArgs(web)), 'scale=1920:1440:flags=lanczos');
  const webp = plan(core.applyPreset('webp-small'), pr);
  assert.deepEqual(webp.changes, ['format']); assert.ok(core.buildArgs(webp).join(' ').includes('-c:v libwebp -quality 78 -compression_level 6') && webp.out.endsWith('.webp'));
  const avif = plan(core.applyPreset('avif-smallest'), pr);
  assert.ok(core.buildArgs(avif).join(' ').includes('-c:v libaom-av1 -still-picture 1 -crf 30 -b:v 0 -cpu-used 6 -pix_fmt yuv420p') && avif.out.endsWith('.avif'));
  assert.ok(!core.buildArgs(avif).includes('-update'), 'only the plain picture writers take -update');
});

test('still pictures: PNG says it is lossless, 256 colours is real, see-through parts are kept or turned white', () => {
  const shot = picture({ codec_name: 'png', width: 1920, height: 1080, pix_fmt: 'rgb24' });
  const png = plan(IMG({ format: 'same' }), shot);
  assert.equal(png.format, 'png'); assert.ok(png.notes.some((n) => /^PNG is saved without any loss/.test(n)));
  assert.ok(core.buildArgs(png).join(' ').includes('-c:v png -compression_level 9 -pred mixed -update 1'));
  const pal = plan(core.applyPreset('png-colours'), shot);
  assert.equal(vf(core.buildArgs(pal)), 'split[x][y];[x]palettegen=max_colors=256[p];[y][p]paletteuse=dither=sierra2_4a'); assert.deepEqual(pal.notes, []);
  const alpha = picture({ codec_name: 'png', width: 800, height: 600, pix_fmt: 'rgba' });
  const toWebp = plan(IMG({ format: 'webp' }), alpha);
  assert.equal(toWebp.flatten, false); assert.equal(core.buildArgs(toWebp).includes('-vf'), false);
  const toJpeg = plan(IMG({ format: 'jpeg', quality: 85 }), alpha);
  assert.equal(toJpeg.flatten, true); assert.deepEqual(toJpeg.notes, ['JPEG cannot be see-through here, so see-through parts turn white.']);
  assert.equal(vf(core.buildArgs(toJpeg)), 'split[a][b];[a]drawbox=c=white:replace=1:t=fill[bg];[bg][b]overlay=format=auto');
  const bmp = plan(IMG({ format: 'same' }), picture({ codec_name: 'bmp', pix_fmt: 'bgr24' }), { input: 'C:/p/plain.bmp' });
  assert.equal(bmp.format, 'jpeg'); assert.deepEqual(bmp.notes, ['BMP pictures are saved as JPEG.']);
  // The same filters as video, minus the ones a single picture has no use for.
  const f = plan(IMG({ format: 'webp', maxSide: 1280 }, { filters: { crop: { mode: 'auto' }, rotate: 90, sharpen: 'medium', deinterlace: true } }), picture({ width: 1600, height: 1200 }), { autoCrop: { top: 150, bottom: 150, left: 0, right: 0 } });
  assert.equal(f.width, 720); assert.equal(f.height, 1280); assert.deepEqual(f.changes, ['crop', 'turn', 'filter', 'format']);
  assert.equal(vf(core.buildArgs(f)), 'crop=1600:900:0:150,scale=1280:720:flags=lanczos,transpose=clock,' + X.SHARPEN.medium);
  assert.ok(f.notes.some((n) => /nothing to deinterlace/.test(n)));
  assert.ok(vf(core.previewArgs(f, { width: 960, output: 'C:/c/v.png' })).endsWith(',scale=720:-1:flags=lanczos'));
  // No picture encoder at all is said plainly.
  assert.equal(core.planJob({ input: 'C:/p/a.jpg', probe: picture(), opts: IMG({}), caps: core.buildCaps(new Set(['libx264', 'aac'])), outDir: 'C:/out' }).ok, false);
});

test('presets: picture presets only where a picture encoder exists, and they leave the video settings alone', () => {
  const ids = core.availablePresets(CAPS).filter((p) => p.kind === 'image').map((p) => p.id);
  assert.deepEqual(ids, ['same-format', 'photo-web', 'webp-small', 'avif-smallest', 'png-colours']);
  assert.deepEqual(core.availablePresets(core.buildCaps(new Set(['libx264', 'aac', 'mjpeg']))).filter((p) => p.kind === 'image').map((p) => p.id), ['same-format', 'photo-web']);
  const cur = { ...core.applyPreset('discord-10'), filters: { ...X.defaultFilters(), denoise: 'light', rotate: 90 }, subs: { mode: 'burn', track: 1 } };
  const o = core.applyPreset('webp-small', cur);
  assert.equal(o.preset, 'discord-10'); assert.equal(o.video.mode, 'size'); assert.equal(o.image.preset, 'webp-small'); assert.equal(o.image.format, 'webp');
  const back = core.applyPreset('balanced', o);
  assert.equal(back.image.format, 'webp', 'a video preset leaves the picture settings alone');
  assert.equal(back.filters.denoise, 'light'); assert.equal(back.filters.rotate, 90); assert.deepEqual(back.subs, { mode: 'burn', track: 1 });
  for (const p of core.PRESETS) assert.ok(!/[\u2014\u2013]/.test(p.label + p.hint), p.id);
});

test('keep the original: only when nothing else was asked for', () => {
  assert.equal(X.skipBefore({ skipBigger: true, changes: [], targetBytes: 26214400, inBytes: 744479 }), 'under');
  assert.equal(X.skipBefore({ skipBigger: true, changes: [], targetBytes: 26214400, inBytes: 30000000 }), null);
  assert.equal(X.skipBefore({ skipBigger: true, changes: ['trim'], targetBytes: 26214400, inBytes: 744479 }), null);
  assert.equal(X.skipBefore({ skipBigger: false, changes: [], targetBytes: 26214400, inBytes: 744479 }), null);
  assert.equal(X.skipBefore({ skipBigger: true, changes: [], targetBytes: 0, inBytes: 744479 }), null, 'no limit, nothing to be under');
  assert.equal(X.skipAfter({ skipBigger: true, changes: [], inBytes: 744479, outBytes: 2151319 }), 'bigger');
  assert.equal(X.skipAfter({ skipBigger: true, changes: [], inBytes: 744479, outBytes: 744479 }), 'bigger', 'the same size saves nothing');
  assert.equal(X.skipAfter({ skipBigger: true, changes: [], inBytes: 744479, outBytes: 700000 }), null);
  assert.equal(X.skipAfter({ skipBigger: true, changes: ['crop'], inBytes: 744479, outBytes: 2151319 }), null);
  assert.equal(X.skipAfter({ skipBigger: false, changes: [], inBytes: 744479, outBytes: 2151319 }), null);
  const small = probeOf({ duration: 10, size: 744479 });
  assert.equal(plan(P('discord-25'), small).skip, 'under');
  assert.equal(plan({ ...P('discord-25'), trim: { start: 1, end: 5 } }, small).skip, null);
  assert.equal(plan(P('discord-25', { filters: { denoise: 'light' } }), small).skip, null);
});

test('queue order: only waiting files move, and the others keep their places', () => {
  const q = (s) => s.split('').map((c, i) => ({ id: String(i), status: { r: 'running', q: 'queued', d: 'done', s: 'skipped' }[c] }));
  const ids = (jobs) => jobs.map((j) => j.id).join('');
  const jobs = q('drqqqds');
  assert.equal(ids(X.moveQueued(jobs, '4', 0)), '0142356', 'the last waiting file goes first, the done and running rows stay put');
  assert.equal(ids(X.moveQueued(jobs, '2', 2)), '0134256');
  assert.equal(ids(X.moveQueued(jobs, '2', 99)), '0134256', 'past the end is the end');
  assert.equal(X.moveQueued(jobs, '2', 0), jobs, 'already there: nothing changes');
  assert.equal(X.moveQueued(jobs, '1', 2), jobs, 'a running file cannot be moved');
  assert.equal(X.moveQueued(jobs, 'nope', 0), jobs);
  assert.equal(ids(jobs), '0123456', 'the list given is never changed');
});

// ---- found in review ----
test('a photo stored on its side: the turn is read off its first frame', () => {
  const frames = (side) => JSON.stringify({ frames: [{ width: 4000, height: 3000, side_data_list: side }] });
  assert.equal(X.parseFrameTurn(frames([{ side_data_type: '3x3 displaymatrix', rotation: -90 }, { side_data_type: 'EXIF metadata', size: 14 }])), -90);
  assert.equal(X.parseFrameTurn(frames([{ side_data_type: 'EXIF metadata', size: 14 }])), 0, 'EXIF without a turn');
  assert.equal(X.parseFrameTurn(frames(undefined)), 0);
  assert.equal(X.parseFrameTurn('not json'), 0);
  assert.equal(X.parseFrameTurn({ frames: [] }), 0);
});
