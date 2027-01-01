'use strict';
// Live captions: the caption track of a viral-edited video kept as data, next to a captionless copy of the
// edit, so captions can be fixed in a live WYSIWYG view and re-burned without re-cutting or re-zooming.
//
// Files (next to the video, in a hidden sidecar folder so clip listings never pick them up):
//   <dir>/.live-captions/<base>.nocap.mp4      the edited video before the caption burn (engine output)
//   <dir>/.live-captions/<base>.captions.json  { v, video, nocap, track, versions, edit? }
//   <dir>/.live-captions/<base>.v<N>.mp4       earlier burned versions (Undo), last 3 kept
//
// The ASS for a track is built by the same viral-captions.buildAss the engine uses, so the browser preview
// (JASSUB = libass in WebAssembly) and the ffmpeg burn (libass) read the exact same subtitle file.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const caps = require('./viral-captions.cjs');
const fin = require('./viral-finish.cjs');
const { filterPath } = require('./shrink-filters.cjs');

const ANIMS = ['pop', 'bounce', 'karaoke', 'typewriter', 'phrase', 'box', 'sweep', 'none'];
const PLATFORMS = ['all', 'tiktok', 'reels', 'shorts', 'wide'];
const KEEP_VERSIONS = 3;
const r3 = (x) => Math.round(Number(x) * 1000) / 1000;
const slash = (p) => String(p).replace(/\\/g, '/');
const HEX = /^#[0-9a-fA-F]{6}$/;

/** Line starts (word indices) from the automatic chunking, the same call buildAss makes without lines. */
function autoLineStarts(words, c = {}, W = 1080, H = 1920, platform = 'all', cuts = null) {
  const p = caps.lineParams(c, W, H, null, platform);
  const groups = caps.chunk(words, { wordsPerLine: p.wordsPerLine, maxChars: p.maxChars, cuts });
  const starts = []; let i = 0;
  for (const g of groups) { starts.push(i); i += g.length; }
  return starts;
}

/**
 * Build a caption track from the engine's plan inputs. words = output-timed caption words, marks = emphasis
 * marks, C = the style's caption options, hook = {text, seconds} title, cta = {text, seconds} end card,
 * cuts = output times of the jump cuts (lines never run across one).
 */
function makeTrack({ words = [], marks = [], C = {}, enabled = true, hook = null, cta = null, W = 1080, H = 1920, platform = 'all', duration = 0, styleId = null, styleName = null, cuts = null }) {
  const markAt = new Set((marks || []).map(m => Math.round(m.s * 100)));
  const ws = words.map((w, i) => ({ id: i, w: String(w.w), orig: String(w.w), s: Number(w.s), e: Number(w.e), emph: markAt.has(Math.round(w.s * 100)), mask: null }));
  const captions = { ...C };
  delete captions.lines;
  const cl = cleanCuts(cuts, duration);
  return {
    v: 1, W, H, platform: PLATFORMS.includes(platform) ? platform : 'all', duration: Number(duration) || 0,
    styleId, styleName, enabled: !!enabled, captions,
    words: ws, lineStarts: autoLineStarts(words, C, W, H, PLATFORMS.includes(platform) ? platform : 'all', cl),
    hook: hook && hook.text ? { text: String(hook.text), seconds: Number(hook.seconds) || 2.5 } : null,
    cta: cta && cta.text ? { text: String(cta.text), seconds: Number(cta.seconds) || 1.8 } : null,
    ...(cl.length ? { cuts: cl } : {}),
  };
}
function cleanCuts(cuts, duration) {
  if (!Array.isArray(cuts)) return [];
  const d = Number(duration) || 3600;
  return [...new Set(cuts.map(Number).filter(t => Number.isFinite(t) && t > 0 && t < d + 1).map(t => Math.round(t * 1000) / 1000))].sort((a, b) => a - b).slice(0, 2000);
}

/** Group words by line starts. */
function linesOf(track) {
  const starts = (track.lineStarts || [0]).slice().sort((a, b) => a - b);
  const out = [];
  for (let k = 0; k < starts.length; k++) {
    const a = starts[k], b = k + 1 < starts.length ? starts[k + 1] : track.words.length;
    if (b > a) out.push(track.words.slice(a, b));
  }
  return out;
}

/** The ASS document for a track: identical to what the engine burns for an unedited track. */
function assFor(track) {
  const t = normalizeTrack(track);
  const C = t.captions || {};
  const words = t.words.map(w => ({ w: w.w, s: w.s, e: w.e, emph: !!w.emph, mask: w.mask, ...(w.color ? { color: w.color } : {}) }));
  const lines = linesOf({ ...t, words });
  let ass = caps.buildAss(t.enabled ? words : [], { c: t.enabled ? C : { ...C, style: 'none' }, marks: [], hook: t.hook, W: t.W, H: t.H, platform: t.platform, duration: t.duration, lines: t.enabled ? lines : null, cuts: t.cuts || null });
  if (t.cta && t.cta.text) ass += fin.ctaAss(t.cta.text, t.duration, { seconds: t.cta.seconds || 1.8, H: t.H }) + '\n';
  return ass;
}

/** Validate and clamp a track that came from the renderer. Throws on anything unusable. */
function normalizeTrack(t) {
  if (!t || typeof t !== 'object' || !Array.isArray(t.words)) throw new Error('That caption track is not readable.');
  if (t.words.length > 4000) throw new Error('Too many words in the caption track.');
  const duration = Math.max(0.1, Math.min(3600, Number(t.duration) || 0));
  const words = t.words.map((w, i) => {
    const s = Math.max(0, Math.min(duration, Number(w.s) || 0));
    const e = Math.max(s + 0.02, Math.min(duration + 1, Number(w.e) || s + 0.2));
    const orig = String(w.orig == null ? (w.w == null ? '' : w.w) : w.orig).replace(/[\r\n]/g, ' ').slice(0, 60);
    const text = String(w.w == null ? '' : w.w).replace(/[\r\n]/g, ' ').slice(0, 60);
    return { id: Number.isInteger(w.id) ? w.id : i, w: text.trim() ? text : (orig || '...'), orig, s, e, emph: !!w.emph, mask: w.mask === true ? true : w.mask === false ? false : null, ...(w.color != null && HEX.test(String(w.color)) ? { color: String(w.color) } : {}) };
  });
  for (let i = 1; i < words.length; i++) if (words[i].s < words[i - 1].s) throw new Error('Caption words must stay in order.');
  let starts = Array.isArray(t.lineStarts) ? [...new Set(t.lineStarts.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n < words.length))].sort((a, b) => a - b) : [];
  if (!starts.length || starts[0] !== 0) starts = [0, ...starts.filter(n => n !== 0)];
  const c0 = t.captions || {};
  const C = { ...c0 };
  C.style = ANIMS.includes(c0.style) ? c0.style : 'pop';
  if (c0.font != null) C.font = String(c0.font).replace(/[^\w \-]/g, '').slice(0, 60) || 'Anton';
  if (c0.hookFont != null) C.hookFont = String(c0.hookFont).replace(/[^\w \-]/g, '').slice(0, 60) || undefined;
  for (const k of ['color', 'highlight', 'emphasisColor', 'strokeColor', 'hookColor', 'hookBox', 'upcomingColor', 'spokenColor', 'boxColor', 'boxTextColor']) if (c0[k] != null && !HEX.test(String(c0[k]))) delete C[k];
  const num = (k, lo, hi) => { if (c0[k] != null) { const n = Number(c0[k]); if (Number.isFinite(n)) C[k] = Math.max(lo, Math.min(hi, n)); else delete C[k]; } };
  num('size', 0.02, 0.12); num('positionPct', 5, 95); num('wordsPerLine', 1, 8); num('emphasisScale', 100, 200); num('stroke', 0, 30); num('shadow', 0, 10); num('spacing', -10, 30); num('hookSize', 0.02, 0.1); num('maxChars', 4, 60);
  // caption looks (2026-10-25): active-word pop, upcoming-word opacity, word box padding, emphasis palette
  num('wordPop', 100, 150); num('popFrom', 50, 100); num('popMs', 60, 400); num('upcomingAlpha', 10, 100); num('boxPad', 0, 60);
  if (c0.palette != null) { const p = Array.isArray(c0.palette) ? c0.palette.map(String).filter(h => HEX.test(h)).slice(0, 6) : []; if (p.length) C.palette = p; else delete C.palette; }
  // More caption effects (2026-10-19). These limits only keep out broken numbers: how far a shadow or an echo may
  // really go depends on the letter size and is worked out in viral-captions EFFECTS.
  num('shadowX', -1000, 1000); num('shadowY', -1000, 1000); num('glowOpacity', 0, 100);
  num('lineWords', 1, 8); num('wrapWidth', 30, 200); num('lineSpacing', 50, 200);
  if (C.wordsPerLine) C.wordsPerLine = Math.round(C.wordsPerLine);
  if (C.lineWords) C.lineWords = Math.round(C.lineWords);
  num('soften', 0, 10); num('gooey', 0, 10); num('glow', 0, 30); num('scaleX', 20, 200); num('scaleY', 20, 200); num('opacity', 10, 100); num('offsetY', -400, 400);
  for (const k of ['uppercase', 'profanity', 'emoji', 'bold', 'stripPunctuation', 'italics', 'softenSolid', 'stretch', 'invert', 'boxLine']) if (c0[k] != null) C[k] = !!c0[k];
  if (c0.font != null) C.font = String(c0.font).replace(/[^\w \-]/g, '').slice(0, 60) || 'Anton';
  if (c0.hookFont != null) C.hookFont = String(c0.hookFont).replace(/[^\w \-]/g, '').slice(0, 60) || undefined;
  if (c0.build != null && ['word', 'line', 'showall'].includes(c0.build)) C.build = c0.build;
  if (c0.glowColor != null && HEX.test(String(c0.glowColor))) C.glowColor = String(c0.glowColor);
  if (c0.shadowColor != null && HEX.test(String(c0.shadowColor))) C.shadowColor = String(c0.shadowColor);
  // echo: a field that is missing stays missing, viral-captions has the defaults.
  if (c0.echo && typeof c0.echo === 'object') {
    const e = {};
    const en = (k, lo, hi) => { const n = Number(c0.echo[k]); if (c0.echo[k] != null && Number.isFinite(n)) e[k] = Math.max(lo, Math.min(hi, n)); };
    en('opacity', 0, 100); en('scale', 0, 1000); en('blur', 0, 100); en('x', -1000, 1000); en('y', -1000, 1000);
    if (c0.echo.color != null && HEX.test(String(c0.echo.color))) e.color = String(c0.echo.color);
    C.echo = e.opacity > 0 ? e : undefined;
  }
  // adsr: how a line comes in, settles, holds and leaves. viral-captions EFFECTS.times fits the times to the line, so
  // anything over two seconds could never play and is cut to that here.
  if (c0.adsr && typeof c0.adsr === 'object') {
    const an = (k, lo, hi) => { const n = Number(c0.adsr[k]); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : undefined; };
    const fx = (k, list) => (c0.adsr[k] != null && list.includes(String(c0.adsr[k])) ? String(c0.adsr[k]) : undefined);
    const A2 = { a: an('a', 0, 2000), afx: fx('afx', ['none', 'fade', 'blur', 'scale', 'upscale', 'downscale']), d: an('d', 0, 2000), s: an('s', 0, 100), sfx: fx('sfx', ['none', 'flicker', 'ripple', 'distort', 'fontcycle', 'float', 'sinuous']), r: an('r', 0, 2000), rfx: fx('rfx', ['none', 'fade', 'blur', 'scale', 'upscale', 'downscale']), in: fx('in', ['none', 'fade', 'blur', 'scale', 'upscale', 'downscale']), out: fx('out', ['none', 'fade', 'blur', 'scale', 'upscale', 'downscale']) };
    const A3 = Object.fromEntries(Object.entries(A2).filter(([, v]) => v != null));
    C.adsr = Object.keys(A3).length ? A3 : undefined;
  }
  const card = (x, max) => (x && typeof x === 'object' && String(x.text || '').trim() ? { text: String(x.text).replace(/[\r\n]/g, ' ').slice(0, max), seconds: Math.max(0.5, Math.min(10, Number(x.seconds) || 2)) } : null);
  return {
    v: 1, W: Number(t.W) === 1080 || !t.W ? 1080 : Math.max(240, Math.min(4096, Number(t.W))), H: Number(t.H) === 1920 || !t.H ? 1920 : Math.max(240, Math.min(4096, Number(t.H))),
    platform: PLATFORMS.includes(t.platform) ? t.platform : 'all', duration,
    styleId: t.styleId ? String(t.styleId).slice(0, 80) : null, styleName: t.styleName ? String(t.styleName).slice(0, 80) : null,
    enabled: t.enabled !== false, captions: C, words, lineStarts: starts, hook: card(t.hook, 140), cta: card(t.cta, 60),
    ...(Array.isArray(t.cuts) && cleanCuts(t.cuts, duration).length ? { cuts: cleanCuts(t.cuts, duration) } : {}),
  };
}

/** Plain-language list of what changed between two tracks (for the version list and the report). */
function diffTracks(a, b) {
  const out = [];
  const n = Math.min(a.words.length, b.words.length);
  let text = 0, emph = 0, mask = 0, timing = 0;
  for (let i = 0; i < n; i++) {
    if (a.words[i].w !== b.words[i].w) text++;
    if (!!a.words[i].emph !== !!b.words[i].emph) emph++;
    if (a.words[i].mask !== b.words[i].mask) mask++;
    if (Math.abs(a.words[i].s - b.words[i].s) > 0.005 || Math.abs(a.words[i].e - b.words[i].e) > 0.005) timing++;
  }
  if (text) out.push(`${text} word${text === 1 ? '' : 's'} fixed`);
  if (emph) out.push(`${emph} emphasis change${emph === 1 ? '' : 's'}`);
  if (mask) out.push(`${mask} mask change${mask === 1 ? '' : 's'}`);
  if (timing) out.push(`${timing} timing nudge${timing === 1 ? '' : 's'}`);
  if (JSON.stringify(a.lineStarts) !== JSON.stringify(b.lineStarts)) out.push('lines split or merged');
  if (JSON.stringify(a.captions) !== JSON.stringify(b.captions) || a.platform !== b.platform || a.enabled !== b.enabled) out.push('style changed');
  if (JSON.stringify(a.hook) !== JSON.stringify(b.hook) || JSON.stringify(a.cta) !== JSON.stringify(b.cta)) out.push('title or end card changed');
  return out;
}

function sidecarPaths(video) {
  const dir = path.join(path.dirname(video), '.live-captions');
  const base = path.basename(video).replace(/\.mp4$/i, '');
  return { dir, base, json: path.join(dir, base + '.captions.json'), nocap: path.join(dir, base + '.nocap.mp4'), version: (n) => path.join(dir, `${base}.v${n}.mp4`), tmp: (s) => path.join(dir, `${base}.burn-${s}.mp4`), ass: (s) => path.join(dir, `${base}.burn-${s}.ass`) };
}

function readSidecar(video) {
  try { return JSON.parse(fs.readFileSync(sidecarPaths(video).json, 'utf8')); } catch { return null; }
}

/** Written by the engine after every render. edit = the engine inputs needed to rebuild the captionless copy. */
function writeSidecar(video, { nocap, track, edit = null, source = 'engine' }) {
  const p = sidecarPaths(video);
  fs.mkdirSync(p.dir, { recursive: true });
  const prev = readSidecar(video);
  // A fresh engine render replaces the old caption history (the cut changed, old versions no longer match).
  if (prev && Array.isArray(prev.versions)) for (const v of prev.versions) if (v.file) fs.rmSync(v.file, { force: true });
  const doc = { v: 1, video: slash(video), nocap: slash(nocap), track: normalizeTrack(track), versions: [], edit, source, createdAt: Date.now(), updatedAt: Date.now() };
  fs.writeFileSync(p.json, JSON.stringify(doc, null, 1));
  return doc;
}

/** ffmpeg arguments for the caption burn: the captionless copy + ASS -> burned video, audio copied. */
function burnArgs({ nocap, assFile, fontsDir, output, crf = 17, fps = 30, encoder = 'x264', progress = true }) {
  const vf = `subtitles=filename=${filterPath(assFile)}:fontsdir=${filterPath(fontsDir)},format=yuv420p`;
  return ['-y', '-hide_banner', '-loglevel', 'error', ...(progress ? ['-nostats', '-progress', 'pipe:1'] : []), '-i', nocap, '-vf', vf, '-map', '0:v:0', '-map', '0:a:0?', ...fin.exportArgs({ encoder, fps, crf }), '-c:a', 'copy', '-movflags', '+faststart', output];
}

/**
 * libass sizes text so that the font's Windows ascent + descent equals the ASS font size (VSFilter rule), so a
 * CSS preview must divide the ASS size by this ratio (Montserrat ExtraBold 1.562, Anton 1.733).
 */
function fontLineEm(buf) {
  try {
    const n = buf.readUInt16BE(4); const t = {};
    for (let i = 0; i < n; i++) { const r = 12 + i * 16; t[buf.toString('latin1', r, r + 4)] = buf.readUInt32BE(r + 8); }
    const upm = buf.readUInt16BE(t.head + 18), os2 = t['OS/2'];
    return Math.round(((buf.readUInt16BE(os2 + 74) + buf.readUInt16BE(os2 + 76)) / upm) * 1000) / 1000;
  } catch { return null; }
}

/** The name libass matches a font by: the family when the face is Regular, else the full name (TrueType name table). */
function fontFamily(buf) {
  try {
    const n = buf.readUInt16BE(4);
    let off = -1;
    for (let i = 0; i < n; i++) { const r = 12 + i * 16; if (buf.toString('latin1', r, r + 4) === 'name') { off = buf.readUInt32BE(r + 8); break; } }
    if (off < 0) return null;
    const count = buf.readUInt16BE(off + 2), strings = off + buf.readUInt16BE(off + 4);
    const names = {};
    for (let i = 0; i < count; i++) {
      const r = off + 6 + i * 12;
      const plat = buf.readUInt16BE(r), id = buf.readUInt16BE(r + 6), len = buf.readUInt16BE(r + 8), at = strings + buf.readUInt16BE(r + 10);
      if (![1, 2, 4].includes(id) || names[id] && plat !== 3) continue;
      if (plat === 3) { let s = ''; for (let k = 0; k < len; k += 2) s += String.fromCharCode(buf.readUInt16BE(at + k)); names[id] = s; }
      else if (plat === 1 && !names[id]) names[id] = buf.toString('latin1', at, at + len);
    }
    return /^regular$/i.test(names[2] || '') ? names[1] || names[4] || null : names[4] || names[1] || null;
  } catch { return null; }
}

function moveFile(a, b) {
  for (let i = 0; i < 6; i++) {
    try { fs.renameSync(a, b); return; } catch (e) {
      if (i === 5) { fs.copyFileSync(a, b); fs.rmSync(a, { force: true }); return; }
      const t = Date.now() + 150 * (i + 1); while (Date.now() < t) { /* brief wait for a reader to let go */ }
    }
  }
}

/**
 * The live captions service. roots = folders videos may live in (security). fontsDir = the engine's fonts.
 * engine (optional) = viral engine with captionless(sidecarEdit) for backfill.
 */
function createLiveCaptions({ ffmpeg, ffprobe = null, fontsDir, roots = [], spawnImpl = spawn, now = () => Date.now(), onChange = () => {} }) {
  const jobs = []; // { id, video, state: queued|running|done|failed|cancelled, progress, startedAt, finishedAt, error, seconds, changes }
  const listeners = new Set([onChange]);
  const emit = () => { const list = listJobs(); for (const fn of listeners) { try { fn(list); } catch { /* listener gone */ } } };
  let running = null;

  const allowed = (video) => {
    const f = path.resolve(String(video || ''));
    if (!/\.mp4$/i.test(f)) return null;
    if (roots.length && !roots.some(r => { const R = path.resolve(r); return f.toLowerCase().startsWith(R.toLowerCase() + path.sep) || f.toLowerCase() === R.toLowerCase(); })) return null;
    return f;
  };

  function fonts() {
    const list = [];
    let files = [];
    try { files = fs.readdirSync(fontsDir).filter(n => /\.(ttf|otf)$/i.test(n)); } catch { /* none */ }
    for (const n of files) {
      const buf = fs.readFileSync(path.join(fontsDir, n));
      const stem = n.replace(/\.(ttf|otf)$/i, '').replace(/-Regular$/i, '');
      const family = fontFamily(buf) || stem.replace(/-/g, ' ');
      list.push({ file: n, family, lineEm: fontLineEm(buf), data: buf.toString('base64') });
    }
    return { ok: true, fonts: list };
  }

  /** Open a video for live editing. */
  function open(video) {
    const f = allowed(video);
    if (!f) return { ok: false, error: 'That video is outside the folders LimeSauce edits.' };
    const doc = readSidecar(f);
    if (!doc || !doc.track) return { ok: false, needsRerun: true, error: 'Re-run style once to enable live captions.' };
    if (!fs.existsSync(doc.nocap)) return { ok: false, needsRerun: true, error: 'The captionless copy is gone. Re-run style once to enable live captions.' };
    const versions = (doc.versions || []).filter(v => v.file && fs.existsSync(v.file)).map(v => ({ n: v.n, at: v.at, changes: v.changes || [] }));
    return { ok: true, video: slash(f), nocap: slash(doc.nocap), track: doc.track, versions, source: doc.source || 'engine', updatedAt: doc.updatedAt, ass: assFor(doc.track) };
  }

  function status(video) {
    const f = allowed(video);
    if (!f) return { ok: true, live: false };
    const doc = readSidecar(f);
    return { ok: true, live: !!(doc && doc.track && fs.existsSync(doc.nocap)), versions: doc && doc.versions ? doc.versions.length : 0 };
  }

  /** Queue a caption-only re-burn with the new track. Returns the job id. */
  function save(video, track) {
    const f = allowed(video);
    if (!f) return { ok: false, error: 'That video is outside the folders LimeSauce edits.' };
    const doc = readSidecar(f);
    if (!doc || !fs.existsSync(doc.nocap)) return { ok: false, needsRerun: true, error: 'Re-run style once to enable live captions.' };
    let t;
    try { t = normalizeTrack(track); } catch (e) { return { ok: false, error: e.message }; }
    if (jobs.some(j => j.video === slash(f) && (j.state === 'queued' || j.state === 'running'))) return { ok: false, error: 'This video is already being saved. Wait for it or press Cancel.' };
    const job = { id: 'cap-' + now().toString(36) + Math.random().toString(36).slice(2, 6), video: slash(f), track: t, state: 'queued', progress: 0, queuedAt: now(), startedAt: null, finishedAt: null, error: null, seconds: null, changes: diffTracks(doc.track, t) };
    jobs.push(job);
    while (jobs.length > 30) { const k = jobs.findIndex(j => j.state !== 'queued' && j.state !== 'running'); if (k < 0) break; jobs.splice(k, 1); }
    emit(); pump();
    return { ok: true, jobId: job.id, changes: job.changes };
  }

  function pump() {
    if (running) return;
    const job = jobs.find(j => j.state === 'queued');
    if (!job) return;
    running = job;
    burn(job).catch((e) => { job.state = 'failed'; job.error = String(e && e.message || e).slice(0, 300); }).finally(() => { running = null; job.finishedAt = now(); job.child = null; emit(); pump(); });
  }

  async function burn(job) {
    const f = job.video;
    const doc = readSidecar(f);
    const p = sidecarPaths(f);
    job.state = 'running'; job.startedAt = now(); emit();
    const stamp = now().toString(36);
    const assFile = p.ass(stamp), tmp = p.tmp(stamp);
    fs.writeFileSync(assFile, assFor(job.track), 'utf8');
    const dur = job.track.duration || 1;
    try {
      const code = await new Promise((resolve) => {
        let err = '';
        const child = spawnImpl(ffmpeg, burnArgs({ nocap: doc.nocap, assFile, fontsDir, output: tmp, crf: (doc.edit && doc.edit.crf) || 17, fps: (doc.edit && doc.edit.fps) || 30 }), { windowsHide: true });
        job.child = child;
        let buf = '';
        child.stdout && child.stdout.on('data', (d) => {
          buf += d; const lines = buf.split('\n'); buf = lines.pop();
          for (const l of lines) { const m = /^out_time_us=(\d+)/.exec(l.trim()); if (m) { const pr = Math.min(0.99, Number(m[1]) / 1e6 / dur); if (pr - job.progress >= 0.02) { job.progress = r3(pr); emit(); } } }
        });
        child.stderr && child.stderr.on('data', (d) => { err += d; if (err.length > 20000) err = err.slice(-10000); });
        child.on('error', (e) => { job.error = String(e.message || e); resolve(-1); });
        child.on('close', (c) => { if (c !== 0 && !job.error && job.state !== 'cancelled') job.error = err.trim().split('\n').slice(-2).join(' ') || 'ffmpeg stopped'; resolve(c); });
      });
      if (job.state === 'cancelled') { fs.rmSync(tmp, { force: true }); return; }
      if (code !== 0) throw new Error('The caption burn failed: ' + (job.error || 'ffmpeg exit ' + code));
      // Keep the current file as the previous version, then swap the new burn in.
      const fresh = readSidecar(f) || doc;
      const versions = Array.isArray(fresh.versions) ? fresh.versions.slice() : [];
      const n = (versions.reduce((m, v) => Math.max(m, v.n || 0), 0)) + 1;
      const note = () => require('./safe-json.cjs').writeJson(p.json, fresh);
      fresh.versions = versions;
      if (fs.existsSync(f)) {
        // Written down before anything moves, so Undo can find the clip even when LimeSauce stops half way.
        versions.push({ n, file: slash(p.version(n)), track: fresh.track, at: now(), changes: job.changes }); note();
        moveFile(f, p.version(n));
      }
      try { moveFile(tmp, f); } catch (e) {
        if (!fs.existsSync(f) && fs.existsSync(p.version(n))) { moveFile(p.version(n), f); versions.pop(); note(); }
        throw e;
      }
      while (versions.length > KEEP_VERSIONS) { const old = versions.shift(); if (old.file) fs.rmSync(old.file, { force: true }); }
      fresh.track = job.track; fresh.updatedAt = now(); note();
      job.progress = 1; job.state = 'done'; job.seconds = Math.round((now() - job.startedAt) / 100) / 10;
    } finally {
      fs.rmSync(assFile, { force: true });
      if (job.state !== 'done') fs.rmSync(tmp, { force: true });
    }
  }

  function cancel(jobId) {
    const job = jobs.find(j => j.id === String(jobId));
    if (!job) return { ok: false, error: 'No such save.' };
    if (job.state !== 'queued' && job.state !== 'running') return { ok: true, state: job.state };
    const wasRunning = job.state === 'running';
    job.state = 'cancelled'; job.finishedAt = now();
    if (wasRunning && job.child) { try { job.child.kill(); } catch { /* gone */ } }
    emit();
    return { ok: true, state: 'cancelled' };
  }

  /** Put the previous burned version back (and its caption track). */
  function undo(video) {
    const f = allowed(video);
    if (!f) return { ok: false, error: 'That video is outside the folders LimeSauce edits.' };
    if (jobs.some(j => j.video === slash(f) && (j.state === 'queued' || j.state === 'running'))) return { ok: false, error: 'Wait for the save to finish first.' };
    const doc = readSidecar(f);
    const versions = doc && Array.isArray(doc.versions) ? doc.versions.filter(v => v.file && fs.existsSync(v.file)) : [];
    if (!versions.length) return { ok: false, error: 'There is no earlier version to go back to.' };
    const last = versions.pop();
    const p = sidecarPaths(f);
    const aside = f + '.undo'; // the version being replaced goes only once the earlier one is back
    if (fs.existsSync(f)) moveFile(f, aside);
    try { moveFile(last.file, f); } catch (e) { if (fs.existsSync(aside)) moveFile(aside, f); return { ok: false, error: 'The earlier version could not be put back: ' + e.message }; }
    fs.rmSync(aside, { force: true });
    doc.track = last.track; doc.versions = versions; doc.updatedAt = now();
    fs.writeFileSync(p.json, JSON.stringify(doc, null, 1));
    emit();
    return { ok: true, track: doc.track, versions: versions.map(v => ({ n: v.n, at: v.at, changes: v.changes || [] })) };
  }

  function listJobs() { return jobs.map(({ child: _c, track: _t, ...j }) => j); }

  return { open, status, save, cancel, undo, fonts, listJobs, assFor, idle: async () => { while (running || jobs.some(j => j.state === 'queued')) await new Promise(r => setTimeout(r, 50)); }, onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); } };
}

/** IPC wiring (one call in main.js). Every handler is security-gated. */
function registerLiveCaptionsIpc({ ipcMain, getWin, isLocked, lockedReply, liveCaptions, backfill = null }) {
  const gate = (fn) => async (_e, ...a) => { if (isLocked()) return lockedReply(); try { return await fn(...a); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; } };
  liveCaptions.onChange((list) => { const w = getWin && getWin(); if (w && !w.isDestroyed()) require('./event-stream.cjs').emit('cc:captions:changed', list); });
  ipcMain.handle('cc:captions:open', gate((video) => liveCaptions.open(String(video || ''))));
  ipcMain.handle('cc:captions:status', gate((video) => liveCaptions.status(String(video || ''))));
  ipcMain.handle('cc:captions:ass', gate((track) => ({ ok: true, ass: assFor(track) })));
  ipcMain.handle('cc:captions:save', gate((video, track) => liveCaptions.save(String(video || ''), track)));
  ipcMain.handle('cc:captions:cancel', gate((jobId) => liveCaptions.cancel(String(jobId || ''))));
  ipcMain.handle('cc:captions:undo', gate((video) => liveCaptions.undo(String(video || ''))));
  ipcMain.handle('cc:captions:jobs', gate(() => ({ ok: true, jobs: liveCaptions.listJobs() })));
  ipcMain.handle('cc:captions:fonts', gate(() => liveCaptions.fonts()));
  ipcMain.handle('cc:captions:backfill', gate((video) => (backfill ? backfill(String(video || '')) : { ok: false, needsRerun: true, error: 'Re-run style once to enable live captions.' })));
}

module.exports = { createLiveCaptions, registerLiveCaptionsIpc, makeTrack, assFor, normalizeTrack, linesOf, autoLineStarts, cleanCuts, diffTracks, sidecarPaths, readSidecar, writeSidecar, burnArgs, ANIMS, PLATFORMS };
