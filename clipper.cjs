'use strict';
// Clipper: the part that runs. A long video on this PC becomes a set of short clips, with nothing
// sent anywhere and nothing paid for.
//   1. ffprobe reads the file, ffmpeg pulls out its sound.
//   2. The speech model LimeSauce already uses for captions (scripts/viral/words.py, run as an
//      outside program) writes down every word with its time, piece by piece.
//   3. The rules in clip-core.cjs find and score candidate moments. When the local model is
//      running it reads the best ones and scores the hook and the ending; the record says which
//      of the two did the ranking.
//   4. The face finder (face-finder.cjs, part of the app) looks at the clips and each one gets the layout that suits it (the frame on the
//      speaker, two people stacked, the face over the game, or the whole picture on blur) and a real frame
//      as its poster. Trim, layout, captions and headline are edits on the record; ffmpeg only runs for a
//      preview or an export. scene() hands the page exactly what the export will draw.
//   A pasted link starts one step earlier: the shared downloader gets the video first.
// Projects and exports live in the main process, survive tab switches, and push every change to
// the page, so the page never polls. All heavy work is an outside program, so the window stays free.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const core = require('./clip-core.cjs');
const LK = require('./clip-looks.cjs');
const SC = require('./shrink-core.cjs');
const { captureRun } = require('./file-shrinker.cjs');
const { SAY } = require('./helpers.cjs');
const { createFaceFinder } = require('./face-finder.cjs');
const { createMyLooks, lookOfClip, FIELDS: LOOK_FIELDS } = require('./clip-my-looks.cjs');

const MAX_PROJECTS = 30;
const MAX_EXPORTS = 80;
const CACHE_DAYS = 21;
const MODEL_WAIT = 60000;
const LOOKS_AT_ONCE = Math.max(2, Math.min(4, os.cpus().length >> 2));
const VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv|avi|wmv|flv|ts|mts|m2ts|mpg|mpeg)$/i;
const WORK_DIR = /^limesauce-clip-/;
// A cached preview is named after what it draws. Raise this only when the ffmpeg chain itself changes.
const PREVIEW_LOOK = 4;
// The look of a new clip until the person picks another: captions on, the headline up, the layout from the faces.
const START_LOOK = { captions: 'pop', showTitle: true };
const HIDDEN = '\u200B'; // a word that was taken off the captions keeps its place in time
/** The words people see and read about: everything but the hidden ones. */
const visible = (words) => words.filter((w) => w.w !== HIDDEN);

const lastLine = (s) => (String(s || '').trim().split(/\r?\n/).filter(Boolean).pop() || '').replace(/^(\[[^\]]*\]\s*)+/, '').trim();
const dropDir = (dir) => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 120 }); } catch {} };
const newId = () => crypto.randomBytes(6).toString('hex');
const slash = (p) => String(p || '').replace(/\\/g, '/');

function createClipper({
  ffmpeg, ffprobe = null, python = null, scriptsDir = path.join(__dirname, 'scripts', 'clipper'), faceFinder = null, fontsDir = null,
  outDir, dataDir, cacheDir = null, workRoot = os.tmpdir(), assets = null, llm = null,
  capture = captureRun, spawnFn = spawn, now = () => new Date(), engine = process.env.CC_CAPTIONS_ENGINE || 'auto', thumbs: thumbsOpt = null, downloader = null, samplesDir = path.join(__dirname, 'assets', 'clip-looks'),
  presets = null, // presets-store.cjs, for My looks
  speech = null, // speech.cjs: the word listener fetched by Get helpers, used when the Python engine is not on this PC
}) {
  const probeBin = ffprobe || (ffmpeg ? path.join(path.dirname(ffmpeg), 'ffprobe' + path.extname(ffmpeg)) : null);
  const cache = cacheDir || path.join(dataDir, 'clipper-cache');
  const wordsDir = path.join(dataDir, 'clipper-words');
  const store = path.join(dataDir, 'clipper.json');
  const listeners = new Set();
  const wordCache = new Map(); // project id -> { words, loud, info }
  let projects = [], exportsList = [], loaded = false, paused = false;
  let analysing = null, exporting = null, capsP = null, pruned = false, emitTimer = null;
  let previewChild = null, previewToken = 0;
  let speeds = {}, lastRemoved = null;
  const myLooks = presets ? createMyLooks({ store: presets }) : null;
  const past = new Map(); // project id -> { undo: [], redo: [] }, what its clips looked like before each change

  const has = (f) => { try { return !!f && fs.existsSync(f); } catch { return false; } };
  // Frames come from the one thumbnail service (media-thumbs.cjs). The app passes its shared one; on its own
  // this tool makes one that runs through capture. Either way they are kept in this tool's cache folder.
  let thumbsOwn = null;
  const thumbs = () => thumbsOpt || thumbsOwn || (thumbsOwn = require('./media-thumbs.cjs').createMediaThumbs({ ffmpeg, cacheDir: cache, run: (bin, args, { timeoutMs } = {}) => capture(bin, args, { timeout: timeoutMs }).then((r) => r.code === 0) }));
  const available = () => has(ffmpeg) && has(probeBin);
  const pyReady = () => has(python) && has(path.join(scriptsDir, 'transcribe.py'));
  const speechReady = () => pyReady() || !!(speech && speech.ready());
  const finder = faceFinder || createFaceFinder({ ffmpeg, ffprobe: probeBin });
  const facesReady = () => finder.ready(); // the model ships with the app, so this is about ffmpeg
  // The free fonts that ship with the app. A folder given by the app (or by CC_CLIP_FONTS) with the same files wins.
  const fontFolder = () => (fontsDir && Object.values(LK.LOOKS).every((l) => has(path.join(fontsDir, l.file))) ? fontsDir : LK.FONTS_DIR);
  const fonts = () => (has(fontFolder()) ? slash(fontFolder()) : null);

  const pub = (o) => { const out = {}; for (const k of Object.keys(o)) if (k[0] !== '_') out[k] = o[k]; return out; };
  const pubExport = (e) => { const { faces, ...o } = pub(e); o.missing = e.status === 'done' && !has(e.out); return o; };
  /** Is the video of a project gone from its place? Looked at every few seconds at most, a drive can be slow. */
  const seen = new Map();
  const lost = (p) => { if (p.status !== 'ready' || !p.file) return false; const s = seen.get(p.id); if (s && s.file === p.file && Date.now() - s.at < 4000) return s.lost; const l = !has(p.file); seen.set(p.id, { file: p.file, at: Date.now(), lost: l }); return l; };
  /** What the page gets: everything but the many looks at faces, which only the engine needs. */
  const light = (p) => { const h = past.get(p.id); return { ...pub(p), clips: (p.clips || []).map(({ faces, ...c }) => { const s = core.subtitleOf(faces); return s && !core.isWiped(s, c.edit && c.edit.hide) ? { ...c, sub: true } : c; }), ...(lost(p) ? { lost: true } : {}), undo: h ? h.undo.length : 0, redo: h ? h.redo.length : 0 }; };
  const state = () => { load(); return { projects: projects.map(light), exports: exportsList.map(pubExport), paused, unsaved }; };
  const emitNow = () => { emitTimer = null; const s = state(); for (const cb of listeners) { try { cb(s); } catch {} } };
  /** Progress can tick many times a second; the page hears about it at most four times a second. */
  const emit = (soon = false) => { if (!soon) { if (emitTimer) { clearTimeout(emitTimer); } return emitNow(); } if (!emitTimer) { emitTimer = setTimeout(emitNow, 250); if (emitTimer.unref) emitTimer.unref(); } };
  let unsaved = false; // the last try to write the list failed, so what is on the page would be gone after a restart
  const persist = () => { try { fs.mkdirSync(dataDir, { recursive: true }); const tmp = store + '.tmp'; fs.writeFileSync(tmp, JSON.stringify({ v: 1, speeds, projects: projects.map(pub), exports: exportsList.map(pub) })); fs.renameSync(tmp, store); unsaved = false; } catch { unsaved = true; } }; // whole or not at all: a power cut must not cost every clip
  const changed = () => { persist(); emit(); };

  function load() {
    if (loaded) return;
    loaded = true;
    try { const j = JSON.parse(fs.readFileSync(store, 'utf8')); projects = (j.projects || []).filter((p) => p && p.id && (p.file || p.link)); speeds = j.speeds && typeof j.speeds === 'object' ? j.speeds : {}; exportsList = (j.exports || []).filter((e) => e && e.id); } catch { projects = []; exportsList = []; try { if (has(store)) fs.copyFileSync(store, store + '.damaged'); } catch {} }
    // Nothing survives a restart half done; it says so and can be started again.
    for (const p of projects) if (['queued', 'working'].includes(p.status)) { p.status = 'cancelled'; p.error = 'Stopped when LimeSauce closed.'; p.percent = 0; }
    // clips saved by an older version get today's caption ids and fields; nothing about where they are cut changes
    for (const p of projects) for (const c of p.clips || []) c.edit = core.normalizeEdit(c.edit);
    for (const e of exportsList) if (['queued', 'running'].includes(e.status)) {
      if (e.status === 'running' && e.out) { try { fs.rmSync(e.out, { force: true }); } catch {} }
      e.status = 'cancelled'; e.error = 'Stopped when LimeSauce closed.';
    }
    try { const old = Date.now() - 2 * 864e5; for (const n of fs.readdirSync(workRoot)) if (WORK_DIR.test(n)) { const d = path.join(workRoot, n); try { if (fs.statSync(d).mtimeMs < old) dropDir(d); } catch {} } } catch {}
  }

  /** What this PC's ffmpeg can encode, by the same real test encode the File shrinker uses. */
  function caps() {
    if (!capsP) capsP = (async () => {
      const r = await capture(ffmpeg, ['-hide_banner', '-encoders'], { timeout: 20000 });
      const listed = SC.parseEncoders(r.out);
      const cands = SC.hardwareCandidates(listed).filter((e) => /^h264_/.test(e));
      const passed = await Promise.all(cands.map((e) => capture(ffmpeg, SC.hardwareTestArgs(e), { timeout: 20000 }).then((t) => t.code === 0)));
      return SC.buildCaps(listed, new Set(cands.filter((_, i) => passed[i])));
    })().catch(() => SC.buildCaps(new Set()));
    return capsP;
  }

  const statKey = (file) => { try { const s = fs.statSync(file); return s.isFile() ? { key: `${file}|${s.mtimeMs}|${s.size}`, bytes: s.size } : null; } catch { return null; } };

  async function probe(input) {
    const file = path.resolve(String(input || ''));
    const st = statKey(file);
    if (!st) return { ok: false, error: 'That file is not there any more.' };
    if (!VIDEO_EXT.test(file)) return { ok: false, error: 'Pick a video file.' };
    if (!available()) return { ok: false, need: ['ffmpeg'], error: SAY.ffmpeg };
    const r = await capture(probeBin, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], { timeout: 60000 });
    const f = r.code === 0 ? SC.parseProbe(r.out, { bytes: st.bytes }) : null;
    if (!f || !f.video) return { ok: false, error: 'This file could not be read as a video.' };
    if (!(f.duration > 0)) return { ok: false, error: 'This video has no length that can be read.' };
    return { ok: true, file, name: path.basename(file), bytes: st.bytes, key: st.key, probe: { duration: f.duration, width: f.video.width, height: f.video.height, fps: f.video.fps, codec: f.video.codec, hasAudio: f.audio.length > 0, audioCodec: f.audio[0] ? f.audio[0].codec : null } };
  }

  function pruneCache() {
    if (pruned) return; pruned = true;
    try {
      const keep = new Set([...projects.flatMap((p) => [p.poster, ...(p.clips || []).map((c) => c.poster)]), ...exportsList.map((e) => e.poster)].filter(Boolean).map((f) => path.basename(f)));
      const old = Date.now() - CACHE_DAYS * 864e5;
      for (const f of fs.readdirSync(cache)) { if (keep.has(f)) continue; const p = path.join(cache, f); try { if (fs.statSync(p).mtimeMs < old) fs.rmSync(p, { recursive: true, force: true }); } catch {} }
    } catch {}
  }

  /** One real frame of a file as a JPG, cached on disk by the file's identity, the time and the width. */
  async function frameOf(file, t, width = 480, { urgent = false } = {}) {
    const st = statKey(file);
    if (!st) return { ok: false, error: 'That file is not there any more.' };
    const at = Math.max(0, Number(t) || 0);
    const w = Math.max(120, Math.min(1280, Math.round(Number(width) || 480)));
    pruneCache();
    const r = await thumbs().still(file, { kind: 'video', at, width: w, upscale: true, q: 4, dir: cache, urgent });
    return r.ok && has(r.file) ? { ok: true, file: r.file, t: at } : { ok: false, error: 'No picture could be made from this file.' };
  }

  const find = (id) => { load(); return projects.find((p) => p.id === String(id)) || null; };
  const clipOf = (p, clipId) => (p && (p.clips || []).find((c) => c.id === String(clipId))) || null;
  const wordsFile = (p) => path.join(wordsDir, p.id + '.json');
  function transcriptOf(p) {
    if (wordCache.has(p.id)) return wordCache.get(p.id);
    try {
      const j = JSON.parse(fs.readFileSync(wordsFile(p), 'utf8'));
      const t = { words: core.cleanWords(j.words), loud: j.loud || null, info: j.info || {} };
      if (wordCache.size > 3) wordCache.delete(wordCache.keys().next().value);
      wordCache.set(p.id, t);
      return t;
    } catch { return null; }
  }

  /** Run a program with live lines on both pipes. Resolves with the exit code; never rejects. */
  function run(bin, args, { cwd, onOut = null, onErrLine = null, hold = null, env = undefined } = {}) {
    return new Promise((resolve) => {
      let err = '', buf = '', child;
      try { child = spawnFn(bin, args, { windowsHide: true, cwd, env }); } catch (e) { return resolve({ code: -1, err: e.message }); }
      if (hold) hold(child);
      child.stdout.on('data', (d) => { if (onOut) onOut(d); });
      child.stderr.on('data', (d) => {
        err = (err + d).slice(-6000);
        if (!onErrLine) return;
        buf += d; let i;
        while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) onErrLine(line); }
      });
      child.on('error', (e) => resolve({ code: -1, err: e.message }));
      child.on('close', (code) => resolve({ code, err }));
    });
  }

  /** Black bars at these moments. The short looks run next to each other, a few at a time over the whole tool. */
  let looking = 0; const lookLine = [];
  const inLine = async (job) => { if (looking >= LOOKS_AT_ONCE) await new Promise((r) => lookLine.push(r)); looking++; try { return await job(); } finally { looking--; const n = lookLine.shift(); if (n) n(); } };
  async function barsAt(file, times, pr) {
    const all = await Promise.all(times.map((t) => inLine(() => capture(ffmpeg, core.cropdetectArgs({ input: file, t }), { timeout: 30000 }))));
    return core.contentBox(all.map((r) => core.parseCropdetect(r.err)).filter(Boolean), pr.width, pr.height);
  }
  /** Black bars around the picture, looked for in real frames at six moments. null when there are none. */
  async function findContent(file, pr) {
    return barsAt(file, [0.08, 0.22, 0.4, 0.58, 0.76, 0.92].map((f) => pr.duration * f), pr);
  }
  /** The same look inside one clip. A video cut from many sources can have bars in one scene and none in the next. */
  async function clipContent(p, c) {
    return barsAt(p.file, [0.12, 0.38, 0.64, 0.9].map((f) => c.start + (c.end - c.start) * f), p.probe);
  }
  /** The picture a clip is cut from: its own bars when they were looked for, the whole video's otherwise. */
  const contentOf = (p, c) => (c && c.content !== undefined ? c.content : (p.probe && p.probe.content) || null);

  // ---------- reading a video: sound, words, moments ----------
  const setStage = (p, stage, frac = 0, detail = '') => { Object.assign(p, { stage: core.STAGES[stage], stageIndex: stage, percent: core.overallPercent(stage, frac), detail }); };

  /** Is a local model answering right now? Asked once per run, with a short wait. */
  async function modelRunning() {
    if (!llm || !llm.chat) return null;
    try { const id = await Promise.race([(llm.answeringModel || llm.modelId)(), new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), 5000))]); return id || null; } catch { return null; }
  }

  /** Who is in the picture, for these clips, in one go. Fills c.faces; null when it could not look. */
  async function lookForFaces(p, clips, onStep = null) {
    const todo = clips.filter((c) => c.faces === undefined);
    if (!todo.length) return;
    if (!facesReady()) { for (const c of todo) c.faces = null; return; }
    let r = null, stopped = false; const parts = todo.map((c) => ({ start: c.start, end: c.end }));
    try { r = await finder.look(p.file, parts, { hold: (job) => { p._child = job; }, onStep: (done, of) => { if (onStep && of) onStep(done / of); } }); } catch (e) { stopped = !!(e && e.stopped); }
    p._child = null;
    if (p._cancel || stopped) return; // stopped half way: nothing was learned, so the next try looks again
    todo.forEach((c, i) => { if (c.start !== parts[i].start || c.end !== parts[i].end) return; const sp = r && r.spans[i]; c.faces = sp ? core.readFaces(sp.samples, sp) : null; });
  }
  const dims = (p, c, aspect) => ({ srcW: p.probe.width, srcH: p.probe.height, aspect, content: contentOf(p, c) });
  /** The layout fields of a clip for one layout: where each part looks. */
  const layoutFor = (p, c, reframe, aspect) => ({ reframe, ...core.layoutBoxes(reframe, c.faces, dims(p, c, aspect)) });
  const autoFor = (p, c, aspect) => layoutFor(p, c, core.autoLayout(c.faces, dims(p, c, aspect)), aspect);
  /** The layout somebody asked for on every clip. One that needs a face, or two of them, becomes the best one when they are not there: the same person above and below is no use. */
  const needsPeople = { face: 1, cam: 1, stack: 2 };
  const wishFor = (p, c, aspect, layout) => (!layout || layout === 'auto' || (c.faces ? c.faces.people.length : 0) < (needsPeople[layout] || 0) ? autoFor(p, c, aspect) : layoutFor(p, c, layout, aspect));
  const pathOf = (p, c, edit) => (edit.reframe === 'face' ? core.facePath(c.faces, dims(p, c, edit.aspect)) : null);

  /** Stage 3 and 4: rank what the words hold, then frame every clip and give it its real poster. */
  async function findAndPoster(p, t, settings) {
    setStage(p, 3, 0); emit();
    const said = visible(t.words);
    // what somebody changed or marked by hand is theirs: it stays, whatever is found this time
    const mine = (p.clips || []).filter((c) => c.mine || c.trimmed || c.found === false);
    const found = core.findMoments({ words: said, loud: t.loud, duration: p.probe.duration, settings });
    p.settings = found.settings; p.shorter = found.shorter;
    let picked = found.clips, rank = { by: 'rules', label: 'LimeSauce rules', why: 'No local model is running, so the rules ranked the clips.' };
    if (!found.clips.length) { p.clips = mine; p.rank = { by: 'rules', label: 'LimeSauce rules', why: '' }; p.considered = found.considered; return; }
    const model = p._cancel ? null : await modelRunning();
    if (model) {
      setStage(p, 3, 0.1, 'Picking the ones people will watch'); emit();
      const ac = new AbortController(); p._abort = ac;
      const t0 = Date.now();
      // a big model can need a while to wake up; the bar keeps moving, and after a minute the rules' own picks are used
      const creep = setInterval(() => { setStage(p, 3, 0.1 + 0.85 * (1 - Math.exp(-(Date.now() - t0) / 25000)), p.detail); emit(true); }, 1000);
      if (creep.unref) creep.unref();
      const r = await llm.chat(core.rankMessages(found.pool), { temperature: 0.2, maxTokens: 2400, timeoutMs: MODEL_WAIT, signal: ac.signal }).catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
      clearInterval(creep);
      p._abort = null;
      const ranking = r && r.ok ? core.parseRanking(r.content, found.pool.length) : null;
      if (ranking) { picked = core.applyRanking(found.pool, ranking, found.settings.count, said); rank = { by: 'model', label: String(r.providerModel || model).slice(0, 80), read: ranking.size, of: found.pool.length, seconds: Math.round((Date.now() - t0) / 100) / 10, why: '' }; }
      else rank.why = r && r.stopped ? 'The local model was stopped, so the rules ranked the clips.' : 'The local model did not give a usable answer, so the rules ranked the clips.';
    }
    if (p._cancel) return;
    p.rank = rank; p.considered = found.considered; p.energyFrom = found.energyFrom;
    const old = new Map((p.clips || []).map((c) => [`${c.start}|${c.end}`, c]));
    const fresh = picked.filter((c) => !mine.some((m) => `${m.start}|${m.end}` !== `${c.start}|${c.end}` && core.overlap(m, c) > 0.5));
    p.clips = fresh.map((c) => {
      const keep = old.get(`${c.start}|${c.end}`);
      return {
        id: keep ? keep.id : newId(), start: c.start, end: c.end, duration: Math.round((c.end - c.start) * 10) / 10, text: c.text, title: c.title, score: c.score, scores: c.scores,
        reason: c.reason, by: c.by, rules: c.rules || null, facts: c.facts, poster: keep ? keep.poster : null, edit: keep ? keep.edit : core.normalizeEdit({ ...START_LOOK, ...(p.look || {}), title: c.title }), found: true, content: keep ? keep.content : undefined, faces: keep ? keep.faces : undefined, framed: !!keep && keep.framed, ...(keep && keep.mine ? { mine: true } : {}),
      };
    });
    // clips from a time when nobody could look for faces get their look now; one that somebody changed stays as it is
    if (facesReady()) for (const c of p.clips) if (c.faces === null && !c.mine && c.edit.reframe === core.autoLayout(null, dims(p, c, c.edit.aspect))) { c.faces = undefined; c.framed = false; }
    p.clips.push(...mine.filter((m) => !p.clips.some((c) => c.id === m.id)));
    setStage(p, 4, 0); emit();
    // the pictures first, so the wall fills up at once, then who is in them
    let done = 0; const line = [...p.clips];
    const one = async () => {
      for (let c; !p._cancel && (c = line.shift());) {
        const [f, content] = await Promise.all([!c.poster || !has(c.poster) ? frameOf(p.file, core.posterTime(c.start, c.end), 1280) : null, c.content === undefined ? clipContent(p, c) : c.content]);
        if (f) c.poster = f.ok ? f.file : null;
        c.content = content; setStage(p, 4, 0.5 * ++done / p.clips.length); emit(true);
      }
    };
    await Promise.all(Array.from({ length: LOOKS_AT_ONCE }, one));
    if (p._cancel) return;
    if (p.clips.some((c) => !c.framed)) setStage(p, 4, 0.5, facesReady() ? 'Looking for faces, so nobody is cut in half' : '');
    await lookForFaces(p, p.clips.filter((c) => !c.framed), (k) => { setStage(p, 4, 0.5 + k * 0.5, 'Looking for faces, so nobody is cut in half'); emit(true); });
    if (p._cancel) return;
    for (const c of p.clips) if (!c.framed) { c.edit = core.normalizeEdit(wishFor(p, c, c.edit.aspect, p.look && p.look.layout), c.edit); c.framed = true; }
  }

  /** Get the video of a pasted link through the shared downloader. Resolves with an error line, or null when the file is here. */
  async function fetchLink(p) {
    const dl = downloader && (typeof downloader === 'function' ? downloader() : downloader);
    if (!dl || !dl.available()) return { error: 'Links need the video downloader, which is not on this PC yet.', code: 'ytdlp' };
    setStage(p, 0, 0, 'Looking at the link'); emit();
    // looking can take a minute on a slow site, and Stop has to work at once
    const look = await Promise.race([dl.info(p.link, { playlist: false }), new Promise((r) => { p._stopLink = () => r(null); })]);
    p._stopLink = null;
    if (p._cancel) return null;
    if (!look || !look.ok) return { error: (look && look.error) || 'That link could not be opened.', code: look && look.code === 'missing' ? 'ytdlp' : 'link' };
    const inf = look.info || {};
    if (inf.type && inf.type !== 'video') return { error: 'That link holds more than one video. Paste the link of a single video.', code: 'link' };
    if (inf.title) p.name = String(inf.title).slice(0, 160);
    if (inf.thumbFile && has(inf.thumbFile)) p.poster = slash(inf.thumbFile);
    // the best picture up to 1080p: a clip is never larger, so a 4K file would only take longer
    const vids = (inf.choices || []).filter((c) => c.kind === 'video'), high = (c) => Number(c.height || (/(\d{3,4})p/.exec(c.id + ' ' + c.label) || [])[1]) || 0;
    const pick = vids.filter((c) => high(c) && high(c) <= 1080).sort((a, b) => high(b) - high(a))[0] || vids[0];
    const added = dl.add([{ url: p.link, choiceId: pick ? pick.id : undefined, title: inf.title, channel: inf.channel, duration: inf.duration, thumbnail: inf.thumbnail }]);
    const mine = (j) => (p.dl ? j.id === p.dl : j.url === (inf.url || p.link) || j.url === p.link);
    const jobOf = (list) => (list || []).find((j) => mine(j) && ['queued', 'running', 'paused'].includes(j.status)) || (list || []).find(mine);
    let job = added && added.jobs && added.jobs.length ? added.jobs[0] : null;
    const ours = !!job; // the same video may already be on its way for the Downloader page; that one is never stopped from here
    job = job || jobOf(dl.list());
    if (!job) return { error: (added && added.error) || 'The download could not be started.', code: 'link' };
    p.dl = job.id; emit();
    return new Promise((resolve) => {
      let off = null, over = false;
      const end = (v) => { if (over) return; over = true; if (off) off(); p._stopLink = null; p.eta = null; resolve(v); };
      const step = (list) => {
        const j = jobOf(list);
        if (!j) return end({ error: 'The download was removed.', code: 'link' });
        if (j.status === 'done') { const f = dl.outputOf(j.id); return end(f && has(f) ? (p.file = slash(f), null) : { error: 'The download finished, but the video is not there.', code: 'link' }); }
        if (j.status === 'failed') return end({ error: j.error || 'The video could not be downloaded.', code: j.errorCode === 'missing' ? 'ytdlp' : 'link' });
        if (j.status === 'cancelled') return end({ error: 'The download was stopped.', code: 'link' });
        p.eta = j.eta || null;
        setStage(p, 0, (Number(j.percent) || 0) / 100, j.status === 'paused' ? 'The download is paused' : 'Downloading the video'); emit(true);
      };
      p._stopLink = () => { if (ours) { try { dl.cancel(p.dl); } catch {} } end(null); };
      off = dl.onChange(step); step(dl.list());
    });
  }
  /** The speech model says nothing while it listens to a part, so the bar moves by how fast this PC was last time. */
  function speechClock(p) {
    const len = p.probe.duration, ahead = Number(speeds.speech) > 0 ? Number(speeds.speech) : 6, want = 8 + len / ahead, t0 = Date.now();
    let real = 0, realAt = 0;
    const tick = () => {
      const s = (Date.now() - t0) / 1000, whole = real > 0.02 ? realAt / real : want;
      const guess = Math.min(0.97, 1 - Math.exp(-1.35 * s / whole)), f = Math.max(real, Math.min(guess, real + (1 - real) * 0.9));
      setStage(p, 2, f, p.detail); p.about = true;
      p.eta = s < whole ? Math.max(1, Math.round(whole - s)) : null; emit(true);
    };
    const id = setInterval(tick, 1000); if (id.unref) id.unref();
    return {
      real: (f, detail) => { if (f > real) { real = f; realAt = (Date.now() - t0) / 1000; } p.detail = detail; tick(); },
      stop: (ok) => { clearInterval(id); p.about = false; p.eta = null; const took = (Date.now() - t0) / 1000; if (ok && len > 20 && took > 1) speeds.speech = Math.round(len / Math.max(1, took - 8) * 10) / 10; },
    };
  }

  async function runProject(p) {
    analysing = p;
    Object.assign(p, { status: 'working', error: '', errorCode: '', need: undefined, note: '', startedAt: now().toISOString(), endedAt: null, _cancel: false });
    setStage(p, 0); emit();
    let tmp = null;
    const stop = (status, error, code = '') => { Object.assign(p, { status, error: error || '', errorCode: code, endedAt: now().toISOString(), detail: '' }); if (status !== 'ready') p.percent = 0; };
    try {
      if (p.link && !has(p.file)) {
        const bad = await fetchLink(p);
        if (p._cancel) return stop('cancelled');
        if (bad) return stop('failed', bad.error, bad.code);
        const pr = await probe(p.file);
        if (!pr.ok) return stop('failed', pr.error);
        Object.assign(p, { bytes: pr.bytes, key: pr.key, probe: pr.probe });
        const f = await frameOf(p.file, Math.min(pr.probe.duration * 0.1, 30), 640); if (f.ok) p.poster = f.file;
      }
      if (!has(p.file)) return stop('failed', 'The video is not there any more.');
      if (p.probe.content === undefined) { p.probe.content = await findContent(p.file, p.probe); if (p._cancel) return stop('cancelled'); }
      let t = transcriptOf(p);
      if (!t) {
        if (!p.probe.hasAudio) return stop('failed', 'This video has no sound, so there are no words to find clips in.');
        if (!speechReady()) { p.need = ['speech']; return stop('failed', SAY.speech, 'speech'); }
        tmp = fs.mkdtempSync(path.join(workRoot, 'limesauce-clip-'));
        const wav = path.join(tmp, 'sound.wav'), outJson = path.join(tmp, 'words.json');
        setStage(p, 1, 0); emit();
        const feed = SC.createProgressParser((pr) => { if (pr.outTime != null) { setStage(p, 1, pr.outTime / p.probe.duration); emit(true); } });
        const a = await run(ffmpeg, core.audioArgs({ input: p.file, output: wav }), { cwd: tmp, onOut: feed, hold: (c) => { p._child = c; } });
        p._child = null;
        if (p._cancel) return stop('cancelled');
        if (a.code !== 0 || !has(wav)) return stop('failed', 'The sound could not be read from this video' + (lastLine(a.err) ? ': ' + lastLine(a.err) : '.'));
        setStage(p, 2, 0, core.speechDetail(null)); emit();
        const clock = pyReady() ? speechClock(p) : null;
        let pyErr = '', j = null;
        const t0 = Date.now();
        if (!pyReady()) {
          setStage(p, 2, 0, core.speechDetail({ note: 'listening' })); emit();
          j = await speech.hearWav(wav, { hold: (c) => { p._child = c; }, onProgress: (m) => { setStage(p, 2, m.p, m.words ? m.words + ' words so far' : core.speechDetail({ note: 'listening' })); p.eta = m.left; emit(true); } });
          p._child = null; p.eta = null;
          if (p._cancel) return stop('cancelled');
          if (!j.ok) { if (j.need) p.need = j.need; return stop('failed', j.error, j.need ? j.need[0] : ''); }
        } else {
        const r = await run(python, [path.join(scriptsDir, 'transcribe.py'), wav, '--out', outJson, '--engine', engine], {
          cwd: tmp, hold: (c) => { p._child = c; }, env: { ...process.env, FFMPEG_DIR: path.dirname(ffmpeg), PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
          onErrLine: (line) => {
            if (!line.startsWith('@@')) return;
            let m; try { m = JSON.parse(line.slice(2)); } catch { return; }
            if (m.error) { pyErr = String(m.error); return; }
            if (typeof m.p === 'number') {
              clock.real(m.p, core.speechDetail(m));
            }
          },
        });
        p._child = null; clock.stop(r.code === 0 && !p._cancel);
        if (p._cancel) return stop('cancelled');
        if (r.code !== 0 || !has(outJson)) return stop('failed', 'The words could not be written down' + (pyErr ? ': ' + pyErr : lastLine(r.err) ? ': ' + lastLine(r.err).slice(0, 300) : '.'));
        try { j = JSON.parse(fs.readFileSync(outJson, 'utf8')); } catch { return stop('failed', 'The speech model finished but its answer could not be read.'); }
        }
        fs.mkdirSync(wordsDir, { recursive: true });
        fs.writeFileSync(wordsFile(p), JSON.stringify({ words: j.words, loud: j.loud, info: j.info }));
        wordCache.delete(p.id);
        t = transcriptOf(p);
        const inf = j.info || {};
        p.transcript = { words: t ? t.words.length : 0, engine: inf.engine || null, model: inf.model || null, device: inf.device || null, language: inf.language || null, fallback: !!inf.fallback, pieces: j.pieces || 1, seconds: j.seconds || Math.round((Date.now() - t0) / 100) / 10 };
      }
      if (!t || t.words.length < 8) return stop('failed', 'No speech was found in this video, so there is nothing to cut clips from.');
      await findAndPoster(p, t, p.settings);
      if (p._cancel) return stop('cancelled');
      p.percent = 100;
      stop('ready');
      p.note = !p.clips.length ? 'There is too little talking in this video to make a clip.' : p.shorter ? 'No part of this video is as long as you asked for, so these clips are shorter.' : '';
      p.seconds = Math.round((Date.parse(p.endedAt) - Date.parse(p.startedAt)) / 100) / 10;
    } catch (e) {
      stop('failed', 'Reading this video stopped: ' + (e && e.message ? e.message : String(e)));
    } finally {
      p._child = null; p._abort = null; p._stopLink = null; p._cancel = false; p.about = false; p.eta = null;
      analysing = null;
      if (tmp) dropDir(tmp);
      changed();
      setImmediate(pumpProjects);
    }
  }
  function pumpProjects() { if (analysing) return; const next = projects.find((p) => p.status === 'queued'); if (next) runProject(next); }

  /** Add a video. It is read once; after that everything else is instant edits on the record. */
  /** The first choices for every clip of a new video: shape, captions, cutting the pauses. */
  const lookOf = (settings) => { const l = settings && settings.look; if (!l || typeof l !== 'object') return null; const o = {}; for (const k of [...LOOK_FIELDS, 'layout']) if (l[k] !== undefined) o[k] = l[k]; return o; };
  const needSpeech = { ok: false, code: 'speech', error: 'Finding clips needs the speech helper, which is not on this PC yet.' };
  async function add(input, settings = null) {
    load();
    if (!available()) return { ok: false, code: 'ffmpeg', error: 'Making clips needs the video helper, which is not on this PC yet.' };
    const pr = await probe(input);
    if (!pr.ok) return pr;
    const same = projects.find((p) => p.key === pr.key);
    // said before anything is listed, so nobody is left with a video that can only fail
    if (!speechReady() && !(same && transcriptOf(same))) return needSpeech;
    if (same) {
      if (same.status === 'failed' || same.status === 'cancelled') { same.settings = core.normalizeFind(settings || same.settings); same.status = 'queued'; same.error = ''; changed(); pumpProjects(); }
      return { ok: true, id: same.id, already: true };
    }
    const p = {
      id: newId(), file: slash(pr.file), name: pr.name, bytes: pr.bytes, key: pr.key, probe: pr.probe, look: lookOf(settings), settings: core.normalizeFind(settings),
      status: 'queued', stage: 'Waiting', stageIndex: -1, percent: 0, detail: '', error: '', note: '', clips: [], poster: null, transcript: null, rank: null, addedAt: now().toISOString(),
    };
    projects.unshift(p);
    const done = projects.filter((x) => !['queued', 'working'].includes(x.status));
    for (const x of done.filter((d) => !savingOf(d)).slice(Math.max(0, MAX_PROJECTS - (projects.length - done.length)))) { removeFiles(x); projects.splice(projects.indexOf(x), 1); }
    changed(); pumpProjects();
    frameOf(pr.file, Math.min(pr.probe.duration * 0.1, 30), 640).then((f) => { if (f.ok) { p.poster = f.file; changed(); } }).catch(() => {});
    return { ok: true, id: p.id };
  }

  /** The video of a project was moved or renamed: this is where it is now. The clips and every change stay. */
  async function relink(id, input) {
    const p = find(id); if (!p) return { ok: false, error: 'That video is gone.' };
    if (['queued', 'working'].includes(p.status)) return { ok: false, error: 'Wait until this video has been read.' };
    const pr = await probe(input); if (!pr.ok) return pr;
    if (Math.abs(pr.probe.duration - p.probe.duration) > 1 || pr.probe.width !== p.probe.width || pr.probe.height !== p.probe.height) return { ok: false, error: 'That is another video. Pick the same one the clips were made from.' };
    Object.assign(p, { file: slash(pr.file), bytes: pr.bytes, key: pr.key, name: pr.name }); seen.delete(p.id); changed();
    return { ok: true, id: p.id };
  }

  /** A pasted link: the video is downloaded first, then read like any other. */
  function addLink(url, settings = null) {
    load();
    let link = String(url || '').trim(), u = null;
    if (link && !/^[a-z][a-z0-9+.-]*:/i.test(link) && /^[\w-]+(\.[\w-]+)+\//.test(link)) link = 'https://' + link;
    try { u = new URL(link); } catch { u = null; }
    if (!u || !/^https?:$/.test(u.protocol) || !u.hostname.includes('.')) return { ok: false, code: 'badlink', error: 'That is not a link to a video. Copy the link from your browser and paste it here.' };
    if (!available()) return { ok: false, code: 'ffmpeg', error: 'Making clips needs the video helper, which is not on this PC yet.' };
    const dl = downloader && (typeof downloader === 'function' ? downloader() : downloader);
    if (!dl || !dl.available()) return { ok: false, code: 'ytdlp', error: 'Links need the video downloader, which is not on this PC yet. You can still drop in a file.' };
    if (!speechReady()) return needSpeech;
    const same = projects.find((p) => p.link === link);
    if (same) { if (['failed', 'cancelled'].includes(same.status)) retry(same.id); return { ok: true, id: same.id, already: true }; }
    const p = {
      id: newId(), link, file: '', name: u.hostname.replace(/^www\./, ''), bytes: 0, key: link, probe: { duration: 0, width: 0, height: 0, fps: 0, hasAudio: true }, look: lookOf(settings), settings: core.normalizeFind(settings),
      status: 'queued', stage: 'Waiting', stageIndex: -1, percent: 0, detail: '', error: '', note: '', clips: [], poster: null, transcript: null, rank: null, addedAt: now().toISOString(),
    };
    projects.unshift(p); changed(); pumpProjects();
    return { ok: true, id: p.id };
  }

  function cancel(id) {
    const p = find(id);
    if (!p) return { ok: false, error: 'That video is gone.' };
    if (p.status === 'working') { p._cancel = true; if (p._stopLink) p._stopLink(); if (p._child) { try { p._child.kill(); } catch {} } if (p._abort) { try { p._abort.abort(); } catch {} } return { ok: true }; }
    if (p.status === 'queued') { p.status = 'cancelled'; p.endedAt = now().toISOString(); changed(); return { ok: true }; }
    return { ok: false, error: 'That video is not being read right now.' };
  }
  function retry(id) {
    const p = find(id);
    if (!p || ['queued', 'working'].includes(p.status)) return { ok: false, error: 'That video cannot be started again right now.' };
    if (!has(p.file) && !p.link) return { ok: false, error: 'The video is not there any more.' };
    if (!speechReady() && !transcriptOf(p)) return needSpeech;
    if (!has(p.file)) p.dl = null;
    Object.assign(p, { status: 'queued', stage: 'Waiting', stageIndex: -1, percent: 0, error: '', note: '' });
    changed(); pumpProjects();
    return { ok: true };
  }
  /** Find the moments again with another length or count. The words are kept, so this takes seconds. */
  function refind(id, settings) {
    const p = find(id);
    if (!p || ['queued', 'working'].includes(p.status)) return { ok: false, error: 'Wait until this video has been read.' };
    if (!transcriptOf(p)) return retry(id);
    keepPast(p); p.settings = core.normalizeFind(settings);
    Object.assign(p, { status: 'queued', stage: 'Waiting', stageIndex: -1, percent: 0, error: '', note: '' });
    changed(); pumpProjects();
    return { ok: true };
  }
  /** Clips of this video that are still waiting to be saved. They need its words, so the video stays until they are done. */
  const savingOf = (p) => exportsList.some((e) => e.projectId === p.id && ['queued', 'running'].includes(e.status));
  function removeFiles(p) { past.delete(p.id); try { fs.rmSync(wordsFile(p), { force: true }); } catch {} wordCache.delete(p.id); }
  function remove(id) {
    const p = find(id);
    if (!p) return { ok: true };
    if (p.status === 'working') return { ok: false, error: 'Stop reading it first.' };
    if (savingOf(p)) return { ok: false, error: 'Its clips are still being saved. Wait for them, or press Stop saving first.' };
    removeFiles(p); projects.splice(projects.indexOf(p), 1); changed();
    return { ok: true };
  }

  // ---------- one clip ----------
  /** The words of a part of the video, and where the trim handles may rest. */
  function words(id, from = 0, to = Infinity) {
    const p = find(id); const t = p && transcriptOf(p);
    if (!t) return { ok: false, error: 'The words of this video are not there any more. Read it again.' };
    const a = Math.max(0, Number(from) || 0), b = Number(to) > a ? Number(to) : Infinity;
    const i0 = t.words.findIndex((w) => w.e >= a);
    if (i0 < 0) return { ok: true, words: [], from: a, to: b };
    const out = [];
    for (let i = i0; i < t.words.length && t.words[i].s <= b && out.length < 6000; i++) out.push({ ...t.words[i], i, in: core.edgeIn(t.words, i), out: core.edgeOut(t.words, i, p.probe.duration) });
    return { ok: true, words: out, from: a, to: b };
  }

  const plainWord = (x) => String(x || '').toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  /** A headline taken from the words that were heard wrong gets the right word too. null = it was not in there. */
  function fixTitle(c, words, at, next) {
    const parts = String(c.edit.title || '').split(' '), said = parts.map(plainWord);
    if (said.length < 2) return null;
    for (let i = 0; i + said.length <= words.length; i++) {
      if (words[i].s < c.start - 0.05 || !said.every((x, k) => x === plainWord(words[i + k].w))) continue;
      if (words[i].s >= c.end) return null;
      let hit = false;
      const out = parts.map((x, k) => { if (!at.has(i + k)) return x; hit = true; const end = /[.,!?;:]+$/.exec(x), w = next.replace(/[.,!?;:]+$/, '') || next; return (k === 0 ? w[0].toUpperCase() + w.slice(1) : w) + (end ? end[0] : ''); });
      return hit ? out.join(' ') : null;
    }
    return null;
  }
  /**
   * Write a word the way it should be. The sound and the times stay as they are; only what is shown changes.
   * An empty word is taken off the captions. everywhere = the same word in the whole video.
   */
  function fixWord(id, index, text, everywhere = false) {
    const p = find(id), t = p && transcriptOf(p), i = Number(index);
    if (!t || !t.words[i]) return { ok: false, error: 'That word is not there any more.' };
    let j; try { j = JSON.parse(fs.readFileSync(wordsFile(p), 'utf8')); } catch { return { ok: false, error: 'The words of this video could not be opened.' }; }
    const next = String(text == null ? '' : text).replace(/[\r\n{}\\]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60), was = plainWord(t.words[i].w);
    let changedWords = 0; const at = new Set();
    keepPast(p, snapshot(p, j));
    const list = t.words.map((w, k) => {
      if (k !== i && !(everywhere && was && plainWord(w.w) === was)) return w;
      changedWords++; at.add(k);
      // the punctuation around the word belongs to the sentence, not to the mistake
      const end = /[.,!?;:]+$/.exec(w.w), keepEnd = k !== i || !/[.,!?;:]$/.test(next) ? (end ? end[0] : '') : '';
      return { ...w, w: next ? next + keepEnd : '', ...(next ? {} : { hide: true }) };
    });
    // a hidden word keeps its place in time, so it is stored as an invisible mark
    fs.writeFileSync(wordsFile(p), JSON.stringify({ ...j, words: list.map((w) => (w.hide ? { ...w, w: HIDDEN } : { w: w.w, s: w.s, e: w.e })) }));
    wordCache.delete(p.id);
    const fresh = transcriptOf(p);
    for (const c of p.clips || []) {
      c.text = visible(core.clipWords(fresh.words, c.start, c.end)).map((w) => w.w).join(' ');
      // a clip that was saved with the wrong word has to be saved again
      if ([...at].some((k) => t.words[k].s >= c.start - 0.05 && t.words[k].s < c.end)) c.fixes = (c.fixes || 0) + 1;
      const title = next && fixTitle(c, t.words, at, next);
      if (title) { c.title = title; c.edit = core.normalizeEdit({ title }, c.edit); }
    }
    changed();
    return { ok: true, changed: changedWords };
  }

  async function frame(id, t, width) { const p = find(id); return p ? frameOf(p.file, t, width, { urgent: true }) : { ok: false, error: 'That video is gone.' }; }
  /** Real frames spread across a part of the video, for the strip under the trim handles. */
  async function strip(id, from, to, count = 10) {
    const p = find(id);
    if (!p) return { ok: false, error: 'That video is gone.' };
    const a = Math.max(0, Number(from) || 0), b = Math.min(p.probe.duration, Number(to) || p.probe.duration), n = Math.max(2, Math.min(16, Math.round(Number(count) || 10)));
    const frames = [];
    const times = Array.from({ length: n }, (_, i) => Math.round((a + (b - a) * (i + 0.5) / n) * 2) / 2);
    (await Promise.all(times.map((t) => inLine(() => frameOf(p.file, t, 160))))).forEach((f, i) => { if (f.ok) frames.push({ t: times[i], file: f.file }); });
    return { ok: true, frames, from: a, to: b };
  }

  /** The edit a change leads to. Picking another layout or shape puts its parts on the people that were found. */
  function editWith(p, c, change) {
    let raw = { ...change };
    const aspect = raw.aspect || c.edit.aspect;
    if (raw.reframe === 'auto') raw = { ...raw, ...autoFor(p, c, aspect) };
    else if (raw.reframe && raw.reframe !== c.edit.reframe && raw.reframe !== 'manual' && raw.cx == null) raw = { ...raw, ...layoutFor(p, c, raw.reframe, aspect) };
    else if (!raw.reframe && raw.aspect && raw.aspect !== c.edit.aspect) raw = { ...raw, ...autoFor(p, c, aspect) };
    const e = core.normalizeEdit(raw, c.edit);
    if (['manual', 'face'].includes(e.reframe)) Object.assign(e, core.clampCentre({ ...dims(p, c, e.aspect), cx: e.cx, cy: e.cy, zoom: e.zoom }));
    return e;
  }
  // ---------- undo ----------
  /** The clips as they are now. words = the words file, only when a word is about to change. */
  const snapshot = (p, words = null) => ({ clips: (p.clips || []).map((c) => ({ ...c })), look: p.look, words });
  function keepPast(p, was = snapshot(p)) {
    const h = past.get(p.id) || { undo: [], redo: [] };
    h.undo.push(was); if (h.undo.length > 40) h.undo.shift(); h.redo = []; past.set(p.id, h);
  }
  /** Take back the last change to the clips of a video, or with again the last one that was taken back. */
  function undo(id, again = false) {
    const p = find(id), h = p && past.get(p.id), from = h && (again ? h.redo : h.undo), was = from && from.pop();
    if (!was) return { ok: false, error: again ? 'There is nothing to do again.' : 'There is nothing to undo.' };
    if (['queued', 'working'].includes(p.status)) { from.push(was); return { ok: false, error: 'Wait until this video has been read.' }; }
    let words = null;
    if (was.words) { try { words = JSON.parse(fs.readFileSync(wordsFile(p), 'utf8')); fs.writeFileSync(wordsFile(p), JSON.stringify(was.words)); wordCache.delete(p.id); } catch { from.push(was); return { ok: false, error: 'The words of this video could not be opened.' }; } }
    (again ? h.undo : h.redo).push(snapshot(p, words));
    // The clips stay the same ones, so work that is still busy on another clip lands on it. What was measured for the same part since then is kept.
    const known = new Map(p.clips.map((c) => [c.id, c])), one = was.clips.filter((c) => { const n = known.get(c.id); return !n || n.start !== c.start || n.end !== c.end || JSON.stringify(n.edit) !== JSON.stringify(c.edit) || n.fixes !== c.fixes; });
    p.clips = was.clips.map((c) => {
      const n = known.get(c.id); if (!n) return { ...c };
      const next = { ...c, ...(n.start === c.start && n.end === c.end ? { poster: n.poster, content: n.content, faces: n.faces == null ? c.faces : n.faces } : {}) };
      for (const k of Object.keys(n)) delete n[k];
      return Object.assign(n, next);
    });
    p.look = was.look; lastRemoved = null; changed();
    return { ok: true, clipId: one.length === 1 ? one[0].id : null, words: !!was.words };
  }

  // ---------- my looks ----------
  const noLooks = { ok: false, error: 'Your looks cannot be opened right now.' };
  const whatOf = (p, c) => lookOfClip(c.edit, p.settings, c.edit.reframe === core.autoLayout(c.faces, dims(p, c, c.edit.aspect)));
  const looks = {
    list: () => (myLooks ? myLooks.list() : { ok: true, looks: [] }),
    save(id, clipId, name) { const p = find(id), c = clipOf(p, clipId); return !myLooks ? noLooks : !c ? { ok: false, error: 'That clip is gone.' } : myLooks.save(name, whatOf(p, c)); },
    update(id, clipId, lookId) { const p = find(id), c = clipOf(p, clipId); return !myLooks ? noLooks : !c ? { ok: false, error: 'That clip is gone.' } : myLooks.update(lookId, whatOf(p, c)); },
    rename: (lookId, name) => (myLooks ? myLooks.rename(lookId, name) : noLooks),
    remove: (lookId) => (myLooks ? myLooks.remove(lookId) : noLooks),
    putBack: () => (myLooks ? myLooks.putBack() : noLooks),
    /** Put a look on one clip, or on every clip of the video when no clip is named. */
    async use(id, lookId, clipId = null) {
      const p = find(id), l = myLooks && myLooks.get(lookId), one = clipId ? clipOf(p, clipId) : null;
      if (!p || (clipId && !one)) return { ok: false, error: 'That clip is gone.' }; if (!l) return { ok: false, error: 'That look is not there any more.' };
      const list = one ? [one] : p.clips, blind = list.filter((c) => c.faces == null);
      if (blind.length && facesReady()) { for (const c of blind) c.faces = undefined; await lookForFaces(p, blind); }
      const { layout, ...look } = l.look; keepPast(p);
      for (const c of list) { c.edit = core.normalizeEdit({ ...look, ...wishFor(p, c, look.aspect, layout) }, c.edit); c.framed = true; if (one) c.mine = true; }
      if (!one) p.look = { ...(p.look && p.look.hide ? { hide: p.look.hide } : {}), ...l.look };
      changed();
      return { ok: true, count: list.length, name: l.name };
    },
  };

  const ONE_LOOK = ['captions', 'highlight', 'color', 'capSize', 'capY', 'showTitle', 'titleLook', 'titleFor', 'cut'];
  /** One change on every clip of a video (a look, the headline, cutting the pauses). Everything else stays each clip's own. */
  function setAll(id, change) {
    const p = find(id);
    if (!p) return { ok: false, error: 'That video is gone.' };
    // a logo sits in the same place all through a video, so what is wiped away may go for every clip too
    const pick = {}; for (const k of [...ONE_LOOK, 'hide']) if (change && change[k] !== undefined) pick[k] = change[k];
    keepPast(p);
    for (const c of p.clips) c.edit = editWith(p, c, pick);
    p.look = { ...(p.look || {}), ...pick }; // clips found later start with it too
    changed();
    return { ok: true, count: p.clips.length };
  }
  /** The same captions, headline style, shape and cuts on every clip of a video. Layout, title and trim stay each clip's own. */
  function applyAll(id, clipId) {
    const p = find(id), from = clipOf(p, clipId);
    if (!from) return { ok: false, error: 'That clip is gone.' };
    const pick = {}; for (const k of ONE_LOOK) pick[k] = from.edit[k];
    keepPast(p);
    for (const c of p.clips) { if (c === from) continue; c.edit = editWith(p, c, { ...pick, ...(c.edit.aspect !== from.edit.aspect ? { aspect: from.edit.aspect } : {}) }); }
    p.look = { ...(p.look || {}), ...pick, aspect: from.edit.aspect };
    changed();
    return { ok: true, count: p.clips.length };
  }

  /** Change a clip: its trim (snapped to word edges unless `free`), its shape, reframe, captions or title. */
  async function setClip(id, clipId, patch = {}) {
    const p = find(id); const c = clipOf(p, clipId);
    if (!c) return { ok: false, error: 'That clip is gone.' };
    const t = transcriptOf(p);
    // noted just before the first change, so the steps of undo stay in the order they were made, also while this one is still busy
    let noted = false; const note = () => { if (!noted) { noted = true; keepPast(p); } };
    let moved = false, snap = null;
    if (patch.start != null || patch.end != null) {
      if (!t) return { ok: false, error: 'The words of this video are not there any more. Read it again.' };
      const r = core.snapRange(patch.start != null ? patch.start : c.start, patch.end != null ? patch.end : c.end, t.words, p.probe.duration, { reach: patch.free ? 0 : 0.6 });
      // Only the end that was moved is snapped. The other one stays exactly where it was put, even between words.
      if (patch.start == null) { r.start = c.start; r.snappedStart = false; }
      if (patch.end == null) { r.end = c.end; r.snappedEnd = false; }
      if (r.end - r.start < core.LIMITS.clip[0]) return { ok: false, error: 'A clip has to be at least 1 second long.' };
      if (r.end - r.start > core.LIMITS.clip[1]) return { ok: false, error: 'A clip can be at most 10 minutes long.' };
      moved = r.start !== c.start || r.end !== c.end; snap = r;
      if (moved) {
        note();
        // taken back while this was busy: the picture and the faces of that part are not wanted any more
        const gone = () => c.start !== r.start || c.end !== r.end;
        Object.assign(c, { start: r.start, end: r.end, duration: Math.round((r.end - r.start) * 10) / 10, trimmed: true });
        const s = core.scoreRange({ words: visible(t.words), loud: t.loud, start: r.start, end: r.end });
        // Energy is measured again for the new range. The rules score the rest again; when the local model scored this
        // clip, its reading of the hook and the ending is kept and marked as made before the trim.
        if (s && c.by === 'model') { const scores = { hook: c.scores.hook, thought: c.scores.thought, energy: s.scores.energy }; Object.assign(c, { text: s.text, scores, score: core.total(scores), facts: s.facts, beforeTrim: true }); }
        else if (s) Object.assign(c, { text: s.text, score: s.score, scores: s.scores, reason: s.reason, facts: s.facts, by: 'rules', rules: null });
        const f = await frameOf(p.file, core.posterTime(c.start, c.end), 1280); if (!gone() && f.ok) c.poster = f.file;
        const bars = gone() ? null : await clipContent(p, c); if (!gone()) c.content = bars;
        if (c.faces && !gone()) {
          c.faces = undefined; await lookForFaces(p, [c]);
          // the person may sit somewhere else in the new part; a frame moved by hand stays where it was put
          if (c.edit.reframe === 'face' && c.faces && !gone()) c.edit = core.normalizeEdit(c.faces.people.length ? layoutFor(p, c, 'face', c.edit.aspect) : autoFor(p, c, c.edit.aspect), c.edit);
        }
        if (gone()) return { ok: true, clip: c, moved: false, snap: null };
      }
    }
    if (patch.edit) {
      // nobody has looked for faces here yet (the clip is from an older version, or it was stopped): these layouts need to know
      let change = patch.edit;
      if (c.faces == null && facesReady() && ['face', 'stack', 'cam', 'auto'].includes(change.reframe)) {
        c.faces = undefined; await lookForFaces(p, [c]);
        if (c.faces && change.reframe !== 'auto' && change.cx == null) change = { ...layoutFor(p, c, change.reframe, change.aspect || c.edit.aspect), ...change }; // the same layout picked again lands on the people too
      }
      const e = editWith(p, c, change);
      note(); c.edit = e;
      // a layout or a place somebody picked is the frame of this clip, also when the look for faces was stopped before it got here
      if (['reframe', 'cx', 'cy', 'zoom', 'b'].some((k) => patch.edit[k] !== undefined)) c.framed = true;
      if (patch.edit.title != null) c.title = e.title || c.title;
    }
    if (moved || patch.edit) c.mine = true;
    changed();
    return { ok: true, clip: c, moved, snap };
  }

  /** A clip the person marks by hand. It is scored by the rules like any other. */
  async function addClip(id, range) {
    const p = find(id); const t = p && transcriptOf(p);
    if (!p || !t) return { ok: false, error: 'Read this video first.' };
    const r = core.snapRange(range && range.start, range && range.end, t.words, p.probe.duration);
    const s = core.scoreRange({ words: visible(t.words), loud: t.loud, start: r.start, end: r.end });
    if (!s) return { ok: false, error: 'Nobody speaks in that part, so there is nothing to caption. Pick a part with words.' };
    const f = await frameOf(p.file, core.posterTime(r.start, r.end), 1280);
    const c = { id: newId(), start: r.start, end: r.end, duration: Math.round((r.end - r.start) * 10) / 10, text: s.text, title: s.title, score: s.score, scores: s.scores, reason: s.reason, by: 'rules', rules: null, facts: s.facts, poster: f.ok ? f.file : null, edit: core.normalizeEdit({ ...START_LOOK, ...(p.look || {}), title: s.title }), found: false, framed: true };
    c.content = await clipContent(p, c);
    await lookForFaces(p, [c]);
    c.edit = core.normalizeEdit(wishFor(p, c, c.edit.aspect, p.look && p.look.layout), c.edit);
    keepPast(p); p.clips.push(c); changed();
    return { ok: true, clip: c };
  }
  function removeClip(id, clipId) {
    const p = find(id); const c = clipOf(p, clipId);
    if (!c) return { ok: true };
    lastRemoved = { id: p.id, at: p.clips.indexOf(c), clip: c };
    keepPast(p);
    p.clips.splice(lastRemoved.at, 1); changed();
    return { ok: true };
  }
  /** Bring back the clip that was removed last. */
  function putBack(id) {
    const p = find(id);
    if (!p || !lastRemoved || lastRemoved.id !== p.id || clipOf(p, lastRemoved.clip.id)) return { ok: false, error: 'There is nothing to bring back.' };
    p.clips.splice(Math.min(lastRemoved.at, p.clips.length), 0, lastRemoved.clip); lastRemoved = null; changed();
    return { ok: true };
  }

  /** Look for the speaker with the real face detector and move the frame onto them. */
  async function findFace(id, clipId) {
    const p = find(id); const c = clipOf(p, clipId);
    if (!c) return { ok: false, error: 'That clip is gone.' };
    if (!facesReady()) return { ok: false, error: 'LimeSauce cannot look for faces right now, so the frame stays where you put it.' };
    c.faces = undefined;
    await lookForFaces(p, [c]);
    if (!c.faces) return { ok: false, error: 'This video could not be read to look for faces.' };
    const who = c.faces.people[0];
    if (!who) { changed(); return { ok: false, error: `No face was found in ${c.faces.sampled} moments of this clip. The frame stays where it is.`, sampled: c.faces.sampled }; }
    const res = await setClip(id, clipId, { edit: { ...layoutFor(p, c, 'face', c.edit.aspect) } });
    return { ...res, face: { found: c.faces.seen, sampled: c.faces.sampled, cx: who.cx, cy: who.cy, people: c.faces.people.length } };
  }

  const shownWords = (p, c) => { const t = transcriptOf(p); return t ? core.clipWords(t.words, c.start, c.end).filter((w) => w.w !== HIDDEN) : null; };
  function planFor(p, c, exportOpts, capsNow, dir = outDir) {
    return core.planExport({ input: p.file, probe: { ...p.probe, content: contentOf(p, c) }, start: c.start, end: c.end, words: shownWords(p, c), path: pathOf(p, c, core.normalizeEdit(c.edit)), edit: c.edit, exportOpts, caps: capsNow, outDir: dir, name: c.edit.title || c.title, exists: fs.existsSync });
  }
  /** What is drawn on top of a planned clip: words and headline, after the cuts. */
  function drawingFor(p, c, plan) {
    const view = core.framing({ srcW: plan.srcW, srcH: plan.srcH, edit: plan.edit, outW: plan.outW, outH: plan.outH, content: plan.content, path: plan.path, start: plan.start });
    const avoid = core.keepClear(c.faces, view, { srcW: plan.srcW, srcH: plan.srcH, outW: plan.outW, outH: plan.outH, start: plan.start, end: plan.end, hide: plan.edit.hide });
    return core.overlay({ words: core.wordsAfterCuts(shownWords(p, c) || [], plan.keep), edit: plan.edit, outW: plan.outW, outH: plan.outH, duration: plan.playFor, seam: view.seam, avoid, fontsDir: fontFolder() });
  }
  function writeSubs(p, c, plan, dir) {
    const d = drawingFor(p, c, plan);
    if (!d.items.length) return null;
    fs.writeFileSync(path.join(dir, 'subs.ass'), LK.toAss(d), 'utf8');
    return 'subs.ass';
  }
  /** Other headlines this clip could have, all of them things that are really said in it. */
  function ideasFor(p, c) {
    const t = transcriptOf(p); if (!t) return [];
    const said = visible(t.words), i0 = said.findIndex((w) => w.s >= c.start - 0.05); let i1 = i0; while (i1 >= 0 && i1 + 1 < said.length && said[i1 + 1].s < c.end) i1++;
    return i0 < 0 ? [] : [...new Set(core.titleChoices(said, i0, i1))].filter((x) => x !== c.edit.title).slice(0, 4);
  }
  /**
   * Everything the page needs to play a clip the way the export will look: which part of the video goes where, what
   * is drawn on top, and the pieces that stay when pauses are cut. change = an edit that is being tried, not saved.
   */
  function scene(id, clipId, change = null) {
    const p = find(id); const c = clipOf(p, clipId);
    if (!c) return { ok: false, error: 'That clip is gone.' };
    const edit = change ? editWith(p, c, change) : core.normalizeEdit(c.edit);
    const plan = planFor(p, { ...c, edit }, { encoder: 'software' }, null, cache);
    if (!plan.ok) return plan;
    const view = core.framing({ srcW: plan.srcW, srcH: plan.srcH, edit, outW: plan.outW, outH: plan.outH, content: plan.content, path: plan.path, start: plan.start });
    const draw = drawingFor(p, { ...c, edit }, plan);
    return { ok: true, file: p.file, start: plan.start, end: plan.end, duration: plan.playFor, srcW: plan.srcW, srcH: plan.srcH, w: plan.outW, h: plan.outH, edit, view, keep: plan.keep, draw, fontsDir: fonts(), capY: draw.capY, still: Math.max(0, core.posterTime(plan.start, plan.end) - plan.start), ideas: ideasFor(p, c), small: plan.enlarged, people: c.faces ? c.faces.people.length : null, wipe: core.hidePixels(edit.hide, plan.srcW, plan.srcH), text: ((c.faces && c.faces.text) || []).filter((b) => b.share >= 0.3).map((b) => ({ x1: b.x0, y1: b.y0, x2: b.x1, y2: b.y1 })) };
  }

  /** A small, fast render of the clip exactly as it will be exported: same crop, same captions. */
  async function preview(id, clipId) {
    const p = find(id); const c = clipOf(p, clipId);
    if (!c) return { ok: false, error: 'That clip is gone.' };
    if (!has(p.file)) return { ok: false, error: 'The video is not there any more.' };
    const my = ++previewToken;
    if (previewChild) { try { previewChild.kill(); } catch {} }
    const plan = planFor(p, c, { encoder: 'software' }, null, cache);
    if (!plan.ok) return plan;
    const key = crypto.createHash('sha1').update(JSON.stringify([p.key, c.start, c.end, plan.keep, core.framing({ srcW: plan.srcW, srcH: plan.srcH, edit: plan.edit, outW: plan.outW, outH: plan.outH, content: plan.content, path: plan.path, start: plan.start }), LK.toAss(drawingFor(p, c, plan)), PREVIEW_LOOK])).digest('hex').slice(0, 24);
    const out = path.join(cache, key + '-preview.mp4');
    if (has(out)) return { ok: true, file: out, width: plan.outW, height: plan.outH, cached: true };
    fs.mkdirSync(cache, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(workRoot, 'limesauce-clip-'));
    try {
      const subs = writeSubs(p, c, plan, tmp); // libass scales the caption file to the small frame by itself
      const part = path.join(tmp, 'preview.mp4');
      const r = await run(ffmpeg, core.previewArgs(plan, { subs, fontsDir: fonts(), output: part }), { cwd: tmp, hold: (ch) => { previewChild = ch; } });
      previewChild = null;
      if (my !== previewToken) return { ok: false, superseded: true };
      if (r.code !== 0 || !has(part)) return { ok: false, error: 'The preview could not be made' + (lastLine(r.err) ? ': ' + lastLine(r.err) : '.') };
      fs.copyFileSync(part, out);
      return { ok: true, file: out, width: plan.outW, height: plan.outH, cached: false };
    } finally { dropDir(tmp); }
  }

  // ---------- export queue ----------
  async function runExport(job) {
    exporting = job;
    Object.assign(job, { status: 'running', percent: 0, fps: null, speed: null, eta: null, error: '', note: '', startedAt: now().toISOString(), endedAt: null, out: '', outBytes: null, _cancel: false });
    emit();
    let tmp = null;
    const stop = (status, error) => { Object.assign(job, { status, error: error || '', eta: null, fps: null, speed: null, endedAt: now().toISOString() }); };
    try {
      const p = find(job.projectId);
      const file = p ? p.file : job.source;
      if (!has(file)) return stop('failed', 'The video this clip is cut from is not there any more.');
      const live = p && clipOf(p, job.clipId); if (live) job.fixes = live.fixes || 0; // the words are read now, not when it was queued
      const src = p || { file, probe: job.probe, id: job.projectId };
      const clip = { start: job.start, end: job.end, edit: job.edit, title: job.title, content: job.content, faces: job.faces };
      let plan = planFor(src, clip, job.opts, await caps());
      if (job._cancel) return stop('cancelled');
      if (!plan.ok) return stop('failed', plan.error);
      fs.mkdirSync(path.dirname(plan.out), { recursive: true });
      tmp = fs.mkdtempSync(path.join(workRoot, 'limesauce-clip-'));
      const subs = p ? writeSubs(p, clip, plan, tmp) : null;
      if (!p && plan.edit.captions !== 'none') job.note = 'The words of this video are gone, so this clip was made without captions.';
      let loud = null;
      if (plan.hasAudio) {
        const m = await run(ffmpeg, core.loudnessArgs(plan), { cwd: tmp, hold: (ch) => { job._child = ch; } });
        job._child = null;
        if (job._cancel) return stop('cancelled');
        if (m.code === 0) loud = core.loudnessChain(m.err);
        else job.note = [job.note, 'The loudness could not be measured, so the sound is as loud as in the video.'].filter(Boolean).join(' ');
      }
      for (let attempt = 1; attempt <= 2; attempt++) {
        Object.assign(job, { out: plan.out, encoderLabel: plan.encoderLabel, hardware: plan.hardware, width: plan.outW, height: plan.outH, duration: plan.duration });
        persist(); // if LimeSauce dies now, the next start knows this half-made file and removes it
        const r = await run(ffmpeg, core.exportArgs(plan, { subs, fontsDir: fonts(), loud }), {
          cwd: tmp, hold: (ch) => { job._child = ch; },
          onOut: SC.createProgressParser((pr) => { Object.assign(job, SC.progressView(pr, { duration: plan.playFor })); emit(true); }),
        });
        job._child = null;
        if (job._cancel) { try { fs.rmSync(plan.out, { force: true }); } catch {} return stop('cancelled'); }
        if (r.code === 0 && has(plan.out)) break;
        try { fs.rmSync(plan.out, { force: true }); } catch {}
        // The graphics card can refuse a job it accepted in the test (busy, out of memory). The processor always can.
        if (attempt === 1 && plan.hardware) { plan = planFor(src, clip, { ...job.opts, encoder: 'software' }, await caps()); job.note = 'The graphics card could not take this one, so the processor made it.'; job.percent = 0; emit(); continue; }
        return stop('failed', 'ffmpeg could not make this clip' + (lastLine(r.err) ? ': ' + lastLine(r.err) : '.'));
      }
      // What is really in the finished file, read back with ffprobe.
      const back = await probe(plan.out);
      const outBytes = fs.statSync(plan.out).size;
      Object.assign(job, { outBytes, percent: 100, name: path.basename(plan.out) });
      if (back.ok) Object.assign(job, { width: back.probe.width, height: back.probe.height, duration: Math.round(back.probe.duration * 100) / 100, codec: back.probe.codec, hasAudio: back.probe.hasAudio });
      const shot = await frameOf(plan.out, Math.min(1, plan.duration / 2), 480).catch(() => null);
      if (shot && shot.ok) job.poster = shot.file;
      if (assets && assets.add) {
        try {
          const a = assets.add(plan.out, { origin: 'Clips', kind: 'clip', title: job.title || path.basename(plan.out).replace(/\.[^.]+$/, ''), source: { tool: 'Clips', jobId: job.projectId }, scores: job.score != null ? { clip: job.score } : null });
          job.assetId = a ? a.id : null;
        } catch {}
      }
      stop('done');
      job.seconds = Math.round((Date.parse(job.endedAt) - Date.parse(job.startedAt)) / 100) / 10;
    } catch (e) {
      stop('failed', 'The export stopped: ' + (e && e.message ? e.message : String(e)));
    } finally {
      job._child = null; job._cancel = false;
      exporting = null;
      if (tmp) dropDir(tmp);
      changed();
      setImmediate(pumpExports);
    }
  }
  function pumpExports() { if (exporting || paused) return; const next = exportsList.find((e) => e.status === 'queued'); if (next) runExport(next); }

  /**
   * Put clips in the export queue. Each job keeps its own copy of the edit, so later changes do not touch it.
   * opts.captions = these captions on the saved files only; the clip on the page keeps the look it has.
   * opts.reuse = a clip that is already saved exactly like this is not made twice; its earlier job is answered instead.
   */
  function exportClips(id, clipIds, opts = null) {
    const p = find(id);
    if (!p) return { ok: false, error: 'That video is gone.' };
    if (!available()) return { ok: false, need: ['ffmpeg'], error: SAY.ffmpeg };
    const o = { ...core.DEFAULT_EXPORT, ...(opts && typeof opts === 'object' ? { quality: opts.quality, encoder: opts.encoder } : {}) };
    if (!core.QUALITIES[o.quality]) o.quality = core.DEFAULT_EXPORT.quality;
    if (!['hardware', 'software'].includes(o.encoder)) o.encoder = core.DEFAULT_EXPORT.encoder;
    const words = opts && LK.LOOK_IDS.includes(opts.captions) ? { captions: opts.captions } : null;
    const added = [];
    for (const cid of [].concat(clipIds || []).slice(0, 60)) {
      const c = clipOf(p, cid);
      if (!c) continue;
      const job = {
        id: newId(), projectId: p.id, clipId: c.id, source: p.file, sourceName: p.name, probe: p.probe, start: c.start, end: c.end, edit: words ? editWith(p, c, words) : { ...c.edit }, title: c.edit.title || c.title, fixes: c.fixes || 0, score: c.score, content: contentOf(p, c), faces: c.faces || null,
        opts: o, status: 'queued', percent: 0, addedAt: now().toISOString(), poster: c.poster || null, duration: c.duration,
      };
      const like = (e) => JSON.stringify([e.start, e.end, e.fixes || 0, e.edit, e.opts]);
      const old = opts && opts.reuse ? exportsList.find((e) => e.clipId === c.id && e.status === 'done' && has(e.out) && like(e) === like(job)) : null;
      if (old) { added.push(old.id); continue; }
      exportsList.push(job); added.push(job.id);
    }
    const finished = exportsList.filter((e) => !['queued', 'running'].includes(e.status));
    for (const e of finished.slice(0, Math.max(0, exportsList.length - MAX_EXPORTS))) exportsList.splice(exportsList.indexOf(e), 1);
    changed(); pumpExports();
    return added.length ? { ok: true, added } : { ok: false, error: 'Pick at least one clip.' };
  }
  const findExport = (id) => { load(); return exportsList.find((e) => e.id === String(id)) || null; };
  function cancelExport(id) {
    const e = findExport(id);
    if (!e) return { ok: false, error: 'That export is gone.' };
    if (e.status === 'running') { e._cancel = true; if (e._child) { try { e._child.kill(); } catch {} } return { ok: true }; }
    if (e.status === 'queued') { e.status = 'cancelled'; e.endedAt = now().toISOString(); changed(); return { ok: true }; }
    return { ok: false, error: 'That export is not running.' };
  }
  function cancelAll() {
    load();
    for (const e of exportsList) if (e.status === 'queued') { e.status = 'cancelled'; e.endedAt = now().toISOString(); }
    if (exporting) { exporting._cancel = true; if (exporting._child) { try { exporting._child.kill(); } catch {} } }
    changed();
    return { ok: true };
  }
  function retryExport(id) {
    const e = findExport(id);
    if (!e || ['queued', 'running'].includes(e.status)) return { ok: false, error: 'That export cannot be started again right now.' };
    Object.assign(e, { status: 'queued', percent: 0, error: '', note: '', out: '', outBytes: null, endedAt: null, startedAt: null });
    exportsList.splice(exportsList.indexOf(e), 1); exportsList.push(e);
    changed(); pumpExports();
    return { ok: true };
  }
  function removeExport(id) {
    const e = findExport(id);
    if (!e) return { ok: true };
    if (e.status === 'running') return { ok: false, error: 'Cancel it first.' };
    exportsList.splice(exportsList.indexOf(e), 1); changed();
    return { ok: true };
  }
  function clearExports() { load(); exportsList = exportsList.filter((e) => ['queued', 'running'].includes(e.status)); changed(); return { ok: true }; }
  function pause(flag) { paused = !!flag; if (!paused) pumpExports(); emit(); return { ok: true, paused }; }
  /** A finished export's file, only while it is still on disk. Open, Show in folder and Send to go through this. */
  function outputOf(id) { const e = findExport(id); return e && e.status === 'done' && has(e.out) ? e.out : null; }

  /** The moving sample of a look or a layout: a real export of our own drawn clip, shipped with the app. */
  const sample = (id) => { const f = path.join(samplesDir, id + '.mp4'); return has(f) ? slash(f) : null; };
  /** Everything the page needs to draw itself: what this PC can do, the choices, the videos and the queue. */
  async function status() {
    load();
    const base = { ok: true, available: available(), outDir, ...state() };
    const c = base.available ? await caps() : {}; // without ffmpeg the page still shows what it can do, and what is missing
    const model = await modelRunning();
    const h264 = c.video && c.video.h264;
    return {
      ...base,
      speech: { ready: speechReady(), engine: pyReady() ? engine : 'whisper.cpp' },
      faces: { ready: facesReady() }, links: { ready: (() => { const dl = downloader && (typeof downloader === 'function' ? downloader() : downloader); return !!(dl && dl.available()); })() },
      model: { running: !!model, label: model ? String(model).slice(0, 80) : '' },
      encoder: { hardware: !!(h264 && h264.hardware), hardwareName: c.hardwareName || '', software: !!(h264 && h264.software) },
      fonts: !!fonts(),
      choices: {
        aspects: Object.entries(core.ASPECTS).map(([id, a]) => ({ id, label: a.label, hint: a.hint, w: a.w, h: a.h })),
        captions: Object.entries(LK.LOOKS).map(([id, l]) => ({ id, label: l.label, hint: l.hint, hi: l.hi, fill: l.fill, upper: l.upper, sample: sample(id) })),
        layouts: [
          { id: 'face', label: 'Follow the face', hint: 'Fills the phone and stays on the person talking' },
          { id: 'fit', label: 'Whole picture', hint: 'Nothing cut off, soft blur around it' },
          { id: 'stack', label: 'Two people', hint: 'One above the other' },
          { id: 'cam', label: 'Face and screen', hint: 'You on top, the game or screen below' },
          { id: 'square', label: 'Square', hint: 'A square in the middle, soft blur around it' },
        ].map((l) => ({ ...l, sample: sample('layout-' + l.id) })),
        headlines: Object.entries(LK.HEADLINES).map(([id, l]) => ({ id, label: l.label, fill: l.fill, box: l.box })), safe: LK.SAFE['9:16'],
        qualities: Object.entries(core.QUALITIES).map(([id, q]) => ({ id, label: q.label })),
        limits: core.LIMITS, find: core.DEFAULT_FIND, edit: core.DEFAULT_EDIT, export: core.DEFAULT_EXPORT, weights: core.WEIGHTS,
      },
    };
  }

  function shutdown() {
    if (previewChild) { try { previewChild.kill(); } catch {} }
    for (const p of projects) if (p !== analysing && p._child) { try { p._child.kill(); } catch {} } // a look for faces in one clip
    for (const j of [analysing, exporting]) if (j) { j._cancel = true; if (j._stopLink) j._stopLink(); if (j._child) { try { j._child.kill(); } catch {} } if (j._abort) { try { j._abort.abort(); } catch {} } }
  }

  return {
    outDir, available, caps, probe, add, addLink, cancel, retry, refind, remove, words, fixWord, frame, strip, setClip, setAll, applyAll, addClip, removeClip, putBack, relink, undo, looks, findFace, scene, preview,
    exportClips, cancelExport, cancelAll, retryExport, removeExport, clearExports, pause, outputOf, status, state, shutdown,
    busy: () => !!analysing || !!exporting, isPaused: () => paused,
    onCard: () => pyReady() || !speechReady(), // the fetched word listener works on the processor
    onChange(cb) { listeners.add(cb); return () => listeners.delete(cb); },
  };
}

/** Start clips from somewhere else in the app (the chat, a helper): a file or a link, answered as { ok, job:{ id, status } }. */
function starter(get) {
  const say = (r) => (r && r.ok ? { ok: true, already: !!r.already, job: { id: r.id, status: 'queued' } } : r || { ok: false, error: 'Clips could not start.' });
  const find = (s) => (s && s.clips ? { count: s.clips } : null);
  return {
    startFile: async ({ path: file, settings }) => say(await get().add(file, find(settings))),
    start: async ({ url, settings }) => say(await get().addLink(url, find(settings))),
  };
}

/** Errors nothing but the owner can fix (a helper that is missing, a link that is no link): trying again is no use. */
const FOR_THE_OWNER = ['speech', 'ffmpeg', 'ytdlp', 'badlink'];
/**
 * Clips made without the page: a recipe or a saved automation finds them and saves the best ones as files.
 * The video stands on the Clips page like any other, so every clip can still be changed there.
 */
function maker(get, { pollMs = 1500 } = {}) {
  const broken = (r, code) => Object.assign(new Error(r || 'Clips could not start.'), { noRetry: FOR_THE_OWNER.includes(code) });
  const waitFor = async (check, signal, onStop) => {
    for (;;) {
      if (signal && signal.aborted) { onStop(); throw Object.assign(new Error('Cancelled.'), { cancelled: true }); }
      const v = check(); if (v) return v;
      await new Promise((r) => setTimeout(r, pollMs));
    }
  };
  const project = (id) => get().state().projects.find((p) => p.id === id) || null;

  /** Resolves with { id, name, clips } best first. known = the video an earlier try of the same run was reading. */
  async function find({ video, count, known = null, signal = null, onStart = () => {}, onStep = () => {} }) {
    const c = get();
    let id = known && project(known) ? known : null, ours = !!id;
    if (!id) {
      const want = { count, look: { aspect: '9:16' } };
      const r = await (/^https?:/i.test(video) ? c.addLink(video, want) : c.add(video, want));
      if (!r.ok) throw broken(r.error, r.code);
      id = r.id; ours = !r.already;
    } else if (['failed', 'cancelled'].includes(project(id).status)) { const r = c.retry(id); if (!r.ok) throw broken(r.error, r.code); }
    onStart(id);
    const read = () => waitFor(() => {
      const p = project(id);
      if (!p) throw new Error('The video was removed from the Clips page.');
      if (p.status === 'failed') throw broken(p.error, p.errorCode);
      if (p.status === 'cancelled') throw new Error(p.error || 'Reading the video was stopped.');
      onStep(p.percent, [p.stage, p.detail].filter(Boolean).join(': '));
      return p.status === 'ready' ? p : null;
    }, signal, () => { if (ours) c.cancel(id); });
    let p = await read();
    // the page had this video with fewer clips asked for: look again, the words are already there
    if (p.clips.length < count && p.settings.count < count) { const r = c.refind(id, { ...p.settings, count }); if (!r.ok) throw broken(r.error, r.code); p = await read(); }
    if (!p.clips.length) throw Object.assign(new Error(p.note || 'No clips were found in this video.'), { noRetry: true });
    return { id, name: p.name, clips: [...p.clips].sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, count) };
  }

  /** Save these clips and wait for the files. */
  async function save({ id, clipIds, captions = null, signal = null, onStep = () => {} }) {
    const c = get();
    const before = new Set(c.state().exports.map((e) => e.id));
    const r = c.exportClips(id, clipIds, { captions, reuse: true });
    if (!r.ok) throw broken(r.error, (r.need || [])[0]);
    const byId = (x) => c.state().exports.find((e) => e.id === x), use = r.added;
    return waitFor(() => {
      const jobs = use.map(byId);
      if (jobs.some((e) => !e)) throw new Error('A clip was taken off the list before it was saved.');
      const bad = jobs.find((e) => ['failed', 'cancelled'].includes(e.status)); if (bad) throw new Error(bad.error || 'Saving a clip was stopped.');
      const done = jobs.filter((e) => e.status === 'done');
      onStep(Math.round(jobs.reduce((n, e) => n + (e.status === 'done' ? 100 : e.percent || 0), 0) / jobs.length), c.isPaused() ? 'Saving is paused on the Clips page' : `Saved ${done.length} of ${jobs.length}`);
      return done.length === jobs.length ? jobs.map((e) => ({ clipId: e.clipId, file: e.out, title: e.title, score: e.score })) : null;
    }, signal, () => { for (const x of use) if (!before.has(x)) c.cancelExport(x); });
  }

  /** The caption look on this page that comes closest to an account's old edit style. */
  const captionsFor = (styleId) => { const id = require('./viral-styles.cjs').RETIRED[styleId] || styleId; return STYLE_LOOKS[id] || null; };
  return { find, save, captionsFor, onCard: () => get().onCard() };
}
const STYLE_LOOKS = { 'podcast-clip': 'pop', 'hormozi-education': 'yellow', 'hiphop-interview': 'huge', 'music-promo': 'sweep', 'story-voice': 'softbox', 'aesthetic-ambience': 'quiet' };

module.exports = { createClipper, starter, maker, VIDEO_EXT };
