'use strict';
// Lyrics videos: the part that runs. A song on this PC, its words with a time for every word, a
// template and a background become a video. ffmpeg (an outside program) reads the song and draws the
// file; the speech model (an outside program, scripts/lyric-analyze.py) writes down the words it
// hears. Nothing is uploaded. The song itself is never changed.
// Every number on the page (length, outline of the sound, percent, the facts of the finished file)
// is read from the song, from ffmpeg's own progress lines or from the finished file.
// The rules (timing, layout, caption file, sound picture, arguments) are in lyric-core.cjs.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const core = require('./lyric-core.cjs');
const { asSong } = require('./speech.cjs');
const { needReply } = require('./helpers.cjs');
const { GROUPS, templateList, templateOf } = require('./lyric-templates.cjs');

const MAX_JOBS = 40;
const CACHE_DAYS = 14;
const MAX_PREVIEWS = 60;        // small preview clips kept, newest first
const PREVIEW_WIDTH = 432;
const WORK_DIR = /^limesauce-lyric-/;

/** Run a program to the end. stdout is kept as bytes (a song's samples) or as text. Never rejects. */
function runProgram(bin, args, { cwd, timeout = 120000, binary = false, hold = null, env = undefined, input = null } = {}) {
  return new Promise((resolve) => {
    let child, err = '', done = false;
    const chunks = [];
    let size = 0;
    const finish = (code) => { if (done) return; done = true; clearTimeout(timer); resolve({ code, out: binary ? Buffer.concat(chunks) : Buffer.concat(chunks).toString('utf8'), err }); };
    try { child = spawn(bin, args, { windowsHide: true, cwd, env }); } catch (e) { return resolve({ code: -1, out: binary ? Buffer.alloc(0) : '', err: e.message }); }
    if (hold) hold(child);
    const timer = setTimeout(() => { try { child.kill(); } catch {} finish(-2); }, timeout);
    child.stdout.on('data', (d) => { if (size < 3e8) { chunks.push(d); size += d.length; } });
    child.stderr.on('data', (d) => { err = (err + d).slice(-6000); });
    child.on('error', (e) => { err = e.message; finish(-1); });
    child.on('close', (code) => finish(code));
    child.stdin.on('error', () => {});
    if (input) child.stdin.end(input); else child.stdin.end();
  });
}

const dropDir = (dir) => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 120 }); } catch {} };
const lastLine = (s) => (String(s || '').trim().split(/\r?\n/).filter(Boolean).pop() || '').replace(/^(\[[^\]]*\]\s*)+/, '').trim();

function createLyricStudio({
  ffmpeg, ffprobe = null, python = null, script = path.join(__dirname, 'scripts', 'lyric-analyze.py'), outDir, dataDir,
  fontDirs = {}, songDirs = [], musicDir = null, assets = null, previewDir = path.join(__dirname, 'config', 'lyric-previews'), oldSongsFile = null, workRoot = os.tmpdir(), run = runProgram, spawnFn = spawn, now = () => new Date(), log = () => {}, stallMs = 120000, thumbs: thumbsOpt = null,
  load = {}, // { cores, freeMB } to pretend this is another PC
  speech = null, // speech.cjs: the word listener fetched by Get helpers, used when the Python engine is not on this PC
}) {
  const probeBin = ffprobe || (ffmpeg ? path.join(path.dirname(ffmpeg), 'ffprobe' + path.extname(ffmpeg)) : null);
  const cache = path.join(dataDir, 'lyric-studio-cache');
  const heardDir = path.join(dataDir, 'lyric-heard');
  const projectDir = path.join(dataDir, 'lyric-projects');
  const store = path.join(dataDir, 'lyric-jobs.json');
  const songStore = path.join(dataDir, 'lyric-songs.json');
  const reelStore = path.join(dataDir, 'lyrics-renders.json'); // finished videos of the older Quick reel page, only read
  const listeners = new Set();
  const songs = new Map();      // file key -> { file, duration, pcm, peaks, visual }
  let jobs = [], loaded = false, running = null, fontList = null, pruned = 0;
  let listen = { status: 'idle', file: '', detail: '', startedAt: null }, listenChild = null;
  let previewToken = 0, previewChild = null;

  const available = () => !!ffmpeg && fs.existsSync(ffmpeg) && !!probeBin && fs.existsSync(probeBin);
  const pyReady = () => !!python && fs.existsSync(python) && fs.existsSync(script);
  const canListen = () => pyReady() || !!(speech && speech.ready());
  // A finished video's poster comes from the one thumbnail service (media-thumbs.cjs). The app passes its shared
  // one; on its own this tool makes one that runs through run(). Either way it is kept in this tool's cache folder.
  let thumbsOwn = null;
  const thumbs = () => thumbsOpt || thumbsOwn || (thumbsOwn = require('./media-thumbs.cjs').createMediaThumbs({ ffmpeg, cacheDir: cache, run: (bin, args, { timeoutMs } = {}) => run(bin, args, { timeout: timeoutMs }).then((r) => r.code === 0) }));
  const pub = (j) => { const o = {}; for (const k of Object.keys(j)) if (k[0] !== '_') o[k] = j[k]; return o; };
  const list = () => { load(); return jobs.map(pub); };
  const state = () => ({ jobs: [...oldReels(), ...list()], listen: { ...listen } });
  const emit = () => { const s = state(); for (const cb of listeners) { try { cb(s); } catch {} } };
  const persist = () => { try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(store, JSON.stringify({ jobs: jobs.map(pub) })); } catch {} };
  const sha = (s) => crypto.createHash('sha1').update(String(s)).digest('hex');

  function load() {
    if (loaded) return;
    loaded = true;
    try { jobs = (JSON.parse(fs.readFileSync(store, 'utf8')).jobs || []).filter((j) => j && j.id && j.name); } catch { jobs = []; }
    for (const j of jobs) if (j.status === 'queued' || j.status === 'running') {
      // A half-made file from a run that was cut off is not a result. The name is this tool's own, so it is safe to remove.
      if (j.status === 'running' && j.out) { try { fs.rmSync(j.out, { force: true }); } catch {} j.out = ''; }
      j.status = 'cancelled'; j.error = 'Stopped when LimeSauce closed.';
    }
    try { const old = Date.now() - 2 * 864e5; for (const n of fs.readdirSync(workRoot)) { if (!WORK_DIR.test(n)) continue; const p = path.join(workRoot, n); try { if (fs.statSync(p).mtimeMs < old) dropDir(p); } catch {} } } catch {}
  }

  // ------------------------------------------------------------ fonts

  /** The fonts that are really on this PC, with the facts read from each file. */
  function fonts() {
    if (fontList) return fontList;
    fontList = [];
    for (const f of core.FONTS) {
      const dir = fontDirs[f.dir];
      if (!dir) continue;
      const file = path.join(dir, f.file);
      try { const facts = core.readFont(fs.readFileSync(file)); if (facts && facts.family) fontList.push({ id: f.id, label: f.label, file, facts }); } catch {}
    }
    // No font file at all: libass and the page both fall back to the system's Arial.
    if (!fontList.length) fontList.push({ id: 'arial', label: 'Arial', file: null, facts: core.FALLBACK_FONT });
    return fontList;
  }
  // A Windows font for letters no bundled font has. It is read where it is and libass finds it by its name.
  const ownFonts = new Map();
  function systemFont(name) {
    if (!ownFonts.has(name)) {
      let f = null;
      try { const facts = core.readFont(fs.readFileSync(path.join(process.env.SystemRoot || 'C:/Windows', 'Fonts', name)), { last: 0xFFFE }); if (facts && facts.family) f = { id: 'windows', label: facts.family, file: null, system: name, facts: { ...facts, bold: /bold/i.test(facts.sub) } }; } catch { /* not on this PC */ }
      ownFonts.set(name, f);
    }
    return ownFonts.get(name);
  }
  const fontOf = (id) => fonts().find((f) => f.id === id) || fonts()[0];
  /** The font a template names (a file in config/lyrics-fonts), or the first font there is when it is missing. */
  const fontFor = (file) => fonts().find((f) => f.file && path.basename(f.file) === file) || fonts()[0];
  const fontChoices = () => fonts().map((f) => ({ id: f.id, label: f.label, file: f.file, family: f.facts.family, em: f.facts.em, ascent: f.facts.ascent }));

  // ------------------------------------------------------------ the song

  const statKey = (file) => { try { const s = fs.statSync(file); return s.isFile() ? `${path.resolve(file)}|${s.size}|${s.mtimeMs}` : null; } catch { return null; } };

  /** Read a song once: its real length, its samples (for the outline and the sound picture). Kept for the last two songs. */
  async function song(input) {
    const file = path.resolve(String(input || ''));
    const key = statKey(file);
    if (!key) return { ok: false, error: 'That file is not there any more.' };
    if (!core.AUDIO_EXT.test(file) && !core.VIDEO_EXT.test(file)) return { ok: false, error: 'Pick a sound file, or a video with sound.' };
    if (!available()) return needReply('ffmpeg');
    if (songs.has(key)) return songs.get(key);
    const p = await run(probeBin, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], { timeout: 30000 });
    let duration = 0, hasAudio = false, tags = {};
    try { const j = JSON.parse(p.out); duration = Number(j.format && j.format.duration) || 0; hasAudio = (j.streams || []).some((s) => s.codec_type === 'audio'); tags = (j.format && j.format.tags) || {}; } catch {}
    if (p.code !== 0 || !hasAudio || !(duration > 0)) return { ok: false, error: hasAudio || p.code !== 0 ? 'This file could not be read as sound.' : 'This file has no sound in it.' };
    if (duration > core.MAX_SONG_SEC) return { ok: false, error: 'This file is longer than 20 minutes. Pick a shorter one.' };
    const d = await run(ffmpeg, core.pcmArgs(file), { timeout: 180000, binary: true });
    if (d.code !== 0 || d.out.length < 3200) return { ok: false, error: 'This file could not be read as sound.' };
    const samples = Math.floor(d.out.length / 2);
    const pcm = new Int16Array(d.out.buffer.slice(d.out.byteOffset, d.out.byteOffset + samples * 2));
    const tag = (k) => { const hit = Object.keys(tags).find((t) => t.toLowerCase() === k); return hit ? String(tags[hit]).trim() : ''; };
    const res = { ok: true, file, name: path.basename(file), duration: Math.round(duration * 1000) / 1000, pcm, peaks: core.peaksOf(pcm), visual: null, title: tag('title'), artist: tag('artist') };
    if (songs.size >= 2) songs.delete(songs.keys().next().value);
    songs.set(key, res);
    return res;
  }

  /** The sound picture of a whole song, worked out once in small steps so the app never freezes. */
  async function visualOf(s) {
    if (s.visual) return s.visual;
    if (!s._visualP) s._visualP = (async () => {
      const maker = core.createVisual(s.pcm);
      const bars = new Uint8Array(maker.total * core.VIS.bars), wave = new Uint8Array(maker.total * core.VIS.wave);
      for (let f = 0; f < maker.total; f += 300) {
        const part = maker.frames(f, Math.min(maker.total, f + 300));
        bars.set(part.bars, f * core.VIS.bars); wave.set(part.wave, f * core.VIS.wave);
        await new Promise((r) => setImmediate(r));
      }
      s.visual = { frames: maker.total, fps: core.FPS, bars, wave };
      return s.visual;
    })();
    return s._visualP;
  }

  const projectFile = (file) => path.join(projectDir, sha(path.resolve(file).toLowerCase()).slice(0, 20) + '.json');
  const heardFile = (file) => { const k = statKey(file); return k ? path.join(heardDir, sha(k).slice(0, 20) + '.json') : null; };
  function heardOf(file) { try { const f = heardFile(file); return f ? JSON.parse(fs.readFileSync(f, 'utf8')) : null; } catch { return null; } }
  const guessTitle = (name) => name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').replace(/-\d{10,}$/, '').replace(/\s+/g, ' ').trim().slice(0, 80);

  /** A file name that came from the Music page is only ever looked for inside the Music folders. */
  function resolveMusic(name) {
    const base = path.basename(String(name || ''));
    if (!base) return null;
    for (const dir of [musicDir, ...songDirs].filter(Boolean)) { const f = path.join(dir, base); if (fs.existsSync(f)) return f; }
    return null;
  }

  /** Open a song: its facts, its outline, and the project saved for it (or a new one). */
  async function open(input) {
    const o = typeof input === 'string' ? { file: input } : (input || {});
    const file = o.file || resolveMusic(o.musicFile);
    if (!file) return { ok: false, error: o.musicFile ? 'That song is not in the Music folder any more.' : 'Pick a song first.' };
    const s = await song(file);
    if (!s.ok) return s;
    let saved = null;
    try { saved = JSON.parse(fs.readFileSync(projectFile(s.file), 'utf8')); } catch {}
    const fresh = !saved;
    const base = saved || { ...core.defaultProject(), title: s.title || guessTitle(s.name), artist: s.artist };
    const project = core.normalizeProject({ ...base, audio: s.file }, { duration: s.duration, fonts: fonts() });
    const heard = heardOf(s.file);
    if (fresh) project.range = shortRange(s, 30, []);
    remember(s.file);
    return { ok: true, fresh, song: { file: s.file, name: s.name, duration: s.duration }, peaks: s.peaks, perSec: 100, project, heard: heard ? { words: (heard.words || []).length, model: heard.model || '' } : null };
  }

  /** The part of a song for a video of `length` seconds: its best stretch, or the whole song when it is short or length is 0. */
  function shortRange(s, length, lines) {
    if (!(length > 0) || s.duration <= length + 2) return { start: 0, end: 0 };
    const start = core.bestStart(s.peaks, { perSec: 100, duration: s.duration, length, lines });
    return { start, end: Math.round(Math.min(s.duration, start + length) * 1000) / 1000 };
  }
  async function bestRange({ file, length = 30, lines = [] } = {}) {
    const s = await song(file);
    return s.ok ? { ok: true, range: shortRange(s, Math.max(0, Number(length) || 0), core.tidyLines(lines, s.duration)) } : s;
  }

  // The songs opened before are kept in the app's data folder. Songs the older page kept beside the app are brought over once.
  let mine = null;
  function memory() {
    if (mine) return mine;
    let j = {};
    try { j = JSON.parse(fs.readFileSync(songStore, 'utf8')) || {}; } catch {}
    mine = { songs: (Array.isArray(j.songs) ? j.songs : []).filter((x) => x && x.file), hidden: Array.isArray(j.hidden) ? j.hidden : [], imported: !!j.imported };
    if (!mine.imported) {
      const add = (f) => { const file = String(f || '').trim(); if (file && !mine.songs.some((x) => x.file === file)) mine.songs.push({ file, at: 0 }); };
      try { for (const f of JSON.parse(fs.readFileSync(oldSongsFile, 'utf8')).tracks || []) add(f); } catch {}
      for (const r of reelRows()) add(r.track);
      mine.imported = true;
      if (mine.songs.length) keepMemory();
    }
    return mine;
  }
  function keepMemory() { try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(songStore, JSON.stringify(mine)); } catch {} }
  function remember(file) { const m = memory(); m.songs = [{ file, at: now().getTime() }, ...m.songs.filter((x) => x.file !== file)].slice(0, 60); keepMemory(); }

  function reelRows() { try { const r = JSON.parse(fs.readFileSync(reelStore, 'utf8')); return Array.isArray(r) ? r.filter((x) => x && x.out) : []; } catch { return []; } }
  /** Videos made with the older Quick reel page. They stay on the list for as long as their files are there. */
  function oldReels() {
    const hidden = new Set(memory().hidden), seen = new Set();
    return reelRows().filter((r) => !hidden.has(r.out) && !seen.has(r.out) && seen.add(r.out) && fs.existsSync(r.out)).map((r) => {
      let size = null; try { size = fs.statSync(r.out).size; } catch {}
      return { id: 'reel-' + sha(r.out).slice(0, 14), old: true, name: path.basename(r.out), song: r.track || '', songName: r.track ? path.basename(r.track) : '', title: r.name || '', artist: r.artist || '', mode: 'lyrics', style: '', styleLabel: 'Quick reel', aspect: '9:16', width: 0, height: 0, duration: Number(r.duration) || 0, status: 'done', percent: 100, addedAt: r.created || '', out: r.out, outBytes: size, poster: null };
    });
  }

  /** Songs to offer on the empty page: the ones opened before, then what the Music page made, newest first. Real files only. */
  function songList() {
    const out = [], seen = new Set();
    const add = (f, extra) => {
      const key = path.resolve(f).toLowerCase();
      if (seen.has(key)) return;
      try { const st = fs.statSync(f); if (st.isFile() && st.size > 20000) { seen.add(key); out.push({ file: f, name: guessTitle(path.basename(f)), bytes: st.size, mtime: st.mtimeMs, ...extra }); } } catch {}
    };
    for (const m of memory().songs) add(m.file, { opened: m.at || 1 });
    for (const dir of [...songDirs, musicDir].filter(Boolean)) { try { for (const n of fs.readdirSync(dir)) if (core.AUDIO_EXT.test(n)) add(path.join(dir, n)); } catch {} }
    return { ok: true, songs: out.sort((x, y) => (y.opened || 0) - (x.opened || 0) || y.mtime - x.mtime).slice(0, 30) };
  }

  // ------------------------------------------------------------ the words

  /** Let the speech model write down the words it hears, with a time for each. One song at a time; can be stopped. */
  async function listenTo(input) {
    const s = await song(input);
    if (!s.ok) return s;
    const cached = heardOf(s.file);
    if (cached) return { ok: true, cached: true, ...cached };
    if (!canListen()) return needReply('speech');
    if (listen.status === 'running') return { ok: false, error: 'LimeSauce is already listening to a song.' };
    listen = { status: 'running', file: s.file, detail: 'Listening for the words. This can take a minute or two.', startedAt: now().toISOString() };
    emit();
    let cancelled = false;
    const viaApp = pyReady() ? null : await speech.hear(s.file, {
      hold: (c) => { listenChild = { kill: () => { cancelled = true; try { c.kill(); } catch {} } }; },
      onProgress: (m) => { const d = `Listening for the words. ${Math.round(m.p * 100)}% done.`; if (d !== listen.detail) { listen = { ...listen, detail: d }; emit(); } },
    });
    const r = viaApp ? { code: viaApp.ok ? 0 : 1, out: viaApp.ok ? JSON.stringify(asSong(viaApp)) : '', err: viaApp.error || '' } : await run(python, [script, s.file, '--whisper', process.env.CC_CAPTIONS_ENGINE || 'auto'], {
      timeout: 30 * 60000, env: { ...process.env, FFMPEG_DIR: path.dirname(ffmpeg), PYTHONIOENCODING: 'utf-8' },
      hold: (c) => { listenChild = { kill: () => { cancelled = true; try { c.kill(); } catch {} } }; },
    });
    listenChild = null;
    if (cancelled) { listen = { status: 'idle', file: s.file, detail: 'Stopped.', startedAt: null }; emit(); return { ok: false, cancelled: true, error: 'Stopped.' }; }
    let a = null;
    try { a = JSON.parse(String(r.out).trim().split(/\r?\n/).pop()); } catch {}
    if (r.code !== 0 || !a || !Array.isArray(a.words)) {
      log('lyric listen failed: ' + String(r.err).slice(-600));
      listen = { status: 'failed', file: s.file, detail: viaApp ? viaApp.error : core.plainError('listen', r.err), startedAt: null }; emit();
      return { ok: false, error: listen.detail };
    }
    const words = a.words.filter((w) => w && String(w.w).trim() && Number(w.e) > Number(w.s)).map((w) => ({ w: String(w.w).trim(), s: Number(w.s), e: Number(w.e) }));
    const res = { words, beats: Array.isArray(a.beats) ? a.beats : [], tempo: Number(a.tempo) || 0, model: [a.whisper && a.whisper.engine, a.whisper && a.whisper.model].filter(Boolean).join(' ') };
    try { fs.mkdirSync(heardDir, { recursive: true }); fs.writeFileSync(heardFile(s.file), JSON.stringify(res)); } catch {}
    listen = { status: 'done', file: s.file, detail: words.length ? `${words.length} words heard.` : 'No words were heard in this song.', startedAt: null }; emit();
    return { ok: true, cached: false, ...res };
  }
  function stopListening() { if (listenChild) { listenChild.kill(); return { ok: true }; } return { ok: false, error: 'Nothing is listening.' }; }

  /**
   * Make the timed lines. how: 'heard' (use the words the model heard), 'match' (pasted lyrics on
   * the heard times), 'spread' (pasted lyrics laid out evenly, all guesses).
   */
  async function words({ file, text = '', how = 'match', range = null } = {}) {
    const s = await song(file);
    if (!s.ok) return s;
    const r = { start: Math.max(0, Number(range && range.start) || 0), end: Number(range && range.end) > 0 ? Math.min(s.duration, Number(range.end)) : s.duration };
    const heard = heardOf(s.file);
    if (how === 'heard') {
      if (!heard) return { ok: false, error: 'LimeSauce has not listened to this song yet.' };
      const lines = core.tidyLines(core.linesFromHeard(heard.words), s.duration);
      return { ok: true, lines, how, total: lines.reduce((n, l) => n + l.words.length, 0), matched: lines.reduce((n, l) => n + l.words.length, 0), beats: heard.beats || [] };
    }
    const parsed = core.parseLyrics(text);
    if (!parsed.length) return { ok: false, error: 'Paste the lyrics first, one line of the song per line.' };
    if (how === 'spread' || !heard) {
      if (how === 'match') return { ok: false, error: 'LimeSauce has not listened to this song yet.' };
      // Nothing was heard, so the lines are laid out at the pace of ordinary singing from the start of the
      // chosen part, and run on past it when there are more words than fit.
      const count = parsed.flat().length, from = r.start + (r.end - r.start > 4 ? 0.4 : 0), span = Math.max(count * 0.4, Math.min(r.end - from - 0.2, count * 0.6 + parsed.length * 0.4));
      const sp = core.spreadLyrics(parsed, from, Math.min(s.duration, from + span));
      return { ok: true, how: 'spread', lines: core.tidyLines(sp.lines, s.duration), matched: 0, total: sp.total, beats: (heard && heard.beats) || [] };
    }
    const al = core.alignLyrics(parsed, heard.words, r);
    return { ok: true, how: 'match', lines: core.tidyLines(al.lines, s.duration), matched: al.matched, total: al.total, beats: heard.beats || [] };
  }

  // ------------------------------------------------------------ the plan, the preview

  async function planFor(input) {
    const s = await song(input && input.audio);
    if (!s.ok) return s;
    const project = core.normalizeProject(input, { duration: s.duration, fonts: fonts() });
    const tpl = templateOf(project.template), text = [project.title, project.artist, ...project.lines.flatMap((l) => l.words.map((w) => w.w))].join(' ');
    // A font without the letters of this song gives way to the closest one that has them.
    const fit = (f) => core.fontForText(f, text, fonts(), tpl, systemFont);
    const font = fit(project.font ? fontOf(project.font) : fontFor(tpl.font)), font2 = tpl.font2 ? fit(fontFor(tpl.font2)) : null;
    const plan = core.buildPlan(project, { duration: s.duration, font: font.facts, font2: font2 && font2.facts });
    plan.font.id = font.id;
    return { ok: true, song: s, project, font, font2, plan, blockers: core.blockers(project, { duration: s.duration, hasFile: (f) => !!f && fs.existsSync(f) }) };
  }

  /** The facts of the video this project makes, and what still stands in its way. */
  async function plan(input) {
    const p = await planFor(input);
    if (!p.ok) return p;
    const { W, H, duration, start } = p.plan;
    return { ok: true, plan: { W, H, duration, start }, blockers: p.blockers, outName: core.outputName(p.project, { dir: outDir, exists: fs.existsSync }), outDir };
  }

  function save(input) {
    try {
      const project = core.normalizeProject(input, { fonts: fonts() });
      if (!project.audio) return { ok: false, error: 'Pick a song first.' };
      fs.mkdirSync(projectDir, { recursive: true });
      fs.writeFileSync(projectFile(project.audio), JSON.stringify({ ...project, savedAt: now().toISOString() }));
      return { ok: true };
    } catch (e) { return { ok: false, error: 'The project could not be saved: ' + e.message }; }
  }

  function pruneCache() {
    if (pruned++ % 20) return;
    try {
      load();
      const keep = new Set(jobs.map((j) => j.poster).filter(Boolean).map((f) => path.basename(f)));
      const old = Date.now() - CACHE_DAYS * 864e5, clips = [];
      for (const f of fs.readdirSync(cache)) { if (keep.has(f)) continue; const p = path.join(cache, f); try { const at = fs.statSync(p).mtimeMs; if (at < old) fs.rmSync(p, { force: true }); else if (/^p-.*\.mp4$/.test(f)) clips.push({ p, at }); } catch {} }
      for (const c of clips.sort((x, y) => y.at - x.at).slice(MAX_PREVIEWS)) { try { fs.rmSync(c.p, { force: true }); } catch {} }
    } catch {}
  }

  /** Put the caption file and the font where libass will find them. */
  function prepare(tmp, p) {
    fs.mkdirSync(path.join(tmp, 'fonts'), { recursive: true });
    for (const f of new Set([p.font.file, p.font2 && p.font2.file].filter(Boolean))) fs.copyFileSync(f, path.join(tmp, 'fonts', path.basename(f)));
    for (const [name, text] of Object.entries(core.captionFiles(p.plan))) fs.writeFileSync(path.join(tmp, name), text);
  }

  /** The few seconds a preview shows: from the words on screen at `t` (seconds of the song), four to six and a half seconds long. */
  function previewRange(plan, t) {
    const at = Number.isFinite(t) ? t - plan.start : -1, pages = plan.pages, len = plan.duration;
    if (!pages.length || (at < 0 && plan.title && plan.mode === 'instrumental')) { const a = Math.max(0, Math.min(at, len - 5)); return [a, Math.min(len, a + 5)]; }
    let i = 0;
    for (let k = 0; k < pages.length; k++) if (pages[k].show[0] <= at + 0.05) i = k;
    const from = Math.max(0, pages[i].show[0]);
    let to = pages[i].show[1];
    for (let k = i + 1; k < pages.length && to - from < 4; k++) to = pages[k].show[1];
    return [from, Math.min(len, Math.max(from + 2.2, Math.min(from + 6.5, to)))];
  }

  /**
   * A short moving preview of this project, words and sound included, made by the same code as the file, only
   * smaller. The newest question wins: one that is no longer wanted is stopped. Made clips are kept for a while.
   */
  async function preview(input, { t = null, width = PREVIEW_WIDTH } = {}) {
    const my = ++previewToken;
    if (previewChild) { try { previewChild.kill(); } catch {} }
    const whole = await planFor(input);
    if (!whole.ok) return whole;
    if (my !== previewToken) return { ok: false, superseded: true };
    if (whole.project.mode === 'lyrics' && !whole.plan.pages.length) return { ok: false, empty: true, error: 'There are no words in this part of the song.' };
    const [a, b] = previewRange(whole.plan, t == null ? NaN : Number(t)), start = whole.plan.start + a, end = whole.plan.start + b;
    const p = await planFor({ ...whole.project, range: { start, end }, titleCard: false });
    if (!p.ok) return p;
    const files = p.plan.background.files.map((f) => statKey(f) || 'gone');
    const media = ['image', 'video'].includes(p.plan.background.kind);
    if (media && files.includes('gone')) return { ok: false, error: 'A background file is not there any more. Pick it again.' };
    const w = Math.max(240, Math.min(960, Math.round(Number(width) || PREVIEW_WIDTH))) * (p.plan.W > p.plan.H ? 1.5 : 1);
    const { audio, template, font, size, textColor, accent, background, visual: vis, aspect, mode, title, artist } = p.project;
    const out = path.join(cache, 'p-' + sha(JSON.stringify([core.PREVIEW_VERSION, p.plan.pages, p.plan.start, p.plan.duration, w, files, statKey(p.song.file), { audio, template, font, size, textColor, accent, background, vis, aspect, mode, title, artist }])).slice(0, 24) + '.mp4');
    const res = { ok: true, file: out, start, end, width: p.plan.W, height: p.plan.H };
    if (fs.existsSync(out)) { const at = new Date(); try { fs.utimesSync(out, at, at); } catch {} return res; }
    fs.mkdirSync(cache, { recursive: true }); pruneCache();
    const tmp = fs.mkdtempSync(path.join(workRoot, 'limesauce-lyric-')), part = path.join(tmp, 'preview.mp4');
    try {
      prepare(tmp, p);
      if (my !== previewToken) return { ok: false, superseded: true };
      const r = await make(p, { cwd: tmp, output: part, width: w, preview: true, hold: (c) => { if (my === previewToken) previewChild = c; else c.kill(); } });
      if (my !== previewToken) return { ok: false, superseded: true };
      previewChild = null;
      if (r.code !== 0 || !fs.existsSync(part)) { log('lyric preview failed: ' + r.err); return { ok: false, error: core.plainError(media ? 'background' : 'preview', r.err) }; }
      fs.copyFileSync(part, out);
      return res;
    } finally { dropDir(tmp); }
  }
  /** The sound picture of the exported part, ready to be sent to ffmpeg frame by frame. */
  async function maskFor(p) {
    if (!p.plan.visual) return null;
    const v = await visualOf(p.song), kind = p.plan.visual.kind;
    return { kind, values: kind === 'bars' ? v.bars : v.wave, total: v.frames, first: Math.round(p.plan.start * core.FPS), count: Math.ceil(p.plan.duration * core.FPS) + 2, opacity: p.plan.visual.opacity };
  }

  /** The facts of a background file, so the page can say what it is before it is used. */
  async function media(input) {
    const file = path.resolve(String(input || ''));
    if (!statKey(file)) return { ok: false, error: 'That file is not there any more.' };
    const kind = core.IMAGE_EXT.test(file) ? 'image' : core.VIDEO_EXT.test(file) ? 'video' : null;
    if (!kind) return { ok: false, error: 'Pick a picture or a video.' };
    if (!available()) return needReply('ffmpeg');
    const r = await run(probeBin, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', file], { timeout: 30000 });
    try {
      const j = JSON.parse(r.out), v = (j.streams || [])[0];
      if (!v || !v.width) throw new Error('no picture');
      return { ok: true, file, name: path.basename(file), kind, width: v.width, height: v.height, duration: kind === 'video' ? Number(j.format && j.format.duration) || 0 : 0 };
    } catch { return { ok: false, error: 'The background file could not be read.' }; }
  }

  // ------------------------------------------------------------ exports

  const jobProject = (id) => path.join(dataDir, 'lyric-jobs', id + '.json');

  /** One ffmpeg run with live progress. The sound picture, when there is one, is sent in frame by frame. */
  function render(args, { cwd, duration, onProgress, hold, mask = null }) {
    return new Promise((resolve) => {
      let err = '', child, closed = false, stalled = false, watch = null;
      // ffmpeg reports about twice a second. If it says nothing at all for a long while it is stuck on a file it
      // cannot read, and it is ended so the list is not blocked for ever.
      const alive = () => { clearTimeout(watch); if (!closed) watch = setTimeout(() => { stalled = true; try { child.kill(); } catch {} }, stallMs); };
      try { child = spawnFn(ffmpeg, args, { windowsHide: true, cwd }); } catch (e) { return resolve({ code: -1, err: e.message }); }
      if (hold) hold(child);
      const parse = core.createProgressParser(duration, onProgress);
      child.stdout.on('data', (d) => { alive(); parse(d); });
      alive();
      child.stderr.on('data', (d) => { err = (err + d).slice(-6000); });
      child.on('error', (e) => { closed = true; clearTimeout(watch); resolve({ code: -1, err: e.message }); });
      child.on('close', (code) => { closed = true; clearTimeout(watch); resolve({ code, err, stalled }); });
      child.stdin.on('error', () => { closed = true; });
      if (!mask) { child.stdin.end(); return; }
      (async () => {
        const cols = mask.kind === 'bars' ? core.VIS.bars : core.VIS.wave;
        for (let f = 0; f < mask.count && !closed; f++) {
          const src = Math.min(mask.total - 1, mask.first + f);
          const ok = child.stdin.write(core.maskFrame(mask.values, src * cols, mask.kind, mask.opacity));
          if (!ok) await new Promise((r) => { const done = () => { child.stdin.off('drain', done); child.off('close', done); r(); }; child.stdin.once('drain', done); child.once('close', done); });
        }
        try { child.stdin.end(); } catch {}
      })();
    });
  }

  /**
   * Make a video from a plan, in several parts at once when this PC has the cores for it (lyric-core.cjs videoParts), then
   * put the parts together with the song. Answers like render(). hold() gets one handle that stops everything.
   */
  async function make(p, { cwd, output, width = 0, preview = false, onProgress = () => {}, hold = () => {} }) {
    const plan = p.plan, mask = await maskFor(p), one = { audio: p.song.file, output, width, preview };
    const kids = new Set(); let stopped = false;
    hold({ kill: () => { stopped = true; for (const c of kids) { try { c.kill(); } catch {} } } });
    const go = (args, o) => (stopped ? Promise.resolve({ code: -1, err: 'Stopped.' }) : render(args, { cwd, duration: plan.duration, onProgress: () => {}, ...o, hold: (c) => {
      kids.add(c); c.on('close', () => kids.delete(c));
      if (!preview) try { os.setPriority(c.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* keeps its normal place in line */ }
    } }));
    const parts = core.videoParts(plan, { cores: os.cpus().length, freeMB: os.freemem() / 1048576, ...load, preview });
    if (parts.length < 2) return go(core.exportArgs(plan, one), { mask, onProgress });
    const t0 = Date.now(), far = parts.map(() => 0), all = parts.reduce((n, x) => n + x.frames, 0);
    const tell = () => { const k = far.reduce((n, x, i) => n + x * parts[i].frames, 0) / all, s = (Date.now() - t0) / 1000; onProgress({ percent: Math.min(99, Math.round(k * 10) / 10), fps: Math.round(all * k / 100 / Math.max(0.1, s)), eta: k > 1 ? Math.round(s * (100 - k) / k) : null }); };
    const done = await Promise.all(parts.map(async (x, i) => {
      const r = await go(core.partArgs(plan, { ...x, output: `part${i}.mp4`, width, preview }), { duration: x.frames / plan.fps, mask: mask && { ...mask, first: mask.first + x.from, count: x.frames + 2 }, onProgress: (g) => { far[i] = g.percent; tell(); } });
      if (r.code !== 0) for (const c of kids) { try { c.kill(); } catch {} }
      return r;
    }));
    const bad = done.find((r) => r.stalled) || done.find((r) => r.code !== 0 && r.err.trim()) || done.find((r) => r.code !== 0);
    // something this PC could not do several times at once (memory, mostly) is tried once more in one go
    if (bad && (stopped || bad.stalled)) return bad;
    if (bad) { log('lyric video in parts failed, making it in one go: ' + bad.err); return go(core.exportArgs(plan, one), { mask, onProgress }); }
    fs.writeFileSync(path.join(cwd, 'parts.txt'), parts.map((_, i) => `file 'part${i}.mp4'`).join('\n') + '\n');
    return go(core.joinArgs(plan, { list: 'parts.txt', audio: p.song.file, output, preview }), {});
  }

  async function runJob(job) {
    running = job;
    Object.assign(job, { status: 'running', percent: 0, fps: null, eta: null, error: '', startedAt: now().toISOString(), endedAt: null, out: '', outBytes: null });
    emit();
    let tmp = null;
    const stop = (status, error) => { Object.assign(job, { status, error: error || '', eta: null, fps: null, endedAt: now().toISOString() }); };
    try {
      let saved;
      try { saved = JSON.parse(fs.readFileSync(jobProject(job.id), 'utf8')); } catch { return stop('failed', 'The settings of this video were lost. Make it again from the page.'); }
      const p = await planFor(saved);
      if (job._cancel) return stop('cancelled');
      if (!p.ok) return stop('failed', p.error);
      if (p.blockers.length) return stop('failed', p.blockers[0]);
      // The background is read once more before the long run: a file that is no longer a picture or a video is said plainly.
      if (['image', 'video'].includes(p.plan.background.kind)) for (const f of p.plan.background.files) { const m = await media(f); if (!m.ok || m.kind !== p.plan.background.kind) return stop('failed', 'The background file could not be read. Pick it again, or use the template background.'); }
      if (job._cancel) return stop('cancelled');
      tmp = fs.mkdtempSync(path.join(workRoot, 'limesauce-lyric-'));
      prepare(tmp, p);
      fs.mkdirSync(outDir, { recursive: true });
      const out = path.join(outDir, core.outputName(p.project, { dir: outDir, exists: fs.existsSync }));
      Object.assign(job, { out, name: path.basename(out), duration: p.plan.duration, width: p.plan.W, height: p.plan.H });
      persist();
      const r = await make(p, {
        cwd: tmp, output: out, hold: (c) => { job._child = c; if (job._cancel) c.kill(); },
        onProgress: (g) => { Object.assign(job, { percent: g.percent, fps: g.fps || null, eta: g.eta }); emit(); },
      });
      job._child = null;
      if (job._cancel) { try { fs.rmSync(out, { force: true }); } catch {} job.out = ''; return stop('cancelled'); }
      if (r.stalled) { try { fs.rmSync(out, { force: true }); } catch {} job.out = ''; log('lyric export stalled: ' + r.err); return stop('failed', 'The video stopped moving, so it was ended. One of its files may be damaged.'); }
      if (r.code !== 0 || !fs.existsSync(out)) { try { fs.rmSync(out, { force: true }); } catch {} job.out = ''; log('lyric export failed: ' + r.err); return stop('failed', core.plainError(!p.plan.background.file || /subtitles|ass|font/i.test(r.err) ? 'export' : 'background', r.err)); }
      // The facts of the finished file, read back from the file itself.
      const pr = await run(probeBin, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', out], { timeout: 30000 });
      try {
        const j = JSON.parse(pr.out), v = (j.streams || []).find((s) => s.codec_type === 'video'), a = (j.streams || []).find((s) => s.codec_type === 'audio');
        const [fn, fd] = String(v.avg_frame_rate || '0/1').split('/').map(Number);
        Object.assign(job, { outBytes: fs.statSync(out).size, width: v.width, height: v.height, outDuration: Math.round(Number(j.format.duration) * 100) / 100, outFps: fd ? Math.round(fn / fd * 100) / 100 : 0, frames: Number(v.nb_frames) || null, vcodec: v.codec_name, acodec: a ? a.codec_name : '' });
      } catch { return stop('failed', 'The video was made but could not be read back.'); }
      const sh = await thumbs().still(out, { kind: 'video', at: core.posterTime(p.plan), width: 480, upscale: true, q: 4, dir: cache });
      if (sh.ok && fs.existsSync(sh.file)) job.poster = sh.file;
      if (assets && assets.add) { try { const a = assets.add(out, { origin: 'Mission Control', title: path.basename(out).replace(/\.[^.]+$/, '') }); job.assetId = a ? a.id : null; } catch {} }
      job.percent = 100;
      stop('done');
      job.seconds = Math.round((Date.parse(job.endedAt) - Date.parse(job.startedAt)) / 100) / 10;
    } catch (e) {
      stop('failed', 'The video could not be made: ' + (e && e.message ? e.message : String(e)));
    } finally {
      job._child = null; job._cancel = false;
      running = null;
      if (tmp) dropDir(tmp);
      persist(); emit();
      setImmediate(pump);
    }
  }
  function pump() { if (running) return; const next = jobs.find((j) => j.status === 'queued'); if (next) runJob(next); }

  /** Queue a video. The project is checked first, and a copy of it is kept with the job so "Try again" makes the same video. */
  async function add(input) {
    load();
    const p = await planFor(input);
    if (!p.ok) return p;
    if (p.blockers.length) return { ok: false, error: p.blockers[0], blockers: p.blockers };
    const id = crypto.randomBytes(6).toString('hex');
    try { fs.mkdirSync(path.dirname(jobProject(id)), { recursive: true }); fs.writeFileSync(jobProject(id), JSON.stringify(p.project)); } catch (e) { return { ok: false, error: 'The video could not be queued: ' + e.message }; }
    const job = {
      id, name: core.outputName(p.project, { dir: outDir, exists: fs.existsSync }), song: p.song.file, songName: p.song.name, title: p.project.title, artist: p.project.artist,
      mode: p.project.mode, style: p.project.template, styleLabel: p.project.mode === 'instrumental' ? 'No words' : p.plan.tpl.name, aspect: p.project.aspect,
      width: p.plan.W, height: p.plan.H, duration: p.plan.duration, status: 'queued', percent: 0, addedAt: now().toISOString(), poster: null,
    };
    jobs.push(job);
    const finished = jobs.filter((j) => !['queued', 'running'].includes(j.status));
    for (const j of finished.slice(0, Math.max(0, jobs.length - MAX_JOBS))) { jobs.splice(jobs.indexOf(j), 1); try { fs.rmSync(jobProject(j.id), { force: true }); } catch {} }
    persist(); emit(); pump();
    return { ok: true, id };
  }

  const find = (id) => { load(); return jobs.find((j) => j.id === String(id)) || null; };
  function cancel(id) {
    const j = find(id);
    if (!j) return { ok: false, error: 'That video is gone from the list.' };
    if (j.status === 'running') { j._cancel = true; if (j._child) { try { j._child.kill(); } catch {} } return { ok: true }; }
    if (j.status === 'queued') { j.status = 'cancelled'; j.endedAt = now().toISOString(); persist(); emit(); return { ok: true }; }
    return { ok: false, error: 'That video is not being made right now.' };
  }
  function retry(id) {
    const j = find(id);
    if (!j || ['queued', 'running'].includes(j.status)) return { ok: false, error: 'That video cannot be started again right now.' };
    if (!fs.existsSync(jobProject(j.id))) return { ok: false, error: 'The settings of this video were lost. Make it again from the page.' };
    Object.assign(j, { status: 'queued', percent: 0, error: '', out: '', outBytes: null, poster: null, endedAt: null, startedAt: null });
    jobs.splice(jobs.indexOf(j), 1); jobs.push(j);
    persist(); emit(); pump();
    return { ok: true };
  }
  /** Take a row off the list. The video file itself stays where it is. */
  function remove(id) {
    const reel = String(id).startsWith('reel-') && oldReels().find((r) => r.id === id);
    if (reel) { memory().hidden.push(reel.out); keepMemory(); emit(); return { ok: true }; }
    const j = find(id);
    if (!j) return { ok: true };
    if (j.status === 'running') return { ok: false, error: 'Cancel it first.' };
    jobs.splice(jobs.indexOf(j), 1);
    try { fs.rmSync(jobProject(j.id), { force: true }); } catch {}
    persist(); emit();
    return { ok: true };
  }
  function outputOf(id) { const j = String(id).startsWith('reel-') ? oldReels().find((r) => r.id === id) : find(id); return j && j.status === 'done' && j.out && fs.existsSync(j.out) ? j.out : null; }

  function status() {
    load();
    return {
      ok: true, available: available(), canListen: canListen(), outDir, ...state(), fonts: fontChoices(),
      aspects: Object.entries(core.ASPECTS).map(([id, a]) => ({ id, ...a })),
      groups: GROUPS, templates: templateList().map((t) => { const f = path.join(previewDir, t.id + '.mp4'); return { ...t, preview: fs.existsSync(f) ? f : null }; }),
      defaults: core.normalizeProject(core.defaultProject(), { fonts: fonts() }),
    };
  }

  function shutdown() {
    if (listenChild) listenChild.kill();
    if (previewChild) { try { previewChild.kill(); } catch {} }
    if (running) { running._cancel = true; if (running._child) { try { running._child.kill(); } catch {} } }
  }

  return {
    outDir, available, canListen, status, songList, open, listenTo, stopListening, words, plan, save, preview, bestRange, media,
    add, cancel, retry, remove, list, outputOf, shutdown, resolveMusic,
    onChange(cb) { listeners.add(cb); return () => listeners.delete(cb); },
  };
}

module.exports = { createLyricStudio, runProgram };
