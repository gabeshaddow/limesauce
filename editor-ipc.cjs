// editor-ipc.cjs: IPC for the Mission Control video editor (Maestro-style multi-track timeline).
// Pattern: media-ipc.cjs: lock-gated handlers, long work in the main process, change events pushed
// to the renderer, ffmpeg spawned with cancel support.
//
// One rendering path (editor-graph.cjs buildRender): the scrub frame, the preview clip and the export are
// the same ffmpeg graph; previews read proxies, the export reads the original files.
//   projects: list/create/createFrom/open/save/delete, autosave journal + crash recovery
//   media:    pickMedia/probe, background proxies for 4K sources, waveforms (computed once, cached)
//   render:   frame, preview, export (2-pass loudness to a target LUFS, presets, through jobs-core with Cancel)
//   captions: transcribe the video items (viral-engine analyse = the Clips Whisper pass) into a captions
//             track burned in any Clips style through live-captions makeTrack/assFor (the same libass ASS)
//   regen:    one clip's source range -> ComfyUI (Wan VACE, only when /queue is empty) -> new take in the slot
'use strict';
const { safeStem } = require('./safe-stem.cjs');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync, execFile } = require('node:child_process');

const { needReply } = require('./helpers.cjs');
const E = require('./editor-core.cjs');
const G = require('./editor-graph.cjs');
const { fontFileFor } = require('./text-font.cjs');
const VIDEO_EXT = /\.(mp4|mov|webm|mkv|avi|m4v)$/i;
const AUDIO_EXT = /\.(mp3|wav|flac|m4a|aac|ogg|opus)$/i;
const usable = (f) => VIDEO_EXT.test(f) || AUDIO_EXT.test(f) || G.isStill(f);
const PICK_FILTERS = [
  { name: 'Videos, pictures and sounds', extensions: ['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v', 'png', 'jpg', 'jpeg', 'webp', 'mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus'] },
];
const sha = (s) => crypto.createHash('sha1').update(String(s)).digest('hex');
const r3 = (n) => Math.round(Number(n) * 1000) / 1000;
// Run a JSON-printing subprocess (e.g. the librosa beat analysis) and parse its stdout.
function runJsonFile(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) { const e = new Error(String(stderr || err.message).trim().slice(0, 300) || err.message); e.code = err.code; return reject(e); }
      try { resolve(JSON.parse(String(stdout).trim())) } catch (e) { reject(new Error('Bad JSON from analysis: ' + String(stdout).trim().slice(0, 120))); }
    });
  });
}

function registerEditorIpc({ ipcMain, dialog, shell, getWin, isLocked, lockedReply, P, dataDir, exportRoot: exportRootOpt = null, jobsCore = null, comfyBase = require('./comfy-address.cjs').BASE, styles: stylesOpt = null, analyse: analyseOpt = null, fetchImpl = globalThis.fetch, queuePollMs = 10000, vramFree: vramFreeOpt = undefined, mediaThumbs: mediaThumbsOpt = null, speech = null }) {
  const ffDir = P.FFMPEG_DIR;
  const ffmpeg = path.join(ffDir, 'ffmpeg.exe');
  const ffprobe = path.join(ffDir, 'ffprobe.exe');
  const projectsFile = path.join(dataDir, 'edit-projects.json');
  const exportRoot = exportRootOpt || path.join(P.HOME, 'Videos', require('./app-folder.cjs').APP_FOLDER, 'Editor');
  const cache = (n) => { const d = path.join(dataDir, 'cache', n); fs.mkdirSync(d, { recursive: true }); return d; };
  const mediaThumbs = mediaThumbsOpt || require('./media-thumbs.cjs').createMediaThumbs({ ffmpeg, cacheDir: path.join(dataDir, 'cache', 'thumbs') });
  const recoveryDir = path.join(dataDir, 'editor-recovery');
  const agentApps = P.AGENT_APPS || path.join(P.HOME, 'agent-apps');
  const fontsDir = path.join(__dirname, 'config', 'lyrics-fonts'); // the fonts that ship with the app
  // Text track font (the caption font the Clips burn uses); the monitor frame and the export both draw with it.
  const fontFile = [path.join(fontsDir, 'Montserrat-ExtraBold.ttf'), 'C:/Windows/Fonts/arialbd.ttf'].find((f) => { try { return fs.existsSync(f); } catch { return false; } }) || null;
  fs.mkdirSync(exportRoot, { recursive: true });
  // A killed export leaves no .part file (Leftovers b). Cancel and failure delete theirs in exportRun; a
  // crash or a kill of Mission Control cannot, so every start sweeps the half-written exports, previews
  // and proxies. A file an orphaned ffmpeg still holds open is retried until it lets go (it is never ours
  // to keep: a resumed export writes a new file).
  function sweepParts({ tries = 40, everyMs = 15000, staleMs = 60000 } = {}) {
    const dirs = [exportRoot, path.join(dataDir, 'cache', 'editor-previews'), path.join(dataDir, 'cache', 'editor-proxies')];
    const removed = [], busy = [];
    for (const d of dirs) {
      let names = []; try { names = fs.readdirSync(d); } catch { continue; }
      for (const n of names) {
        if (!/\.part\.mp4$/i.test(n)) continue;
        const f = path.join(d, n);
        // Still being written (by another running instance, or an orphaned ffmpeg): leave it, look again later.
        let st = null; try { st = fs.statSync(f); } catch { continue; }
        if (Date.now() - st.mtimeMs < staleMs) { busy.push(f); continue; }
        try { fs.unlinkSync(f); removed.push(f); } catch (e) { if (e && e.code !== 'ENOENT') busy.push(f); }
      }
    }
    if (busy.length && tries > 1) { const t = setTimeout(() => sweepParts({ tries: tries - 1, everyMs, staleMs }), everyMs); if (t.unref) t.unref(); }
    return { removed, busy };
  }
  const swept = sweepParts();
  if (swept.removed.length || swept.busy.length) console.error('[editor] removed', swept.removed.length, 'half-written .part files' + (swept.busy.length ? `, ${swept.busy.length} still in use (retrying)` : ''));
  const send = (ch, d) => { try { const w = getWin(); if (w && !w.isDestroyed()) require('./event-stream.cjs').emit(ch, d); } catch { /* window gone */ } };
  let stylesInst = stylesOpt;
  const styles = () => stylesInst || (stylesInst = require('./viral-styles.cjs').createStyles({ configDir: path.join(__dirname, 'config', 'viral-styles'), dataDir }));

  // --- projects store -----------------------------------------------------------
  function loadProjects() {
    try { const j = JSON.parse(fs.readFileSync(projectsFile, 'utf8')); if (j && Array.isArray(j.projects)) return j.projects; } catch { /* none yet */ }
    return [];
  }
  function saveProjects(list) {
    const tmp = projectsFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ v: 2, projects: list }, null, 1));
    fs.renameSync(tmp, projectsFile);
  }
  const getProject = (id) => { const p = loadProjects().find((x) => x.id === String(id)); return p ? sanitizeProject(p) : null; };
  function cleanCaptions(c) {
    const words = (Array.isArray(c && c.words) ? c.words : []).map((w) => ({ w: String(w && w.w || '').replace(/[\r\n]/g, ' ').trim().slice(0, 60), s: Math.max(0, r3(Number(w && w.s) || 0)), e: Math.max(0, r3(Number(w && w.e) || 0)) }))
      .filter((w) => w.w && w.e > w.s).sort((a, b) => a.s - b.s).slice(0, 4000);
    const pos = Number(c && c.positionPct);
    // positionPct (optional): caption height for this project over the style's own (Character reel keeps them below the chin).
    return { enabled: !!(c && c.enabled) && words.length > 0, styleId: c && c.styleId ? String(c.styleId).slice(0, 80) : null, words, ...(Number.isFinite(pos) && pos >= 5 && pos <= 95 ? { positionPct: Math.round(pos) } : {}) };
  }
  // Only the whitelisted shape is persisted; anything else is dropped. v1 projects (a clip list) migrate to tracks.
  function sanitizeProject(p) {
    if (!p || typeof p !== 'object') return null;
    const m = G.migrate(p);
    const v1 = m.items.filter((it) => it.track === 'v1').sort((a, b) => a.start - b.start);
    return {
      v: 2,
      id: String(p.id || 'edp-' + Date.now().toString(36)),
      name: String(p.name || 'Untitled').slice(0, 120),
      ts: Number(p.ts) || Date.now(),
      width: Math.max(320, Math.min(7680, Math.round((Number(p.width) || 1920) / 2) * 2)),
      height: Math.max(180, Math.min(4320, Math.round((Number(p.height) || 1080) / 2) * 2)),
      fps: Math.max(1, Math.min(120, Math.round(Number(p.fps) || 30))),
      loudness: Math.max(-30, Math.min(-9, Number(p.loudness) || -14)),
      preset: G.PRESETS[p.preset] ? p.preset : null,
      items: m.items,
      texts: E.cleanTexts(p.texts),
      captions: cleanCaptions(p.captions),
      markers: G.cleanMarkers(p.markers),
      // The media bin: files the user brought into this project, on the timeline or not yet.
      bin: [...new Set((Array.isArray(p.bin) ? p.bin : []).map((f) => String(f || '')).filter((f) => f && usable(f)))].slice(0, 200),
      // The v1 clip list stays readable (older callers and the project list read it).
      clips: v1.map((it) => ({ id: it.id, source: it.source, inSec: it.inSec, outSec: it.outSec, label: it.label })),
    };
  }
  function projectMeta(p) {
    // cover: the first picture on the Video lane (else the first picture anywhere), for the project card's real frame.
    const pics = (p.items || []).filter((it) => G.trackKind(it.track) !== 'audio').sort((a, b) => (a.track === b.track ? a.start - b.start : a.track === 'v1' ? -1 : 1));
    return { id: p.id, name: p.name, ts: p.ts, clipCount: (p.items || []).length, duration: G.videoTotal(p), width: p.width, height: p.height, fps: p.fps, cover: pics.length ? pics[0].source : null };
  }
  function storeProject(clean) {
    const list = loadProjects();
    const i = list.findIndex((x) => x.id === clean.id);
    if (i >= 0) list[i] = clean; else list.push(clean);
    saveProjects(list);
  }

  // --- autosave journal + crash recovery ---------------------------------------
  // Every edit is journaled within a second (project + undo history). Save writes the project store.
  // If Mission Control dies between the two, open() finds a journal newer than the store and offers it back.
  const journalFile = (id) => path.join(recoveryDir, String(id).replace(/[^\w-]/g, '_') + '.json');
  function readJournal(id) { try { return JSON.parse(fs.readFileSync(journalFile(id), 'utf8')); } catch { return null; } }

  // --- media: probe, proxies, waveforms ----------------------------------------
  const probes = new Map();
  function probe(file) {
    let st; try { st = fs.statSync(file); } catch { throw new Error('File not found: ' + file); }
    const key = file + '|' + st.size + '|' + st.mtimeMs;
    if (probes.has(key)) return probes.get(key);
    const r = spawnSync(ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_type,width,height,avg_frame_rate:stream_disposition=attached_pic:stream_side_data=rotation:format=duration', '-of', 'json', file], { encoding: 'utf8', timeout: 30000, windowsHide: true });
    // Plain words for the page; what ffprobe said goes to the log (found in review: the media bin showed ffprobe's own text).
    if (r.error && r.error.code === 'ENOENT') throw new Error('Reading files needs the free video and sound helper. It is not on this PC yet.');
    if (r.status !== 0) { console.error('[editor] ffprobe could not read', file, String(r.stderr || '').slice(-200).trim()); throw new Error('This file could not be read. It may be damaged, or not a video, picture or sound.'); }
    const j = JSON.parse(r.stdout || '{}');
    // The cover picture inside a song is not a video, and a phone video filmed upright is stored lying down with a turn on it.
    const v = (j.streams || []).find((s) => s.codec_type === 'video' && s.width && !(s.disposition && s.disposition.attached_pic));
    if (v && (v.side_data_list || []).some((d) => Math.abs(Number(d.rotation) || 0) % 180 === 90)) [v.width, v.height] = [v.height, v.width];
    const parts = String((v && v.avg_frame_rate) || '30/1').split('/');
    const fps = Number(parts[0]) / (Number(parts[1]) || 1);
    const info = { w: v ? v.width : 0, h: v ? v.height : 0, fps: Number.isFinite(fps) && fps > 0 ? Math.round(fps * 100) / 100 : 30, duration: Number(j.format && j.format.duration) || 0, audio: (j.streams || []).some((s) => s.codec_type === 'audio'), video: !!v };
    if (!info.video && !info.audio) throw new Error('No video or sound in that file.');
    // A picture has no length of its own: it shows for a few seconds until its edge is dragged.
    if (G.isStill(file)) Object.assign(info, { still: true, duration: G.STILL_SEC, audio: false, fps: 30 });
    probes.set(key, info);
    return info;
  }
  const fileKey = (f) => { const st = fs.statSync(f); return sha(path.resolve(f).toLowerCase() + '|' + st.size + '|' + st.mtimeMs).slice(0, 20); };

  // Proxies: 4K (or larger) sources get a 540p H.264 copy with short GOPs, made in the background one at a
  // time. Previews and scrub frames read the proxy; the export always reads the original.
  const proxies = new Map(); // source -> { state, path, pct, error }
  const proxyQueue = [];
  let proxyBusy = false;
  const needsProxy = (info) => info.video && !info.still && (Math.max(info.w, info.h) >= 2560 || Math.min(info.w, info.h) > 1440);
  function proxyState(src) { return proxies.get(src) || null; }
  function ensureProxy(src) {
    try {
      if (proxies.has(src) && proxies.get(src).state !== 'error') return proxies.get(src);
      const info = probe(src);
      if (!needsProxy(info)) return null;
      const out = path.join(cache('editor-proxies'), fileKey(src) + '.mp4');
      if (fs.existsSync(out)) { const s = { state: 'done', path: out, pct: 100 }; proxies.set(src, s); return s; }
      const s = { state: 'queued', path: out, pct: 0, duration: info.duration, w: info.w, h: info.h };
      proxies.set(src, s); proxyQueue.push(src); send('cc:editor:proxy', { source: src, ...s });
      pumpProxies();
      return s;
    } catch { return null; }
  }
  function pumpProxies() {
    if (proxyBusy || !proxyQueue.length) return;
    const src = proxyQueue.shift(); const s = proxies.get(src);
    proxyBusy = true; s.state = 'running'; s.startedAt = Date.now(); send('cc:editor:proxy', { source: src, ...s });
    const tmp = s.path.replace(/\.mp4$/, '.part.mp4');
    const portrait = s.h > s.w;
    const args = ['-hide_banner', '-nostdin', '-y', '-i', src, '-vf', portrait ? 'scale=540:-2' : 'scale=-2:540', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-g', '15', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', '-threads', '4', '-progress', 'pipe:1', '-nostats', tmp];
    const child = spawn(ffmpeg, args, { windowsHide: true });
    let last = 0;
    child.stdout.on('data', (d) => { const m = String(d).match(/out_time_us=(\d+)/g); if (m && s.duration) { const us = Number(m[m.length - 1].split('=')[1]); s.pct = Math.max(0, Math.min(99, Math.round(us / 1e4 / s.duration))); if (Date.now() - last > 500) { last = Date.now(); send('cc:editor:proxy', { source: src, ...s }); } } });
    child.stderr.on('data', () => {});
    child.on('close', (code) => {
      proxyBusy = false;
      if (code === 0) { try { fs.renameSync(tmp, s.path); s.state = 'done'; s.pct = 100; s.ms = Date.now() - s.startedAt; } catch (e) { s.state = 'error'; s.error = e.message; } } else { s.state = 'error'; s.error = 'ffmpeg exited ' + code; try { fs.unlinkSync(tmp); } catch { /* none */ } }
      send('cc:editor:proxy', { source: src, ...s });
      pumpProxies();
    });
    child.on('error', (e) => { proxyBusy = false; s.state = 'error'; s.error = e.message; send('cc:editor:proxy', { source: src, ...s }); pumpProxies(); });
  }
  const previewPath = (src) => { const s = proxies.get(src); return s && s.state === 'done' && fs.existsSync(s.path) ? s.path : src; };
  function scanProxies(project) { for (const it of project.items || []) if (G.trackKind(it.track) !== 'audio') ensureProxy(it.source); }

  // Waveform peaks: mono 4 kHz PCM from ffmpeg, max |sample| per 1/50 s, cached by file identity.
  const WAVE_PPS = 50;
  async function waveform(src) {
    const out = path.join(cache('editor-waves'), fileKey(src) + '.json');
    try { return { ...JSON.parse(fs.readFileSync(out, 'utf8')), cached: true }; } catch { /* compute */ }
    const t0 = Date.now();
    const buf = await new Promise((resolve, reject) => {
      const chunks = []; let err = '';
      const child = spawn(ffmpeg, ['-hide_banner', '-v', 'error', '-i', src, '-vn', '-ac', '1', '-ar', '4000', '-f', 's16le', '-'], { windowsHide: true });
      child.stdout.on('data', (d) => chunks.push(d)); child.stderr.on('data', (d) => { err += d; });
      child.on('error', reject);
      child.on('close', (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : (console.error('[editor] no waveform for', src, err.slice(-200).trim()), reject(new Error('No sound could be read from this file.')))));
    });
    const per = 4000 / WAVE_PPS; const n = Math.floor(buf.length / 2);
    const peaks = [];
    for (let i = 0; i < n; i += per) { let m = 0; const end = Math.min(n, i + per); for (let j = i; j < end; j++) { const v = Math.abs(buf.readInt16LE(j * 2)); if (v > m) m = v; } peaks.push(Math.round((m / 32768) * 1000) / 1000); }
    const res = { pps: WAVE_PPS, duration: n / 4000, peaks, ms: Date.now() - t0 };
    fs.writeFileSync(out, JSON.stringify(res));
    return { ...res, cached: false };
  }

  // Real frames of a file (ship pass): a strip spread over its whole length for the timeline clips, and one
  // poster for the media bin. Each frame is one fast ffmpeg seek; they are cached by file identity, so a
  // file is only ever read once. At most three ffmpeg run at a time, off the UI thread.
  // The frame grabber is the shared one (media-thumbs.cjs): same queue of three, same cache rules.
  const THUMB_H = 72, POSTER_H = 200;
  const grabFrame = (src, at, height, out) => mediaThumbs.frameAt(src, at, height, out);
  const thumbJobs = new Map(); // one strip per file at a time: a second ask waits for the first
  function thumbs(src, count) {
    const info = probe(src);
    if (!info.video) return Promise.resolve({ ok: true, frames: [], duration: info.duration, video: false });
    const dir = path.join(cache('editor-thumbs'), fileKey(src));
    const times = info.still ? [0] : G.thumbTimes(info.duration, count);
    const key = dir + '|' + times.length;
    if (thumbJobs.has(key)) return thumbJobs.get(key);
    const job = (async () => {
      fs.mkdirSync(dir, { recursive: true });
      const frames = await Promise.all(times.map(async (t, i) => { const f = await grabFrame(src, t, THUMB_H, path.join(dir, `s${times.length}-${String(i).padStart(3, '0')}.jpg`)); return f ? { t, file: f } : null; }));
      const got = frames.filter(Boolean);
      return { ok: true, frames: got, duration: info.duration, video: true, w: info.w, h: info.h, asked: times.length };
    })().finally(() => thumbJobs.delete(key));
    thumbJobs.set(key, job);
    return job;
  }
  async function poster(src) {
    const info = probe(src);
    if (!info.video) return { ok: true, poster: null, ...info };
    const dir = path.join(cache('editor-thumbs'), fileKey(src));
    fs.mkdirSync(dir, { recursive: true });
    const f = await grabFrame(src, info.still ? 0 : Math.min(Math.max(0, info.duration - 0.05), Math.max(0.2, Math.min(2, info.duration * 0.1))), POSTER_H, path.join(dir, 'poster.jpg'));
    return { ok: true, poster: f, ...info };
  }

  // Finished exports (ship pass): the last 40, kept on disk so the list is still there after a restart.
  const exportsFile = path.join(dataDir, 'editor-exports.json');
  function loadExports() { try { const j = JSON.parse(fs.readFileSync(exportsFile, 'utf8')); return Array.isArray(j.exports) ? j.exports : []; } catch { return []; } }
  function saveExports(list) { const tmp = exportsFile + '.tmp'; fs.writeFileSync(tmp, JSON.stringify({ v: 1, exports: list.slice(0, 40) }, null, 1)); fs.renameSync(tmp, exportsFile); }
  function recordExport(rec) { const list = [rec, ...loadExports().filter((x) => x.id !== rec.id && x.outPath !== rec.outPath)]; saveExports(list); send('cc:editor:exports', listExports()); return rec; }
  function listExports() { return loadExports().map((x) => ({ ...x, missing: !fs.existsSync(x.outPath), poster: x.poster && fs.existsSync(x.poster) ? x.poster : null })); }

  // --- render helpers -------------------------------------------------------------
  function textFilesFor(project, W, H) {
    const dir = cache('editor-frames');
    // Each text is wrapped to fit this picture size before it is drawn (drawtext does not wrap).
    return (project.texts || []).map((x0) => { const x = { text: G.wrapText(x0.text, { W, H, size: x0.size }) }; const f = path.join(dir, sha(x.text).slice(0, 16) + '.txt'); if (!fs.existsSync(f)) fs.writeFileSync(f, x.text, 'utf8'); return f; });
  }
  /** The captions track as a libass ASS (live-captions makeTrack + assFor, the Clips burn) for canvas W x H. */
  function assFileFor(project, W, H) {
    const c = project.captions || {};
    if (!c.enabled || !(c.words || []).length) return null;
    const LC = require('./live-captions.cjs');
    const list = styles().list() || [];
    const st = list.find((s) => s.id === c.styleId) || list.find((s) => s.render && s.render.captions);
    const { captions: C, platform } = G.captionShape((st && st.render && st.render.captions) || {}, W, H, c.positionPct);
    const track = LC.makeTrack({ words: c.words, C, W, H, platform, duration: Math.max(0.1, G.videoTotal(project)), styleId: st ? st.id : null, styleName: st ? st.name : null });
    const ass = LC.assFor(track);
    const f = path.join(cache('editor-ass'), sha(ass).slice(0, 20) + '.ass');
    if (!fs.existsSync(f)) fs.writeFileSync(f, ass, 'utf8');
    return f;
  }
  function renderOpts(project, extra) {
    const W = extra.width || project.width, H = extra.height || project.height;
    return { fontFile, fontFiles: (project.texts || []).map((x) => fontFileFor(fontFile, x.text)), textFiles: textFilesFor(project, W, H), assFile: assFileFor(project, W, H), fontsDir, ...extra };
  }
  function killTree(child) { if (child && child.pid) { try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }); } catch { /* gone */ } } }
  /** Run ffmpeg; abort kills it. onProgress(seconds) from -progress pipe:1. Resolves { stdout, stderr }. */
  function runFf(args, { signal = null, onProgress = null, binary = false } = {}) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) { reject(Object.assign(new Error('Cancelled.'), { cancelled: true })); return; }
      const child = spawn(ffmpeg, args, { windowsHide: true });
      const out = []; let err = '';
      const onAbort = () => killTree(child);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      child.stdout.on('data', (d) => { if (binary) out.push(d); else if (onProgress) { const m = String(d).match(/out_time_us=(\d+)/g); if (m) onProgress(Number(m[m.length - 1].split('=')[1]) / 1e6); } });
      child.stderr.on('data', (d) => { err += String(d); if (err.length > 60000) err = err.slice(-30000); });
      child.on('error', (e) => { if (signal) signal.removeEventListener('abort', onAbort); reject(e); });
      child.on('close', (code) => {
        if (signal) signal.removeEventListener('abort', onAbort);
        if (signal && signal.aborted) reject(Object.assign(new Error('Cancelled.'), { cancelled: true }));
        else if (code === 0) resolve({ stdout: binary ? Buffer.concat(out) : null, stderr: err });
        else {
          // The page gets one plain line; the whole of what ffmpeg said goes to the log (found in review:
          // a failed export showed 500 characters of filter text).
          console.error('[editor] ffmpeg exited', code, err.slice(-1500));
          const lines = err.split(/\r?\n/).map((l) => l.replace(/^\[[^\]]*\]\s*/, '').trim()).filter((l) => l && l.length < 160 && !/^Conversion failed|^Error (opening|binding|initializing)|^\d+ frames left/i.test(l));
          reject(new Error('The video could not be made.' + (lines.length ? ' The video tool said: ' + lines[lines.length - 1] : '')));
        }
      });
    });
  }
  function missingSource(project) {
    for (const it of project.items) if (!fs.existsSync(it.source)) return it.source;
    return null;
  }

  /**
   * What each file really holds wins over what the project says (found in review). A clip marked as having
   * sound whose file has none made ffmpeg stop with a line of filter text; now its sound is simply left out.
   * A file with no picture on a picture lane, or no sound on a sound lane, is named in plain words.
   */
  function sourcesChecked(project) {
    const items = [];
    for (const it of project.items) {
      let info; try { info = probe(it.source); } catch { return { error: 'This file could not be read as video or sound: ' + path.basename(it.source) }; }
      const sound = G.trackKind(it.track) === 'audio';
      if (!sound && !info.video) return { error: path.basename(it.source) + ' has no picture, so it can only go on a sound lane.' };
      if (sound && !info.audio) return { error: path.basename(it.source) + ' has no sound, so it cannot go on a sound lane.' };
      items.push(it.hasAudio !== false && !info.audio ? { ...it, hasAudio: false } : it);
    }
    return { project: { ...project, items } };
  }

  // --- export (jobs-core job with Cancel; a plain runner when jobs-core is absent, e.g. tests) ----------
  let exportJob = null;
  let exportAbort = null;
  const pushExport = () => send('cc:editor:export', exportJob ? { ...exportJob } : null);
  async function exportRun(project0, { preset = null, loudness = null, fps = null, quality = null } = {}, { signal, progress = () => {} } = {}) {
    const chk = sourcesChecked(project0); if (chk.error) throw new Error(chk.error);
    const project = chk.project;
    const plan = G.exportPlan(project, { preset, fps, quality });
    const pr = plan.preset ? G.PRESETS[plan.preset] : null;
    const W = plan.width, H = plan.height;
    const t0 = Date.now();
    const target = { I: Number(loudness) || project.loudness || -14, TP: -1.5, LRA: 11 };
    const safeName = safeStem(project.name, 'export');
    const d = new Date(); const two = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
    const outPath = path.join(exportRoot, `${safeName} ${pr ? preset : W + 'x' + H} ${plan.fps}fps ${stamp}.mp4`);
    const total = G.videoTotal(project);
    // Pass 1: measure the mixed sound (EBU R128). Pass 2: render everything with linear loudnorm to the target.
    progress(2, 'Measuring loudness');
    const m = G.buildRender(project, renderOpts(project, { mode: 'measure', width: W, height: H, fps: plan.fps, loudness: target }));
    const meas = G.parseLoudnorm((await runFf(m.args, { signal })).stderr);
    progress(8, 'Rendering ' + W + 'x' + H);
    const part = outPath.replace(/\.mp4$/, '.part.mp4');
    const r = G.buildRender(project, renderOpts(project, { mode: 'export', width: W, height: H, fps: plan.fps, crf: plan.crf, preset: plan.x264, loudness: meas ? { ...target, measured: meas } : target, output: part, progress: true }));
    let lastPush = 0;
    try {
      await runFf(r.args, { signal, onProgress: (sec) => { if (Date.now() - lastPush > 400) { lastPush = Date.now(); progress(8 + Math.min(90, (sec / Math.max(0.1, total)) * 90), `Rendering ${W}x${H}: ${sec.toFixed(1)} of ${total.toFixed(1)} s`); } } });
    } catch (err) {
      // Cancel or failure: no half-written file is left behind (ffmpeg may need a moment to release it).
      for (let i = 0; i < 10; i++) { try { fs.unlinkSync(part); break; } catch (e) { if (e.code === 'ENOENT') break; await new Promise((res) => setTimeout(res, 300)); } }
      throw err;
    }
    fs.renameSync(part, outPath);
    let info = {}; try { info = probe(outPath); } catch { /* still a file */ }
    let bytes = 0; try { bytes = fs.statSync(outPath).size; } catch { /* still a file */ }
    let post = null; try { post = (await poster(outPath)).poster; } catch { /* the list shows it without a picture */ }
    const res = { outPath, outW: info.w || W, outH: info.h || H, outFps: info.fps || plan.fps, duration: info.duration || total, bytes, tookMs: Date.now() - t0, loudness: { target: target.I, measuredIn: meas ? Number(meas.input_i) : null }, preset: pr ? plan.preset : null, quality: plan.quality };
    try { recordExport({ id: 'exr-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), projectId: project.id, project: project.name, at: Date.now(), poster: post, ...res }); } catch (e) { console.error('[editor] could not save the export list:', e.message); }
    return res;
  }
  if (jobsCore) {
    jobsCore.define('editor:export', {
      title: 'Editor export',
      steps: [{ name: 'render', label: 'Render the edit', run: async (ctx) => {
        const project = sanitizeProject(ctx.input.project);
        const onProg = (pct, detail) => { ctx.progress(pct, detail); if (exportJob && exportJob.jobId === ctx.job.id) { exportJob.pct = Math.round(pct); exportJob.detail = detail; pushExport(); } };
        return exportRun(project, { preset: ctx.input.preset, loudness: ctx.input.loudness, fps: ctx.input.fps, quality: ctx.input.quality }, { signal: ctx.signal, progress: onProg });
      } }],
    });
    jobsCore.onChange((list) => {
      if (!exportJob || !exportJob.jobId || exportJob.status !== 'running') return;
      const j = list.find((x) => x.id === exportJob.jobId); if (!j) return;
      const st = j.status === 'done' ? 'done' : j.status === 'cancelled' ? 'cancelled' : j.status === 'error' || j.status === 'interrupted' ? 'error' : 'running';
      if (st === 'running') return;
      exportJob.status = st; exportJob.finishedAt = Date.now();
      if (st === 'done' && j.result) Object.assign(exportJob, j.result, { pct: 100, detail: 'Done' });
      if (st === 'error') { exportJob.error = j.error || j.note || 'The export stopped.'; exportJob.detail = 'Failed'; }
      if (st === 'cancelled') exportJob.detail = 'Cancelled';
      pushExport();
    });
  }
  function startExport(project, opts) {
    const base = { id: 'edx-' + Date.now().toString(36), projectId: project.id, project: project.name, status: 'running', pct: 0, detail: 'Preparing', outPath: null, error: null, startedAt: Date.now(), finishedAt: null, preset: opts.preset || null };
    if (jobsCore) {
      const r = jobsCore.start('editor:export', { project, preset: opts.preset || null, loudness: opts.loudness || null, fps: opts.fps || null, quality: opts.quality || null }, { title: 'Export: ' + project.name });
      if (!r.ok) throw new Error(r.error);
      exportJob = { ...base, jobId: r.id };
      pushExport();
      return exportJob;
    }
    exportJob = base; exportAbort = new AbortController();
    pushExport();
    const job = exportJob;
    exportRun(project, opts, { signal: exportAbort.signal, progress: (pct, detail) => { job.pct = Math.round(pct); job.detail = detail; pushExport(); } })
      .then((res) => { Object.assign(job, res, { status: 'done', pct: 100, detail: 'Done' }); })
      .catch((err) => { if (err && err.cancelled) { job.status = 'cancelled'; job.detail = 'Cancelled'; } else { job.status = 'error'; job.error = String(err && err.message || err).slice(0, 500); job.detail = 'Failed'; } })
      .finally(() => { job.finishedAt = Date.now(); pushExport(); });
    return job;
  }
  function cancelExport() {
    if (!exportJob || exportJob.status !== 'running') return { ok: false, error: 'No running export.' };
    if (exportJob.jobId && jobsCore) { const r = jobsCore.cancel(exportJob.jobId); return r && r.ok === false ? r : { ok: true }; }
    if (exportAbort) exportAbort.abort();
    return { ok: true };
  }

  // --- captions: transcribe the video items with the Clips Whisper pass ---------------------------
  let analyseFn = analyseOpt;
  // Without the Python engine the words come from the word listener fetched by Get helpers (speech.cjs).
  const hasPyWords = () => !!analyseOpt || fs.existsSync(path.join(agentApps, 'viral-edit', '.venv', 'Scripts', 'python.exe'));
  const viaApp = () => !hasPyWords() && !!speech && speech.ready();
  const canHear = () => hasPyWords() || viaApp();
  const analyse = async (file, { signal = null, onProgress = () => {} } = {}) => {
    if (viaApp()) { const r = await speech.hear(file, { signal, onProgress }); if (!r.ok) throw Object.assign(new Error(r.error), r.cancelled ? { cancelled: true } : {}); return r; }
    if (!analyseFn) { const eng = require('./viral-engine.cjs').defaultEngine({ dataDir }); analyseFn = (f) => eng.analyse(f); }
    return analyseFn(file);
  };
  async function transcribe(projectId, { progress = () => {}, signal = null } = {}) {
    const project = getProject(projectId);
    if (!project) throw new Error('Save the project first.');
    if (!canHear()) throw new Error(needReply('speech').error);
    const videos = project.items.filter((it) => it.track === 'v1' && !it.muted && !G.isStill(it.source));
    if (!videos.length) throw new Error('Put a video with speech on the Video track first.');
    // A silent clip between the others has nothing to hear. It must not cost the others their words.
    const sources = [...new Set(videos.filter((it) => { if (it.hasAudio === false) return false; try { return !!probe(it.source).audio; } catch { return true; } }).map((it) => it.source))];
    if (!sources.length) throw new Error('The videos on the Video track have no sound, so there are no words to write down.');
    const bySource = {};
    for (let i = 0; i < sources.length; i++) {
      const tell = (part) => progress(Math.round((100 * (i + part)) / sources.length), `Listening to clip ${i + 1} of ${sources.length}`);
      tell(0);
      const a = await analyse(sources[i], { signal, onProgress: (m) => tell(m.p) });
      bySource[sources[i]] = (a && a.words) || [];
    }
    const latest = getProject(projectId) || project;
    const words = G.captionWords(latest, bySource);
    const next = sanitizeProject({ ...latest, ts: Date.now(), captions: { enabled: true, styleId: (latest.captions && latest.captions.styleId) || 'hormozi-education', words } });
    storeProject(next);
    send('cc:editor:captions', { projectId, words: next.captions.words, styleId: next.captions.styleId });
    return { words: next.captions.words.length };
  }
  if (jobsCore) {
    jobsCore.define('editor:captions', { title: 'Editor captions', steps: [{ name: 'transcribe', label: 'Write down the words', gpu: true,
      needsGpu: () => !viaApp(), // the fetched word listener works on the processor, so it never waits for the graphics card
      run: (ctx) => transcribe(ctx.input.projectId, { signal: ctx.signal, progress: (p, d) => ctx.progress(p, d) }) }] });
  }

  // --- regenerate one clip in ComfyUI ---------------------------------------------------------
  const comfy = () => require('./media-kit.cjs').createComfyClient({ base: comfyBase, ...(fetchImpl === globalThis.fetch ? {} : { fetchImpl }), comfyRoot: P.COMFY_ROOT });
  const REGEN_FP16_MB = 20 * 1024; // config/vram-estimates.json wan14b
  const vramFree = vramFreeOpt !== undefined ? vramFreeOpt : (() => require('./llm-guard.cjs').nvidiaFree());
  /** The smaller regenerate graph: Wan 2.1 image-to-video 14B fp8 + lightx2v distill LoRA, 6 steps, cfg 1. */
  function regenI2vWorkflow({ prompt, width, height, length, image, seed = Math.floor(Math.random() * 2 ** 31) }) {
    return {
      1: { class_type: 'UNETLoader', inputs: { unet_name: 'wan2.1_i2v_720p_14B_fp8_scaled.safetensors', weight_dtype: 'default' } },
      2: { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: 'lightx2v_I2V_14B_480p_cfg_step_distill_rank64_bf16.safetensors', strength_model: 1 } },
      3: { class_type: 'CLIPLoader', inputs: { clip_name: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors', type: 'wan', device: 'default' } },
      4: { class_type: 'VAELoader', inputs: { vae_name: 'wan_2.1_vae.safetensors' } },
      5: { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['3', 0] } },
      6: { class_type: 'CLIPTextEncode', inputs: { text: 'blurry, low quality, watermark, text, logo, deformed, jittery, flickering', clip: ['3', 0] } },
      7: { class_type: 'LoadImage', inputs: { image } },
      8: { class_type: 'CLIPVisionLoader', inputs: { clip_name: 'clip_vision_h.safetensors' } },
      9: { class_type: 'CLIPVisionEncode', inputs: { clip_vision: ['8', 0], image: ['7', 0], crop: 'none' } },
      10: { class_type: 'WanImageToVideo', inputs: { positive: ['5', 0], negative: ['6', 0], vae: ['4', 0], width, height, length, batch_size: 1, clip_vision_output: ['9', 0], start_image: ['7', 0] } },
      11: { class_type: 'KSampler', inputs: { model: ['2', 0], seed, steps: 6, cfg: 1, sampler_name: 'euler', scheduler: 'simple', positive: ['10', 0], negative: ['10', 1], latent_image: ['10', 2], denoise: 1 } },
      12: { class_type: 'VAEDecode', inputs: { samples: ['11', 0], vae: ['4', 0] } },
      13: { class_type: 'VHS_VideoCombine', inputs: { images: ['12', 0], frame_rate: 16, loop_count: 0, filename_prefix: 'Editor_take', format: 'video/h264-mp4', pingpong: false, save_output: true } },
    };
  }
  async function waitQueueEmpty(signal, onWait) {
    // Never cancels anyone's prompt: it only waits until ComfyUI's queue is empty.
    for (;;) {
      if (signal && signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true });
      const q = await comfy().queue();
      if (!q.running.length && !q.pending.length) return;
      onWait(`ComfyUI is busy (${q.running.length} running, ${q.pending.length} waiting). Waiting for an empty queue.`);
      await new Promise((r) => setTimeout(r, queuePollMs));
    }
  }
  async function regenerate(input, ctx) {
    const { projectId, itemId, prompt } = input;
    const project = getProject(projectId);
    const it = project && project.items.find((x) => x.id === itemId);
    if (!it) throw Object.assign(new Error('That clip is not in the project any more.'), { noRetry: true });
    const len = Math.min(5, it.outSec - it.inSec);
    const frames = Math.max(17, Math.min(81, Math.floor((len * 16) / 4) * 4 + 1));
    const portrait = project.height > project.width;
    const W = portrait ? 480 : 832, H = portrait ? 832 : 480;
    ctx.progress(5, 'Cutting the clip range');
    const dir = cache('editor-takes');
    const cut = path.join(dir, `cut-${it.id}-${Date.now().toString(36)}.mp4`);
    await runFf(['-hide_banner', '-nostdin', '-y', '-ss', String(it.inSec), '-t', String(r3((frames - 1) / 16)), '-i', it.source, '-vf', `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=16`, '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', cut], { signal: ctx.signal });
    ctx.progress(10, 'Waiting for an empty ComfyUI queue');
    await waitQueueEmpty(ctx.signal, (msg) => ctx.progress(10, msg));
    const c = comfy();
    const name = await c.upload(cut);
    const text = String(prompt || it.label || 'the same shot, cinematic, detailed').slice(0, 800);
    // Wan VACE 14B fp16 first. When the card still cannot hold it (free VRAM under its need after the
    // queue freed the 27B, or ComfyUI runs out of memory), the smaller Wan 2.1 image-to-video 14B fp8 with
    // the lightx2v 6-step LoRA (already on disk, used by the Character reel) makes the take from the clip's
    // first frame instead. The old take is kept either way.
    let free = null; try { free = vramFree ? await vramFree() : null; } catch { free = null; }
    // ComfyUI's own idle cache is given back for the next prompt: count it as free (same rule as the job queue).
    if (free != null) { try { const r = await fetchImpl(comfyBase + '/system_stats', { signal: AbortSignal.timeout(3000) }); const d = ((await r.json()).devices || [])[0]; if (d && d.torch_vram_total) free += Math.round(d.torch_vram_total / 1048576); } catch { /* keep nvidia-smi's number */ } }
    let engine = free != null && free < REGEN_FP16_MB ? 'wan21-i2v-fp8' : 'wan21-vace-fp16';
    const runWith = async (eng) => {
      let wf;
      if (eng === 'wan21-vace-fp16') wf = require('./local-models.cjs').wanVaceVideoWorkflow({ prompt: text, width: W, height: H, length: frames, refVideo: name });
      else {
        const still = cut.replace(/\.mp4$/, '-first.png');
        await runFf(['-hide_banner', '-nostdin', '-y', '-i', cut, '-frames:v', '1', still], { signal: ctx.signal });
        wf = regenI2vWorkflow({ prompt: text, width: W, height: H, length: frames, image: await c.upload(still) });
      }
      for (const n of Object.values(wf)) if (n.class_type === 'VHS_VideoCombine') n.inputs.filename_prefix = 'Editor_take';
      const pid = await c.submit(wf);
      ctx.progress(15, `Generating the new take (${eng === 'wan21-vace-fp16' ? 'Wan VACE 14B fp16' : 'Wan 2.1 i2v 14B fp8, 6 steps'})`);
      return c.wait(pid, { isCancelled: () => ctx.signal.aborted, onTick: (t) => ctx.progress(15 + (t.pct || 0) * 0.8, t.state === 'queued' ? `Queued in ComfyUI (place ${t.position})` : `Generating the new take (${t.elapsedSec} s)`) });
    };
    let outputs;
    try { outputs = await runWith(engine); }
    catch (e) {
      if (engine !== 'wan21-vace-fp16' || !/out of memory|Allocation on device|CUDA error|OOM/i.test(String(e && e.message))) throw e;
      ctx.log && ctx.log('Wan VACE fp16 ran out of memory; making the take with the fp8 image-to-video model instead.');
      engine = 'wan21-i2v-fp8';
      await waitQueueEmpty(ctx.signal, (msg) => ctx.progress(12, msg));
      outputs = await runWith(engine);
    }
    const file = c.files(outputs).find((f) => VIDEO_EXT.test(f));
    if (!file) throw new Error('ComfyUI finished without a video file.');
    const take = path.join(dir, `take-${it.id}-${Date.now().toString(36)}.mp4`);
    fs.copyFileSync(file, take);
    try { fs.unlinkSync(cut); } catch { /* gone */ }
    return { ...placeTake(projectId, itemId, take, String(prompt || '')), engine, freeMbAtStart: free };
  }
  /** Keep the old take, drop the new one into the same slot (same start; length capped at the old length). */
  function placeTake(projectId, itemId, take, label) {
    const project = getProject(projectId);
    const it = project && project.items.find((x) => x.id === itemId);
    if (!it) throw new Error('That clip is not in the project any more.');
    const info = probe(take);
    const len = it.outSec - it.inSec;
    const takes = [...(it.takes || []), { source: it.source, inSec: it.inSec, outSec: it.outSec, label: it.label || 'original', at: Date.now() }];
    const nextItem = { ...it, source: take, inSec: 0, outSec: r3(Math.min(len, info.duration || len)), srcDur: info.duration || null, hasAudio: info.audio, label: 'New take' + (label ? ': ' + label.slice(0, 40) : ''), takes };
    const next = sanitizeProject({ ...project, ts: Date.now(), items: project.items.map((x) => (x.id === itemId ? nextItem : x)) });
    storeProject(next);
    send('cc:editor:changed', { projectId, reason: 'take', itemId });
    return { take, itemId, takes: takes.length };
  }
  if (jobsCore) {
    jobsCore.define('editor:regen', { title: 'Editor: regenerate a clip', steps: [{ name: 'generate', label: 'Regenerate the clip in ComfyUI', gpu: true, run: (ctx) => regenerate(ctx.input, ctx) }] });
  }
  // Raw video to finished edit (recipe raw-to-edit, editor-raw.cjs) lands its project in this store and
  // exports through exportRun, the Editor's one render path.
  require('./editor-raw.cjs').setEditorHooks({ getProject, storeProject: (p) => { const clean = sanitizeProject(p); storeProject(clean); scanProxies(clean); return clean; }, sanitizeProject, exportRun, analyse, analyseOnCard: () => !viaApp(), probe, ffmpeg, ffprobe, cacheDir: path.join(dataDir, 'cache'), comfy, exportRoot });

  // --- handlers -----------------------------------------------------------------
  const gate = (fn) => async (e, ...a) => {
    if (isLocked()) return lockedReply();
    try { return await fn(...a); } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
  };
  const h = (ch, fn) => ipcMain.handle(ch, gate(fn));

  h('cc:editor:list', () => ({ ok: true, projects: loadProjects().map(sanitizeProject).filter(Boolean).sort((a, b) => b.ts - a.ts).map(projectMeta), export: exportJob ? { ...exportJob } : null }));
  h('cc:editor:create', (o) => {
    const p = sanitizeProject({ ...E.createProject({ name: String((o || {}).name || 'Untitled') }), ...(o || {}) });
    storeProject(p);
    return { ok: true, project: p };
  });
  // Open in Editor: a new project from files (outputs of Clips, Fireplace, Creative Studio, Faceless, or the picker).
  h('cc:editor:createFrom', (o) => {
    const files = (Array.isArray(o && o.files) ? o.files : []).map(String).filter((f) => f && fs.existsSync(f)).slice(0, 40);
    if (!files.length) return { ok: false, error: 'That file is not on this PC any more.' };
    // One damaged file does not stop the others: it is left out and named.
    const infos = [], skipped = [];
    let why = '';
    for (const f of files) { try { infos.push({ f, info: probe(f) }); } catch (e) { skipped.push(path.basename(f)); why = String((e && e.message) || e); } }
    if (!infos.length) return { ok: false, error: files.length === 1 || /not on this PC yet/.test(why) ? why : 'None of these files could be read. They may be damaged.' };
    const firstV = infos.find((x) => x.info.video);
    const portrait = firstV && firstV.info.h > firstV.info.w, square = firstV && firstV.info.h === firstV.info.w;
    const dims = square ? { width: 1080, height: 1080 } : portrait ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 };
    let tv = 0, ta = 0;
    const items = infos.map(({ f, info }, i) => {
      const audioOnly = !info.video;
      const d = Math.max(0.1, info.duration || 1);
      const it = { id: 'it-' + Date.now().toString(36) + i, track: audioOnly ? 'a1' : 'v1', source: f, label: path.basename(f), start: audioOnly ? ta : tv, inSec: 0, outSec: r3(d), srcDur: info.still ? null : r3(d), hasAudio: !!info.audio };
      if (audioOnly) ta += d; else tv += d;
      return it;
    });
    const name = String((o && o.name) || path.basename(infos[0].f).replace(/\.[^.]+$/, '')).slice(0, 100);
    const p = sanitizeProject({ ...E.createProject({ name }), ...dims, fps: firstV ? Math.min(60, Math.round(firstV.info.fps) || 30) : 30, items });
    storeProject(p);
    scanProxies(p);
    return { ok: true, project: p, skipped };
  });
  h('cc:editor:open', (id) => {
    const p = getProject(id);
    if (!p) return { ok: false, error: 'No such project.' };
    scanProxies(p);
    const j = readJournal(p.id);
    const recovery = j && j.project && Number(j.at) > Number(p.ts) + 500 ? { at: j.at, project: sanitizeProject(j.project), history: j.history || null } : null;
    return { ok: true, project: p, recovery, history: j && !recovery ? j.history || null : null };
  });
  h('cc:editor:save', (p) => {
    const clean = sanitizeProject(p);
    if (!clean) return { ok: false, error: 'Bad project.' };
    clean.ts = Date.now();
    storeProject(clean);
    scanProxies(clean);
    return { ok: true, project: clean };
  });
  // Autosave journal (debounced by the renderer): project + the undo/redo history, so a crash loses nothing.
  h('cc:editor:autosave', (p, history) => {
    const clean = sanitizeProject(p);
    if (!clean) return { ok: false, error: 'Bad project.' };
    fs.mkdirSync(recoveryDir, { recursive: true });
    const at = Date.now();
    let body = JSON.stringify({ at, project: clean, history: history && typeof history === 'object' ? history : null });
    if (body.length > 8e6) body = JSON.stringify({ at, project: clean, history: null }); // keep the journal small
    const f = journalFile(clean.id);
    fs.writeFileSync(f + '.tmp', body); fs.renameSync(f + '.tmp', f);
    return { ok: true, at };
  });
  h('cc:editor:discardRecovery', (id) => { try { fs.unlinkSync(journalFile(id)); } catch { /* none */ } return { ok: true }; });
  h('cc:editor:delete', (id) => {
    saveProjects(loadProjects().filter((x) => x.id !== String(id)));
    try { fs.unlinkSync(journalFile(id)); } catch { /* none */ }
    return { ok: true };
  });
  h('cc:editor:pickMedia', async () => {
    const r = await dialog.showOpenDialog(getWin(), { properties: ['openFile'], filters: PICK_FILTERS });
    if (r.canceled || !r.filePaths[0]) return { ok: true, path: null };
    try { const info = probe(r.filePaths[0]); ensureProxy(r.filePaths[0]); return { ok: true, path: r.filePaths[0], ...info }; } catch (err) { return { ok: false, error: err.message }; }
  });
  h('cc:editor:probe', (p) => {
    const file = String(p || '');
    if (!file || !usable(file) || !fs.existsSync(file)) return { ok: false, error: 'Pick a video, picture or sound first.' };
    const info = probe(file); const px = ensureProxy(file);
    return { ok: true, ...info, proxy: px ? { state: px.state, pct: px.pct } : null };
  });
  h('cc:editor:proxies', () => ({ ok: true, proxies: [...proxies.entries()].map(([source, s]) => ({ source, state: s.state, pct: s.pct, path: s.state === 'done' ? s.path : null, error: s.error || null, ms: s.ms || null })) }));
  // Cut silences: auto-editor reads the file and says what to keep; the Editor makes the cuts (undoable).
  h('cc:editor:silences', async (src, o) => {
    const S = require('./silence-cuts.cjs');
    return S.findKeeps(S.autoEditorExe(P && P.AGENT_APPS), String(src || ''), o || {});
  });
  h('cc:editor:wave', async (src) => {
    const file = String(src || '');
    if (!fs.existsSync(file)) return { ok: false, error: 'File not found.' };
    return { ok: true, ...(await waveform(file)) };
  });
  // Beat grid for the timeline: librosa beat_track on the item's audio (--whisper none, so it's fast).
  // The analysis script converts the source to a mono wav via ffmpeg first (video files work too).
  // Beats are returned in the SOURCE file's time; the renderer maps them to the timeline.
  const beatPy = path.join(agentApps, 'viral-edit', '.venv', 'Scripts', 'python.exe');
  const beatScript = path.join(__dirname, 'scripts', 'lyric-analyze.py');
  h('cc:editor:beats', async (p, sourceOverride) => {
    const project = sanitizeProject(p);
    if (!project) return { ok: false, error: 'Bad project.' };
    let src = sourceOverride ? String(sourceOverride).trim() : null;
    if (!src) {
      const it = (project.items || []).find((x) => G.trackKind(x.track) === 'audio') || (project.items || []).find((x) => x.hasAudio !== false);
      if (!it) return { ok: false, error: 'Add a music track (or a clip with audio) first.' };
      src = it.source;
    }
    if (!src || !fs.existsSync(src)) return { ok: false, error: 'A source file is missing.' };
    if (!fs.existsSync(beatPy)) return { ok: false, error: 'Finding beats needs an extra program that is not on this PC. You can still set marks by hand.' };
    const t0 = Date.now();
    try {
      const out = await runJsonFile(beatPy, [beatScript, src, '--whisper', 'none'], { timeout: 180000, env: { ...process.env, FFMPEG_DIR: ffDir } });
      if (!out || !Array.isArray(out.beats) || !out.beats.length) return { ok: false, ms: Date.now() - t0, error: 'No beats found in the audio.' };
      return { ok: true, ms: Date.now() - t0, tempo: out.tempo, duration: out.duration, beats: out.beats, downbeats: out.downbeats || [] };
    } catch (e) {
      return { ok: false, ms: Date.now() - t0, error: String(e.message || e).slice(0, 300) };
    }
  });
  // Resolved caption style for the live preview: the SAME style the export burns (st.render.captions +
  // the project's positionPct override). The renderer draws the active words with it so they're on screen
  // while scrubbing (the exact libass ASS — per-word animation, precise size, line grouping — is the
  // export's job). `size` is a fraction of the canvas height (ASS size = H*size); the CSS preview
  // divides by the font's line-em ratio (~1.6 default, between Montserrat 1.56 and Anton 1.73).
  h('cc:editor:captionStyle', (p) => {
    const project = sanitizeProject(p);
    if (!project) return { ok: false, error: 'Bad project.' };
    const c = project.captions || {};
    if (!c.enabled || !(c.words || []).length) return { ok: true, enabled: false };
    const list = styles().list() || [];
    const st = list.find((s) => s.id === c.styleId) || list.find((s) => s.render && s.render.captions);
    const { captions: C } = G.captionShape((st && st.render && st.render.captions) || {}, project.width, project.height, c.positionPct);
    return { ok: true, enabled: true, size: Number(C.size) || 0.055, positionPct: Number(C.positionPct) || 78, color: C.color || '#FFFFFF', strokeColor: C.strokeColor || null, stroke: Number(C.stroke) || 0, font: C.font || 'Anton', style: C.style || 'pop' };
  });
  // The names the Editor shows for caption looks carry no other product's name (found in review: some looks
  // in the shared list end in the name of the app they were modelled on, and their notes name it too).
  h('cc:editor:styles', () => ({ ok: true, styles: (styles().list() || []).filter((s) => s.render && s.render.captions).map((s) => ({ id: s.id, name: G.plainLookName(s.name) })) }));
  h('cc:editor:presets', () => ({ ok: true, presets: Object.entries(G.PRESETS).map(([id, v]) => ({ id, ...v })) }));
  h('cc:editor:export', (o) => {
    if (exportJob && exportJob.status === 'running') return { ok: false, error: 'An export is already running.' };
    const p = getProject(String((o || {}).id || ''));
    if (!p) return { ok: false, error: 'Save the project first.' };
    if (!p.items.some((it) => G.trackKind(it.track) !== 'audio')) return { ok: false, error: 'Add at least one clip to the timeline.' };
    const miss = missingSource(p); if (miss) return { ok: false, error: 'A source file is missing: ' + miss };
    const chk = sourcesChecked(p); if (chk.error) return { ok: false, error: chk.error };
    const preset = o && G.PRESETS[o.preset] ? o.preset : null;
    const loudness = o && Number(o.loudness) ? Math.max(-30, Math.min(-9, Number(o.loudness))) : null;
    const plan = G.exportPlan(p, { preset, fps: o && o.fps, quality: o && o.quality });
    return { ok: true, job: { ...startExport(p, { preset, loudness, fps: plan.fps, quality: plan.quality }) } };
  });
  // The export choices the page offers: sizes, frame rates and quality levels, from the one list the render uses.
  h('cc:editor:exportChoices', () => ({ ok: true, presets: Object.entries(G.PRESETS).map(([id, v]) => ({ id, ...v })), fps: G.EXPORT_FPS, quality: Object.entries(G.EXPORT_QUALITY).map(([id, v]) => ({ id, label: v.label })), folder: exportRoot }));
  h('cc:editor:exports', () => ({ ok: true, exports: listExports(), folder: exportRoot }));
  h('cc:editor:exportRemove', (id) => { saveExports(loadExports().filter((x) => x.id !== String(id || ''))); const list = listExports(); send('cc:editor:exports', list); return { ok: true, exports: list }; });
  h('cc:editor:exportReveal', (id) => {
    const x = loadExports().find((e) => e.id === String(id || ''));
    if (!x || !fs.existsSync(x.outPath)) return { ok: false, error: 'That file was moved or deleted.' };
    (shell || require('electron').shell).showItemInFolder(x.outPath);
    return { ok: true, path: x.outPath };
  });
  // Real frames of a file for the timeline strip, and one poster for the media bin (both cached).
  h('cc:editor:thumbs', async (src, count) => {
    const file = String(src || '');
    if (!file || !usable(file) || !fs.existsSync(file)) return { ok: false, error: 'File not found.' };
    return thumbs(file, Number(count) || 0);
  });
  h('cc:editor:poster', async (src) => {
    const file = String(src || '');
    if (!file || !usable(file) || !fs.existsSync(file)) return { ok: false, error: 'File not found.' };
    return poster(file);
  });
  // Pick several video or sound files at once for the media bin.
  h('cc:editor:pickMany', async () => {
    const r = await dialog.showOpenDialog(getWin(), { properties: ['openFile', 'multiSelections'], filters: PICK_FILTERS });
    if (r.canceled || !r.filePaths.length) return { ok: true, files: [] };
    const files = [];
    for (const f of r.filePaths.slice(0, 40)) { try { const info = probe(f); ensureProxy(f); files.push({ path: f, ...info }); } catch { /* not a file this editor can read: left out */ } }
    return files.length ? { ok: true, files } : { ok: false, error: 'None of those files could be read as a video, picture or sound.' };
  });
  h('cc:editor:cancelExport', () => cancelExport());
  // Preview monitor: one composited frame at the playhead through the export graph (proxies in, small out).
  h('cc:editor:frame', async (p, t, height) => {
    let project = sanitizeProject(p);
    if (!project || !project.items.some((it) => G.trackKind(it.track) !== 'audio')) return { ok: false, error: 'Add a clip first.' };
    const total = G.videoTotal(project);
    const fps = project.fps;
    const at = Math.max(0, Math.min(total - 1 / fps, Math.round((Number(t) || 0) * fps) / fps)); // frame-accurate
    const miss = missingSource(project); if (miss) return { ok: false, error: 'A source file is missing: ' + miss };
    const chk = sourcesChecked(project); if (chk.error) return { ok: false, error: chk.error };
    project = chk.project;
    const t0 = Date.now();
    const r = G.buildRender(project, renderOpts(project, { mode: 'frame', start: at, seconds: 1 / fps, outHeight: Number(height) || 540, resolve: previewPath }));
    const { stdout } = await runFf(r.args, { binary: true });
    if (!stdout || !stdout.length) return { ok: false, error: 'The frame did not render.' };
    return { ok: true, dataUrl: 'data:image/jpeg;base64,' + stdout.toString('base64'), ms: Date.now() - t0, t: at, frame: Math.round(at * fps) };
  });
  // Preview clip: a window of the edit through the same graph, cached by its exact args. One lane: a new
  // request kills the previous ffmpeg.
  let previewLane = null;
  h('cc:editor:preview', async (p, start, seconds, height) => {
    let project = sanitizeProject(p);
    if (!project) return { ok: false, error: 'Bad project.' };
    const miss = missingSource(project); if (miss) return { ok: false, error: 'A source file is missing: ' + miss };
    const chk = sourcesChecked(project); if (chk.error) return { ok: false, error: chk.error };
    project = chk.project;
    const total = G.videoTotal(project);
    const s0 = Math.max(0, Math.min(total - 0.1, Number(start) || 0));
    const secs = Math.max(0.5, Math.min(Number(seconds) || 6, total - s0));
    const t0 = Date.now();
    const dir = cache('editor-previews');
    const opts = renderOpts(project, { mode: 'preview', start: s0, seconds: secs, outHeight: Number(height) || 540, resolve: previewPath, loudness: { I: project.loudness, TP: -1.5, LRA: 11 } });
    const ids = project.items.map((it) => { try { return fileKey(it.source); } catch { return it.source; } });
    const key = sha(JSON.stringify([G.buildRender(project, { ...opts, output: 'X' }).args, ids])).slice(0, 24);
    const out = path.join(dir, key + '.mp4');
    if (fs.existsSync(out)) return { ok: true, path: out, start: s0, seconds: secs, ms: Date.now() - t0, cached: true };
    if (previewLane) previewLane.abort();
    const lane = new AbortController(); previewLane = lane;
    const part = out.replace(/\.mp4$/, '.part.mp4');
    try {
      try { await runFf(G.buildRender(project, { ...opts, output: part }).args, { signal: lane.signal }); }
      catch (err) {
        // A short window whose sound is pure silence cannot be levelled (ffmpeg stops). The picture is fine,
        // so the window is made again with the sound as it is (found in review).
        if (err && err.cancelled) throw err;
        await runFf(G.buildRender(project, { ...opts, loudness: null, output: part }).args, { signal: lane.signal });
      }
      fs.renameSync(part, out);
    } catch (err) {
      try { fs.unlinkSync(part); } catch { /* none */ }
      if (err && err.cancelled) return { ok: false, cancelled: true, error: 'A newer preview replaced this one.' };
      throw err;
    } finally { if (previewLane === lane) previewLane = null; }
    return { ok: true, path: out, start: s0, seconds: secs, ms: Date.now() - t0, cached: false };
  });
  h('cc:editor:cancelPreview', () => { if (previewLane) previewLane.abort(); return { ok: true }; });
  h('cc:editor:transcribe', async (o) => {
    const projectId = String((o || {}).id || '');
    const p = getProject(projectId);
    if (!p) return { ok: false, error: 'Save the project first.' };
    if (!canHear()) return needReply('speech'); // said before a job starts: a job with a Retry that cannot work helps nobody
    if (jobsCore) {
      const r = jobsCore.start('editor:captions', { projectId }, { title: 'Captions: ' + p.name });
      if (!r.ok) return r;
      r.promise.then(() => { const j = jobsCore.get(r.id); send('cc:editor:captionsJob', { projectId, jobId: r.id, status: j ? j.status : 'done', error: j && j.error }); });
      return { ok: true, jobId: r.id };
    }
    return { ok: true, ...(await transcribe(projectId)) };
  });
  h('cc:editor:regen', (o) => {
    const input = { projectId: String((o || {}).projectId || ''), itemId: String((o || {}).itemId || ''), prompt: String((o || {}).prompt || '').slice(0, 800) };
    const p = getProject(input.projectId);
    if (!p || !p.items.some((x) => x.id === input.itemId && G.trackKind(x.track) !== 'audio')) return { ok: false, error: 'Pick a video clip in a saved project.' };
    if (!jobsCore) return { ok: false, error: 'Regenerate needs the job engine.' };
    const r = jobsCore.start('editor:regen', input, { title: 'Regenerate a clip: ' + p.name });
    if (r.ok) r.promise.then(() => { const j = jobsCore.get(r.id); send('cc:editor:regenJob', { projectId: p.id, itemId: input.itemId, jobId: r.id, status: j ? j.status : 'done', error: j && j.error }); });
    return r.ok ? { ok: true, jobId: r.id } : r;
  });
  h('cc:editor:useTake', (o) => {
    // Swap the current take with an older one (both stay in the list).
    const p = getProject(String((o || {}).projectId || ''));
    const it = p && p.items.find((x) => x.id === String((o || {}).itemId || ''));
    const k = Number((o || {}).index);
    if (!it || !it.takes || !it.takes[k]) return { ok: false, error: 'No such take.' };
    const old = it.takes[k];
    const takes = it.takes.map((t, i) => (i === k ? { source: it.source, inSec: it.inSec, outSec: it.outSec, label: it.label, at: Date.now() } : t));
    const nextItem = { ...it, source: old.source, inSec: old.inSec, outSec: old.outSec, label: old.label, takes };
    const next = sanitizeProject({ ...p, ts: Date.now(), items: p.items.map((x) => (x.id === it.id ? nextItem : x)) });
    storeProject(next);
    send('cc:editor:changed', { projectId: p.id, reason: 'take', itemId: it.id });
    return { ok: true, project: next };
  });
  h('cc:editor:showExport', (id) => {
    const j = exportJob;
    if (!j || j.id !== String(id || '')) return { ok: false, error: 'No such export.' };
    if (!j.outPath || !fs.existsSync(j.outPath)) return { ok: false, error: 'No output file yet.' };
    (shell || require('electron').shell).showItemInFolder(j.outPath);
    return { ok: true, path: j.outPath };
  });

  return { thumbs, poster, listExports, sweepParts, regenI2vWorkflow, list: () => loadProjects(), exportJob: () => exportJob, sanitizeProject, waveform, proxyState, ensureProxy, transcribe, placeTake, exportRun,
    // Recipes land projects here (Character reel): the same store and sanitizer the Editor uses.
    getProject, storeProject: (p) => { const clean = sanitizeProject(p); storeProject(clean); scanProxies(clean); return clean; } };
}

module.exports = { registerEditorIpc };
