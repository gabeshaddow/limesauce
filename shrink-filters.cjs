'use strict';
// File shrinker, more of the pure part: the Filters section (crop, turn, deinterlace, denoise,
// sharpen), subtitles, the sound mixdown and loudness, HDR, still pictures, and the order of the
// queue. Like shrink-core.cjs nothing here touches the disk or starts a program, so every rule is
// unit tested (tests/shrink-filters.test.cjs). shrink-core.cjs builds the plans with these rules.

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const int = (v) => Math.max(0, Math.round(num(v, 0)));

// ---------- filters ----------
const LEVELS = ['off', 'light', 'medium', 'strong'];
const ROTATIONS = [0, 90, 180, 270];
const CROP_MODES = ['off', 'auto', 'manual'];
// hqdn3d: luma spatial, chroma spatial, luma over time, chroma over time. Medium is ffmpeg's own default.
const DENOISE = { light: 'hqdn3d=2:1.5:3:2.25', medium: 'hqdn3d=4:3:6:4.5', strong: 'hqdn3d=8:6:12:9' };
const SHARPEN = { light: 'unsharp=5:5:0.5:5:5:0', medium: 'unsharp=5:5:1:5:5:0', strong: 'unsharp=5:5:1.6:5:5:0' };
const DEINTERLACE = 'bwdif=mode=send_frame:parity=auto:deint=all';
// HDR to SDR: to linear light, to the normal colour space, the bright end rolled off (hable), back to normal video.
// The HDR10 mastering numbers are taken off at the end: they describe the HDR original, not the SDR copy.
const TONEMAP = 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p,sidedata=mode=delete:type=MASTERING_DISPLAY_METADATA,sidedata=mode=delete:type=CONTENT_LIGHT_LEVEL';
const MIN_SIDE = 16;

function defaultFilters() {
  return { crop: { mode: 'off', top: 0, bottom: 0, left: 0, right: 0 }, rotate: 0, flipH: false, flipV: false, deinterlace: false, denoise: 'off', sharpen: 'off' };
}

/** Any filters object made safe. A filter this ffmpeg does not have is switched off, with one sentence saying so. */
function normalizeFilters(raw, caps = null) {
  const d = defaultFilters();
  const r = raw && typeof raw === 'object' ? raw : {};
  const c = r.crop && typeof r.crop === 'object' ? r.crop : {};
  const can = (caps && caps.filters) || {};
  const notes = [];
  const f = {
    crop: { mode: CROP_MODES.includes(c.mode) ? c.mode : 'off', top: int(c.top), bottom: int(c.bottom), left: int(c.left), right: int(c.right) },
    rotate: ROTATIONS.includes(Number(r.rotate)) ? Number(r.rotate) : 0,
    flipH: r.flipH === true, flipV: r.flipV === true,
    deinterlace: r.deinterlace === true,
    denoise: LEVELS.includes(r.denoise) ? r.denoise : d.denoise,
    sharpen: LEVELS.includes(r.sharpen) ? r.sharpen : d.sharpen,
  };
  const off = (key, on, word, reset) => { if (on && can[key] === false) { reset(); notes.push(`This ffmpeg cannot ${word}, so that is left off.`); } };
  off('crop', f.crop.mode !== 'off', 'crop', () => { f.crop.mode = 'off'; });
  off('turn', f.rotate || f.flipH || f.flipV, 'turn or flip the picture', () => { f.rotate = 0; f.flipH = false; f.flipV = false; });
  off('deinterlace', f.deinterlace, 'deinterlace', () => { f.deinterlace = false; });
  off('denoise', f.denoise !== 'off', 'remove noise', () => { f.denoise = 'off'; });
  off('sharpen', f.sharpen !== 'off', 'sharpen', () => { f.sharpen = 'off'; });
  return { filters: f, notes };
}

// ---------- crop ----------
/** The moments of a file where black bars are looked for: four spread across it, or one for a still picture. */
function detectPoints(duration) {
  const d = num(duration, 0);
  if (d <= 0) return [0];
  if (d < 4) return [Math.round(d * 50) / 100];
  return [0.15, 0.38, 0.62, 0.85].map((f) => Math.round(d * f * 100) / 100);
}

/** One cropdetect run over two seconds of the file (one frame of a still picture). The answer is in ffmpeg's log. */
function cropdetectArgs(input, t = 0, { still = false } = {}) {
  const a = ['-hide_banner', '-nostdin', '-v', 'info', '-nostats'];
  if (!still && t > 0) a.push('-ss', String(t));
  a.push('-i', input);
  // cropdetect skips its first two frames unless told not to; a still picture only has one.
  if (still) a.push('-frames:v', '1', '-vf', 'cropdetect=limit=0.094:round=2:reset=0:skip=0');
  else a.push('-t', '2', '-vf', 'cropdetect=limit=0.094:round=2:reset=0');
  return a.concat('-an', '-sn', '-f', 'null', '-');
}

/** The last crop a cropdetect run settled on, as { w, h, x, y }. Null when it found nothing. */
function parseCropdetect(text) {
  let last = null;
  const re = /crop=(\d+):(\d+):(\d+):(\d+)/g;
  let m;
  while ((m = re.exec(String(text || '')))) last = { w: Number(m[1]), h: Number(m[2]), x: Number(m[3]), y: Number(m[4]) };
  return last && last.w > 0 && last.h > 0 ? last : null;
}

/**
 * Several looks at one file joined into the black bars around it. The widest picture seen wins,
 * so a dark scene never cuts into the picture. Answers in pixels to take off each side. A find
 * that would keep less than a third of the frame is not believed (a mostly black video).
 */
function cropFromDetections(boxes, width, height) {
  const W = int(width), H = int(height);
  const list = (boxes || []).filter(Boolean);
  if (!W || !H || !list.length) return { found: false, top: 0, bottom: 0, left: 0, right: 0, width: W, height: H };
  const x0 = Math.min(...list.map((b) => b.x)), y0 = Math.min(...list.map((b) => b.y));
  const x1 = Math.max(...list.map((b) => b.x + b.w)), y1 = Math.max(...list.map((b) => b.y + b.h));
  let left = clamp(x0, 0, W), top = clamp(y0, 0, H), right = clamp(W - x1, 0, W), bottom = clamp(H - y1, 0, H);
  // A sliver of two or three pixels is an edge of the encode, not a bar.
  if (left + right < 8) { left = 0; right = 0; }
  if (top + bottom < 8) { top = 0; bottom = 0; }
  const w = W - left - right, h = H - top - bottom;
  if (w * h < W * H / 3) return { found: false, doubt: true, top: 0, bottom: 0, left: 0, right: 0, width: W, height: H };
  return { found: left + right + top + bottom > 0, top, bottom, left, right, width: w, height: h };
}

/**
 * The crop a job will really use, in pixels of the picture as it is shown. `auto` is what the
 * black bar search found for this file. At least 16 pixels are always left on each axis.
 */
function resolveCrop(crop, width, height, auto = null, { even = true } = {}) {
  const W = int(width), H = int(height);
  const c = crop || { mode: 'off' };
  let t = 0, b = 0, l = 0, r = 0;
  if (c.mode === 'manual') { t = int(c.top); b = int(c.bottom); l = int(c.left); r = int(c.right); }
  else if (c.mode === 'auto' && auto) { t = int(auto.top); b = int(auto.bottom); l = int(auto.left); r = int(auto.right); }
  l = Math.min(l, Math.max(0, W - MIN_SIDE)); r = Math.min(r, Math.max(0, W - MIN_SIDE - l));
  t = Math.min(t, Math.max(0, H - MIN_SIDE)); b = Math.min(b, Math.max(0, H - MIN_SIDE - t));
  let w = W - l - r, h = H - t - b;
  // Video colour is stored at half size, so the kept picture has to be even: one more row or column goes when it is not.
  const trimmed = even && (w % 2 || h % 2);
  if (even) { w = Math.max(2, w - (w % 2)); h = Math.max(2, h - (h % 2)); }
  return { top: t, bottom: b, left: l, right: r, width: w, height: h, active: t + b + l + r > 0, trimmed: !!trimmed };
}

/** Turn and flip as ffmpeg filters. A turn is clockwise. */
function turnFilters(rotate, flipH, flipV) {
  const out = [];
  if (rotate === 90) out.push('transpose=clock');
  else if (rotate === 270) out.push('transpose=cclock');
  // A half turn is both flips at once, and two of the same flip undo each other.
  const h = (rotate === 180 ? 1 : 0) + (flipH ? 1 : 0), v = (rotate === 180 ? 1 : 0) + (flipV ? 1 : 0);
  if (h % 2) out.push('hflip');
  if (v % 2) out.push('vflip');
  return out;
}
const turnedSize = (w, h, rotate) => (rotate === 90 || rotate === 270 ? { width: h, height: w } : { width: w, height: h });

/** A file path as the value of a filter option: forward slashes, with ":" and "'" escaped for both of ffmpeg's parsers. */
function filterPath(file) {
  const inner = String(file || '').replace(/\\/g, '/').replace(/([:'])/g, '\\$1');
  return "'" + inner.replace(/'/g, "'\\''") + "'";
}

/**
 * The picture filters of one run, in the order they are applied: deinterlace, crop, size, HDR to
 * SDR, turn, denoise, sharpen, burned-in subtitles, frame rate. Returns the list for `-vf`.
 */
function videoChain({ deinterlace = false, crop = null, scale = null, tonemap = false, rotate = 0, flipH = false, flipV = false, denoise = 'off', sharpen = 'off', burn = null, fps = 0, lanczos = true } = {}) {
  const f = [];
  if (deinterlace) f.push(DEINTERLACE);
  if (crop && (crop.active || crop.trimmed)) f.push(`crop=${crop.width}:${crop.height}:${crop.left}:${crop.top}`);
  if (scale) f.push(`scale=${scale.width}:${scale.height}${lanczos ? ':flags=lanczos' : ''}`);
  if (tonemap) f.push(TONEMAP);
  f.push(...turnFilters(rotate, flipH, flipV));
  if (DENOISE[denoise]) f.push(DENOISE[denoise]);
  if (SHARPEN[sharpen]) f.push(SHARPEN[sharpen]);
  if (burn) {
    // The run starts part way into the file, but the subtitle file is read from its own start:
    // the clock is put forward for the subtitle filter and back again after it.
    const sub = `subtitles=filename=${filterPath(burn.file)}:si=${burn.si}`;
    if (burn.start > 0) f.push(`setpts=PTS+${burn.start}/TB`, sub, 'setpts=PTS-STARTPTS'); else f.push(sub);
  }
  if (fps) f.push(`fps=${fps}`);
  return f;
}

// ---------- subtitles ----------
const TEXT_SUBS = new Set(['subrip', 'srt', 'ass', 'ssa', 'mov_text', 'webvtt', 'text']);
const SUB_MODES = ['keep', 'burn', 'drop'];
const SUB_NAMES = { subrip: 'SRT', srt: 'SRT', ass: 'ASS', ssa: 'SSA', mov_text: 'Text', webvtt: 'WebVTT', text: 'Text', hdmv_pgs_subtitle: 'Blu-ray picture subtitles', dvd_subtitle: 'DVD picture subtitles', dvb_subtitle: 'TV picture subtitles' };

/** The subtitle tracks of a file from ffprobe's streams. `text` is false for picture subtitles. */
function parseSubs(streams) {
  return (streams || []).filter((s) => s.codec_type === 'subtitle').map((s, i) => ({
    index: i, codec: s.codec_name || null, text: TEXT_SUBS.has(s.codec_name),
    language: (s.tags && s.tags.language && s.tags.language !== 'und') ? s.tags.language : null, title: (s.tags && s.tags.title) || null,
    forced: !!(s.disposition && s.disposition.forced),
  }));
}

/**
 * What happens to the subtitles of one job. `keep` lists the tracks that go into the new file and
 * the form each one takes there; `burn` is the one track drawn into the picture.
 * MP4 and MOV only hold text subtitles (as their own text form), WebM only WebVTT, MKV holds anything.
 */
function planSubs({ subs = null, tracks = [], container = 'mp4', hasVideo = true, canBurn = true } = {}) {
  const s = subs && typeof subs === 'object' ? subs : {};
  let mode = SUB_MODES.includes(s.mode) ? s.mode : 'keep';
  const notes = [];
  const none = { mode: 'drop', track: 0, keep: [], burn: null, notes };
  if (!tracks.length || !hasVideo) return none;
  let track = Math.floor(num(s.track, 0));
  if (!(track >= 0 && track < tracks.length)) track = 0;
  if (mode === 'burn') {
    const t = tracks[track];
    if (!canBurn) { notes.push('This ffmpeg cannot burn subtitles into the picture, so they are kept as a track instead.'); mode = 'keep'; }
    else if (!t.text) { notes.push('That track is picture subtitles, which cannot be burned in here. It is kept as a track instead.'); mode = 'keep'; }
    else return { mode: 'burn', track, keep: [], burn: { si: track }, notes };
  }
  if (mode === 'drop') return { ...none, track };
  const keep = [];
  let lost = 0;
  for (const t of tracks) {
    if (container === 'mkv') keep.push({ si: t.index, codec: t.codec === 'mov_text' ? 'srt' : 'copy' });
    else if (container === 'mp4' || container === 'mov') { if (t.text) keep.push({ si: t.index, codec: t.codec === 'mov_text' ? 'copy' : 'mov_text' }); else lost++; }
    else if (container === 'webm') { if (t.text) keep.push({ si: t.index, codec: t.codec === 'webvtt' ? 'copy' : 'webvtt' }); else lost++; }
    else lost++;
  }
  const label = { mp4: 'MP4', mov: 'MOV', webm: 'WebM' }[container] || 'This file type';
  if (lost) notes.push(`${label} cannot hold picture subtitles, so ${lost === 1 ? 'one track is' : lost + ' tracks are'} left out. Save as MKV to keep ${lost === 1 ? 'it' : 'them'}.`);
  return { mode: keep.length ? 'keep' : 'drop', track, keep, burn: null, notes };
}

/** The subtitle part of the ffmpeg arguments. */
function subArgs(plan) {
  if (!plan || !plan.keep || !plan.keep.length) return ['-sn'];
  const a = [];
  plan.keep.forEach((k) => a.push('-map', `0:s:${k.si}?`));
  plan.keep.forEach((k, i) => a.push(`-c:s:${i}`, k.codec));
  return a;
}

// ---------- sound ----------
const MIXDOWNS = ['source', 'stereo', 'mono'];
const LOUD = { I: -16, TP: -1.5, LRA: 11 };
const loudBase = `loudnorm=I=${LOUD.I}:TP=${LOUD.TP}:LRA=${LOUD.LRA}`;

/** The mixdown as a filter, so it happens before the loudness is measured or set (a 5.1 track folded to stereo gets louder). */
const MIX_LAYOUT = { stereo: 'aformat=channel_layouts=stereo', mono: 'aformat=channel_layouts=mono' };

/** Measure how loud a stretch of one sound track is (EBU R128), after the same mixdown the run will use. The numbers come back as JSON in ffmpeg's log. */
function loudnessMeasureArgs({ input, start = 0, length = 0, track = 0, mixdown = 'source' }) {
  const a = ['-hide_banner', '-nostdin', '-v', 'info', '-nostats', '-progress', 'pipe:1'];
  if (start > 0) a.push('-ss', String(start));
  a.push('-i', input);
  if (length > 0) a.push('-t', String(Math.round(length * 1000) / 1000));
  const chain = (MIX_LAYOUT[mixdown] ? MIX_LAYOUT[mixdown] + ',' : '') + `${loudBase}:print_format=json`;
  return a.concat('-map', `0:a:${track}`, '-vn', '-sn', '-af', chain, '-f', 'null', '-');
}

/** loudnorm's JSON out of ffmpeg's log. Null when there is none or the sound is silent (no loudness to measure). */
function parseLoudness(text) {
  const s = String(text || '');
  const at = s.lastIndexOf('"input_i"');
  if (at < 0) return null;
  const a = s.lastIndexOf('{', at), b = s.indexOf('}', at);
  if (a < 0 || b < 0) return null;
  let j;
  try { j = JSON.parse(s.slice(a, b + 1)); } catch { return null; }
  const m = { i: Number(j.input_i), tp: Number(j.input_tp), lra: Number(j.input_lra), thresh: Number(j.input_thresh), offset: Number(j.target_offset) };
  return Object.values(m).every(Number.isFinite) ? m : null;
}

/** The loudness filter. With measured numbers the whole file is moved by one even amount; without, ffmpeg adjusts as it goes. */
function loudnessFilter(m = null) {
  if (!m) return loudBase;
  return `${loudBase}:measured_I=${m.i}:measured_TP=${m.tp}:measured_LRA=${m.lra}:measured_thresh=${m.thresh}:offset=${m.offset}:linear=true`;
}

/**
 * Mixdown and loudness as ffmpeg arguments, placed after the audio codec. With loudness the
 * mixdown is a filter in front of loudnorm, so what is measured is what is heard. loudnorm works
 * at 192 kHz inside, so the rate is set back.
 */
function soundArgs({ mixdown = 'source', normalize = false, measured = null, sampleRate = 0 } = {}) {
  if (!normalize) return mixdown === 'stereo' ? ['-ac', '2'] : mixdown === 'mono' ? ['-ac', '1'] : [];
  const chain = (MIX_LAYOUT[mixdown] ? MIX_LAYOUT[mixdown] + ',' : '') + loudnessFilter(measured);
  return ['-af', chain, '-ar', String(sampleRate === 44100 ? 44100 : 48000)];
}

// ---------- HDR ----------
const frac = (v) => { const m = String(v == null ? '' : v).match(/^(-?\d+(?:\.\d+)?)(?:\/(\d+(?:\.\d+)?))?$/); if (!m) return null; const n = m[2] ? Number(m[1]) / Number(m[2]) : Number(m[1]); return Number.isFinite(n) ? n : null; };

/** The colour facts of a video stream from ffprobe: how it is HDR, and the mastering numbers when the file carries them. */
/**
 * The HDR10 mastering numbers out of ffprobe side data: how bright and how wide in colour the
 * video was made. Some files carry them on the stream, others only on the frames.
 */
function hdrSide(list) {
  const side = Array.isArray(list) ? list : [];
  const md = side.find((d) => /mastering display/i.test(d.side_data_type || ''));
  const cl = side.find((d) => /content light/i.test(d.side_data_type || ''));
  let master = null;
  if (md) {
    const k = ['green_x', 'green_y', 'blue_x', 'blue_y', 'red_x', 'red_y', 'white_point_x', 'white_point_y', 'max_luminance', 'min_luminance'];
    const vals = k.map((n) => frac(md[n]));
    if (vals.every((n) => n != null)) master = Object.fromEntries(k.map((n, i) => [n, vals[i]]));
  }
  const cll = cl && num(cl.max_content, 0) > 0 ? { max: Math.round(num(cl.max_content)), avg: Math.round(num(cl.max_average, 0)) } : null;
  return { master, cll };
}

/** ffprobe arguments that read the side data of the first frame only. */
const frameSideArgs = (input) => ['-v', 'error', '-select_streams', 'v:0', '-read_intervals', '%+#1', '-show_frames', '-show_entries', 'frame=side_data_list', '-of', 'json', input];
function parseFrameSide(json) {
  let j = json;
  if (typeof json === 'string') { try { j = JSON.parse(json); } catch { j = null; } }
  const fr = j && Array.isArray(j.frames) ? j.frames[0] : null;
  return hdrSide(fr && fr.side_data_list);
}

/**
 * How far a picture's own EXIF orientation turns it, read off its first frame. A phone photo is
 * often stored on its side with a note to turn it: ffmpeg turns it upright as it reads it, but
 * ffprobe's stream facts still give the stored width and height.
 */
function parseFrameTurn(json) {
  let j = json;
  if (typeof json === 'string') { try { j = JSON.parse(json); } catch { j = null; } }
  const fr = j && Array.isArray(j.frames) ? j.frames[0] : null;
  const side = fr && Array.isArray(fr.side_data_list) ? fr.side_data_list : [];
  const r = side.map((d) => num(d.rotation, 0)).find((n) => n);
  return r || 0;
}

function parseColour(v) {
  const transfer = String((v && v.color_transfer) || '');
  const kind = transfer === 'smpte2084' ? 'pq' : transfer === 'arib-std-b67' ? 'hlg' : null;
  return { hdr: !!kind, hdrKind: kind, transfer: transfer || null, primaries: (v && v.color_primaries) || null, space: (v && v.color_space) || null, ...hdrSide(v && v.side_data_list) };
}

/** x265's own way of writing the mastering display: colour points in steps of 0.00002, light in steps of 0.0001 nits. */
function x265Master(m) {
  if (!m) return null;
  const c = (n) => Math.round(n * 50000), l = (n) => Math.round(n * 10000);
  return `G(${c(m.green_x)},${c(m.green_y)})B(${c(m.blue_x)},${c(m.blue_y)})R(${c(m.red_x)},${c(m.red_y)})WP(${c(m.white_point_x)},${c(m.white_point_y)})L(${l(m.max_luminance)},${l(m.min_luminance)})`;
}

/**
 * How an HDR source is handled. Kept HDR needs a 10-bit HEVC or AV1 encoder; anything else is
 * mapped to SDR so it is not washed out. `colour` is the tags the new file is given.
 */
function planHdr({ colour = null, want = 'sdr', codec = 'h264', canTonemap = true } = {}) {
  const notes = [];
  if (!colour || !colour.hdr) return { hdr: false, keep: false, tonemap: false, colour: null, notes };
  const able = codec === 'hevc' || codec === 'av1';
  if (want === 'keep' && able) {
    return { hdr: true, keep: true, tonemap: false, notes, colour: { primaries: colour.primaries || 'bt2020', transfer: colour.transfer, space: colour.space || 'bt2020nc' }, master: colour.master || null, cll: colour.cll || null };
  }
  if (want === 'keep') notes.push('HDR can only be kept in HEVC or AV1, so the colours are mapped to normal (SDR) instead.');
  if (!canTonemap) { notes.push('This ffmpeg cannot map HDR colours to normal (SDR), so the copy may look washed out.'); return { hdr: true, keep: false, tonemap: false, colour: null, notes }; }
  return { hdr: true, keep: false, tonemap: true, notes, colour: { primaries: 'bt709', transfer: 'bt709', space: 'bt709' } };
}

/** Colour tags for the new file, as ffmpeg arguments. */
const colourArgs = (c) => (c ? ['-color_primaries', c.primaries, '-color_trc', c.transfer, '-colorspace', c.space] : []);

// ---------- still pictures ----------
const ALPHA_FMT = /^(rgba|bgra|argb|abgr|ya\d|yuva|gbrap|rgba64|bgra64)/;
const SOURCE_FORMAT = { mjpeg: 'jpeg', png: 'png', webp: 'webp', av1: 'avif' };
const FLATTEN = 'split[a][b];[a]drawbox=c=white:replace=1:t=fill[bg];[bg][b]overlay=format=auto';
const PALETTE = 'split[x][y];[x]palettegen=max_colors=256[p];[y][p]paletteuse=dither=sierra2_4a';

function defaultImage() { return { preset: 'same-format', format: 'same', quality: 78, maxSide: 0, palette: false }; }

/** Long side held to `limit`. Never scales up. Pictures do not need even sizes. */
function scaledLong(width, height, limit) {
  const w = int(width), h = int(height);
  if (!w || !h) return null;
  const long = Math.max(w, h);
  if (!limit || long <= limit) return { width: w, height: h, scaled: false };
  const k = limit / long;
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)), scaled: true };
}

/** A 1 to 100 quality as each encoder's own number. */
function imageQuality(format, q) {
  const n = clamp(Math.round(num(q, 80)), 1, 100);
  if (format === 'jpeg') return clamp(Math.round(31 - (n - 1) * 29 / 99), 2, 31); // mjpeg: 2 is best, 31 is worst
  if (format === 'avif') return clamp(Math.round(63 - n * 0.55), 8, 63); // libaom: lower is better
  return n; // libwebp takes 0 to 100 as it is
}

function normalizeImage(raw, sides) {
  const d = defaultImage();
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    preset: typeof r.preset === 'string' ? r.preset.slice(0, 60) : '',
    format: ['same', 'jpeg', 'png', 'webp', 'avif'].includes(r.format) ? r.format : d.format,
    quality: clamp(Math.round(num(r.quality, d.quality)), 1, 100),
    maxSide: (sides || []).includes(Number(r.maxSide)) ? Number(r.maxSide) : 0,
    palette: r.palette === true,
  };
}

/**
 * A still picture job, decided before anything runs. `formats` is shrink-core's table of picture
 * formats, `caps.image` the ones this ffmpeg can write. `name` and `unique` are shrink-core's
 * output name rules.
 */
function planImage({ input, probe, opts, filters, filterNotes = [], caps, formats, sides, auto = null, out }) {
  const v = probe && probe.video;
  if (!v || !v.width || !v.height) return { ok: false, error: 'This picture could not be read.' };
  const img = normalizeImage(opts && opts.image, sides);
  const notes = filterNotes.slice();
  const have = (caps && caps.image) || {};
  const ext = (String(input || '').match(/\.([A-Za-z0-9]+)$/) || [])[1] || '';
  const source = SOURCE_FORMAT[v.codec] || null;
  let format = img.format === 'same' ? source : img.format;
  if (!format) { format = 'jpeg'; notes.push(`${ext.toUpperCase() || 'This kind of'} pictures are saved as JPEG.`); }
  if (!have[format]) {
    const next = ['jpeg', 'webp', 'png', 'avif'].find((f) => have[f]);
    if (!next) return { ok: false, error: 'This ffmpeg has no picture encoder LimeSauce can use.' };
    notes.push(`This ffmpeg cannot write ${formats[format].label}, so ${formats[next].label} is used.`);
    format = next;
  }
  const f = { ...filters, deinterlace: false };
  if (filters.deinterlace) notes.push('A still picture has nothing to deinterlace, so that is left off.');
  const crop = resolveCrop(f.crop, v.width, v.height, auto, { even: false });
  const size = scaledLong(crop.width, crop.height, img.maxSide);
  const end = turnedSize(size.width, size.height, f.rotate);
  const alpha = ALPHA_FMT.test(String(v.pixFmt || ''));
  const flatten = alpha && !formats[format].alpha;
  if (flatten) notes.push(`${formats[format].label} cannot be see-through here, so see-through parts turn white.`);
  const palette = format === 'png' && img.palette && !(caps && caps.filters && caps.filters.palette === false);
  if (format === 'png' && !palette && !size.scaled) notes.push('PNG is saved without any loss, so it only gets much smaller when it is resized or cut down to 256 colours.');
  const changes = [];
  if (crop.active) changes.push('crop');
  if (f.rotate || f.flipH || f.flipV) changes.push('turn');
  if (f.denoise !== 'off' || f.sharpen !== 'off') changes.push('filter');
  if (source && format !== source) changes.push('format');
  return {
    ok: true, kind: 'image', input, opts: { ...opts, image: img, filters: f }, notes, format, formatLabel: formats[format].label, ext: formats[format].ext,
    encoder: have[format], encoderLabel: formats[format].label, hardware: false, hasVideo: false, hasAudio: false,
    srcWidth: v.width, srcHeight: v.height, crop, scale: size.scaled ? { width: size.width, height: size.height } : null,
    width: end.width, height: end.height, scaled: size.scaled, flatten, palette, quality: imageQuality(format, img.quality),
    duration: 0, fps: null, videoKbps: 0, audioKbps: 0, passes: 1, estimate: null, targetBytes: 0, capBytes: 0, feasible: true, changes, out,
  };
}

/** The picture filters of a still picture job, as one `-vf` value (empty when there are none). */
function imageChain(plan, { width = 0 } = {}) {
  const f = plan.opts.filters;
  const chain = videoChain({ crop: plan.crop, scale: plan.scale, rotate: f.rotate, flipH: f.flipH, flipV: f.flipV, denoise: f.denoise, sharpen: f.sharpen });
  if (plan.flatten) chain.push(FLATTEN);
  if (plan.palette && !width) chain.push(PALETTE);
  if (width) chain.push(`scale=${width}:-1:flags=lanczos`);
  return chain.join(',');
}

/** Exact ffmpeg arguments for a still picture. */
function imageArgs(plan, { output = null } = {}) {
  const a = ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-i', plan.input, '-map', '0:v:0', '-frames:v', '1'];
  const vf = imageChain(plan);
  if (vf) a.push('-vf', vf);
  if (plan.format === 'jpeg') a.push('-c:v', 'mjpeg', '-q:v', String(plan.quality), '-huffman', 'optimal', '-pix_fmt', 'yuvj420p', '-update', '1');
  else if (plan.format === 'png') a.push('-c:v', 'png', '-compression_level', '9', '-pred', 'mixed', '-update', '1');
  else if (plan.format === 'webp') a.push('-c:v', 'libwebp', '-quality', String(plan.quality), '-compression_level', '6');
  else a.push('-c:v', plan.encoder, '-still-picture', '1', '-crf', String(plan.quality), '-b:v', '0', '-cpu-used', '6', '-pix_fmt', 'yuv420p');
  return a.concat(output || plan.out);
}

// ---------- skip ----------
/**
 * Whether making a copy is worth it. With "keep the original when the copy is not smaller" on, a
 * file that is already under its size limit is not encoded at all, and a copy that came out no
 * smaller is thrown away. Neither applies when the job changes the file in a way that was asked
 * for (a trim, a crop, a filter, burned subtitles, another picture format): that copy is wanted.
 */
function skipBefore({ skipBigger, changes, targetBytes, inBytes }) {
  return !!skipBigger && !(changes && changes.length) && targetBytes > 0 && inBytes > 0 && inBytes <= targetBytes ? 'under' : null;
}
function skipAfter({ skipBigger, changes, inBytes, outBytes }) {
  return !!skipBigger && !(changes && changes.length) && inBytes > 0 && outBytes >= inBytes ? 'bigger' : null;
}

// ---------- queue order ----------
/**
 * Move one waiting job to a new place among the waiting jobs (0 is next to run). Running and
 * finished rows keep their places. Returns the same list when nothing can move.
 */
function moveQueued(jobs, id, to) {
  const slots = [];
  jobs.forEach((j, i) => { if (j.status === 'queued') slots.push(i); });
  const from = slots.findIndex((i) => jobs[i].id === id);
  if (from < 0) return jobs;
  const dest = clamp(Math.round(num(to, 0)), 0, slots.length - 1);
  if (dest === from) return jobs;
  const waiting = slots.map((i) => jobs[i]);
  const [it] = waiting.splice(from, 1);
  waiting.splice(dest, 0, it);
  const out = jobs.slice();
  slots.forEach((i, k) => { out[i] = waiting[k]; });
  return out;
}

module.exports = {
  LEVELS, ROTATIONS, CROP_MODES, DENOISE, SHARPEN, DEINTERLACE, TONEMAP, MIXDOWNS, LOUD, SUB_MODES, SUB_NAMES, TEXT_SUBS,
  defaultFilters, normalizeFilters, detectPoints, cropdetectArgs, parseCropdetect, cropFromDetections, resolveCrop, turnFilters, turnedSize, filterPath, videoChain,
  parseSubs, planSubs, subArgs, loudnessMeasureArgs, parseLoudness, loudnessFilter, soundArgs,
  parseColour, hdrSide, frameSideArgs, parseFrameSide, parseFrameTurn, x265Master, planHdr, colourArgs,
  defaultImage, normalizeImage, scaledLong, imageQuality, planImage, imageChain, imageArgs,
  skipBefore, skipAfter, moveQueued,
};
