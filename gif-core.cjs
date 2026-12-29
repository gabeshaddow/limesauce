'use strict';
// GIF maker: the rules. Settings, crop and caption layout, the exact ffmpeg arguments for GIF
// (two passes: palettegen, then paletteuse), WebP and MP4, the size estimate maths, the steps
// taken to fit a size limit, and the progress parser. No files are touched here and nothing is
// run, so every rule is unit tested (tests/gif-core.test.cjs). gif-maker.cjs does the running.
const { safeStem, timeName } = require('./safe-stem.cjs');
const path = require('node:path');

const VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv|avi|wmv|flv|ts|mts|m2ts|mpg|mpeg|3gp)$/i;
const MB = 1024 * 1024;
const LIMITS = { seconds: [0.2, 60], fps: [5, 30], width: [120, 1280], speed: [0.25, 4], loops: [0, 20], targetMB: [0.25, 100] };
const FPS_CHOICES = [8, 10, 12, 15, 20, 24, 30];
const WIDTH_CHOICES = [240, 320, 480, 640, 720];
const SPEED_CHOICES = [0.5, 0.75, 1, 1.5, 2, 3];
const TARGET_CHOICES = [1, 5, 8, 10, 25];
const FORMATS = {
  gif: { ext: 'gif', label: 'GIF' },
  webp: { ext: 'webp', label: 'WebP' },
  mp4: { ext: 'mp4', label: 'MP4 loop' },
};
// Names the page uses for the shading (dither) choices, and what ffmpeg calls them.
const DITHERS = { soft: 'sierra2_4a', dots: 'bayer:bayer_scale=4', sharp: 'floyd_steinberg', none: 'none' };
const COLOR_CHOICES = [256, 128, 64, 32];
const ASPECTS = { original: null, '1:1': [1, 1], '4:5': [4, 5], '9:16': [9, 16], '16:9': [16, 9], '4:3': [4, 3] };
// One quality word for the formats that have a quality number: WebP's q and x264's CRF.
const QUALITY = { high: { webp: 88, crf: 18 }, medium: { webp: 72, crf: 23 }, small: { webp: 50, crf: 29 } };
const CAPTION_SIZES = { small: 0.06, medium: 0.085, large: 0.115 };
const CAPTION_MAX = 120;
const CAPTION_LINES = 3;
// Back and forth: ffmpeg's reverse step keeps every frame of the part in memory, unpacked, at about
// width x height x 1.5 bytes each (measured: 300 frames at 1280 x 720 took 416 MB). Past this much
// the run is refused in plain words, so a long, wide part cannot use up the PC's memory.
const BOOMERANG_MAX_BYTES = 1536 * 1024 * 1024;

const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const clamp = (v, [lo, hi], d) => Math.min(hi, Math.max(lo, num(v, d)));
const even = (n) => Math.max(2, Math.floor(n / 2) * 2);
const pick = (v, table, d) => (Object.prototype.hasOwnProperty.call(table, v) ? v : d);
const round3 = (n) => Math.round(n * 1000) / 1000;

/** Plain, clamped settings. With the file's facts, the range stays inside the file. */
function normalize(o = {}, probe = null) {
  o = o && typeof o === 'object' ? o : {};
  const crop = o.crop && typeof o.crop === 'object' ? o.crop : {};
  const cap = o.caption && typeof o.caption === 'object' ? o.caption : {};
  let start = Math.max(0, num(o.start, 0));
  let seconds = clamp(o.seconds, LIMITS.seconds, 6);
  const dur = probe && probe.duration > 0 ? probe.duration : 0;
  if (dur) {
    start = Math.min(start, Math.max(0, dur - LIMITS.seconds[0]));
    seconds = Math.max(Math.min(LIMITS.seconds[0], dur), Math.min(seconds, dur - start));
  }
  // loop: false is the older way to say "play once".
  const loops = o.loop === false ? 1 : Math.round(clamp(o.loops, LIMITS.loops, 0));
  const targetMB = num(o.targetMB, 0) > 0 ? clamp(o.targetMB, LIMITS.targetMB, 8) : 0;
  return {
    start: round3(start),
    seconds: round3(seconds),
    fps: Math.round(clamp(o.fps, LIMITS.fps, 15)),
    width: even(Math.round(clamp(o.width, LIMITS.width, 480))),
    speed: clamp(o.speed, LIMITS.speed, 1),
    loops,
    boomerang: !!o.boomerang,
    crop: { aspect: pick(crop.aspect, ASPECTS, 'original'), cx: clamp(crop.cx, [0, 1], 0.5), cy: clamp(crop.cy, [0, 1], 0.5) },
    caption: {
      text: String(cap.text == null ? '' : cap.text).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, CAPTION_MAX),
      position: cap.position === 'top' ? 'top' : 'bottom',
      size: pick(cap.size, CAPTION_SIZES, 'medium'),
    },
    dither: pick(o.dither, DITHERS, 'soft'),
    colors: COLOR_CHOICES.includes(Number(o.colors)) ? Number(o.colors) : 256,
    format: pick(o.format, FORMATS, 'gif'),
    quality: pick(o.quality, QUALITY, 'medium'),
    targetMB,
  };
}

/** The facts the GIF maker needs, from ffprobe's JSON. Width and height are as shown on screen (a turned phone clip is swapped). */
function parseProbe(json) {
  let d;
  try { d = typeof json === 'string' ? JSON.parse(json) : json; } catch { return null; }
  const v = d && Array.isArray(d.streams) ? d.streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic)) : null;
  if (!v || !(v.width > 0) || !(v.height > 0)) return null;
  const rate = (r) => { const m = /^(\d+(?:\.\d+)?)(?:\/(\d+(?:\.\d+)?))?$/.exec(String(r || '')); if (!m) return null; const f = Number(m[1]) / (m[2] ? Number(m[2]) : 1); return Number.isFinite(f) && f > 0 && f < 1000 ? f : null; };
  let rot = Number(v.tags && v.tags.rotate) || 0;
  for (const sd of v.side_data_list || []) if (sd && sd.rotation != null) rot = Number(sd.rotation) || 0;
  const turned = Math.abs(Math.round(rot / 90)) % 2 === 1;
  const duration = Number(d.format && d.format.duration) || Number(v.duration) || 0;
  if (!(duration > 0)) return null;
  return {
    width: turned ? v.height : v.width,
    height: turned ? v.width : v.height,
    duration: round3(duration),
    fps: rate(v.avg_frame_rate) || rate(v.r_frame_rate),
    codec: v.codec_name || null,
    hasAudio: d.streams.some((s) => s.codec_type === 'audio'),
  };
}

/** The part of the picture that is kept, in source pixels. cx and cy slide it: 0 is left or top, 1 is right or bottom. */
function cropRect(srcW, srcH, aspect = 'original', cx = 0.5, cy = 0.5) {
  const a = ASPECTS[aspect];
  let w = srcW, h = srcH;
  if (a) {
    if (srcW / srcH > a[0] / a[1]) w = srcH * a[0] / a[1]; else h = srcW * a[1] / a[0];
  }
  w = Math.min(even(w), even(srcW)); h = Math.min(even(h), even(srcH));
  return { w, h, x: Math.round((srcW - w) * clamp(cx, [0, 1], 0.5)), y: Math.round((srcH - h) * clamp(cy, [0, 1], 0.5)) };
}

/** Caption text broken into at most three lines that fit the picture. The letters get smaller before a line is lost. */
function wrapCaption(text, outW, sizeKey = 'medium') {
  const words = String(text || '').split(' ').filter(Boolean);
  if (!words.length) return { lines: [], fontSize: 0 };
  let fontSize = Math.max(10, Math.round(outW * (CAPTION_SIZES[sizeKey] || CAPTION_SIZES.medium)));
  for (;;) {
    // Bold sans letters are about 0.6 of their height wide; 92% of the width is used so the outline has room.
    const max = Math.max(4, Math.floor((outW * 0.92) / (fontSize * 0.6)));
    const lines = [];
    let cur = '';
    for (let w of words) {
      while (w.length > max) { if (cur) { lines.push(cur); cur = ''; } lines.push(w.slice(0, max)); w = w.slice(max); }
      if (!w) continue;
      if (!cur) cur = w; else if ((cur + ' ' + w).length <= max) cur += ' ' + w; else { lines.push(cur); cur = w; }
    }
    if (cur) lines.push(cur);
    if (lines.length <= CAPTION_LINES || fontSize <= 10) return { lines: lines.slice(0, CAPTION_LINES), fontSize };
    fontSize = Math.max(10, Math.floor(fontSize * 0.86));
  }
}

/** Everything about the finished picture that can be known before it is made. */
function layout(s, probe) {
  const crop = cropRect(probe.width, probe.height, s.crop.aspect, s.crop.cx, s.crop.cy);
  const width = Math.min(s.width, crop.w); // never blown up past the source
  const height = even(Math.round(width * crop.h / crop.w));
  const playSeconds = s.seconds / s.speed;
  const oneWay = Math.max(1, Math.round(playSeconds * s.fps));
  const cap = wrapCaption(s.caption.text, width, s.caption.size);
  const lineH = Math.round(cap.fontSize * 1.22);
  const margin = Math.max(4, Math.round(height * 0.045));
  const top = s.caption.position === 'top' ? margin : height - margin - lineH * cap.lines.length;
  return {
    crop, width: even(width), height,
    frames: oneWay * (s.boomerang ? 2 : 1),
    outSeconds: round3(playSeconds * (s.boomerang ? 2 : 1)),
    caption: { lines: cap.lines, fontSize: cap.fontSize, lineHeight: lineH, ys: cap.lines.map((_, i) => top + i * lineH), border: Math.max(1, Math.round(cap.fontSize / 12)) },
  };
}

/** The memory the back and forth step needs: every frame of one way, unpacked. */
function boomerangBytes(s, lay) { return Math.round((lay.frames / (s.boomerang ? 2 : 1)) * lay.width * lay.height * 1.5); }

/** A whole plan for one run: clamped settings, layout and where the result goes. */
function planJob({ input, probe, opts, outDir, now = new Date(), exists = () => false }) {
  const s = normalize(opts, probe);
  const lay = layout(s, probe);
  const notes = [];
  if (s.boomerang && boomerangBytes(s, lay) > BOOMERANG_MAX_BYTES) {
    return { ok: false, error: 'Back and forth keeps every frame in memory, and this part has too many. Pick a shorter part, a smaller width or fewer frames a second, or turn Back and forth off.' };
  }
  if (lay.width < s.width) notes.push(`The picture is ${lay.crop.w} px wide after the crop, so it is not made wider than that.`);
  if (s.format === 'mp4' && s.loops !== 0) notes.push('An MP4 has no loop setting of its own. Players and chat apps loop short silent clips themselves.');
  return { ok: true, input, probe, probeW: probe.width, probeH: probe.height, s, lay, notes, out: outPath(outDir, input, FORMATS[s.format].ext, now, exists), targetBytes: s.targetMB ? Math.floor(s.targetMB * MB) : 0 };
}
/** The same plan with changed settings (a size limit made the picture smaller, say). */
function planWith(plan, s) { return { ...plan, s, lay: layout(s, plan.probe) }; }

function outName(input, now = new Date(), ext = 'gif') {
  const base = safeStem(path.basename(input).replace(/\.[^.]+$/, ''), 'clip');
  const stamp = timeName(now);
  return `${base} ${stamp}.${ext}`;
}
/** A free name in the folder: "name.gif", then "name (2).gif". */
function outPath(outDir, input, ext, now = new Date(), exists = () => false) {
  const first = outName(input, now, ext);
  let p = path.join(outDir, first);
  for (let i = 2; exists(p) && i < 100; i++) p = path.join(outDir, first.replace(/\.[^.]+$/, ` (${i}).${ext}`));
  return p;
}

// ---- ffmpeg arguments. Always a list, never a shell string. Caption text and the font are read from
// files in the work folder by their plain names, so no user text ever sits inside a filter string.

const FONT_FILE = 'font.ttf';
const captionFile = (i) => `caption${i}.txt`;

/** The picture steps shared by every format: crop, speed, frame rate, size, caption, back and forth. */
function chain(plan, { boomerang = plan.s.boomerang } = {}) {
  const { s, lay } = plan;
  const f = [];
  if (lay.crop.w !== plan.probeW || lay.crop.h !== plan.probeH) f.push(`crop=${lay.crop.w}:${lay.crop.h}:${lay.crop.x}:${lay.crop.y}`);
  if (s.speed !== 1) f.push(`setpts=PTS/${s.speed}`);
  f.push(`fps=${s.fps}`, `scale=${lay.width}:${lay.height}:flags=lanczos`, 'setsar=1');
  lay.caption.lines.forEach((_, i) => {
    f.push(`drawtext=fontfile=${FONT_FILE}:textfile=${captionFile(i)}:expansion=none:fontsize=${lay.caption.fontSize}:fontcolor=white:borderw=${lay.caption.border}:bordercolor=black:x=(w-text_w)/2:y=${lay.caption.ys[i]}`);
  });
  let g = `[0:v]${f.join(',')}`;
  if (boomerang) g += ',split[fw][bk];[bk]reverse[rv];[fw][rv]concat=n=2:v=1';
  return g;
}

function inputArgs(plan, clip = null) {
  const start = clip ? clip.start : plan.s.start;
  const seconds = clip ? clip.seconds : plan.s.seconds;
  return ['-y', '-hide_banner', '-loglevel', 'error', '-nostats', '-ss', String(round3(start)), '-t', String(round3(seconds)), '-i', plan.input];
}
const tail = (clip) => (clip && clip.frames ? ['-frames:v', String(clip.frames)] : []);
const progressArgs = (on) => (on ? ['-progress', 'pipe:1'] : []);
// How many times a GIF or WebP plays. GIF counts the repeats after the first play; -1 means none.
const gifLoop = (loops) => (loops === 0 ? '0' : loops === 1 ? '-1' : String(loops - 1));
const paletteUse = (s) => `paletteuse=dither=${DITHERS[s.dither]}:diff_mode=rectangle`;
const paletteGen = (s) => `palettegen=max_colors=${s.colors}:stats_mode=diff`;

/** Pass 1 of a GIF: read the whole part once and work out its best colors. */
function argsPalette(plan, palette) {
  return [...inputArgs(plan), '-filter_complex', `${chain(plan)},${paletteGen(plan.s)}[p]`, '-map', '[p]', '-frames:v', '1', '-update', '1', palette];
}
/** Pass 2 of a GIF: draw every frame with those colors. This pass reports real progress. */
function argsGif(plan, out, palette) {
  return [...inputArgs(plan), '-i', palette, ...progressArgs(true), '-filter_complex', `${chain(plan)}[x];[x][1:v]${paletteUse(plan.s)}[v]`, '-map', '[v]', '-an', '-loop', gifLoop(plan.s.loops), out];
}
/** Both GIF passes in one run. Used for the short size tests only, where progress does not matter. */
function argsGifSample(plan, out, clip) {
  return [...inputArgs(plan, clip), '-filter_complex', `${chain(plan, { boomerang: false })},split[a][b];[a]${paletteGen(plan.s)}[p];[b][p]${paletteUse(plan.s)}[v]`, '-map', '[v]', '-an', ...tail(clip), '-loop', '0', out];
}
function argsWebp(plan, out, { q = QUALITY[plan.s.quality].webp, clip = null } = {}) {
  return [...inputArgs(plan, clip), ...progressArgs(!clip), '-filter_complex', `${chain(plan, clip ? { boomerang: false } : {})}[v]`, '-map', '[v]', '-an', ...tail(clip),
    '-c:v', 'libwebp_anim', '-lossless', '0', '-q:v', String(q), '-compression_level', '4', '-loop', String(plan.s.loops), out];
}
function argsMp4(plan, out, { crf = QUALITY[plan.s.quality].crf, kbps = 0, clip = null } = {}) {
  const rate = kbps ? ['-b:v', `${kbps}k`, '-maxrate', `${Math.round(kbps * 1.4)}k`, '-bufsize', `${kbps * 2}k`] : ['-crf', String(crf)];
  return [...inputArgs(plan, clip), ...progressArgs(!clip), '-filter_complex', `${chain(plan, clip ? { boomerang: false } : {})}[v]`, '-map', '[v]', '-an', ...tail(clip),
    '-c:v', 'libx264', '-preset', 'medium', '-pix_fmt', 'yuv420p', ...rate, '-movflags', '+faststart', out];
}
/** The run that writes the real file (for a GIF, its second pass). `tune` carries what a size limit changed. */
function argsFinal(plan, out, { palette = 'palette.png', q, kbps } = {}) {
  if (plan.s.format === 'webp') return argsWebp(plan, out, { q });
  if (plan.s.format === 'mp4') return argsMp4(plan, out, { kbps });
  return argsGif(plan, out, palette);
}
function argsSample(plan, out, clip, tune = {}) {
  if (plan.s.format === 'webp') return argsWebp(plan, out, { q: tune.q, clip });
  if (plan.s.format === 'mp4') return argsMp4(plan, out, { kbps: tune.kbps, clip });
  return argsGifSample(plan, out, clip);
}

// ---- size estimate: a few real frames are encoded with the real settings and scaled up.

/** Which short pieces of the range are test encoded. A short range is encoded whole, so its size is exact for one pass. */
function samplePieces(s) {
  const per = Math.max(2, Math.min(s.fps, 15)); // frames in each piece
  const total = Math.max(1, Math.round((s.seconds / s.speed) * s.fps));
  if (total <= per * 2 + 2) return { whole: true, pieces: [{ start: s.start, seconds: s.seconds, frames: total }] };
  const len = Math.min(s.seconds, (per / s.fps) * s.speed + 0.25); // source time that surely holds `per` frames
  const at = (f) => round3(s.start + Math.max(0, Math.min(s.seconds - len, s.seconds * f - len / 2)));
  return { whole: false, pieces: [0.25, 0.75].map((f) => ({ start: at(f), seconds: round3(len), frames: per })) };
}
/**
 * The size of the whole thing from the test pieces. The first frame of an animation is a full
 * picture and the rest only carry what moved, so the cost of one frame alone is measured and the
 * per-frame cost is what the pieces add on top of it.
 */
function estimateBytes({ firstBytes, pieces, frames, whole = false, boomerang = false }) {
  const oneWay = boomerang ? frames / 2 : frames;
  let bytes;
  if (whole) bytes = pieces[0].bytes;
  else {
    const extra = pieces.reduce((n, p) => n + Math.max(0, p.bytes - firstBytes), 0);
    const steps = pieces.reduce((n, p) => n + Math.max(1, p.frames - 1), 0);
    bytes = firstBytes + (extra / steps) * Math.max(0, oneWay - 1);
  }
  // Played back and forth, the frames are drawn a second time in reverse.
  if (boomerang) bytes = bytes * 2 - firstBytes;
  return Math.max(1, Math.round(bytes));
}

// ---- size limit: make it, weigh it, and if it is over, make it again smaller.

const FIT_SAFETY = 0.93;
const MAX_TRIES = 8;
const KBPS_FLOOR = 40;

/** MP4 only: the video bitrate that fills the limit, a little under. */
function kbpsForTarget(targetBytes, outSeconds) {
  return Math.max(KBPS_FLOOR, Math.floor((targetBytes * 8 * FIT_SAFETY) / Math.max(0.2, outSeconds) / 1000));
}
/**
 * The next thing to try when a file came out over its limit. Returns the changed settings and
 * tune values, or null when nothing smaller is left to try. Width goes first (down to half of
 * what was asked), then frame rate, then width again, then colors.
 * state: { s, tune, asked, outSeconds }.
 */
function nextTry({ s, tune = {}, asked, outSeconds = 0 }, actualBytes, targetBytes) {
  const need = Math.min(0.94, (targetBytes * FIT_SAFETY) / Math.max(1, actualBytes)); // how much smaller it must get
  const ns = { ...s }; const nt = { ...tune };
  const askedW = asked && asked.width ? asked.width : s.width;
  const narrower = (floor) => { const w = even(Math.max(floor, Math.round(s.width * Math.sqrt(need)))); if (w >= s.width) return false; ns.width = w; return true; };
  const softFloor = Math.max(LIMITS.width[0], even(askedW * 0.5));
  if (s.format === 'mp4') {
    // The first try is by quality. Over the limit, the bitrate it really used is cut down to fit.
    const k = tune.kbps || Math.floor((actualBytes * 8) / Math.max(0.2, outSeconds) / 1000) + 1;
    if (k > KBPS_FLOOR) { nt.kbps = Math.max(KBPS_FLOOR, Math.floor(k * need)); return { s: ns, tune: nt, changed: 'bitrate' }; }
    if (narrower(LIMITS.width[0])) return { s: ns, tune: nt, changed: 'width' };
    return null;
  }
  if (s.format === 'webp') {
    const q = tune.q == null ? QUALITY[s.quality].webp : tune.q;
    if (q > 30) { nt.q = Math.max(30, Math.floor(q * Math.max(0.6, need))); return { s: ns, tune: nt, changed: 'quality' }; }
  }
  if (s.width > softFloor && narrower(softFloor)) return { s: ns, tune: nt, changed: 'width' };
  if (s.fps > 10) { ns.fps = Math.max(10, Math.floor(s.fps * Math.max(0.5, need))); return { s: ns, tune: nt, changed: 'fps' }; }
  if (narrower(LIMITS.width[0])) return { s: ns, tune: nt, changed: 'width' };
  if (s.fps > LIMITS.fps[0]) { ns.fps = Math.max(LIMITS.fps[0], Math.floor(s.fps * Math.max(0.5, need))); return { s: ns, tune: nt, changed: 'fps' }; }
  if (s.format === 'gif' && s.colors > 32) { ns.colors = s.colors / 2; return { s: ns, tune: nt, changed: 'colors' }; }
  return null;
}
/**
 * Where to start when the test encode already says the first try would be over: tries that cannot
 * fit are skipped. A file that is already under its limit starts, and stays, as asked.
 */
function firstTry({ s, asked, outSeconds = 0 }, estimate, targetBytes) {
  let cur = { s: { ...s }, tune: {}, asked, outSeconds };
  let est = estimate;
  if (!(est > 0)) return cur;
  for (let i = 0; i < MAX_TRIES && est > targetBytes * FIT_SAFETY; i++) {
    const n = nextTry(cur, est, targetBytes);
    if (!n) break;
    if (n.changed === 'bitrate') return { ...cur, s: n.s, tune: n.tune }; // a bitrate is exact enough to stop guessing
    // What the change is expected to save, so the loop knows when to stop guessing.
    const ratio = n.changed === 'width' ? (n.s.width / cur.s.width) ** 2 : n.changed === 'fps' ? n.s.fps / cur.s.fps : n.changed === 'colors' ? 0.8 : (n.tune.q || 1) / (cur.tune.q || QUALITY[s.quality].webp);
    est *= ratio;
    cur = { ...cur, s: n.s, tune: n.tune };
  }
  return cur;
}
/** What a size limit changed, in plain words, or '' when nothing had to change. */
function fitNote(asked, used, tune = {}) {
  const parts = [];
  if (used.width < asked.width) parts.push(`${used.width} px wide`);
  if (used.fps < asked.fps) parts.push(`${used.fps} frames a second`);
  if (used.colors < asked.colors && used.format === 'gif') parts.push(`${used.colors} colors`);
  if (tune.q != null || tune.kbps) parts.push('a lower picture quality');
  return parts.length ? `Made at ${parts.join(', ')} to fit.` : '';
}

/** Reads ffmpeg's "-progress" lines and reports how far into the output it is, in seconds. */
function createProgressParser(onProgress) {
  let buf = '', sec = 0;
  return (chunk) => {
    buf += chunk;
    const lines = buf.split(/\r?\n/);
    buf = lines.pop();
    for (const line of lines) {
      const m = /^out_time_(?:us|ms)=(-?\d+)/.exec(line);
      if (m) sec = Math.max(0, Number(m[1]) / 1e6);
      else if (/^progress=/.test(line)) onProgress({ seconds: sec, done: /=end/.test(line) });
    }
  };
}
const percentOf = (seconds, outSeconds) => Math.max(0, Math.min(99, Math.round((seconds / Math.max(0.05, outSeconds)) * 100)));

/** Bold fonts to look for, in order, for the caption. The first one on disk is used. */
function fontCandidates(platform = process.platform, env = process.env) {
  if (platform === 'win32') {
    const dir = path.join(env.WINDIR || env.SystemRoot || 'C:\\Windows', 'Fonts');
    return ['arialbd.ttf', 'segoeuib.ttf', 'verdanab.ttf', 'arial.ttf', 'segoeui.ttf'].map((f) => path.join(dir, f));
  }
  if (platform === 'darwin') return ['/System/Library/Fonts/Supplemental/Arial Bold.ttf', '/Library/Fonts/Arial Bold.ttf', '/System/Library/Fonts/Supplemental/Arial.ttf'];
  return ['/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf', '/usr/share/fonts/TTF/DejaVuSans-Bold.ttf'];
}

module.exports = {
  VIDEO_EXT, MB, LIMITS, FPS_CHOICES, WIDTH_CHOICES, SPEED_CHOICES, TARGET_CHOICES, FORMATS, DITHERS, COLOR_CHOICES, ASPECTS, QUALITY, CAPTION_SIZES, CAPTION_MAX,
  FONT_FILE, captionFile, MAX_TRIES, BOOMERANG_MAX_BYTES, boomerangBytes,
  normalize, parseProbe, cropRect, wrapCaption, layout, planJob, planWith, outName, outPath,
  chain, argsPalette, argsGif, argsGifSample, argsWebp, argsMp4, argsFinal, argsSample,
  samplePieces, estimateBytes, kbpsForTarget, nextTry, firstTry, fitNote, createProgressParser, percentOf, fontCandidates,
};
