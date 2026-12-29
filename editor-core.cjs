// editor-core.cjs — the pure core of the Mission Control video editor (Maestro-style
// timeline). No I/O, no ffmpeg: this is the project model + timeline math + the
// ffmpeg argument plan for a real export. The IPC layer (editor-ipc.cjs) owns the
// file system, spawns ffmpeg, and mirrors long exports into jobs-core.
//
// Design goals (from DIRECTIVE-VIDEO-UPGRADE.md §2):
//   - a project is an ordered list of clips, each a range [inSec, outSec) of a source file;
//   - place / reorder / trim / split / delete are all pure, testable transforms;
//   - export normalizes every segment to one codec/fps/size (so mixed sources join
//     cleanly) and then concat-copies them into the final mp4.
//
// Nothing here touches the GPU. The per-clip ComfyUI regeneration round trip (later
// phase) will produce a NEW source file and swap it into the same slot.
'use strict';

let _seq = 0;
function uid(prefix) { _seq += 1; return prefix + '-' + Date.now().toString(36) + '-' + _seq.toString(36); }

/** Create a new empty edit project. */
function createProject({ name = 'Untitled', width = 1920, height = 1080, fps = 30, id = null } = {}) {
  return {
    v: 1,
    id: id || uid('edp'),
    name: String(name),
    ts: Date.now(),
    // Output canvas. Every segment is scaled+letterboxed to this so mixed sources join.
    width: even(width, 2), height: even(height, 2), fps: Math.max(1, Math.round(fps) || 30),
    clips: [],
  };
}

/** Add a clip to the timeline. `clip` = { source, inSec?, outSec?, label? }.
 *  If outSec is omitted it defaults to the whole file (caller supplies durationSec). */
function addClip(project, clip) {
  const p = clone(project);
  const inSec = Math.max(0, Number(clip.inSec) || 0);
  const durationSec = Number(clip.durationSec);
  const outSec = Number.isFinite(Number(clip.outSec)) ? Number(clip.outSec)
    : (Number.isFinite(durationSec) && durationSec > 0 ? inSec + durationSec : inSec + 1);
  p.clips.push({
    id: clip.id || uid('cl'),
    source: String(clip.source || ''),
    inSec: round3(inSec),
    outSec: round3(Math.max(inSec, outSec)),
    label: clip.label ? String(clip.label) : '',
  });
  return p;
}

/** Trim a clip to a new [inSec, outSec) (seconds, relative to the SOURCE file). */
function trimClip(project, index, inSec, outSec) {
  const p = clone(project);
  const c = p.clips[index];
  if (!c) return p;
  c.inSec = round3(Math.max(0, Number(inSec) || 0));
  c.outSec = round3(Math.max(c.inSec, Number(outSec) || 0));
  return p;
}

/** Split a clip at `atSec` (seconds relative to the SOURCE file) into two adjacent
 *  clips. If atSec is not strictly inside the clip, return unchanged. */
function splitClip(project, index, atSec) {
  const p = clone(project);
  const c = p.clips[index];
  if (!c) return p;
  const at = Number(atSec);
  if (!(at > c.inSec && at < c.outSec)) return p;
  const a = { ...c, id: uid('cl'), outSec: round3(at) };
  const b = { ...c, id: uid('cl'), inSec: round3(at) };
  p.clips.splice(index, 1, a, b);
  return p;
}

/** Remove a clip by index. */
function removeClip(project, index) {
  const p = clone(project);
  p.clips.splice(index, 1);
  return p;
}

/** Move a clip from one position to another (reorder). */
function moveClip(project, from, to) {
  const p = clone(project);
  if (from < 0 || from >= p.clips.length) return p;
  const [item] = p.clips.splice(from, 1);
  to = Math.max(0, Math.min(p.clips.length, to));
  p.clips.splice(to, 0, item);
  return p;
}

function clipDuration(c) { return Math.max(0, (c.outSec || 0) - (c.inSec || 0)); }
function timelineDuration(p) { return (p.clips || []).reduce((s, c) => s + clipDuration(c), 0); }

/** Map an absolute timeline time to { index, offsetInClip } or null if past the end. */
function locate(p, t) {
  let acc = 0;
  for (let i = 0; i < p.clips.length; i++) {
    const d = clipDuration(p.clips[i]);
    if (t < acc + d) return { index: i, offsetInClip: t - acc };
    acc += d;
  }
  return null;
}

// --- export plan (pure ffmpeg arg builders) ------------------------------------

function even(n, m) { n = Math.round(n); return (n % m) ? n + (m - n % m) : n; }
function round3(n) { return Math.round(n * 1000) / 1000; }
function clone(o) { return JSON.parse(JSON.stringify(o)); }

/** Build the full ffmpeg plan to render a project to one mp4.
 *  Returns:
 *    { segments: [ { source, inSec, outSec, out: <seg path>, args: [...] } ],
 *      concatListPath, concatArgs: [...], outPath }
 *  The caller (editor-ipc) writes the concat list file and runs each ffmpeg argv in
 *  order. Segments are normalized to the project canvas so mixed sources concat.
 */
/** The per-clip canvas filter (letterbox onto the project canvas). Export segments and the monitor frame use it. */
function segmentVf(W, H, FPS) {
  return `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=${FPS},format=yuv420p`;
}

// --- text track -----------------------------------------------------------------
const TEXT_DEFAULTS = { x: 0.5, y: 0.82, size: 0.065, color: '#ffffff', box: false };
/** Whitelisted text items: { id, text, startSec, endSec, x, y (0-1 centre), size (fraction of the short side), color, box }. */
function cleanTexts(list) {
  return (Array.isArray(list) ? list : []).map((t) => ({
    id: String(t && t.id || 'tx-' + Math.random().toString(36).slice(2, 8)).slice(0, 40),
    text: String(t && t.text || '').slice(0, 200),
    startSec: Math.max(0, round3(Number(t && t.startSec) || 0)),
    endSec: Math.max(0, round3(Number(t && t.endSec) || 0)),
    x: Math.max(0, Math.min(1, Number.isFinite(Number(t && t.x)) ? Number(t.x) : TEXT_DEFAULTS.x)),
    y: Math.max(0, Math.min(1, Number.isFinite(Number(t && t.y)) ? Number(t.y) : TEXT_DEFAULTS.y)),
    size: Math.max(0.02, Math.min(0.3, Number(t && t.size) || TEXT_DEFAULTS.size)),
    color: /^#[0-9a-f]{6}$/i.test(String(t && t.color || '')) ? String(t.color) : TEXT_DEFAULTS.color,
    box: !!(t && t.box),
  })).filter((t) => t.text.trim() && t.endSec > t.startSec).slice(0, 50);
}
/** ffmpeg filter-path escaping (Windows drive colon, quotes). */
function fpath(p) { return String(p).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'"); }
/**
 * drawtext chain for the text track. textFiles[i] holds item i's text (UTF-8, written by the caller, so no text
 * escaping is needed). offset = timeline time of the input's t=0 (0 for the joined export, the playhead for a
 * single monitor frame). The export text pass and the monitor frame both use this, so they draw the same.
 */
function textFilter(texts, { W, H, fontFile, textFiles, offset = 0 }) {
  return texts.map((t, i) => {
    const fs_ = Math.round(t.size * Math.min(W, H)); // size is a fraction of the short side (9:16 and 16:9 alike)
    const parts = [
      `fontfile='${fpath(fontFile)}'`, `textfile='${fpath(textFiles[i])}'`, 'expansion=none', `fontsize=${fs_}`, `fontcolor=${t.color}`,
      `x=w*${t.x.toFixed(4)}-text_w/2`, `y=h*${t.y.toFixed(4)}-text_h/2`,
      `borderw=${Math.max(1, Math.round(Math.min(W, H) * 0.006))}`, 'bordercolor=black@0.85',
      ...(t.box ? ['box=1', 'boxcolor=black@0.55', `boxborderw=${Math.round(fs_ * 0.35)}`] : []),
      `enable='between(t+${round3(offset)},${t.startSec},${t.endSec})'`,
    ];
    return 'drawtext=' + parts.join(':');
  }).join(',');
}
/** ffmpeg args for one composited monitor frame at timeline time t: the export's canvas filter + text chain, scaled. */
function frameArgs(project, t, { fontFile, textFiles = [], height = 540 } = {}) {
  const hit = locate(project, Math.max(0, Number(t) || 0));
  if (!hit) return null;
  const c = project.clips[hit.index];
  const W = project.width, H = project.height;
  const texts = project.texts || [];
  const tf = texts.length && fontFile ? ',' + textFilter(texts, { W, H, fontFile, textFiles, offset: t }) : '';
  const h = Math.max(120, Math.round(Math.min(height, H) / 2) * 2);
  return ['-hide_banner', '-loglevel', 'error', '-ss', String(round3(c.inSec + hit.offsetInClip)), '-i', c.source, '-frames:v', '1',
    '-vf', `${segmentVf(W, H, project.fps)}${tf},scale=-2:${h}`, '-f', 'image2pipe', '-vcodec', 'mjpeg', '-q:v', '4', '-'];
}

function buildExportPlan(project, { outPath, tmpDir, preset = 'veryfast', crf = 18, fontFile = null } = {}) {
  if (!outPath || !tmpDir) throw new Error('buildExportPlan needs outPath and tmpDir');
  const W = project.width, H = project.height, FPS = project.fps;
  const segs = [];
  project.clips.forEach((c, i) => {
    const segOut = `${tmpDir}/seg-${String(i).padStart(3, '0')}.mp4`;
    const vf = segmentVf(W, H, FPS);
    segs.push({
      index: i, source: c.source, inSec: c.inSec, outSec: c.outSec, out: segOut,
      args: [
        '-ss', String(c.inSec), '-to', String(c.outSec), '-i', c.source,
        '-vf', vf,
        '-c:v', 'libx264', '-preset', String(preset), '-crf', String(crf),
        '-c:a', 'aac', '-ar', '48000', '-ac', '2',
        '-movflags', '+faststart', '-y', segOut,
      ],
    });
  });
  const concatListPath = `${tmpDir}/concat.txt`;
  // Text track: join to a temp file, then one drawtext pass onto the final file (same chain as the monitor).
  const texts = fontFile ? (project.texts || []) : [];
  const joined = texts.length ? `${tmpDir}/joined.mp4` : outPath;
  const textFiles = texts.map((_, i) => `${tmpDir}/text-${i}.txt`);
  return {
    outPath,
    concatListPath,
    concatArgs: ['-f', 'concat', '-safe', '0', '-i', concatListPath, '-c', 'copy', '-movflags', '+faststart', '-y', joined],
    textPass: texts.length ? {
      files: texts.map((t, i) => ({ path: textFiles[i], text: t.text })),
      args: ['-i', joined, '-vf', textFilter(texts, { W, H, fontFile, textFiles }), '-c:v', 'libx264', '-preset', String(preset), '-crf', String(crf), '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', '-y', outPath],
    } : null,
    segments: segs,
    canvas: { width: W, height: H, fps: FPS },
    // The text lines to write into concatListPath (concat demuxer format).
    concatLines: segs.map(s => `file '${s.out.replace(/\\/g, '/').replace(/'/g, "\\'")}'`),
  };
}

module.exports = {
  createProject, addClip, trimClip, splitClip, removeClip, moveClip,
  clipDuration, timelineDuration, locate, buildExportPlan, segmentVf, cleanTexts, textFilter, frameArgs, TEXT_DEFAULTS,
};
