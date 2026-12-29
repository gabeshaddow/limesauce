// editor-graph.cjs: the ONE rendering path of the Mission Control editor (Phase 4).
//
// Pure: no I/O, no spawning. Given a v2 project (multi-track: video, overlay, text, captions, audio)
// and a time window, it returns the ffmpeg argv that renders that window. The export, the preview
// clip and the scrub frame are all this same graph:
//   export : window [0, total], project canvas or an export preset, original sources, loudnorm 2-pass
//   preview: window [t, t + n], small height, proxy sources, ultrafast
//   frame  : window [t, t + 1/fps], one frame, proxy sources, mjpeg to a pipe
// Every layer is composited onto a black canvas with overlay (enable = its time range). Time inside the
// graph is ABSOLUTE timeline time: the canvas pts start at the window start, each layer is shifted to
// its own timeline start, so keyframes, fades, drawtext and the libass captions all read timeline t.
'use strict';

const TRACKS = [
  { id: 'v1', kind: 'video', name: 'Video' },
  { id: 'v2', kind: 'overlay', name: 'Overlay' },
  { id: 't1', kind: 'text', name: 'Text' },
  { id: 'c1', kind: 'captions', name: 'Captions' },
  { id: 'a1', kind: 'audio', name: 'Music' },
  { id: 'a2', kind: 'audio', name: 'Sound' },
];
// Still pictures: shown for as long as the item is on the timeline (ffmpeg repeats the one frame).
const STILL_EXT = /\.(png|jpe?g|webp)$/i;
const STILL_SEC = 4;
const isStill = (f) => STILL_EXT.test(String(f || ''));
const KF_PROPS = ['x', 'y', 'scale', 'rotation', 'opacity', 'volume'];
const KF_DEFAULT = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, volume: 1 };
const KF_RANGE = { x: [-2, 2], y: [-2, 2], scale: [0.05, 4], rotation: [-720, 720], opacity: [0, 1], volume: [0, 4] };
const TRANSITIONS = ['crossfade', 'dip', 'slide'];
// Fades per item (ship pass): seconds at the start and the end. The picture fades through its alpha (the
// Video lane fades from and to black, an Overlay fades from and to what is under it) and the sound fades
// with it, in this one graph, so the scrub frame, the preview and the export all show the same fade.
const FADE_MAX = 10;
// Export choices (ship pass). Quality is x264's constant quality and speed; a lower crf is a bigger, cleaner file.
const EXPORT_QUALITY = {
  best: { label: 'Best', crf: 16, preset: 'medium' },
  good: { label: 'Good', crf: 20, preset: 'veryfast' },
  small: { label: 'Small file', crf: 26, preset: 'veryfast' },
};
const EXPORT_FPS = [24, 25, 30, 50, 60];
// Speed per item (Leftovers b): 0.25x to 4x. The picture is retimed with setpts, the sound with atempo
// (pitch kept), in this one graph, so the scrub frame, the preview and the export all play the same speed.
const SPEED_RANGE = [0.25, 4];
const PRESETS = {
  '9x16-1080': { label: '9:16 1080p', width: 1080, height: 1920 },
  '16x9-1080': { label: '16:9 1080p', width: 1920, height: 1080 },
  '1x1-1080': { label: '1:1 1080p', width: 1080, height: 1080 },
  '9x16-4k': { label: '9:16 4K', width: 2160, height: 3840 },
  '16x9-4k': { label: '16:9 4K', width: 3840, height: 2160 },
  '1x1-4k': { label: '1:1 4K', width: 2160, height: 2160 },
};

const r3 = (n) => Math.round(Number(n) * 1000) / 1000;
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
const clampN = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
/** The whole export choice, checked: size from a preset (or the project), frame rate, quality. */
function exportPlan(project, o = {}) {
  const pr = PRESETS[o.preset] || null;
  const fps = EXPORT_FPS.includes(Number(o.fps)) ? Number(o.fps) : Math.max(1, Math.round(Number(project && project.fps) || 30));
  const quality = EXPORT_QUALITY[o.quality] ? o.quality : 'good';
  const q = EXPORT_QUALITY[quality];
  return { preset: pr ? o.preset : null, width: pr ? pr.width : project.width, height: pr ? pr.height : project.height, fps, quality, crf: q.crf, x264: q.preset };
}
/** Times (seconds into a file) for a strip of real frames: evenly spread, each in the middle of its slot. */
function thumbTimes(duration, count) {
  const d = Math.max(0, Number(duration) || 0);
  const n = Math.max(1, Math.min(120, Math.round(Number(count) || 0) || Math.max(6, Math.min(60, Math.round(d / 1.5)))));
  if (!(d > 0)) return [0];
  const step = d / n;
  return Array.from({ length: n }, (_, i) => r3(Math.min(Math.max(0, d - 0.05), (i + 0.5) * step)));
}
const trackKind = (id) => (TRACKS.find((t) => t.id === id) || {}).kind || null;
const speedOf = (it) => { const s = Number(it && it.speed); return Number.isFinite(s) && s > 0 ? clampN(s, SPEED_RANGE[0], SPEED_RANGE[1]) : 1; };
/** Timeline length of an item: its source range played at its speed. */
const itemLen = (it) => Math.max(0, it.outSec - it.inSec) / speedOf(it);
const itemEnd = (it) => r3(it.start + itemLen(it));
/** atempo chain for a speed (each stage kept within 0.5..2, where atempo keeps the best quality). */
function atempoChain(sp) {
  const out = []; let s = sp;
  while (s < 0.5 - 1e-9) { out.push('atempo=0.5'); s /= 0.5; }
  while (s > 2 + 1e-9) { out.push('atempo=2'); s /= 2; }
  if (Math.abs(s - 1) > 1e-6) out.push('atempo=' + r3(s));
  return out;
}
/** Markers (Leftovers b): named points on the timeline, { id, t, name }, sorted by time. */
function cleanMarkers(list) {
  return (Array.isArray(list) ? list : []).map((m, i) => ({ id: String(m && m.id || 'mk-' + i).slice(0, 40), t: Math.max(0, r3(num(m && m.t, 0))), name: String(m && m.name || 'Marker ' + (i + 1)).replace(/[\r\n]/g, ' ').slice(0, 60) }))
    .sort((a, b) => a.t - b.t).slice(0, 200);
}
/** ffmpeg filter-path escaping (Windows drive colon, quotes). */
function fpath(p) { return String(p).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'"); }

function cleanKf(kf) {
  const out = {};
  for (const p of KF_PROPS) {
    const list = Array.isArray(kf && kf[p]) ? kf[p] : [];
    const [lo, hi] = KF_RANGE[p];
    const pts = list.map((k) => ({ t: Math.max(0, r3(num(k && k.t, 0))), v: clampN(num(k && k.v, KF_DEFAULT[p]), lo, hi) }))
      .sort((a, b) => a.t - b.t).filter((k, i, a) => i === 0 || k.t !== a[i - 1].t).slice(0, 200);
    if (pts.length) out[p] = pts;
  }
  return out;
}
function cleanItem(it, i) {
  const track = TRACKS.some((t) => t.id === (it && it.track)) && ['video', 'overlay', 'audio'].includes(trackKind(it.track)) ? it.track : 'v1';
  const inSec = Math.max(0, r3(num(it && it.inSec, 0)));
  const outSec = Math.max(inSec, r3(num(it && it.outSec, 0)));
  const speed = r3(speedOf(it));
  const tin = it && it.tin && TRANSITIONS.includes(it.tin.type) ? { type: it.tin.type, dur: clampN(r3(num(it.tin.dur, 0.5)), 0.1, 5) } : null;
  const fadeIn = clampN(r3(num(it && it.fadeIn, 0)), 0, FADE_MAX), fadeOut = clampN(r3(num(it && it.fadeOut, 0)), 0, FADE_MAX);
  return {
    id: String(it && it.id || 'it-' + i + '-' + Math.random().toString(36).slice(2, 7)).slice(0, 48),
    track, source: String(it && it.source || ''), label: String(it && it.label || '').slice(0, 120),
    start: Math.max(0, r3(num(it && it.start, 0))), inSec, outSec,
    volume: clampN(num(it && it.volume, 1), 0, 4), muted: !!(it && it.muted),
    srcDur: Number.isFinite(Number(it && it.srcDur)) && Number(it.srcDur) > 0 ? r3(it.srcDur) : null,
    hasAudio: it && it.hasAudio === false ? false : true,
    kf: cleanKf(it && it.kf), tin: track === 'v1' ? tin : null,
    ...(speed !== 1 ? { speed } : {}),
    ...(fadeIn > 0 ? { fadeIn } : {}), ...(fadeOut > 0 ? { fadeOut } : {}),
    ...(cleanGrade(it && it.grade) ? { grade: cleanGrade(it.grade) } : {}),
    takes: (Array.isArray(it && it.takes) ? it.takes : []).slice(0, 20).map((t) => ({ source: String(t && t.source || ''), inSec: Math.max(0, r3(num(t && t.inSec, 0))), outSec: Math.max(0, r3(num(t && t.outSec, 0))), label: String(t && t.label || '').slice(0, 80), at: num(t && t.at, 0) })).filter((t) => t.source),
  };
}
/** v1 (an ordered clip list) or v2 -> the v2 multi-track shape. Texts/captions are cleaned by the caller. */
function migrate(p) {
  const src = p && typeof p === 'object' ? p : {};
  // v2 items win; a v1 clip list is read when there are no items (older callers save only `clips`).
  let items = Array.isArray(src.items) && (src.items.length || !(Array.isArray(src.clips) && src.clips.length)) ? src.items : null;
  if (!items) {
    let acc = 0;
    items = (Array.isArray(src.clips) ? src.clips : []).map((c) => {
      const d = Math.max(0, num(c && c.outSec, 0) - num(c && c.inSec, 0));
      const it = { id: c && c.id, track: 'v1', source: c && c.source, label: c && c.label, start: acc, inSec: c && c.inSec, outSec: c && c.outSec };
      acc += d; return it;
    });
  }
  return { ...src, v: 2, items: items.map(cleanItem).filter((it) => it.source && it.outSec > it.inSec).slice(0, 400) };
}
function totalOf(p) {
  let end = 0;
  for (const it of p.items || []) end = Math.max(end, itemEnd(it));
  return r3(end);
}
/** Video length = end of the last video/overlay item (audio and text never extend the picture past it, unless there is no video). */
function videoTotal(p) {
  let end = 0;
  for (const it of p.items || []) if (trackKind(it.track) !== 'audio') end = Math.max(end, itemEnd(it));
  return r3(end || totalOf(p));
}

/** Value of a keyframe list at item-local time T (piecewise linear, flat outside). */
function kfAt(list, def, T) {
  if (!list || !list.length) return def;
  if (T <= list[0].t) return list[0].v;
  for (let i = 1; i < list.length; i++) if (T < list[i].t) { const a = list[i - 1], b = list[i]; return a.v + (b.v - a.v) * (T - a.t) / (b.t - a.t); }
  return list[list.length - 1].v;
}
/** The same curve as an ffmpeg expression in T (an expression string for item-local seconds). */
function kfExpr(list, def, T) {
  const f = (n) => String(r3(n));
  if (!list || !list.length) return f(def);
  if (list.length === 1) return f(list[0].v);
  let e = f(list[list.length - 1].v);
  for (let i = list.length - 1; i >= 1; i--) {
    const a = list[i - 1], b = list[i];
    const seg = `${f(a.v)}+(${f(b.v - a.v)})*((${T})-${f(a.t)})/${f(Math.max(0.001, b.t - a.t))}`;
    e = `if(lt(${T},${f(b.t)}),${seg},${e})`;
  }
  return `if(lt(${T},${f(list[0].t)}),${f(list[0].v)},${e})`;
}
/** A light colour grade on one clip: eq (brightness, contrast, saturation, gamma) + midtone colour balance.
 *  Clamped to gentle ranges; null when it would change nothing. */
const GRADE_RANGE = { brightness: [-0.2, 0.2], contrast: [0.8, 1.3], saturation: [0.6, 1.5], gamma: [0.7, 1.4], rm: [-0.3, 0.3], gm: [-0.3, 0.3], bm: [-0.3, 0.3] };
const GRADE_DEFAULT = { brightness: 0, contrast: 1, saturation: 1, gamma: 1, rm: 0, gm: 0, bm: 0 };
function cleanGrade(g) {
  if (!g || typeof g !== 'object') return null;
  const out = {};
  for (const [k, [lo, hi]] of Object.entries(GRADE_RANGE)) out[k] = r3(clampN(num(g[k], GRADE_DEFAULT[k]), lo, hi)) + 0; // + 0 turns -0 into 0
  return Object.keys(GRADE_RANGE).some((k) => Math.abs(out[k] - GRADE_DEFAULT[k]) > 0.0005) ? out : null;
}
function gradeFilters(g) {
  const c = cleanGrade(g);
  if (!c) return [];
  const f = [`eq=brightness=${c.brightness}:contrast=${c.contrast}:saturation=${c.saturation}:gamma=${c.gamma}`];
  if (c.rm || c.gm || c.bm) f.push(`colorbalance=rm=${c.rm}:gm=${c.gm}:bm=${c.bm}`);
  return f;
}
const animated = (list) => !!(list && list.length > 1 && list.some((k) => k.v !== list[0].v));
const constOf = (list, def) => (list && list.length ? list[0].v : def);

/**
 * Build the render for window [start, start + seconds).
 * opts: { start, seconds, width, height (canvas, default the project), outHeight (final scale, preview),
 *         resolve(source) -> path (proxy or original), fontFile, textFiles[], assFile, fontsDir,
 *         loudness: { I, TP, LRA, measured? } | null, mode: 'export'|'preview'|'frame'|'measure',
 *         output, crf, preset }
 * Returns { args, inputs, total, window }.
 */
function buildRender(project, opts = {}) {
  const p = project;
  const W = Math.round(opts.width || p.width), H = Math.round(opts.height || p.height), FPS = Math.max(1, Math.round(opts.fps || p.fps || 30));
  const total = videoTotal(p);
  const ws = r3(Math.max(0, num(opts.start, 0)));
  const we = r3(Math.min(total, ws + Math.max(1 / FPS, num(opts.seconds, total - ws))));
  const dur = r3(Math.max(1 / FPS, we - ws));
  const mode = opts.mode || 'export';
  const resolve = opts.resolve || ((s) => s);
  const args = ['-hide_banner', '-nostdin', '-y'];
  const inputs = [];
  const f = [];
  const vis = (p.items || []).filter((it) => trackKind(it.track) === 'video' || trackKind(it.track) === 'overlay');
  // Draw order: main video track first (by start), then the overlay track on top.
  vis.sort((a, b) => (a.track === b.track ? a.start - b.start : a.track === 'v1' ? -1 : 1));
  const mainSorted = vis.filter((it) => it.track === 'v1').sort((a, b) => a.start - b.start);
  const nextOf = (it) => mainSorted.find((b) => b.start >= itemEnd(it) - 0.002 && b !== it && b.tin) || null;
  const nextAny = (it) => mainSorted.find((b) => b !== it && b.start >= itemEnd(it) - 0.002) || null;
  // How long an item keeps showing past its own end (an incoming crossfade/slide overlaps it).
  const tailOf = (it) => {
    if (it.track !== 'v1') return 0;
    const n = nextAny(it);
    if (!n || !n.tin || Math.abs(n.start - itemEnd(it)) > 0.05 || n.tin.type === 'dip') return 0;
    return Math.min(n.tin.dur, Math.max(0, itemEnd(n) - n.start));
  };

  const V = mode !== 'measure'; // a loudness measure pass reads only the sound
  // The canvas counts whole frames (its time base is one frame), so its first frame is put on the exact
  // frame the window starts on. Written as seconds it was cut to three decimals first (8.0333 became
  // 8.033), landed one frame early, and the layer for that moment was not drawn: a black frame.
  if (V) f.push(`color=c=black:s=${W}x${H}:r=${FPS}:d=${dur},format=yuv420p,setpts=N+${Math.round(ws * FPS)}[base0]`);
  let last = 'base0';
  let li = 0;
  const audioLabels = [];
  for (const it of vis) {
    const tail = tailOf(it);
    const s = it.start, e = itemEnd(it) + tail;
    if (e <= ws + 1e-6 || s >= we - 1e-6) continue;
    const cs = Math.max(s, ws), ce = Math.min(e, we);
    const sp = speedOf(it);
    const skip = r3(cs - s);
    const srcIn = r3(it.inSec + skip * sp);
    const readLen = r3(ce - cs);
    const k = inputs.length;
    inputs.push({ source: it.source, path: resolve(it.source), ss: srcIn, t: r3(readLen * sp), item: it.id, speed: sp });
    // A window that starts inside the clip seeks 2 ms early: the time is rounded to a millisecond, and a
    // seek a hair past a frame's own time would skip that frame and show the next one.
    if (isStill(it.source)) args.push('-f', 'image2', '-pattern_type', 'none', '-loop', '1', '-framerate', String(FPS), '-t', String(r3(readLen * sp + 0.05 * sp)), '-i', it.source);
    else args.push('-ss', String(skip > 0 ? Math.max(0, r3(srcIn - 0.002)) : srcIn), '-t', String(r3(readLen * sp + 0.05 * sp)), '-i', resolve(it.source));
    const T = `(t-${r3(s)})`;
    const kf = it.kf || {};
    const chain = [sp === 1 ? `setpts=PTS-STARTPTS+${r3(cs)}/TB` : `setpts=(PTS-STARTPTS)/${r3(sp)}+${r3(cs)}/TB`, `fps=${FPS}`, `scale=${W}:${H}:force_original_aspect_ratio=decrease`, 'setsar=1', ...gradeFilters(it.grade)];
    // A tail past the source's last frame holds that frame (crossfade into the next clip).
    if (tail > 0) chain.push(`tpad=stop_mode=clone:stop_duration=${r3(tail + 0.1)}`);
    chain.push('format=yuva420p');
    const rotA = animated(kf.rotation), rotC = constOf(kf.rotation, 0);
    const scA = animated(kf.scale), scC = constOf(kf.scale, 1);
    if (rotA || Math.abs(rotC) > 0.01) {
      const a = rotA ? `(${kfExpr(kf.rotation, 0, T)})*PI/180` : `${r3(rotC)}*PI/180`;
      chain.push(`rotate=a='${a}':c=none:ow='hypot(iw,ih)':oh='ow'`);
    }
    if (scA || Math.abs(scC - 1) > 0.001) {
      const maxS = Math.max(...(kf.scale || [{ v: scC }]).map((x) => x.v), 1);
      if (scA) {
        const S = kfExpr(kf.scale, 1, T);
        chain.push(`scale=w='max(2,trunc(iw*(${S})/2)*2)':h='max(2,trunc(ih*(${S})/2)*2)':eval=frame`);
        // Keep one frame size for the overlay: pad onto a fixed transparent frame big enough for the largest scale.
        chain.push(`pad=w='ceil(${W}*${r3(maxS)}*1.5/2)*2':h='ceil(${H}*${r3(maxS)}*1.5/2)*2':x='(ow-iw)/2':y='(oh-ih)/2':color=black@0:eval=frame`);
      } else chain.push(`scale=w='max(2,trunc(iw*${r3(scC)}/2)*2)':h='max(2,trunc(ih*${r3(scC)}/2)*2)'`);
    }
    // Opacity: constant -> one multiply; animated -> per-frame alpha expression.
    if (animated(kf.opacity)) chain.push(`geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='alpha(X,Y)*clip(${kfExpr(kf.opacity, 1, 'T-' + r3(s))},0,1)'`);
    else if (constOf(kf.opacity, 1) < 0.999) chain.push(`geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='alpha(X,Y)*${r3(constOf(kf.opacity, 1))}'`);
    // Fades: the item's own fade in and out, on its alpha (so what is under it shows through).
    const fd = fadesOf(it);
    if (fd.in > 0) chain.push(`fade=t=in:st=${r3(s)}:d=${r3(fd.in)}:alpha=1`);
    if (fd.out > 0) chain.push(`fade=t=out:st=${r3(itemEnd(it) - fd.out)}:d=${r3(fd.out)}:alpha=1`);
    // Transitions: this item's way in (tin), and a dip out when the next clip dips in.
    if (it.tin && it.track === 'v1') {
      const d = Math.min(it.tin.dur, itemLen(it));
      if (it.tin.type === 'crossfade') chain.push(`fade=t=in:st=${r3(s)}:d=${r3(d)}:alpha=1`);
      if (it.tin.type === 'dip') chain.push(`fade=t=in:st=${r3(s)}:d=${r3(d / 2)}:color=black`);
    }
    const nx = it.track === 'v1' ? nextOf(it) : null;
    if (nx && nx.tin.type === 'dip' && Math.abs(nx.start - itemEnd(it)) < 0.05) { const d = Math.min(nx.tin.dur, itemLen(it)); chain.push(`fade=t=out:st=${r3(itemEnd(it) - d / 2)}:d=${r3(d / 2)}:color=black`); }
    if (V) f.push(`[${k}:v]${chain.join(',')}[L${li}]`);
    // Position: centre + x/y offsets (fractions of the canvas); slide = the incoming clip moves in from the right.
    const xs = animated(kf.x) ? kfExpr(kf.x, 0, T) : String(r3(constOf(kf.x, 0)));
    const ys = animated(kf.y) ? kfExpr(kf.y, 0, T) : String(r3(constOf(kf.y, 0)));
    let xe = `(W-w)/2+(${xs})*W`;
    if (it.tin && it.tin.type === 'slide' && it.track === 'v1') xe = `(W-w)/2+(${xs})*W+W*max(0,1-(t-${r3(s)})/${r3(Math.min(it.tin.dur, itemLen(it)))})`;
    const ye = `(H-h)/2+(${ys})*H`;
    const ev = /t/.test(xe + ye) ? ':eval=frame' : '';
    if (V) f.push(`[${last}][L${li}]overlay=x='${xe}':y='${ye}'${ev}:eof_action=pass:enable='between(t,${r3(s)},${r3(e - 0.0001)})'[B${li}]`);
    last = `B${li}`;
    // Audio of video items (overlay clips too, unless muted).
    if (mode !== 'frame' && !it.muted && it.hasAudio !== false && !isStill(it.source)) audioLabels.push(audioChain(f, k, it, { cs, ws, skip, readLen: r3(Math.min(itemEnd(it), we) - cs), li }));
    li += 1;
  }
  // Music / audio track items.
  if (mode !== 'frame') {
    for (const it of (p.items || []).filter((x) => trackKind(x.track) === 'audio')) {
      const s = it.start, e = itemEnd(it);
      if (e <= ws + 1e-6 || s >= we - 1e-6 || it.muted) continue;
      const cs = Math.max(s, ws), ce = Math.min(e, we);
      const sp = speedOf(it);
      const skip = r3(cs - s), srcIn = r3(it.inSec + skip * sp), readLen = r3(ce - cs);
      const k = inputs.length;
      inputs.push({ source: it.source, path: it.source, ss: srcIn, t: r3(readLen * sp), item: it.id, speed: sp });
      args.push('-ss', String(srcIn), '-t', String(r3(readLen * sp + 0.05 * sp)), '-i', it.source);
      audioLabels.push(audioChain(f, k, it, { cs, ws, skip, readLen, li }));
      li += 1;
    }
  }
  // Text track (drawtext, timeline t) then captions (libass, timeline t), then back to window time.
  let v = last;
  const texts = (opts.fontFile ? (p.texts || []) : []).filter((x) => x.endSec > ws && x.startSec < we);
  const post = [];
  if (texts.length) {
    const idx = (p.texts || []).map((x, i) => ({ x, i })).filter(({ x }) => texts.includes(x));
    post.push(idx.map(({ x, i }) => drawtextOf(x, { W, H, FPS, fontFile: (opts.fontFiles || [])[i] || opts.fontFile, textFile: (opts.textFiles || [])[i] })).join(','));
  }
  if (opts.assFile) post.push(`subtitles=filename='${fpath(opts.assFile)}'${opts.fontsDir ? `:fontsdir='${fpath(opts.fontsDir)}'` : ''}`);
  post.push('setpts=PTS-STARTPTS');
  if (opts.outHeight && opts.outHeight < H) post.push(`scale=-2:${Math.max(2, Math.round(opts.outHeight / 2) * 2)}`, 'setsar=1');
  post.push('format=yuv420p');
  if (V) f.push(`[${v}]${post.join(',')}[vout]`);
  // Audio mix: silence bed for the whole window + every audio chain, then loudness.
  if (mode !== 'frame') {
    f.push(`anullsrc=r=48000:cl=stereo,atrim=0:${dur}[sil]`);
    const mixIn = ['[sil]', ...audioLabels.map((l) => `[${l}]`)].join('');
    let mix = `${mixIn}amix=inputs=${audioLabels.length + 1}:normalize=0:duration=first:dropout_transition=0`;
    // With no sound in the window there is nothing to level, and levelling under three seconds of pure
    // silence makes ffmpeg write numbers the sound encoder refuses (found in review).
    const L = audioLabels.length ? opts.loudness : null;
    if (L) {
      const base = `loudnorm=I=${num(L.I, -14)}:TP=${num(L.TP, -1.5)}:LRA=${num(L.LRA, 11)}`;
      if (mode === 'measure') mix += `,${base}:print_format=json`;
      // An edit with no sound at all measures as minus infinity; there is nothing to level, and ffmpeg
      // refuses the number, so the levelling is left out (found in review: silent edits would not export).
      else if (L.measured && !measuredOk(L.measured)) mix += '';
      else if (L.measured) mix += `,${base}:measured_I=${L.measured.input_i}:measured_TP=${L.measured.input_tp}:measured_LRA=${L.measured.input_lra}:measured_thresh=${L.measured.input_thresh}:offset=${L.measured.target_offset}:linear=true`;
      else mix += `,${base}`;
      mix += ',aresample=48000';
    }
    f.push(`${mix},atrim=0:${dur},asetpts=PTS-STARTPTS[aout]`);
  }
  args.push('-filter_complex', f.join(';'));
  if (mode === 'measure') args.push('-map', '[aout]', '-f', 'null', '-');
  if (mode === 'frame') {
    args.push('-map', '[vout]', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-q:v', '4', '-');
  } else if (mode !== 'measure') {
    const crf = num(opts.crf, mode === 'preview' ? 28 : 18);
    const preset = opts.preset || (mode === 'preview' ? 'ultrafast' : 'veryfast');
    args.push('-map', '[vout]', '-map', '[aout]', '-c:v', 'libx264', '-preset', preset, '-crf', String(crf), '-pix_fmt', 'yuv420p', '-r', String(FPS),
      '-c:a', 'aac', '-b:a', mode === 'preview' ? '128k' : '256k', '-ar', '48000', '-t', String(dur), '-movflags', '+faststart');
    if (opts.progress) args.push('-progress', 'pipe:1', '-nostats');
    args.push(opts.output || 'out.mp4');
  }
  return { args: args.map(String), inputs, total, window: { start: ws, end: we, seconds: dur }, canvas: { W, H, FPS } };
}

/** An item's fades, never longer together than the item itself. */
function fadesOf(it) {
  const len = itemLen(it);
  let a = clampN(num(it && it.fadeIn, 0), 0, FADE_MAX), b = clampN(num(it && it.fadeOut, 0), 0, FADE_MAX);
  if (a + b > len && a + b > 0) { const k = len / (a + b); a *= k; b *= k; }
  return { in: r3(a), out: r3(b) };
}
function audioChain(f, k, it, { cs, ws, skip, readLen, li }) {
  const kf = it.kf || {};
  const T = `(t+${r3(skip)})`;
  let vol = animated(kf.volume) ? `${r3(it.volume)}*(${kfExpr(kf.volume, 1, T)})` : String(r3(it.volume * constOf(kf.volume, 1)));
  // Fades on the sound: a straight ramp over the same seconds as the picture fade, exact in any window.
  const fd = fadesOf(it);
  if (fd.in > 0) vol = `(${vol})*clip(${T}/${r3(fd.in)},0,1)`;
  if (fd.out > 0) vol = `(${vol})*clip((${r3(itemLen(it))}-${T})/${r3(fd.out)},0,1)`;
  const ch = ['asetpts=PTS-STARTPTS', 'aresample=48000', 'aformat=sample_fmts=fltp:channel_layouts=stereo', ...atempoChain(speedOf(it)), `volume='${vol}':eval=frame`];
  // Crossfades also blend the sound: the incoming clip fades in over the transition.
  if (it.tin && it.tin.type !== 'slide' && skip < it.tin.dur) ch.push(`afade=t=in:st=0:d=${r3(Math.max(0.01, it.tin.dur - skip))}`);
  ch.push(`atrim=0:${r3(readLen)}`);
  const delay = Math.round((cs - ws) * 1000);
  if (delay > 0) ch.push(`adelay=${delay}:all=1`);
  f.push(`[${k}:a]${ch.join(',')}[A${li}]`);
  return `A${li}`;
}

/**
 * A caption look on a picture of this shape. The looks are drawn for a tall phone video: their size goes by the
 * height, and they stay clear of the phone's buttons. On a wide or square picture that made the words tiny, off
 * the middle and half way up. There they get the size they have on a phone, in the middle, near the bottom.
 * `own` is the height a person or a tool picked for this project (percent from the top); it always wins.
 */
function captionShape(C, W, H, own = 0) {
  if (H > W) return { captions: { ...C, ...(own ? { positionPct: own } : {}) }, platform: 'all' };
  const size = Math.min(0.13, (Number(C && C.size) || 0.055) * (16 / 9));
  return { captions: { ...C, size: Math.round(size * 10000) / 10000, positionPct: own || (W / H > 1.2 ? 86 : 82) }, platform: 'wide' };
}

/**
 * Words that fit the picture (found in review: a long title ran off both sides, because drawtext never
 * wraps). Lines break between words so each fits about nine tenths of the width at this text size; a line
 * break the user typed is kept. The page wraps the quick text the same way (lib/editorView.ts wrapText).
 */
function wrapText(text, { W, H, size }) {
  const px = Math.max(1, Number(size) * Math.min(W, H));
  const max = Math.max(6, Math.floor((0.9 * W) / (px * TEXT_CHAR_W)));
  const out = [];
  for (const para of String(text || '').replace(/\r/g, '').split('\n')) {
    let line = '';
    for (const word of para.split(/[ \t]+/).filter(Boolean)) {
      if (line && (line + ' ' + word).length > max) { out.push(line); line = word; } else line = line ? line + ' ' + word : word;
    }
    out.push(line);
  }
  return out.join('\n');
}
const TEXT_CHAR_W = 0.64; // average letter width of the title font, as a share of the text size

function drawtextOf(t, { W, H, FPS, fontFile, textFile }) {
  const fs_ = Math.round(t.size * Math.min(W, H));
  const parts = [
    `fontfile='${fpath(fontFile)}'`, `textfile='${fpath(textFile)}'`, 'expansion=none', 'text_align=C', `line_spacing=${Math.round(fs_ * 0.12)}`, `fontsize=${fs_}`, `fontcolor=${t.color}`,
    `x=w*${Number(t.x).toFixed(4)}-text_w/2`, `y=h*${Number(t.y).toFixed(4)}-text_h/2`,
    `borderw=${Math.max(1, Math.round(Math.min(W, H) * 0.006))}`, 'bordercolor=black@0.85',
    ...(t.box ? ['box=1', 'boxcolor=black@0.55', `boxborderw=${Math.round(fs_ * 0.35)}`] : []),
    // From the frame nearest its start up to, not into, the frame nearest its end. Text added between two frames was
    // missing on the very frame it was added on, and two texts cut apart shared a frame.
    `enable='gte(t,${r3(t.startSec - 0.49 / FPS)})*lt(t,${r3(t.endSec - 0.49 / FPS)})'`,
  ];
  return 'drawtext=' + parts.join(':');
}

/** Caption words (timeline time) for the video items, from per-source Whisper words (source time). */
function captionWords(project, wordsBySource) {
  const out = [];
  for (const it of (project.items || []).filter((x) => x.track === 'v1' && !x.muted).sort((a, b) => a.start - b.start)) {
    const words = wordsBySource[it.source] || [];
    for (const w of words) {
      if (!(w.s >= it.inSec - 0.05 && w.e <= it.outSec + 0.05 && w.e > w.s)) continue;
      const sp = speedOf(it);
      const s = r3(it.start + Math.max(0, w.s - it.inSec) / sp), e = r3(Math.min(itemEnd(it), it.start + (w.e - it.inSec) / sp));
      if (e > s) out.push({ w: String(w.w).trim(), s, e });
    }
  }
  return out.filter((w) => w.w).sort((a, b) => a.s - b.s);
}

/** A caption look's name as the Editor shows it: no other product's name in brackets or as a word. */
const OTHER_PRODUCTS = /\b(flowstage|capcut|opus ?clip|handbrake)\b/i;
function plainLookName(name) {
  const n = String(name || '').replace(/\s*\(([^)]*)\)\s*$/, (m, inner) => (OTHER_PRODUCTS.test(inner) ? '' : m)).trim();
  return n || 'Look';
}
/** A loudness measure ffmpeg will take back: every number is a real number. */
const measuredOk = (m) => !!m && ['input_i', 'input_tp', 'input_lra', 'input_thresh', 'target_offset'].every((k) => Number.isFinite(Number(m[k])));
/** Parse ffmpeg's loudnorm JSON block from stderr. */
function parseLoudnorm(stderr) {
  const m = String(stderr).match(/\{\s*"input_i"[\s\S]*?\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

module.exports = { captionShape, STILL_EXT, STILL_SEC, isStill, plainLookName, wrapText, measuredOk, FADE_MAX, fadesOf, EXPORT_QUALITY, EXPORT_FPS, exportPlan, thumbTimes, SPEED_RANGE, speedOf, itemLen, atempoChain, cleanMarkers, TRACKS, KF_PROPS, KF_DEFAULT, TRANSITIONS, PRESETS, GRADE_RANGE, cleanGrade, gradeFilters, cleanItem, cleanKf, migrate, totalOf, videoTotal, itemEnd, kfAt, kfExpr, buildRender, captionWords, parseLoudnorm, fpath, trackKind };
