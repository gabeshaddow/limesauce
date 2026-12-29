'use strict';
// File shrinker, the pure part: presets, encoder choice, size maths, exact ffmpeg arguments and
// the parsers for ffprobe / ffmpeg output. Nothing here touches the disk or starts a program, so
// every rule is unit tested (tests/shrink-core.test.cjs). file-shrinker.cjs runs the plans.
// ffmpeg is only ever started as an outside program with an argument list, never a shell string.
const { safeStem, timeName } = require('./safe-stem.cjs');
const path = require('node:path');
const X = require('./shrink-filters.cjs');

const VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv|avi|wmv|flv|ts|mts|m2ts|mpg|mpeg|3gp)$/i;
const AUDIO_EXT = /\.(mp3|wav|flac|m4a|aac|ogg|opus|wma|aif|aiff)$/i;
// Still pictures. GIF is left to the GIF maker: it is usually a moving picture.
const IMAGE_EXT = /\.(jpe?g|png|webp|avif|bmp|tiff?)$/i;
const accepts = (name) => VIDEO_EXT.test(name) || AUDIO_EXT.test(name) || IMAGE_EXT.test(name);
const MB = 1024 * 1024;

// ---------- encoders ----------
const SOFTWARE = { h264: 'libx264', hevc: 'libx265', av1: 'libsvtav1', vp9: 'libvpx-vp9' };
const HARDWARE = {
  h264: ['h264_nvenc', 'h264_qsv', 'h264_amf'],
  hevc: ['hevc_nvenc', 'hevc_qsv', 'hevc_amf'],
  av1: ['av1_nvenc', 'av1_qsv', 'av1_amf'],
};
const AUDIO_ENCODERS = { aac: 'aac', opus: 'libopus', mp3: 'libmp3lame' };
const CODEC_LABEL = { h264: 'H.264', hevc: 'HEVC (H.265)', av1: 'AV1', vp9: 'VP9' };
const HW_FAMILY = { nvenc: 'NVIDIA NVENC', qsv: 'Intel Quick Sync', amf: 'AMD AMF' };
const SW_NAME = { libx264: 'x264', libx265: 'x265', libsvtav1: 'SVT-AV1', 'libvpx-vp9': 'libvpx VP9' };

// Still picture formats and the encoder ffmpeg uses for each.
const IMAGE_FORMATS = {
  jpeg: { label: 'JPEG', ext: 'jpg', encoder: 'mjpeg', alpha: false },
  png: { label: 'PNG', ext: 'png', encoder: 'png', alpha: true },
  webp: { label: 'WebP', ext: 'webp', encoder: 'libwebp', alpha: true },
  avif: { label: 'AVIF', ext: 'avif', encoder: 'libaom-av1', alpha: false },
};
const IMAGE_SIDES = [0, 3840, 2560, 1920, 1600, 1280, 1024, 800];
// What each filter needs from ffmpeg. A filter this ffmpeg does not have is not offered.
const FILTER_NEEDS = {
  score: ['libvmaf'],
  crop: ['crop', 'cropdetect'], turn: ['transpose', 'hflip', 'vflip'], deinterlace: ['bwdif'], denoise: ['hqdn3d'], sharpen: ['unsharp'],
  tonemap: ['zscale', 'tonemap', 'sidedata'], loudness: ['loudnorm'], burn: ['subtitles'], palette: ['palettegen', 'paletteuse'],
};

/** Filter names out of `ffmpeg -filters`. */
function parseFilters(text) {
  const out = new Set();
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/^\s*[TSC.]{2,3}\s+(\S+)\s+\S+->\S+/);
    if (m) out.add(m[1]);
  }
  return out;
}

/** Encoder names out of `ffmpeg -encoders`. */
function parseEncoders(text) {
  const out = new Set();
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/^\s*[VAS][A-Z.]{5}\s+(\S+)\s/);
    if (m && m[1] !== '=') out.add(m[1]);
  }
  return out;
}

/** Every hardware encoder this ffmpeg lists. Listed is not the same as working: each one gets a real test encode. */
function hardwareCandidates(listed) {
  return Object.values(HARDWARE).flat().filter((e) => listed.has(e));
}

/** A tiny real encode that only succeeds when the graphics card and driver are really there. */
function hardwareTestArgs(encoder) {
  return ['-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=640x360:r=30:d=0.3', '-frames:v', '5', '-pix_fmt', 'yuv420p', '-c:v', encoder, '-f', 'null', '-'];
}

/** The same test with the fuller settings for a size limit. Older NVIDIA cards refuse some of them, so they get the plain ones. */
function richTestArgs(encoder) {
  const a = hardwareTestArgs(encoder), i = a.indexOf('-c:v');
  a.splice(i + 2, 0, ...videoArgs(encoder, { speed: 'balanced' }, { kbps: 1000, rich: true }).slice(2));
  return a;
}

/** What this PC can really encode: per codec the software encoder and the first hardware encoder that passed its test. */
function buildCaps(listed, working = new Set(), filterNames = null, rich = new Set()) {
  const video = {};
  for (const codec of Object.keys(SOFTWARE)) {
    const software = listed.has(SOFTWARE[codec]) ? SOFTWARE[codec] : null;
    const hardware = (HARDWARE[codec] || []).find((e) => listed.has(e) && working.has(e)) || null;
    if (software || hardware) video[codec] = { software, hardware, ...(hardware && rich.has(hardware) ? { rich: true } : {}) };
  }
  const audio = {};
  for (const [codec, enc] of Object.entries(AUDIO_ENCODERS)) if (listed.has(enc)) audio[codec] = enc;
  const firstHw = Object.values(video).map((v) => v.hardware).find(Boolean) || null;
  const image = {};
  for (const [fmt, f] of Object.entries(IMAGE_FORMATS)) if (listed.has(f.encoder)) image[fmt] = f.encoder;
  // When the filter list could not be read, nothing is ruled out here: a missing filter then fails the run in ffmpeg's own words.
  const filters = {};
  for (const [k, need] of Object.entries(FILTER_NEEDS)) filters[k] = !filterNames || need.every((n) => filterNames.has(n));
  return { video, audio, image, filters, hardwareName: firstHw ? HW_FAMILY[firstHw.split('_')[1]] || null : null };
}

function encoderInfo(encoder) {
  const hw = /_(nvenc|qsv|amf)$/.exec(String(encoder || ''));
  if (hw) return { hardware: true, family: hw[1], label: `${HW_FAMILY[hw[1]]} (graphics card)` };
  return { hardware: false, family: 'software', label: `${SW_NAME[encoder] || encoder} (processor)` };
}

/** The encoder a job will use. Hardware is only used when asked for and when it passed its test. */
function chooseEncoder(codec, want, caps) {
  const c = caps && caps.video && caps.video[codec];
  if (!c) return null;
  if (want === 'hardware' && c.hardware) return c.hardware;
  return c.software || c.hardware;
}

const twoPassCapable = (encoder) => encoder === 'libx264' || encoder === 'libx265' || encoder === 'libvpx-vp9';

// ---------- containers ----------
const CONTAINERS = {
  mp4: { label: 'MP4', video: ['h264', 'hevc', 'av1'], audio: ['aac', 'mp3', 'opus'], copy: ['aac', 'mp3', 'ac3', 'eac3', 'opus', 'alac'] },
  mkv: { label: 'MKV', video: ['h264', 'hevc', 'av1', 'vp9'], audio: ['aac', 'opus', 'mp3'], copy: null },
  webm: { label: 'WebM', video: ['vp9', 'av1'], audio: ['opus'], copy: ['opus', 'vorbis'] },
  mov: { label: 'MOV', video: ['h264', 'hevc'], audio: ['aac'], copy: ['aac', 'alac', 'pcm_s16le', 'pcm_s24le', 'mp3'] },
};
const AUDIO_CONTAINER = { aac: 'm4a', mp3: 'mp3', opus: 'opus' };
const AUDIO_CONTAINER_LABEL = { m4a: 'M4A', mp3: 'MP3', opus: 'Opus' };

// ---------- quality ----------
// One quality number per codec, in the encoder's own scale (lower = better picture, bigger file).
const QUALITY = {
  h264: { min: 16, max: 34, def: 23 },
  hevc: { min: 18, max: 36, def: 26 },
  av1: { min: 22, max: 48, def: 32 },
  vp9: { min: 22, max: 48, def: 32 },
};
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

/** Carry a quality setting from one codec's scale to another's, keeping its place on the slider. */
function mapQuality(q, from, to) {
  const a = QUALITY[from], b = QUALITY[to];
  if (!a || !b) return b ? b.def : q;
  const t = (clamp(num(q, a.def), a.min, a.max) - a.min) / (a.max - a.min);
  return Math.round(b.min + t * (b.max - b.min));
}

const SPEEDS = ['fast', 'balanced', 'small'];
const X26X_PRESET = { fast: 'veryfast', balanced: 'medium', small: 'slow' };
const SVT_PRESET = { fast: '10', balanced: '8', small: '5' };
const SVT_RATE_PRESET = { fast: '9', balanced: '6', small: '5' }; // under a size limit AV1 gets more care: every bit counts there
const VPX_CPU = { fast: '5', balanced: '3', small: '2' };
const NVENC_PRESET = { fast: 'p2', balanced: 'p5', small: 'p7' };
const AMF_QUALITY = { fast: 'speed', balanced: 'balanced', small: 'quality' };

const HEIGHTS = [0, 2160, 1440, 1080, 720, 480, 360];
const FPS_CHOICES = [0, 60, 30, 25, 24];
const AUDIO_KBPS = [320, 256, 192, 160, 128, 96, 64, 48, 32];

// ---------- presets ----------
// `needs` is the video codec the preset cannot work without; a preset is only offered when this
// PC's ffmpeg has an encoder for it. Sizes are real megabytes (1 MB = 1024 x 1024 bytes).
const PRESETS = [
  { id: 'balanced', group: 'Quality', label: 'Balanced', hint: 'Clearly smaller, hard to tell apart. Plays everywhere.', needs: 'h264',
    opts: { video: { codec: 'h264', mode: 'quality', quality: 24, speed: 'balanced' }, audio: { codec: 'aac', kbps: 160 }, output: { container: 'mp4' } } },
  { id: 'chat', group: 'Quality', label: 'Small for chat', hint: 'Small and quick to send. Soft on fine detail.', needs: 'h264',
    opts: { video: { codec: 'h264', mode: 'quality', quality: 28, speed: 'balanced' }, audio: { codec: 'aac', kbps: 96 }, output: { container: 'mp4' } } },
  { id: 'gentle', group: 'Quality', label: 'Near original', hint: 'Looks the same. Saves the least.', needs: 'h264',
    opts: { video: { codec: 'h264', mode: 'quality', quality: 18, speed: 'balanced' }, audio: { codec: 'aac', kbps: 192 }, output: { container: 'mp4' } } },
  { id: 'fast-1080p', group: 'Quality', label: 'Quick, 1080p', hint: 'The fastest one. Good for a first try.', needs: 'h264',
    opts: { video: { codec: 'h264', mode: 'quality', quality: 23, speed: 'fast', height: 1080, encoder: 'hardware' }, audio: { codec: 'aac', kbps: 160 }, output: { container: 'mp4' } } },
  { id: 'web-small', group: 'Quality', label: 'For a web page', hint: '720p. Starts playing fast.', needs: 'h264',
    opts: { video: { codec: 'h264', mode: 'quality', quality: 27, speed: 'balanced', height: 720, fps: 30 }, audio: { codec: 'aac', kbps: 96 }, output: { container: 'mp4' } } },
  // Discord's own help page and developer docs: 20 MB for everyone since August 2026 (it was 10), 50 MB with Nitro Basic.
  // The ids of the older presets stay, so a saved choice keeps working.
  { id: 'discord-20', group: 'Size limit', label: 'Discord 20 MB', hint: "Fits under Discord's free limit. Checked after.", needs: 'h264',
    opts: { video: { codec: 'h264', mode: 'size', targetMB: 20, speed: 'balanced' }, audio: { codec: 'aac', kbps: 128 }, output: { container: 'mp4' } } },
  { id: 'discord-10', group: 'Size limit', label: 'Under 10 MB', hint: "Discord's old free limit. Good for other chats and mail.", needs: 'h264',
    opts: { video: { codec: 'h264', mode: 'size', targetMB: 10, speed: 'balanced' }, audio: { codec: 'aac', kbps: 96 }, output: { container: 'mp4' } } },
  { id: 'discord-25', group: 'Size limit', label: 'Under 25 MB', hint: 'Too big for free Discord. Checked after.', needs: 'h264',
    opts: { video: { codec: 'h264', mode: 'size', targetMB: 25, speed: 'balanced' }, audio: { codec: 'aac', kbps: 128 }, output: { container: 'mp4' } } },
  { id: 'discord-50', group: 'Size limit', label: 'Discord 50 MB', hint: 'Fits under the Nitro Basic limit. Checked after.', needs: 'h264',
    opts: { video: { codec: 'h264', mode: 'size', targetMB: 50, speed: 'balanced' }, audio: { codec: 'aac', kbps: 128 }, output: { container: 'mp4' } } },
  { id: 'archive-hevc', group: 'Keep', label: 'Best for keeping', hint: 'Best picture per megabyte for keeping. Slow. Sound is copied as it is.', needs: 'hevc',
    opts: { video: { codec: 'hevc', mode: 'quality', quality: 23, speed: 'small' }, audio: { codec: 'copy', track: 'all' }, output: { container: 'mkv' } } },
  { id: 'av1-small', group: 'Keep', label: 'Smallest video', hint: 'Very small files. Old phones and TVs may not play it.', needs: 'av1',
    opts: { video: { codec: 'av1', mode: 'quality', quality: 34, speed: 'balanced' }, audio: { codec: 'opus', kbps: 96 }, output: { container: 'mp4' } } },
  { id: 'audio-only', group: 'Keep', label: 'Sound only', hint: 'Drops the picture and keeps the sound.', needs: null,
    opts: { video: { codec: 'none' }, audio: { codec: 'aac', kbps: 160 }, output: { container: 'm4a' } } },
  { id: 'same-format', group: 'Pictures', kind: 'image', label: 'Same format, smaller', hint: 'Keeps the file type and saves it again lighter.', needsImage: null,
    opts: { image: { format: 'same', quality: 78, maxSide: 0, palette: false } } },
  { id: 'photo-web', group: 'Pictures', kind: 'image', label: 'Photo for the web', hint: 'JPEG, 1920 on the long side. Opens anywhere.', needsImage: 'jpeg',
    opts: { image: { format: 'jpeg', quality: 80, maxSide: 1920, palette: false } } },
  { id: 'webp-small', group: 'Pictures', kind: 'image', label: 'Small picture', hint: 'Smaller than JPEG at the same look. Keeps see-through parts.', needsImage: 'webp',
    opts: { image: { format: 'webp', quality: 78, maxSide: 0, palette: false } } },
  { id: 'avif-smallest', group: 'Pictures', kind: 'image', label: 'Smallest picture', hint: 'The smallest files. Old apps may not open it.', needsImage: 'avif',
    opts: { image: { format: 'avif', quality: 60, maxSide: 0, palette: false } } },
  { id: 'png-colours', group: 'Pictures', kind: 'image', label: 'Screenshot or drawing', hint: 'Fewer colours, stays sharp.', needsImage: 'png',
    opts: { image: { format: 'png', quality: 80, maxSide: 0, palette: true } } },
];
const DEFAULT_PRESET = 'balanced';

function availablePresets(caps) {
  return PRESETS.filter((p) => {
    if (p.kind === 'image') { const img = (caps && caps.image) || {}; return p.needsImage ? !!img[p.needsImage] : Object.keys(img).length > 0; }
    if (p.needs && !(caps && caps.video && caps.video[p.needs])) return false;
    const a = p.opts.audio && p.opts.audio.codec;
    return !a || a === 'copy' || a === 'none' || !!(caps && caps.audio && caps.audio[a]);
  }).map(({ id, group, label, hint, opts, kind }) => (kind ? { id, group, label, hint, opts, kind } : { id, group, label, hint, opts }));
}
const presetById = (id) => PRESETS.find((p) => p.id === id) || null;

// ---------- probe ----------
function parseFps(r) {
  const m = String(r || '').match(/^(\d+(?:\.\d+)?)(?:\/(\d+(?:\.\d+)?))?$/);
  if (!m) return 0;
  const v = m[2] ? Number(m[1]) / Number(m[2]) : Number(m[1]);
  return Number.isFinite(v) && v > 0 && v < 1000 ? Math.round(v * 1000) / 1000 : 0;
}

/** ffprobe `-show_format -show_streams -of json` into the facts the page shows. Missing values stay null; nothing is guessed. */
function parseProbe(json, { bytes = null, image = false } = {}) {
  let j = json;
  if (typeof json === 'string') { try { j = JSON.parse(json); } catch { j = null; } }
  if (!j || !j.format) return null;
  const streams = Array.isArray(j.streams) ? j.streams : [];
  const f = j.format;
  const v = streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  const duration = num(f.duration, 0) || (v ? num(v.duration, 0) : 0);
  const size = num(f.size, 0) || num(bytes, 0) || null;
  const bitrate = num(f.bit_rate, 0) || (size && duration ? Math.round(size * 8 / duration) : 0) || null;
  let video = null;
  if (v) {
    const rot = (v.side_data_list || []).map((d) => num(d.rotation, 0)).find((r) => r) || num(v.tags && v.tags.rotate, 0);
    const turned = Math.abs(rot) % 180 === 90;
    const w = num(v.width, 0), h = num(v.height, 0);
    video = {
      codec: v.codec_name || null, profile: v.profile || null,
      width: turned ? h : w, height: turned ? w : h,
      fps: parseFps(v.avg_frame_rate) || parseFps(v.r_frame_rate) || null,
      bitrate: num(v.bit_rate, 0) || null, pixFmt: v.pix_fmt || null,
      ...X.parseColour(v),
      interlaced: ['tt', 'bb', 'tb', 'bt'].includes(v.field_order),
    };
  }
  if (image) {
    if (!video || !video.width || !video.height) return null;
    return { kind: 'image', container: String(f.format_name || '').split(',')[0] || null, containerLong: f.format_long_name || null, duration: null, bitrate: null, size, video, audio: [], subtitles: 0, subs: [] };
  }
  const audio = streams.filter((s) => s.codec_type === 'audio').map((s, i) => ({
    index: i, codec: s.codec_name || null, channels: num(s.channels, 0) || null, layout: s.channel_layout || null,
    sampleRate: num(s.sample_rate, 0) || null, bitrate: num(s.bit_rate, 0) || null,
    language: (s.tags && s.tags.language && s.tags.language !== 'und') ? s.tags.language : null, title: (s.tags && s.tags.title) || null,
  }));
  if (!video && !audio.length) return null;
  const names = String(f.format_name || '').split(',');
  return {
    kind: video ? 'video' : 'audio',
    container: names[0] || null, containerLong: f.format_long_name || null,
    duration: duration || null, bitrate, size, video, audio,
    subtitles: streams.filter((s) => s.codec_type === 'subtitle').length,
    subs: X.parseSubs(streams),
    location: locationKeys(f, streams),
  };
}

/** The tags of a file that say where it was filmed: { key, stream } for each one. Phones write these. */
function locationKeys(format, streams = []) {
  const keys = (tags) => Object.keys(tags || {}).filter((k) => /location|gps|geotag/i.test(k));
  return [...keys(format && format.tags).map((key) => ({ key, stream: false })), ...[...new Set(streams.flatMap((s) => keys(s.tags)))].map((key) => ({ key, stream: true }))];
}

// ---------- size maths ----------
/** Whole percent saved. A file that still has bytes in it is never called 100% smaller. */
const savedPct = (inBytes, outBytes) => (inBytes > 0 ? Math.min(outBytes > 0 ? 99 : 100, Math.round((1 - outBytes / inBytes) * 100)) : 0);
const targetBytes = (mb) => Math.round(num(mb, 0) * MB);

/**
 * Even pixel size with the short side held to `limit`. Never scales up. The encoders here all
 * store colour at half size, so an odd width or height (common in screen recordings and crops)
 * cannot be encoded: one row or column of pixels is cut off instead, and `trimmed` says so.
 */
function scaledSize(width, height, limit) {
  const w = Math.round(num(width, 0)), h = Math.round(num(height, 0));
  if (!w || !h) return null;
  const short = Math.min(w, h);
  if (!limit || short <= limit) {
    const ew = Math.max(2, w - (w % 2)), eh = Math.max(2, h - (h % 2));
    return { width: ew, height: eh, scaled: false, trimmed: ew !== w || eh !== h };
  }
  const k = limit / short;
  const even = (n) => Math.max(2, Math.round(n / 2) * 2);
  return { width: even(w * k), height: even(h * k), scaled: true, trimmed: false };
}

// The lowest video bitrate (kbps, H.264 at 30 fps) at which each short side still looks acceptable.
const LADDER = [[2160, 12000], [1440, 6000], [1080, 2500], [720, 1200], [480, 500], [360, 250], [240, 0]];
const EFFICIENCY = { h264: 1, hevc: 0.65, vp9: 0.7, av1: 0.55 };
const CONTAINER_MARGIN = 0.97; // room for the container and for the encoder missing its bitrate a little
// The next numbers (this share, boxKbps, the picture sizes in SIZE_STEPS and the graphics card settings marked rich)
// come from Video Shrink, https://github.com/KingMrock/video-shrink, MIT, Copyright (c) 2026 KingMrock.
const FILL = 0.985; // the share of a size limit that is planned for; what the MP4 itself needs is taken off apart

/** Kilobits a second an MP4 spends on its own lists: about 14 bytes a picture, 470 bytes a second of sound, and 6 KB once. */
const boxKbps = (duration, fps, hasAudio) => (6000 / duration + (num(fps) || 30) * 14 + (hasAudio ? 470 : 0)) * 8 / 1000;

// How big the picture can stay is measured on the file, not guessed from its pixels: short pieces are
// encoded at a rough quality (DEMAND_CRF) and weighed. When that rough copy would use no more than
// DEMAND_SHARE of the video bitrate there is, the size is kept. A screen recording or a calm talk
// passes at full size with very little; a wild game does not, and falls apart if it is kept too big.
// When the next size up is a close call (its rough copy needs between DEMAND_SHARE and DEMAND_CLOSE), both are
// tried on the short pieces with the real encoder and bitrate and the one that scores closer to the original wins.
// The numbers come from scripts/shrink-bench.cjs.
const DEMAND_CRF = 36, DEMAND_SHARE = 0.6, DEMAND_CLOSE = 1;
const SIZE_STEPS = [2160, 1440, 1080, 900, 720, 540, 480, 360, 240];
const HALVE_AT = 360; // a 50 or 60 fps picture only loses every second frame when it would end up this small

/** The sizes (short side) a picture can take, biggest first: its own size, or the user's limit, then every step below. */
function sizeSteps(short, maxHeight = 0) {
  const top = maxHeight && maxHeight < short ? maxHeight : short;
  return [top, ...SIZE_STEPS.filter((h) => h < top)];
}

/**
 * The biggest size whose measured demand fits the bitrate. `demand` is { shortSide: kbps } as H.264.
 * A size that was not measured is worked out from the nearest bigger one, and `missing` names the first
 * of those, so the caller can go and measure it.
 */
function pickSize({ demand, steps, videoKbps, codec = 'h264', rate = 1 }) {
  const room = videoKbps * DEMAND_SHARE / (EFFICIENCY[codec] || 1);
  let known = null, missing = null, above = null;
  for (const side of steps) {
    let d = demand[side];
    if (!(d > 0)) {
      if (missing == null) missing = side;
      if (!known) continue;
      d = known.kbps * (side / known.side) ** 1.8;
    } else known = { side, kbps: d };
    if (d * rate <= room) return { side, missing, close: above && above.kbps * rate <= room * DEMAND_CLOSE / DEMAND_SHARE ? above.side : null };
    above = { side, kbps: d };
  }
  return { side: steps[steps.length - 1], missing, close: null };
}

/**
 * Bitrates for a size limit. The sound gives way first (never more than 15% of the budget),
 * then the picture gets smaller, so a long video still lands under the limit and stays watchable.
 */
function planTargetSize({ bytes, duration, audioKbps = 0, hasAudio = true, width = 0, height = 0, fps = 0, codec = 'h264', maxHeight = 0, sourceKbps = 0, demand = null, settled = null, tryWith = '', fixedFps = false }) {
  const d = num(duration, 0);
  if (!(bytes > 0) || !(d > 0)) return null;
  // A limit above what the file already uses is not a reason to spend more: the budget stops at
  // the source's own bitrate, so a file that is already under the limit never comes out bigger.
  const room = bytes * 8 / d / 1000;
  const capped = sourceKbps > 0 && sourceKbps < room;
  const total = capped ? sourceKbps * CONTAINER_MARGIN : Math.max(0, room * FILL - boxKbps(d, fps, hasAudio && audioKbps > 0));
  let audio = 0;
  if (hasAudio && audioKbps > 0) {
    const cap = total * (capped ? 0.25 : 0.15);
    audio = audioKbps <= cap ? audioKbps : (AUDIO_KBPS.find((k) => k <= cap) || 32);
    audio = Math.min(audio, audioKbps);
  }
  let videoKbps = Math.floor(total - audio);
  const feasible = capped || videoKbps >= 80;
  if (videoKbps < 40) videoKbps = 40;
  const short = Math.min(num(width, 0), num(height, 0));
  const eff = EFFICIENCY[codec] || 1;
  const scale = fps > 45 ? 1.4 : 1;
  let limit = 0, outFps = 0, missing = null, tie = null;
  // A capped plan spends what the source already spends at its own size, so the picture is not made smaller.
  if (short && capped) limit = maxHeight && maxHeight < short ? maxHeight : 0;
  else if (short && demand) {
    const steps = sizeSteps(short, maxHeight), of = { demand, steps, videoKbps, codec };
    let p = pickSize(of);
    missing = p.missing;
    if (!fixedFps && fps >= 48 && p.side <= HALVE_AT && p.side < steps[0]) { p = pickSize({ ...of, rate: 0.66 }); outFps = Math.round(fps / 2 * 1000) / 1000; }
    else if (p.close && missing == null) {
      const key = `${tryWith || codec}:${p.side}:${p.close}:${Math.round(videoKbps / 20)}`;
      if (settled && settled[key]) p.side = settled[key]; else tie = { key, sizes: [p.side, p.close], kbps: videoKbps };
    }
    limit = p.side < short ? p.side : 0;
  } else if (short) {
    const want = LADDER.find(([, need]) => videoKbps >= need * eff * scale)[0];
    const cap = Math.min(short, maxHeight || Infinity);
    limit = want < cap ? want : (maxHeight && maxHeight < short ? maxHeight : 0);
  }
  return { videoKbps, audioKbps: audio, totalKbps: Math.floor(total), height: limit, fps: outFps || (!demand && !fixedFps && limit && limit <= 480 && fps > 31 ? 30 : 0), feasible, capped, missing, tie };
}

/**
 * The sound bitrate for a sound-only copy that has to fit a size limit: the chosen bitrate when
 * it fits, otherwise the highest step that does. `feasible` is false when even the lowest step is too much.
 */
function planAudioTarget({ bytes, duration, audioKbps }) {
  const d = num(duration, 0);
  if (!(bytes > 0) || !(d > 0)) return null;
  const room = (bytes * 8 / d / 1000) * CONTAINER_MARGIN;
  const low = AUDIO_KBPS[AUDIO_KBPS.length - 1];
  if (audioKbps <= room) return { audioKbps, lowered: false, feasible: true };
  const fit = AUDIO_KBPS.find((k) => k <= room && k <= audioKbps);
  return { audioKbps: fit || Math.min(low, audioKbps), lowered: true, feasible: !!fit };
}

/** After a file came out over its limit: the next video bitrate to try, always at least 5% lower. */
function retryVideoKbps({ videoKbps, actualBytes, bytes, audioKbps = 0, duration }) {
  const audioBytes = audioKbps * 1000 / 8 * duration;
  const got = Math.max(1, actualBytes - audioBytes);
  const want = Math.max(1, bytes * CONTAINER_MARGIN - audioBytes);
  return Math.max(30, Math.floor(videoKbps * Math.min(0.95, want / got)));
}

/**
 * After a copy came out over its size limit: what the next try changes. The bitrate is cut by the
 * measured overshoot (video bytes wanted over video bytes got, with a little extra room), never by
 * less than 5%. Some encoders cannot go as low as they are told (a graphics card encoder on very
 * busy pictures, like noise, film grain or confetti, keeps its size whatever bitrate it is given),
 * so when the size barely moved, or the overshoot is large, the try also switches to the processor
 * encoder (which keeps to its bitrate). From the third try on, or when the size is stuck or more than
 * 1.6 times over, the picture is also made one step smaller and held to 30 fps.
 * `prev` is the try before this one ({ kbps, bytes }), or null on the first retry.
 */
function fitStep({ plan, kbps, actualBytes, goal, prev = null, caps = null }) {
  const d = num(plan.duration, 0);
  const audioBytes = num(plan.audioKbps) * 1000 / 8 * d;
  const got = Math.max(1, actualBytes - audioBytes);
  // The processor lands close to what a measured try predicts, so little is given away; a graphics card needs more room.
  const exact = !plan.hardware;
  const want = Math.max(1, goal * (exact ? 0.975 : CONTAINER_MARGIN * 0.98) - audioBytes);
  const ratio = want / got;
  const changed = [];
  let next = plan;
  // The size barely moved for a real cut in bitrate: the encoder is at its floor.
  const stuck = !!(prev && prev.kbps > kbps && prev.bytes > 0 && (1 - actualBytes / prev.bytes) < (1 - kbps / prev.kbps) * 0.5);
  const far = ratio < 0.85;
  let nextKbps = Math.max(30, Math.floor(kbps * Math.min(exact ? 0.98 : 0.95, ratio)));
  if (plan.hardware && (stuck || far)) {
    const codec = plan.opts && plan.opts.video ? plan.opts.video.codec : 'h264';
    const sw = caps && caps.video && caps.video[codec] && caps.video[codec].software;
    if (sw) {
      const info = encoderInfo(sw);
      next = { ...next, encoder: sw, encoderLabel: info.label, hardware: false, passes: twoPassCapable(sw) ? 2 : 1 };
      // The processor keeps to the bitrate it is given, so it starts again from the planned one.
      nextKbps = Math.max(30, Math.floor(Math.min(plan.videoKbps || kbps, kbps / Math.max(ratio, 0.05)) * 0.97));
      changed.push('encoder');
    }
  }
  // A new encoder gets one clean try at the same picture first; otherwise the picture gives way.
  if (plan.hasVideo && !changed.includes('encoder') && (stuck || ratio < 0.6 || (prev && (!exact || ratio < 0.9)))) {
    const base = plan.scale || (plan.cut ? { width: plan.cut.width, height: plan.cut.height } : { width: plan.srcWidth, height: plan.srcHeight });
    const short = Math.min(num(base.width), num(base.height));
    const step = LADDER.map(([h]) => h).find((h) => h < short && h >= 240);
    if (short && step) {
      const size = scaledSize(base.width, base.height, step);
      const f = (plan.opts && plan.opts.filters) || {};
      const end = X.turnedSize(size.width, size.height, f.rotate);
      next = { ...next, scale: { width: size.width, height: size.height }, scaled: true, width: end.width, height: end.height };
      changed.push('size');
      // A smaller picture is easier to keep to a bitrate, so the bitrate is not also cut by the whole overshoot.
      nextKbps = Math.max(30, Math.floor(kbps * Math.min(0.95, Math.max(ratio, 0.8))));
    }
    if (num(plan.fps) > 31 && !(plan.setFps && plan.setFps <= 30)) { next = { ...next, setFps: 30, fps: 30 }; changed.push('fps'); }
  }
  return { plan: next, kbps: nextKbps, changed, ratio, stuck };
}

/**
 * After a copy came out well under its limit: the bitrate that would use the room that is left, or null when
 * another try is not worth it. Only the share of the limit the picture got counts. A copy that used less
 * than a third of it is a picture that needs no more (a still page), so it is left alone.
 */
function fillKbps({ plan, kbps, actualBytes, goal }) {
  const audioBytes = num(plan.audioKbps) * 1000 / 8 * num(plan.duration);
  const got = actualBytes - audioBytes, want = goal * 0.975 - audioBytes;
  if (!(kbps > 0) || !(got > 0) || actualBytes > goal * 0.93 || actualBytes < goal * 0.33) return null;
  return Math.floor(kbps * Math.min(2.5, want / got));
}

/** Plain words for what a retry changed, finishing "so it is being made again ...". */
function fitNote(changed = []) {
  const parts = [];
  if (changed.includes('encoder')) parts.push('on the processor, which keeps to the size better');
  if (changed.includes('size')) parts.push('one step smaller in picture size');
  if (changed.includes('fps')) parts.push('at 30 frames a second');
  return parts.length ? parts.join(', ') : 'a little smaller';
}

const bitrateBytes = (videoKbps, audioKbps, duration) => Math.round((num(videoKbps) + num(audioKbps)) * 1000 / 8 * num(duration) * 1.01);

// ---------- options ----------
function defaultOptions() {
  return {
    preset: DEFAULT_PRESET,
    video: { codec: 'h264', encoder: 'software', mode: 'quality', quality: 24, targetMB: 25, kbps: 2500, twoPass: true, height: 0, fps: 0, speed: 'balanced', hdr: 'sdr' },
    audio: { codec: 'aac', kbps: 160, track: 'first', mixdown: 'source', normalize: false },
    filters: X.defaultFilters(),
    subs: { mode: 'keep', track: 0 },
    image: X.defaultImage(),
    trim: { start: 0, end: 0 },
    output: { container: 'mp4', dir: '', name: '', skipBigger: true, location: 'drop' },
  };
}

/** A preset laid over the defaults. Trim, folder and name are the user's own and are kept. */
function applyPreset(id, current = null) {
  const p = presetById(id) || presetById(DEFAULT_PRESET);
  const d = defaultOptions();
  const cur = current || d;
  const own = {
    // Crop and turn belong to the file, the other filters and the subtitle choice to the user: a preset leaves them alone unless it sets them.
    filters: { ...d.filters, ...(cur.filters || {}), ...(p.opts.filters || {}) },
    subs: { ...d.subs, ...(cur.subs || {}), ...(p.opts.subs || {}) },
    trim: { ...d.trim, ...(cur.trim || {}) },
  };
  // A picture preset only sets how pictures are saved. The video and sound settings stay as they are.
  if (p.kind === 'image') return { ...d, ...cur, ...own, image: { ...d.image, ...(p.opts.image || {}), preset: p.id }, output: { ...d.output, ...(cur.output || {}) } };
  return {
    preset: p.id,
    video: { ...d.video, ...(p.opts.video || {}) },
    audio: { ...d.audio, ...(p.opts.audio || {}) },
    ...own,
    image: { ...d.image, ...(cur.image || {}) },
    output: { ...d.output, dir: (cur.output && cur.output.dir) || '', name: (cur.output && cur.output.name) || '', skipBigger: !(cur.output && cur.output.skipBigger === false), location: cur.output && cur.output.location === 'keep' ? 'keep' : 'drop', ...(p.opts.output || {}) },
  };
}

/**
 * Make any options object safe and possible on this PC for this source. Returns the fixed options
 * and one plain sentence for every change that was made, so the page can say what happened.
 */
function normalizeOptions(raw, caps, probe = null) {
  const d = defaultOptions();
  const r = raw && typeof raw === 'object' ? raw : {};
  const notes = [];
  const o = {
    preset: typeof r.preset === 'string' ? r.preset.slice(0, 60) : '',
    video: { ...d.video, ...(r.video || {}) },
    audio: { ...d.audio, ...(r.audio || {}) },
    trim: { ...d.trim, ...(r.trim || {}) },
    output: { ...d.output, ...(r.output || {}) },
  };
  const nf = X.normalizeFilters(r.filters, caps);
  o.filters = nf.filters;
  o.subs = { mode: X.SUB_MODES.includes(r.subs && r.subs.mode) ? r.subs.mode : d.subs.mode, track: Math.max(0, Math.floor(num(r.subs && r.subs.track, 0))) };
  o.image = X.normalizeImage(r.image, IMAGE_SIDES);
  o.output.skipBigger = o.output.skipBigger !== false;
  o.output.location = o.output.location === 'keep' ? 'keep' : 'drop';
  const v = o.video, a = o.audio;
  const srcVideo = probe ? !!probe.video : true;
  const srcAudio = probe ? probe.audio.length > 0 : true;

  // Picture
  if (!srcVideo && v.codec !== 'none') v.codec = 'none';
  if (v.codec !== 'none') {
    const have = Object.keys((caps && caps.video) || {});
    if (!have.includes(v.codec)) {
      const next = have.includes('h264') ? 'h264' : have[0];
      if (!next) return { ok: false, error: 'This ffmpeg has no video encoder LimeSauce can use.' };
      notes.push(`${CODEC_LABEL[v.codec] || 'That codec'} is not on this PC, so ${CODEC_LABEL[next]} is used.`);
      v.quality = mapQuality(v.quality, v.codec, next); v.codec = next;
    }
  }
  v.encoder = v.encoder === 'hardware' ? 'hardware' : 'software';
  v.mode = ['quality', 'size', 'bitrate'].includes(v.mode) ? v.mode : 'quality';
  v.speed = SPEEDS.includes(v.speed) ? v.speed : 'balanced';
  v.height = HEIGHTS.includes(Number(v.height)) ? Number(v.height) : 0;
  v.fps = FPS_CHOICES.includes(Number(v.fps)) ? Number(v.fps) : 0;
  v.targetMB = clamp(num(v.targetMB, 25), 1, 100000);
  v.kbps = Math.round(clamp(num(v.kbps, 2500), 50, 200000));
  v.twoPass = v.twoPass !== false;
  v.hdr = v.hdr === 'keep' ? 'keep' : 'sdr';
  // Filters work on the picture. With no picture in the copy there is nothing for them to do.
  if (v.codec === 'none') o.filters = X.defaultFilters(); else notes.push(...nf.notes);
  if (v.codec !== 'none') { const q = QUALITY[v.codec]; v.quality = Math.round(clamp(num(v.quality, q.def), q.min, q.max)); }

  // Sound
  if (!['aac', 'opus', 'mp3', 'copy', 'none'].includes(a.codec)) a.codec = 'aac';
  if (!srcAudio) a.codec = 'none';
  a.mixdown = X.MIXDOWNS.includes(a.mixdown) ? a.mixdown : 'source';
  a.normalize = a.normalize === true;
  a.kbps = Math.round(clamp(num(a.kbps, 160), 16, 512));
  const tracks = probe ? probe.audio.length : 1;
  if (a.track !== 'all' && a.track !== 'first') { const n = Math.floor(num(a.track, 0)); a.track = n >= 0 && n < tracks ? n : 'first'; }
  if (v.codec === 'none' && a.codec === 'none') return { ok: false, error: srcAudio ? 'Nothing would be left. Keep the picture or the sound.' : 'This file has no picture and no sound to keep.' };

  // Container
  if (v.codec === 'none') {
    if (a.codec === 'copy') { a.codec = 'aac'; notes.push('Audio only files are made fresh, so the sound is saved as AAC.'); }
    if (!(caps && caps.audio && caps.audio[a.codec])) { const alt = Object.keys((caps && caps.audio) || {})[0]; if (!alt) return { ok: false, error: 'This ffmpeg has no audio encoder LimeSauce can use.' }; a.codec = alt; }
    o.output.container = AUDIO_CONTAINER[a.codec];
    if (a.track === 'all') a.track = 'first';
  } else {
    if (!CONTAINERS[o.output.container]) o.output.container = 'mp4';
    let c = CONTAINERS[o.output.container];
    if (!c.video.includes(v.codec)) {
      const to = v.codec === 'vp9' ? 'webm' : 'mp4';
      notes.push(`${c.label} cannot hold ${CODEC_LABEL[v.codec]}, so the file is saved as ${CONTAINERS[to].label}.`);
      o.output.container = to; c = CONTAINERS[to];
    }
    if (a.codec === 'copy') {
      // Every track that would be copied has to fit the file type, not only the first one.
      const picked = !probe ? [] : a.track === 'all' ? probe.audio : [probe.audio[a.track === 'first' ? 0 : a.track]].filter(Boolean);
      const misfit = c.copy ? picked.find((t) => t.codec && !c.copy.includes(t.codec)) : null;
      const src = misfit ? misfit.codec : null;
      if (misfit) {
        const to = c.audio.find((x) => caps && caps.audio && caps.audio[x]) || 'aac';
        notes.push(`${c.label} cannot hold this file's ${src} sound as it is, so it is saved as ${to.toUpperCase()}.`);
        a.codec = to;
      }
    } else if (a.codec !== 'none') {
      if (!c.audio.includes(a.codec) || !(caps && caps.audio && caps.audio[a.codec])) {
        const to = c.audio.find((x) => caps && caps.audio && caps.audio[x]);
        if (!to) return { ok: false, error: 'This ffmpeg has no audio encoder that fits this file type.' };
        if (c.audio.includes(a.codec) === false) notes.push(`${c.label} needs ${to.toUpperCase()} sound, so that is used.`);
        a.codec = to;
      }
    }
  }

  // Mixdown and loudness
  if (a.codec === 'none') { a.mixdown = 'source'; a.normalize = false; }
  if (a.normalize && caps && caps.filters && caps.filters.loudness === false) { a.normalize = false; notes.push('This ffmpeg cannot even out the loudness, so that is left off.'); }
  if (probe && a.mixdown !== 'source') {
    // Fewer channels only: a mono file is never spread to stereo, that would save nothing.
    const picked = a.track === 'all' ? probe.audio : [probe.audio[a.track === 'first' ? 0 : a.track]].filter(Boolean);
    const most = Math.max(0, ...picked.map((t) => t.channels || 0));
    if (most && most <= (a.mixdown === 'mono' ? 1 : 2)) a.mixdown = 'source';
  }
  if (a.codec === 'copy' && (a.normalize || a.mixdown !== 'source')) {
    const to = v.codec === 'none' ? null : CONTAINERS[o.output.container].audio.find((x) => caps && caps.audio && caps.audio[x]);
    if (to) { a.codec = to; notes.push(`Changing the sound means it has to be made fresh, so it is saved as ${to.toUpperCase()}.`); }
    else { a.mixdown = 'source'; a.normalize = false; }
  }

  // Trim
  const dur = probe && probe.duration ? probe.duration : 0;
  let s = Math.max(0, num(o.trim.start, 0)), e = Math.max(0, num(o.trim.end, 0));
  if (dur) { s = Math.min(s, Math.max(0, dur - 0.1)); if (e > dur) e = 0; }
  if (e && e <= s + 0.05) e = 0;
  o.trim = { start: Math.round(s * 1000) / 1000, end: Math.round(e * 1000) / 1000 };
  // Copied sound can only be cut where the file allows, which leaves sound before the first picture.
  // A cut from the middle therefore makes the sound fresh, so picture and sound start together.
  if (o.trim.start > 0 && a.codec === 'copy' && v.codec !== 'none') {
    const to = CONTAINERS[o.output.container].audio.find((x) => caps && caps.audio && caps.audio[x]);
    if (to) { a.codec = to; notes.push(`A trimmed copy needs its sound made fresh so it starts with the picture, so it is saved as ${to.toUpperCase()}.`); }
  }

  o.output.dir = typeof o.output.dir === 'string' ? o.output.dir : '';
  o.output.name = typeof o.output.name === 'string' ? o.output.name : '';
  return { ok: true, opts: o, notes };
}

/** Seconds of the source that will really be encoded. */
function trimmedDuration(probe, trim) {
  const dur = probe && probe.duration ? probe.duration : 0;
  const s = trim ? num(trim.start, 0) : 0, e = trim ? num(trim.end, 0) : 0;
  if (!dur) return e > s ? e - s : 0;
  return Math.max(0, (e > s ? Math.min(e, dur) : dur) - Math.min(s, dur));
}

// ---------- names ----------
function cleanName(s) { return String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim().slice(0, 120); }

/** Output file name: the user's own name when given, otherwise "<source> <date>-small". The extension always follows the container. */
function outName(input, { container = 'mp4', name = '' } = {}, now = new Date()) {
  const ext = container;
  const own = cleanName(String(name || '').replace(/\.[A-Za-z0-9]{2,5}$/, '')).replace(/^[. ]+/, '');
  if (own) return `${own}.${ext}`;
  const base = safeStem(path.basename(String(input || '')).replace(/\.[^.]+$/, ''), 'clip');
  const stamp = timeName(now);
  return `${base} ${stamp}-small.${ext}`;
}

/** Never write over a file that is already there: "name (2).mp4", "name (3).mp4"... */
function uniquePath(dir, name, exists) {
  const ext = path.extname(name), stem = name.slice(0, name.length - ext.length);
  let out = path.join(dir, name);
  for (let i = 2; exists(out) && i < 1000; i++) out = path.join(dir, `${stem} (${i})${ext}`);
  return out;
}

// ---------- ffmpeg arguments ----------
function videoArgs(encoder, v, { kbps = 0, pass = 0, passlog = 'ffmpeg2pass', container = 'mp4', hdr = null, rich = false } = {}) {
  const keep = !!(hdr && hdr.keep);
  const fam = encoderInfo(encoder).family;
  const out = ['-c:v', encoder];
  const rate = kbps > 0;
  const k = `${Math.round(kbps)}k`;
  const tight = [`-maxrate`, `${Math.round(kbps * 1.1)}k`, '-bufsize', `${Math.round(kbps * 2)}k`];
  if (encoder === 'libx264') {
    out.push('-preset', X26X_PRESET[v.speed], '-pix_fmt', 'yuv420p');
    // Without a peak limit a grainy talking head came out at up to eleven times the bitrate it was given.
    const peaks = ['-maxrate', `${kbps * 2}k`, '-bufsize', `${kbps * 4}k`];
    // Under a size limit: bits go to dark, flat places first and less is spent on keeping grain, which measured better than the plain settings or level with them on the test clips.
    if (rate) { out.push('-aq-mode', '3', '-aq-strength', '0.7', '-psy-rd', '0.7:0', '-deblock', '-1:-1', '-b:v', k); if (pass) out.push(...peaks, '-pass', String(pass), '-passlogfile', passlog); else out.push(...tight); }
    else out.push('-crf', String(v.quality));
  } else if (encoder === 'libx265') {
    const params = ['log-level=error'];
    out.push('-preset', X26X_PRESET[v.speed], '-pix_fmt', 'yuv420p');
    if (rate) { out.push('-b:v', k); if (pass) params.push(`pass=${pass}`, `stats=${passlog}.x265`); }
    else out.push('-crf', String(v.quality));
    if (keep) {
      // HDR10 is more than 10 bits: the player also needs to be told how bright the video was made.
      params.push('hdr-opt=1', 'repeat-headers=1');
      if (hdr.master) params.push(`master-display=${X.x265Master(hdr.master)}`);
      if (hdr.cll) params.push(`max-cll=${hdr.cll.max},${hdr.cll.avg}`);
    }
    out.push('-x265-params', params.join(':'));
  } else if (encoder === 'libsvtav1') {
    out.push('-preset', (rate ? SVT_RATE_PRESET : SVT_PRESET)[v.speed], '-pix_fmt', 'yuv420p', '-svtav1-params', 'lp=0');
    if (rate) out.push('-b:v', k); else out.push('-crf', String(v.quality));
  } else if (encoder === 'libvpx-vp9') {
    out.push('-deadline', 'good', '-cpu-used', VPX_CPU[v.speed], '-row-mt', '1', '-pix_fmt', 'yuv420p');
    if (rate) { out.push('-b:v', k); if (pass) out.push('-pass', String(pass), '-passlogfile', passlog); }
    else out.push('-crf', String(v.quality), '-b:v', '0');
  } else if (fam === 'nvenc') {
    out.push('-preset', NVENC_PRESET[v.speed], '-pix_fmt', 'yuv420p', '-rc', 'vbr');
    // Two looks at every picture, 32 pictures ahead, and room for short bursts. Taken over from Video Shrink; not yet measured here.
    if (rate && rich) out.push('-tune', 'hq', '-multipass', 'fullres', '-rc-lookahead', '32', '-bf', '3', '-b_ref_mode', 'middle', ...(encoder === 'h264_nvenc' ? [] : ['-temporal-aq', '1']), '-b:v', k, '-maxrate', `${Math.round(kbps * 1.45)}k`, '-bufsize', `${Math.round(kbps * (encoder === 'h264_nvenc' ? 1.5 : 0.75))}k`);
    else if (rate) out.push('-b:v', k, ...tight); else out.push('-cq', String(v.quality), '-b:v', '0');
  } else if (fam === 'qsv') {
    out.push('-preset', X26X_PRESET[v.speed], '-pix_fmt', 'nv12');
    if (rate) out.push('-b:v', k, ...tight); else out.push('-global_quality', String(v.quality));
  } else if (fam === 'amf') {
    out.push('-quality', AMF_QUALITY[v.speed], '-pix_fmt', 'yuv420p');
    if (rate) out.push('-rc', 'vbr_peak', '-b:v', k, ...tight); else out.push('-rc', 'cqp', '-qp_i', String(v.quality), '-qp_p', String(v.quality));
  }
  if (keep) {
    // Ten bits a colour: the processor encoders take it planar, the graphics card encoders packed.
    const at = out.indexOf('-pix_fmt');
    if (at >= 0) out[at + 1] = fam === 'software' ? 'yuv420p10le' : 'p010le';
    if (encoder === 'hevc_nvenc') out.push('-profile:v', 'main10');
  }
  if (hdr && hdr.colour) out.push(...X.colourArgs(hdr.colour));
  if (/hevc|265/.test(encoder) && (container === 'mp4' || container === 'mov')) out.push('-tag:v', 'hvc1');
  return out;
}

/**
 * The whole job, decided before anything runs: fixed options, the encoder, the output size in
 * pixels, the bitrates, how many passes, and the expected size where it can be worked out.
 */
/** A still picture job: the picture rules are in shrink-filters.cjs, the name rules are the same as for video. */
function planStill({ input, probe, raw, caps, outDir, now, exists, autoCrop }) {
  const d = defaultOptions();
  const r = raw && typeof raw === 'object' ? raw : {};
  const nf = X.normalizeFilters(r.filters, caps);
  const ro = r.output || {};
  const output = { ...d.output, dir: typeof ro.dir === 'string' ? ro.dir : '', name: typeof ro.name === 'string' ? ro.name : '', skipBigger: ro.skipBigger !== false };
  const p = X.planImage({ input, probe, opts: { ...d, preset: typeof r.preset === 'string' ? r.preset.slice(0, 60) : '', image: r.image, output }, filters: nf.filters, filterNotes: nf.notes, caps, formats: IMAGE_FORMATS, sides: IMAGE_SIDES, auto: autoCrop });
  if (!p.ok) return p;
  p.opts.output.container = p.ext;
  if (nf.filters.crop.mode === 'auto' && autoCrop && !p.crop.active) p.notes.push('No black bars were found, so nothing is cropped.');
  p.out = uniquePath(output.dir || outDir, outName(input, { container: p.ext, name: output.name }, now), exists);
  p.skip = null;
  return p;
}

function planJob({ input, probe, opts: raw, caps, outDir, now = new Date(), exists = () => false, autoCrop = null, measured = null, canCopy = true }) {
  if (!probe) return { ok: false, error: 'This file could not be read as video or audio.' };
  if (probe.kind === 'image') return planStill({ input, probe, raw, caps, outDir, now, exists, autoCrop });
  const n = normalizeOptions(raw, caps, probe);
  if (!n.ok) return n;
  const o = n.opts, v = o.video, a = o.audio, f = o.filters;
  let notes = n.notes.slice();
  const duration = trimmedDuration(probe, o.trim);
  if (!(duration > 0)) return { ok: false, error: 'This file has no length, so it cannot be shrunk.' };
  const hasVideo = v.codec !== 'none';
  let encoder = null, info = null;
  if (hasVideo) {
    encoder = chooseEncoder(v.codec, v.encoder, caps);
    if (!encoder) return { ok: false, error: 'No encoder for this codec on this PC.' };
    info = encoderInfo(encoder);
    if (v.encoder === 'hardware' && !info.hardware) notes.push('No working graphics card encoder was found for this codec, so the processor is used.');
  }
  const src = probe.video || {};
  // HDR: mapped to SDR properly, or kept as 10-bit HDR when that was picked and the codec can carry it.
  const hdr = hasVideo ? X.planHdr({ colour: src, want: v.hdr, codec: v.codec, canTonemap: !(caps && caps.filters && caps.filters.tonemap === false) }) : X.planHdr();
  notes.push(...hdr.notes);
  if (hdr.tonemap) notes.push('This is an HDR video. Its colours are mapped to normal (SDR) so it looks right on every screen.');
  if (hdr.keep) {
    notes.push('HDR is kept, in 10-bit. It only looks right on an HDR screen.');
    const sw = caps.video[v.codec] && caps.video[v.codec].software;
    if (info.hardware && info.family !== 'nvenc' && sw) { encoder = sw; info = encoderInfo(sw); notes.push('This graphics card encoder was not tested with HDR here, so the processor is used.'); }
  }
  // Crop first, then everything else works on what is left.
  const crop = hasVideo ? X.resolveCrop(f.crop, src.width, src.height, autoCrop) : null;
  if (hasVideo && f.crop.mode === 'auto' && autoCrop && !crop.active) notes.push(autoCrop.doubt ? 'The picture is too dark to tell where the black bars are, so nothing is cropped.' : 'No black bars were found, so nothing is cropped.');
  const cw = crop && crop.active ? crop.width : src.width, ch = crop && crop.active ? crop.height : src.height;
  const subs = X.planSubs({ subs: o.subs, tracks: probe.subs || [], container: o.output.container, hasVideo, canBurn: !(caps && caps.filters && caps.filters.burn === false) });
  notes.push(...subs.notes);
  // Copied sound keeps the source's own bitrate. When ffprobe does not report one, 160 kbps a track is
  // allowed for in the size budget, but no number is shown for it.
  const copied = a.codec === 'copy' ? (a.track === 'all' ? probe.audio : probe.audio.slice(0, 1)) : [];
  const copyKnown = copied.length > 0 && copied.every((t) => t.bitrate > 0);
  const copyKbps = Math.round(copied.reduce((n, t) => n + (t.bitrate || 160000), 0) / 1000);
  const audioKbps = a.codec === 'none' ? 0 : a.codec === 'copy' ? copyKbps : a.kbps;
  let height = v.height, fps = v.fps, videoKbps = 0, passes = 1, estimate = null, target = 0, feasible = true;
  let outAudioKbps = a.kbps, capBytes = 0, measure = null;
  // A microphone recorded on both sides: one side says it all, for two thirds of the bits.
  const oneSide = !!(measured && measured.sameSides) && v.mode === 'size' && hasVideo && canFold(a, probe);
  if (hasVideo && v.mode === 'size') {
    target = targetBytes(v.targetMB);
    const t = planTargetSize({ bytes: target, duration, audioKbps, hasAudio: a.codec !== 'none', width: cw, height: ch, fps: fps || src.fps || 0, codec: v.codec, maxHeight: v.height, sourceKbps: (probe.bitrate || 0) / 1000, demand: measured && measured.demand, settled: measured && measured.settled, tryWith: `${encoder}-${v.speed}`, fixedFps: !!v.fps });
    measure = t.capped ? null : { tie: caps.filters && caps.filters.score === false ? null : t.tie, next: measured && measured.demand ? t.missing : sizeSteps(Math.min(cw || 0, ch || 0), v.height)[0], height: t.height, sides: canFold(a, probe) && !(measured && measured.sameSides != null) };
    // SVT-AV1 works in one run and lands 2 to 4% over what it is told, so it is told a little less.
    videoKbps = encoder === 'libsvtav1' ? Math.floor(t.videoKbps * 0.96) : t.videoKbps; feasible = t.feasible;
    // What this stretch of the original weighs: the run aims under it and tries again lower if it comes out over.
    if (t.capped) { capBytes = Math.floor(probe.bitrate / 8 * duration); notes.push('The original is already under this limit, so the copy is kept no bigger than the original.'); }
    if (a.codec !== 'none' && a.codec !== 'copy' && t.audioKbps < a.kbps) { outAudioKbps = t.audioKbps; notes.push(t.capped ? `The sound is lowered to ${t.audioKbps} kbps to stay inside the original's size.` : `The sound is lowered to ${t.audioKbps} kbps so the picture gets more of the ${v.targetMB} MB.`); }
    if (oneSide) {
      const now = Math.min(a.kbps, t.audioKbps), less = Math.min(now, Math.max(48, AUDIO_KBPS.find((k) => k <= now * 0.67) || 32));
      if (less < now) { videoKbps += now - less; outAudioKbps = less; notes.push('The sound is the same on both sides, so it is saved once and the picture gets the room.'); }
    }
    if (t.height && (!height || t.height < height)) { height = t.height; if (Math.min(cw || 0, ch || 0) > t.height) notes.push(`The picture is made ${t.height}p so it still looks clean at this size.`); }
    if (t.fps && !fps) fps = t.fps;
    if (!feasible) notes.push('This is very long for the size limit. It will fit, but it will look rough. Trim it or raise the limit.');
    passes = twoPassCapable(encoder) ? 2 : 1;
    estimate = { bytes: target, kind: 'limit' };
  } else if (hasVideo && v.mode === 'bitrate') {
    videoKbps = v.kbps;
    passes = v.twoPass && twoPassCapable(encoder) ? 2 : 1;
    estimate = { bytes: bitrateBytes(videoKbps, audioKbps, duration), kind: 'bitrate' };
  } else if (!hasVideo) {
    // A size limit on a sound-only copy: the sound bitrate is what has to give, and the result is checked like any other.
    if (v.mode === 'size') {
      target = targetBytes(v.targetMB);
      const t = planAudioTarget({ bytes: target, duration, audioKbps: a.kbps });
      feasible = t.feasible;
      if (t.lowered) { outAudioKbps = t.audioKbps; notes.push(t.feasible ? `The sound is lowered to ${t.audioKbps} kbps so the file fits under ${v.targetMB} MB.` : `This is too long to fit under ${v.targetMB} MB, even at ${t.audioKbps} kbps. Trim it or raise the limit.`); }
    }
    estimate = { bytes: bitrateBytes(0, outAudioKbps, duration), kind: 'bitrate' };
  }
  const size = hasVideo ? scaledSize(cw, ch, height) : null;
  // The crop ffmpeg is given: the one asked for, or one row or column off an odd picture that is not being resized.
  const cut = !hasVideo ? null : crop.active ? crop : (size && size.trimmed ? { width: size.width, height: size.height, left: 0, top: 0, active: true } : null);
  const end = size ? X.turnedSize(size.width, size.height, f.rotate) : null;
  const outFps = hasVideo && fps && src.fps && src.fps > fps + 0.5 ? fps : 0;
  const dir = o.output.dir || outDir;
  const out = uniquePath(dir, outName(input, o.output, now), exists);
  const audioOpts = { ...a, kbps: outAudioKbps, ...(oneSide ? { mixdown: 'mono' } : {}) };
  // The sound track whose loudness is measured before the run. With every track kept, ffmpeg evens each one out as it goes.
  const loudTrack = a.normalize && a.codec !== 'none' && a.track !== 'all' ? (a.track === 'first' ? 0 : a.track) : null;
  const rateOf = probe.audio[loudTrack == null ? 0 : loudTrack];
  // What this job changes besides the size. A copy that was asked for is kept even when it is not smaller.
  const changes = [];
  if (o.trim.start || o.trim.end) changes.push('trim');
  if (hasVideo && crop.active) changes.push('crop');
  if (hasVideo && (f.rotate || f.flipH || f.flipV)) changes.push('turn');
  if (hasVideo && (f.deinterlace || f.denoise !== 'off' || f.sharpen !== 'off')) changes.push('filter');
  if (subs.burn) changes.push('subtitles');
  if (!hasVideo && probe.video) changes.push('sound only');
  if (a.mixdown !== 'source' && a.codec !== 'none') changes.push('mixdown');
  if (a.normalize && a.codec !== 'none') changes.push('loudness');
  // Where it was filmed is taken out unless it is asked for. A file that already fits but carries it is copied
  // without encoding: the same picture and sound, minus the place.
  const placed = o.output.location === 'keep' ? [] : (probe.location || []);
  const under = X.skipBefore({ skipBigger: o.output.skipBigger, changes, targetBytes: target, inBytes: probe.size || 0 });
  const remux = !!(under && placed.length && canCopy && hasVideo && fitsAsIs(probe, o));
  // canCopy off means that copy was already tried and came out over the limit, so this file is encoded after all.
  const skip = remux || (!canCopy && placed.length && hasVideo) ? null : under;
  if (remux) { changes.push('location'); notes = ['This file already fits. It is copied as it is, without encoding, and only the place it was filmed is taken out.']; }
  if (skip && placed.length) notes.push('The original carries the place it was filmed. Turn off Keep the original to get a copy without it.');
  if (skip) notes = notes.filter((s) => !s.startsWith('The original is already under this limit'));
  const plan = {
    ok: true, opts: o, notes, duration, hasVideo, encoder, encoderLabel: info ? info.label : null, hardware: !!(info && info.hardware),
    rich: !!(info && info.hardware && caps.video[v.codec] && caps.video[v.codec].rich), placed, measure,
    width: end ? end.width : null, height: end ? end.height : null, scaled: !!(size && size.scaled), trimmedEdge: !!(size && size.trimmed), fps: outFps || (src.fps || null),
    srcWidth: src.width || null, srcHeight: src.height || null, crop: hasVideo ? crop : null, cut, scale: size && size.scaled ? { width: size.width, height: size.height } : null,
    hdr, subs, loudTrack, soundRate: (rateOf && rateOf.sampleRate) || 0, changes, skip,
    setFps: outFps, videoKbps, audioKbps: a.codec === 'none' ? 0 : (a.codec === 'copy' ? (copyKnown ? copyKbps : 0) : outAudioKbps), audio: audioOpts,
    passes, estimate, targetBytes: target, capBytes, feasible, out, input,
  };
  if (!remux) return plan;
  return {
    ...plan, remux: true, encoder: 'copy', encoderLabel: 'Copied, not encoded', hardware: false, width: src.width, height: src.height, scaled: false, trimmedEdge: false, fps: src.fps || null, setFps: 0, cut: null, scale: null,
    videoKbps: 0, audioKbps: Math.round(((probe.audio[0] && probe.audio[0].bitrate) || 0) / 1000), passes: 1, estimate: { bytes: probe.size, kind: 'exact' }, capBytes: 0, feasible: true, measure: null,
  };
}

/** Is this sound a stereo track that may be folded to one side when both sides turn out to be the same? */
function canFold(a, probe) {
  if (!['aac', 'opus', 'mp3'].includes(a.codec) || a.mixdown !== 'source' || a.track === 'all') return false;
  const t = probe.audio[a.track === 'first' ? 0 : a.track];
  return !!t && t.channels === 2;
}
/** Can the picture and sound go into the chosen file type exactly as they are, and is that what was asked for? */
function fitsAsIs(probe, o) {
  const c = CONTAINERS[o.output.container], v = probe.video || {}, a = o.audio;
  const picked = a.codec === 'none' ? null : a.track === 'all' ? probe.audio : [probe.audio[a.track === 'first' ? 0 : a.track]].filter(Boolean);
  return !!c && !!picked && v.codec === o.video.codec && !v.hdr && /^yuvj?420p$/.test(v.pixFmt || 'yuv420p') && !o.video.height && !o.video.fps && (!c.copy || picked.every((t) => c.copy.includes(t.codec)));
}

/** ffmpeg arguments that weigh one short piece of the file at one size, with the plan's own filters on it. See DEMAND_CRF. */
function demandArgs(plan, { side, point, output, kbps = 0, pass = 0, passlog = 'try', container = 'h264' }) {
  const base = plan.cut && plan.crop && plan.crop.active ? plan.cut : { width: plan.srcWidth, height: plan.srcHeight };
  const size = scaledSize(base.width, base.height, side);
  const filters = planChain({ ...plan, cut: plan.crop && plan.crop.active ? plan.crop : null, scale: { width: size.width, height: size.height } }, { start: point.start, fps: false });
  if (plan.opts.video.fps && plan.setFps) filters.push(`fps=${plan.setFps}`);
  return ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-ss', String(point.start), '-i', plan.input, '-t', String(point.duration), '-map', '0:v:0', '-an', '-sn', '-vf', filters.join(','),
    ...(kbps ? videoArgs(plan.encoder, plan.opts.video, { kbps, pass, passlog, container: 'mkv', hdr: plan.hdr, rich: plan.rich }) : ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-crf', String(DEMAND_CRF)]), '-f', pass === 1 ? 'null' : container, pass === 1 ? '-' : output];
}

/**
 * ffmpeg arguments that score a tried piece against the same piece of the original (VMAF, 0 to 100), at the
 * original's size. Frames are paired by number, not by time: MKV rounds times to a millisecond, which puts
 * 60 fps pairs out of step. The original gets the plan's filters but not the new size. parseScore reads the answer.
 */
function scoreArgs(plan, { point, piece }) {
  const base = plan.crop && plan.crop.active ? plan.crop : { width: plan.srcWidth, height: plan.srcHeight };
  const turn = X.turnedSize(base.width, base.height, plan.opts.filters.rotate);
  const chain = planChain({ ...plan, cut: plan.crop && plan.crop.active ? plan.crop : null, scale: null }, { start: point.start, fps: false });
  if (plan.opts.video.fps && plan.setFps) chain.push(`fps=${plan.setFps}`);
  const same = `setpts=N/25/TB,scale=${turn.width - turn.width % 2}:${turn.height - turn.height % 2}:flags=lanczos,format=yuv420p`;
  return ['-hide_banner', '-nostdin', '-v', 'info', '-nostats', '-i', piece, '-ss', String(point.start), '-t', String(point.duration), '-i', plan.input,
    '-filter_complex', `[0:v:0]${same}[a];[1:v:0]${[...chain, same].join(',')}[b];[a][b]libvmaf=n_threads=4:n_subsample=2`, '-f', 'null', '-'];
}
const parseScore = (text) => { const m = /VMAF score: ([\d.]+)/.exec(String(text || '')); return m ? Number(m[1]) : null; };

/**
 * What a set of tried pieces is worth: their mean score, less what extra weight bought them. A short piece often
 * lands a tenth over its bitrate, and twice the bits is worth about ten points.
 */
function trialScore(pieces) {
  const mean = (k) => pieces.reduce((n, p) => n + p[k], 0) / pieces.length;
  return mean('score') - 15 * Math.log(mean('bytes'));
}

/** ffmpeg arguments that listen to what is the same on both sides and what is not. parseSides reads the answer. */
function sidesArgs(plan) {
  const a = ['-hide_banner', '-nostdin', '-v', 'info', '-nostats'];
  if (plan.opts.trim.start > 0) a.push('-ss', String(plan.opts.trim.start));
  a.push('-i', plan.input);
  if (plan.opts.trim.start || plan.opts.trim.end) a.push('-t', String(plan.duration));
  return a.concat('-map', `0:a:${plan.opts.audio.track === 'first' ? 0 : plan.opts.audio.track}`, '-vn', '-af', 'pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0-0.5*c1,astats=measure_overall=none:measure_perchannel=RMS_level+RMS_peak+Peak_level', '-f', 'null', '-');
}
/**
 * True when both sides carry the same sound: what differs is at least 23 dB quieter over the whole piece and
 * 18 dB quieter at its loudest moment. Silence counts as the same. null when the answer could not be read.
 */
function parseSides(text) {
  const read = (name) => [...String(text || '').matchAll(new RegExp(`${name} dB: (-?inf|-?[\\d.]+)`, 'g'))].map((m) => (/inf/.test(m[1]) ? -200 : Number(m[1])));
  const rms = read('RMS level'), peak = read('RMS peak');
  if (rms.length !== 2 || peak.length !== 2) return null;
  return rms[1] <= -100 || (rms[0] - rms[1] >= 23 && peak[0] - peak[1] >= 18);
}

/** The picture filters of a plan as the list ffmpeg is given. `start` is where in the file the run begins. */
function planChain(plan, { start = 0, fps = true } = {}) {
  const f = plan.opts.filters;
  return X.videoChain({
    deinterlace: f.deinterlace, crop: plan.cut, scale: plan.scale, tonemap: plan.hdr.tonemap, rotate: f.rotate, flipH: f.flipH, flipV: f.flipV,
    denoise: f.denoise, sharpen: f.sharpen, burn: plan.subs.burn ? { file: plan.input, si: plan.subs.burn.si, start } : null, fps: fps ? plan.setFps : 0,
  });
}

/**
 * One real frame of the source with a plan's filters on it, as a JPG: what the Filters section
 * shows. Nothing is encoded as video. An HDR source is always mapped to SDR here, so the still
 * looks right on the page even when the copy itself keeps HDR.
 */
function previewArgs(plan, { t = 0, width = 960, output }) {
  if (plan.kind === 'image') {
    const vf = X.imageChain(plan, { width: Math.min(width, plan.width) });
    return ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-i', plan.input, '-map', '0:v:0', '-frames:v', '1', '-vf', vf, '-update', '1', output];
  }
  const chain = planChain(plan, { start: t, fps: false });
  if (plan.hdr.hdr && !plan.hdr.tonemap) chain.push(X.TONEMAP);
  // The long side is held to `width`, so a turned or tall picture is not made huge.
  chain.push(plan.height > plan.width ? `scale=-2:${Math.min(width, plan.height)}` : `scale=${Math.min(width, plan.width)}:-2`);
  const a = ['-hide_banner', '-nostdin', '-y', '-v', 'error'];
  if (t > 0) a.push('-ss', String(Math.round(t * 1000) / 1000));
  return a.concat('-i', plan.input, '-map', '0:v:0', '-frames:v', '1', '-vf', chain.join(','), '-q:v', '3', '-update', '1', output);
}

/** Exact ffmpeg arguments for one pass of a plan. `videoKbps` overrides the plan's bitrate on a retry. */
function buildArgs(plan, { pass = 0, videoKbps = null, passlog = 'ffmpeg2pass', output = null, clip = null, loudness = null } = {}) {
  if (plan.kind === 'image') return X.imageArgs(plan, { output });
  const o = plan.opts, v = o.video, a = plan.audio;
  const args = ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-progress', 'pipe:1', '-nostats'];
  const start = clip ? clip.start : o.trim.start;
  const length = clip ? clip.duration : (o.trim.start || o.trim.end ? plan.duration : 0);
  if (start > 0) args.push('-ss', String(start));
  args.push('-i', plan.input);
  if (length > 0) args.push('-t', String(Math.round(length * 1000) / 1000));
  if (plan.remux) return args.concat(copyArgs(plan, output));
  const firstPass = pass === 1;
  if (plan.hasVideo) {
    args.push('-map', '0:v:0');
    const filters = planChain(plan, { start });
    if (filters.length) args.push('-vf', filters.join(','));
    const kbps = v.mode === 'quality' ? 0 : (videoKbps || plan.videoKbps);
    args.push(...videoArgs(plan.encoder, v, { kbps, pass, passlog, container: o.output.container, hdr: plan.hdr, rich: plan.rich }));
  } else args.push('-vn');
  if (firstPass) return args.concat('-an', '-sn', '-f', 'null', '-');
  if (a.codec === 'none') args.push('-an');
  else {
    args.push('-map', a.track === 'all' ? '0:a?' : `0:a:${a.track === 'first' ? 0 : a.track}?`);
    if (a.codec === 'copy') args.push('-c:a', 'copy');
    else args.push('-c:a', AUDIO_ENCODERS[a.codec], '-b:a', `${a.kbps}k`, ...X.soundArgs({ mixdown: a.mixdown, normalize: a.normalize, measured: loudness, sampleRate: plan.soundRate }));
  }
  // A test piece is only weighed, so it carries no subtitle tracks.
  args.push(...(clip ? ['-sn'] : X.subArgs(plan.subs)), '-map_metadata', '0', '-map_chapters', clip ? '-1' : '0', ...placeArgs(plan));
  if (o.output.container === 'mp4' || o.output.container === 'mov' || o.output.container === 'm4a') args.push('-movflags', '+faststart');
  args.push(output || plan.out);
  return args;
}

/** Setting a tag to nothing takes it out. Only the tags that say where the video was filmed are touched; the title and date stay. */
const placeArgs = (plan) => (plan.placed || []).flatMap(({ key, stream }) => [stream ? '-metadata:s' : '-metadata', `${key}=`]);

/** The arguments after the input for a copy that is not encoded. */
function copyArgs(plan, output) {
  const o = plan.opts, c = o.output.container;
  return ['-map', '0:v:0', '-map', o.audio.track === 'all' ? '0:a?' : `0:a:${o.audio.track === 'first' ? 0 : o.audio.track}?`, '-c', 'copy', ...X.subArgs(plan.subs), '-map_metadata', '0', '-map_chapters', '0', ...placeArgs(plan),
    ...(o.video.codec === 'hevc' && c !== 'mkv' ? ['-tag:v', 'hvc1'] : []), ...(c === 'mp4' || c === 'mov' ? ['-movflags', '+faststart'] : []), output || plan.out];
}

// ---------- progress ----------
/** Feed it ffmpeg's `-progress pipe:1` text in any chunks; it calls back once per finished block. */
function createProgressParser(onBlock) {
  let buf = '', cur = {};
  return (chunk) => {
    buf += String(chunk);
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      const eq = line.indexOf('=');
      if (eq < 1) continue;
      const k = line.slice(0, eq), val = line.slice(eq + 1).trim();
      if (k === 'progress') { onBlock(readProgress(cur, val === 'end')); cur = {}; } else cur[k] = val;
    }
  };
}
function readProgress(kv, ended = false) {
  const us = Number(kv.out_time_us != null ? kv.out_time_us : kv.out_time_ms);
  let outTime = Number.isFinite(us) && us >= 0 ? us / 1e6 : null;
  if (outTime == null && /^\d+:\d+:\d+/.test(kv.out_time || '')) { const [h, m, s] = kv.out_time.split(':').map(Number); outTime = h * 3600 + m * 60 + s; }
  const speed = parseFloat(String(kv.speed || '').replace('x', ''));
  const fps = parseFloat(kv.fps);
  return { outTime, fps: Number.isFinite(fps) && fps > 0 ? fps : null, speed: Number.isFinite(speed) && speed > 0 ? speed : null, frame: Number(kv.frame) || 0, bytes: Number(kv.total_size) || 0, ended };
}

/** Percent across every pass, and the seconds left at the speed ffmpeg reports right now. */
function progressView(p, { duration, pass = 1, passes = 1 }) {
  const d = num(duration, 0);
  const frac = p.ended ? 1 : (d > 0 && p.outTime != null ? clamp(p.outTime / d, 0, 1) : 0);
  const percent = Math.min(100, Math.round(((pass - 1 + frac) / passes) * 1000) / 10);
  const left = d * (1 - frac) + d * (passes - pass);
  const eta = p.speed && d > 0 ? Math.max(0, Math.round(left / p.speed)) : null;
  return { percent, fps: p.fps, speed: p.speed, eta };
}

/** Where the estimate's test pieces are cut: up to three short pieces spread across the clip. */
function samplePoints(start, duration, piece = 3) {
  const d = num(duration, 0);
  if (d <= 0) return [];
  if (d <= piece * 3 + 1) return [{ start, duration: Math.min(d, piece * 3) }];
  return [0.15, 0.5, 0.85].map((f) => ({ start: Math.round((start + d * f - piece / 2) * 100) / 100, duration: piece }));
}

module.exports = {
  IMAGE_EXT, IMAGE_FORMATS, IMAGE_SIDES, FILTER_NEEDS, accepts, parseFilters, planChain, previewArgs,
  VIDEO_EXT, AUDIO_EXT, MB, SOFTWARE, HARDWARE, AUDIO_ENCODERS, CODEC_LABEL, CONTAINERS, AUDIO_CONTAINER, AUDIO_CONTAINER_LABEL,
  QUALITY, HEIGHTS, FPS_CHOICES, AUDIO_KBPS, SPEEDS, PRESETS, DEFAULT_PRESET,
  parseEncoders, hardwareCandidates, hardwareTestArgs, buildCaps, encoderInfo, chooseEncoder, twoPassCapable,
  mapQuality, availablePresets, presetById, parseFps, parseProbe, savedPct, targetBytes, scaledSize, planTargetSize,
  planAudioTarget, retryVideoKbps, fitStep, fillKbps, sizeSteps, pickSize, demandArgs, scoreArgs, parseScore, trialScore, sidesArgs, parseSides, richTestArgs, SIZE_STEPS, DEMAND_CRF, DEMAND_SHARE, fitNote, bitrateBytes, defaultOptions, applyPreset, normalizeOptions, trimmedDuration, cleanName, outName, uniquePath,
  videoArgs, planJob, buildArgs, createProgressParser, readProgress, progressView, samplePoints,
};
