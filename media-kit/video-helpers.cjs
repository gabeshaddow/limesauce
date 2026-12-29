// Pure video helpers shared by the Editor, Perfect Loop, YouTube packs and the ffmpeg builders in media-kit/:
// durations and timestamps, chapters, audio planning, slugs, ffmpeg argument builders, seam scores and the
// publish-pack writer. Moved out of the removed Fireplace pipeline (2026-12-07).
'use strict';
const fs = require('node:fs');
const path = require('node:path');

// ---------- pure helpers ----------
function parseDuration(spec) {
  if (typeof spec === 'number') return Number.isFinite(spec) && spec > 0 ? spec : 0;
  const s = String(spec || '').trim();
  if (!s) return 0;
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  const parts = s.split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n) || n < 0) || parts.length > 3) return 0;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

function formatTimestamp(sec) {
  const t = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function trackTitle(file) {
  return path.basename(String(file || '')).replace(/\.[^.]+$/, '')
    .replace(/^\s*\d{1,3}\s*[-._)]\s*/, '').replace(/_/g, ' ').trim() || 'Track';
}

// Lay the tracks back to back (repeating the list when it is shorter than the
// target) and compute the real start time of every entry from the probed
// durations. The last entry is cut at the target.
function planAudio(tracks, targetSec) {
  const list = (tracks || []).filter((t) => t && Number(t.duration) > 0);
  const target = Number(targetSec) || 0;
  const entries = [];
  if (!list.length || target <= 0) return { entries, total: 0, passes: 0, repeated: false };
  let cursor = 0, i = 0, guard = 0;
  while (cursor < target - 0.001 && guard++ < 100000) {
    const t = list[i % list.length];
    const pass = Math.floor(i / list.length) + 1;
    const dur = Math.min(Number(t.duration), target - cursor);
    entries.push({ path: t.path, title: t.title || trackTitle(t.path), start: cursor, duration: dur, full: Number(t.duration), pass, cut: dur < Number(t.duration) - 0.001 });
    cursor += dur;
    i++;
  }
  const passes = entries.length ? entries[entries.length - 1].pass : 0;
  return { entries, total: cursor, passes, repeated: passes > 1 };
}

// YouTube chapters: first at 0:00, each at least 10 s, at least 3 to show.
function buildChapters(entries) {
  const out = [];
  for (const e of entries || []) {
    if (out.length && e.duration < 10) continue;
    const label = e.pass > 1 ? `${e.title} (album pass ${e.pass})` : e.title;
    out.push({ start: e.start, label, line: `${formatTimestamp(e.start)} ${label}` });
  }
  if (out.length) out[0] = { ...out[0], start: 0, line: `0:00 ${out[0].label}` };
  return { chapters: out, text: out.map((c) => c.line).join('\n'), valid: out.length >= 3 };
}

function renderTemplate(tpl, vars) {
  return String(tpl || '').replace(/\{(\w+)\}/g, (m, k) => (vars && vars[k] != null ? String(vars[k]) : m));
}

function outputSize(srcHeight) {
  return Number(srcHeight) >= 2160 ? { w: 3840, h: 2160, label: '4K' } : { w: 1920, h: 1080, label: '1080p' };
}

function slugify(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'video';
}

function dateStamp(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function concatListLine(file) {
  // ffconcat quoting: wrap in single quotes, escape embedded quotes as '\''.
  return `file '${String(file).replace(/\\/g, '/').replace(/'/g, "'\\''")}'`;
}

// ---------- ffmpeg argument builders ----------
const args = {
  probe(file) {
    return ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height,r_frame_rate', '-of', 'json', file];
  },
  // Tiny grayscale frames on stdout for the loop-join comparison.
  firstFrames(file, w = 64, h = 36) {
    return ['-v', 'error', '-i', file, '-an', '-vf', `scale=${w}:${h}:flags=area,format=gray`, '-frames:v', '2', '-f', 'rawvideo', 'pipe:1'];
  },
  lastFrames(file, w = 64, h = 36) {
    return ['-v', 'error', '-sseof', '-1', '-i', file, '-an', '-vf', `reverse,scale=${w}:${h}:flags=area,format=gray`, '-frames:v', '2', '-f', 'rawvideo', 'pipe:1'];
  },
  // Crossfade the tail into the head: output is (D - F) seconds and its last
  // frame is the frame right before its first frame, so the loop join is smooth.
  crossfade({ input, output, duration, fade = 1 }) {
    const D = Number(duration), F = Math.min(Number(fade) || 1, D / 3);
    const off = Math.max(0, D - 2 * F);
    const fc = `[0:v]split[a][b];[a]trim=start=${F.toFixed(3)},setpts=PTS-STARTPTS[main];[b]trim=end=${F.toFixed(3)},setpts=PTS-STARTPTS[head];[main][head]xfade=transition=fade:duration=${F.toFixed(3)}:offset=${off.toFixed(3)},format=yuv420p[v]`;
    return ['-y', '-hide_banner', '-nostats', '-progress', 'pipe:1', '-i', input, '-filter_complex', fc, '-map', '[v]', '-an', '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-movflags', '+faststart', output];
  },
  // Re-encode the short loop once at the delivery size; the long video then
  // copies it, so a 6 h render takes minutes instead of hours.
  // gop = the loop's frame count: one closed GOP per loop, so each loop point of the stream-copied long video is the
  // loop's own IDR frame (no re-encode seam at any join).
  normalize({ input, output, w, h, fps = 24, gop = 0 }) {
    const g = gop > 0 ? ['-g', String(gop), '-keyint_min', String(gop), '-sc_threshold', '0'] : [];
    return ['-y', '-hide_banner', '-nostats', '-progress', 'pipe:1', '-i', input, '-an',
      '-vf', `scale=${w}:${h}:force_original_aspect_ratio=increase:flags=lanczos,crop=${w}:${h},fps=${fps},format=yuv420p`,
      '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-profile:v', 'high', ...g, '-movflags', '+faststart', output];
  },
  fadeTrack({ input, output, duration, fadeIn = 2, fadeOut = 3 }) {
    const d = Number(duration);
    const fi = Math.min(fadeIn, d / 4), fo = Math.min(fadeOut, d / 4);
    return ['-y', '-hide_banner', '-v', 'error', '-i', input, '-vn',
      '-af', `afade=t=in:st=0:d=${fi.toFixed(3)},afade=t=out:st=${Math.max(0, d - fo).toFixed(3)}:d=${fo.toFixed(3)}`,
      '-ar', '48000', '-ac', '2', '-c:a', 'flac', output];
  },
  extend({ loop, concatList, targetSec, output, endFade = 4 }) {
    const t = Number(targetSec).toFixed(3);
    const a = ['-y', '-hide_banner', '-nostats', '-progress', 'pipe:1', '-stream_loop', '-1', '-i', loop];
    if (concatList) a.push('-f', 'concat', '-safe', '0', '-i', concatList);
    a.push('-map', '0:v:0');
    if (concatList) {
      a.push('-map', '1:a:0', '-af', `afade=t=out:st=${Math.max(0, Number(targetSec) - endFade).toFixed(3)}:d=${endFade}`, '-c:a', 'aac', '-b:a', '320k', '-ar', '48000');
    }
    a.push('-c:v', 'copy', '-t', t, '-movflags', '+faststart', output);
    return a;
  },
  bestFrame({ input, output }) {
    return ['-y', '-hide_banner', '-v', 'error', '-i', input, '-vf', 'thumbnail=120', '-frames:v', '1', '-update', '1', output];
  },
};

// mean absolute difference of two equal-size gray buffers, 0..1
function frameDiff(a, b) {
  const n = Math.min(a.length, b.length);
  if (!n) return 1;
  let s = 0;
  for (let i = 0; i < n; i++) s += Math.abs(a[i] - b[i]);
  return s / n / 255;
}

function loopVerdict(seamDiff, stepDiff) {
  const similarity = Math.max(0, Math.min(1, 1 - seamDiff));
  const allowance = Math.max(stepDiff * 2.5, 0.012);
  const ok = seamDiff <= allowance;
  return {
    similarity: Math.round(similarity * 1000) / 10,
    seamDiff: Math.round(seamDiff * 10000) / 10000,
    stepDiff: Math.round(stepDiff * 10000) / 10000,
    verdict: ok ? 'smooth' : seamDiff <= allowance * 2 ? 'visible' : 'jump',
    advice: ok ? 'The join looks like a normal frame step. Review it by eye once.' : 'The last frame differs from the first more than a normal frame step. Try the crossfade seam fix.',
  };
}

function writePublishPack(dir, p = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const slug = slugify(p.slug || path.basename(dir));
  fs.writeFileSync(path.join(dir, 'title.txt'), String(p.title || '').trim());
  fs.writeFileSync(path.join(dir, 'description.txt'), String(p.description || '').trim());
  fs.writeFileSync(path.join(dir, 'tags.txt'), String(p.tags || '').trim());
  fs.writeFileSync(path.join(dir, 'upload-notes.md'), '# Upload notes: ' + slug + '\n\n' + String(p.notes || '').trim() + '\n');
  let srtFile = null;
  const s = String(p.srt || '').trim();
  if (s && fs.existsSync(s)) {
    srtFile = path.join(dir, path.basename(s).replace(/\.[^.]+$/, '') + '.srt');
    if (path.resolve(s) !== path.resolve(srtFile)) fs.copyFileSync(s, srtFile);
  }
  return { ok: true, folder: dir, srtFile };
}


module.exports = {
  parseDuration, formatTimestamp, planAudio, buildChapters, renderTemplate, outputSize, trackTitle, slugify, dateStamp,
  concatListLine, frameDiff, loopVerdict, args, writePublishPack,
};
