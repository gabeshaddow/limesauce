'use strict';
// Downloader: a download manager around yt-dlp (video and sound from YouTube, TikTok, Instagram and
// anything else yt-dlp reads) and gallery-dl (the pictures of a post, pin, board or gallery).
// Both are outside programs; this file only starts them and reads what they print.
//  - A link is looked up first (yt-dlp --dump-single-json): real title, channel, length, picture and
//    the qualities it really offers. Nothing is saved by a look-up.
//  - Downloads wait in a queue, a set number run at once, and each can be paused, resumed, cancelled
//    or tried again. Pause stops the program and keeps the part already saved; Resume carries on from it.
//  - The list is saved to <dataDir>/downloads.json, so history is still there after a restart.
//    Nothing ever starts by itself: after a restart, unfinished downloads wait as Paused.
// The rules (which qualities to offer, the exact arguments, reading progress, plain-word errors) are in dl-core.cjs.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const core = require('./dl-core.cjs');
const { needReply, SAY } = require('./helpers.cjs');

const KEEP = 300; // rows kept in the saved list
const THUMB_TYPES = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const ACTIVE = new Set(['queued', 'running', 'paused']);
const CLOSED_NOTE = 'LimeSauce was closed while this was downloading. Press Resume to carry on.';

function createDownloader({ bin, galleryBin = '', ffmpeg = '', outDir, dataDir, assets = null, spawnFn = spawn, killFn = null, captureFn = null, fetchFn = null, lookup = null, now = () => Date.now(), thumbs: thumbsOpt = null }) {
  const store = path.join(dataDir, 'downloads.json');
  const thumbDir = path.join(dataDir, 'dl-thumbs');
  const ffmpegExe = ffmpeg ? path.join(ffmpeg, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg') : '';
  const doFetch = fetchFn || (typeof fetch === 'function' ? fetch : null);

  let jobs = [];
  let settings = { concurrency: 2, outDir: '', cookies: '' };
  try {
    const saved = JSON.parse(fs.readFileSync(store, 'utf8'));
    jobs = (saved.jobs || []).map(core.migrateJob).filter(Boolean);
    const s = saved.settings || {};
    settings = { concurrency: core.clampConcurrency(s.concurrency), outDir: typeof s.outDir === 'string' ? s.outDir : '', cookies: core.BROWSERS.includes(s.cookies) ? s.cookies : '' };
  } catch { jobs = []; }
  // Anything that was running or waiting when the app last closed did not finish. It waits for a click.
  for (const j of jobs) if (j.status === 'running' || j.status === 'queued') { j.status = 'paused'; j.stage = 'Paused'; j.note = CLOSED_NOTE; j.speed = null; j.eta = null; }

  const procs = new Map();
  const listeners = new Set();
  const infoCache = new Map();
  const videoByUrl = new Map(); // the last look-up of each video link, whatever the sign-in was set to at the time
  let seq = 0, lastSave = 0, emitTimer = null, versionPromise = null, pruned = false;

  const save = () => {
    lastSave = now();
    try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(store, JSON.stringify({ jobs: jobs.filter((j, i) => i < KEEP || ACTIVE.has(j.status)), settings }, null, 1)); } catch { /* best effort */ }
  };
  const publicJob = (j) => { const { choice, ...rest } = j; return { ...rest }; };
  const list = () => jobs.map(publicJob);
  const emitNow = () => { if (emitTimer) { clearTimeout(emitTimer); emitTimer = null; } for (const fn of listeners) { try { fn(list()); } catch { /* a listener must not stop a download */ } } };
  // Progress arrives many times a second. The page hears about it at most five times a second.
  const emitSoon = () => { if (emitTimer) return; emitTimer = setTimeout(() => { emitTimer = null; emitNow(); }, 200); if (emitTimer.unref) emitTimer.unref(); };

  const available = () => !!bin && fs.existsSync(bin);
  const imagesAvailable = () => !!galleryBin && fs.existsSync(galleryBin);
  const isDir = (d) => { try { return path.isAbsolute(d) && fs.statSync(d).isDirectory(); } catch { return false; } };
  const currentOutDir = () => (settings.outDir && isDir(settings.outDir) ? settings.outDir : outDir);

  /** Run a program to the end and keep what it printed. */
  const capture = captureFn || ((exe, args, { timeout = 60000 } = {}) => new Promise((resolve) => {
    let out = '', err = '', done = false, p;
    const end = (r) => { if (done) return; done = true; clearTimeout(timer); resolve(r); };
    try { p = spawnFn(exe, args, { windowsHide: true }); } catch (e) { return resolve({ code: -1, out: '', err: String(e.message || e) }); }
    const timer = setTimeout(() => { kill(p); end({ code: -2, out, err: err + '\nERROR: timed out' }); }, timeout);
    p.stdout.on('data', (d) => { out += d.toString(); });
    p.stderr.on('data', (d) => { err = (err + d.toString()).slice(-8000); });
    p.on('error', (e) => end({ code: -1, out, err: String(e.message || e) }));
    p.on('close', (code) => end({ code, out, err }));
  }));
  // The one thumbnail service; the app passes its shared one, and on its own this tool makes one that runs through capture.
  let thumbsOwn = null;
  const thumbs = () => thumbsOpt || thumbsOwn || (thumbsOwn = require('./media-thumbs.cjs').createMediaThumbs({ ffmpeg: ffmpegExe, cacheDir: thumbDir, run: (exe, args, { timeoutMs } = {}) => capture(exe, args, { timeout: timeoutMs }).then((r) => r.code === 0) }));

  /** Stop a program and everything it started (yt-dlp starts ffmpeg). */
  function kill(p) {
    if (killFn) return killFn(p);
    try {
      if (process.platform === 'win32' && p.pid) execFile('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true }, () => {});
      else p.kill('SIGTERM');
    } catch { /* already gone */ }
  }

  /** A download's own work folder for half-saved pieces: <folder>/.parts/<id>. Removed when the download ends. */
  const workDir = (job) => { const d = job.opts && job.opts.outDir; return d && /^d[a-z0-9]+$/.test(job.id) ? path.join(d, '.parts', job.id) : ''; };
  /** Remove a download's work folder (and the .parts folder once it is empty). Finished files are never in it. */
  function cleanup(job) {
    const w = workDir(job);
    if (!w) return;
    try { fs.rmSync(w, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch { /* in use: left for next time */ }
    try { fs.rmdirSync(path.dirname(w)); } catch { /* other downloads still use it */ }
  }

  /** Move what a finished download made out of its work folder into the folder the person picked. Returns the main file's new place. */
  function moveOut(job) {
    const w = workDir(job), dir = job.opts.outDir;
    if (!w || !job.file || path.resolve(path.dirname(job.file)) !== path.resolve(w)) return job.file;
    const taken = new Set(fs.readdirSync(dir).map((f) => f.toLowerCase()));
    let main = null;
    for (const f of fs.readdirSync(w)) {
      const src = path.join(w, f);
      if (core.isPiece(f) || !fs.statSync(src).isFile()) continue;
      const name = core.uniqueName(core.tidyName(f), taken); taken.add(name.toLowerCase());
      const dst = path.join(dir, name);
      fs.renameSync(src, dst);
      if (path.resolve(src) === path.resolve(job.file)) main = dst;
    }
    return main;
  }

  // ---------- pictures ----------

  /** Save the link's own picture once, so history still shows it later. Returns the file, or '' when there is none. */
  async function cacheThumb(url) {
    if (!doFetch || !core.validUrl(url)) return '';
    const base = path.join(thumbDir, crypto.createHash('sha1').update(String(url)).digest('hex').slice(0, 24));
    for (const ext of ['jpg', 'webp', 'png']) if (fs.existsSync(`${base}.${ext}`)) return `${base}.${ext}`;
    try {
      const r = await doFetch(url, { signal: AbortSignal.timeout(8000), redirect: 'follow' });
      const ext = THUMB_TYPES[String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()];
      if (!r.ok || !ext) return '';
      const buf = Buffer.from(await r.arrayBuffer());
      if (!buf.length || buf.length > 6 * 1024 * 1024) return '';
      fs.mkdirSync(thumbDir, { recursive: true });
      fs.writeFileSync(`${base}.${ext}`, buf);
      return `${base}.${ext}`;
    } catch { return ''; }
  }
  /** A link with no picture of its own: one real frame of the saved video. */
  // Made by the shared thumbnail service (media-thumbs.cjs) and kept in this tool's own picture folder,
  // so the history keeps it for as long as the row is there.
  async function frameThumb(job) {
    if (!ffmpegExe || !fs.existsSync(ffmpegExe) || !job.file || !/\.(mp4|mkv|webm|mov|m4v)$/i.test(job.file)) return '';
    const at = Math.max(0, Math.min(job.duration ? job.duration * 0.1 : 1, 30));
    const r = await thumbs().still(job.file, { kind: 'video', at, width: 480, upscale: true, q: 4, dir: thumbDir, timeoutMs: 30000 });
    return r.ok ? r.file : '';
  }
  function pruneThumbs() {
    if (pruned) return; pruned = true;
    try {
      const keep = new Set(jobs.map((j) => j.thumb).filter(Boolean).map((f) => path.basename(f)));
      const old = now() - 3 * 864e5;
      for (const f of fs.readdirSync(thumbDir)) { if (keep.has(f)) continue; const p = path.join(thumbDir, f); try { if (fs.statSync(p).mtimeMs < old) fs.unlinkSync(p); } catch { /* skip */ } }
    } catch { /* no folder yet */ }
  }

  // ---------- look-up ----------

  const infoKey = (url, playlist) => `${url}|${playlist ? 1 : 0}|${settings.cookies}`;
  // Changing the sign-in after a look-up must not lose what was looked up: the title, the picture and the quality that was picked.
  const cachedVideo = (url) => videoByUrl.get(url) || null;

  // A public-looking name can point at this PC or the home network. A name that does not resolve is left to yt-dlp, which says so in plain words.
  const findAddresses = lookup || (captureFn ? null : (h) => require('node:dns').promises.lookup(h, { all: true }));
  async function privateLink(url) {
    if (!findAddresses) return false;
    try { return (await findAddresses(new URL(url).hostname)).some((r) => require('./net-safe.cjs').privateIp(r.address)); } catch { return false; }
  }

  /** Look a link up before anything is saved: one video with its real qualities, or a playlist with its rows. */
  async function info(url, { playlist = false } = {}) {
    url = String(url || '').trim();
    if (!available()) return { code: 'missing', ...needReply('ytdlp') };
    if (!core.validUrl(url)) return { ok: false, code: 'badlink', error: 'That does not look like a link. Copy it from the address bar.' };
    const key = infoKey(url, playlist);
    const hit = infoCache.get(key);
    if (hit && now() - hit.at < 10 * 60000) return hit.res;
    if (await privateLink(url)) return { ok: false, code: 'badlink', error: 'That link leads to this PC or your home network, not to a website.' };
    const r = await capture(bin, core.buildInfoArgs({ url, playlist, cookies: settings.cookies }), { timeout: 90000 });
    let res;
    if (r.code === -2) res = { ok: false, code: 'network', error: 'The site took too long to answer. Check the internet connection and try again.' };
    else if (r.code !== 0 || !String(r.out).trim()) { const e = core.plainError(r.err || 'no answer'); res = { ok: false, code: e.code, error: e.message, canUpdate: e.canUpdate, wantsSignIn: e.wantsSignIn }; }
    else {
      let j = null;
      try { j = JSON.parse(r.out); } catch { /* handled below */ }
      const s = j && core.summarize(j, url);
      if (!s) res = { ok: false, code: 'other', error: 'The downloader gave an answer that could not be read.' };
      else if (s.type === 'playlist' && !s.entries.length) res = { ok: false, code: 'nomedia', error: 'This playlist has no videos that can be read.' };
      else if (s.type === 'video' && s.protectedOnly) res = { ok: false, code: 'protected', error: core.plainError('drm').message };
      else if (s.type === 'video' && !s.choices.length) res = { ok: false, code: 'nomedia', error: core.plainError('no video formats found').message };
      else {
        if (s.type === 'video') s.thumbFile = await cacheThumb(s.thumbnail);
        res = { ok: true, info: s };
      }
    }
    if (infoCache.size > 300) infoCache.clear();
    if (videoByUrl.size > 600) videoByUrl.clear();
    if (res.ok) { infoCache.set(key, { at: now(), res }); if (res.info.type === 'video') videoByUrl.set(url, res.info); }
    return res;
  }

  // ---------- the queue ----------

  const newId = () => 'd' + now().toString(36) + crypto.randomBytes(3).toString('hex');
  const clean = (v, max = 300) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, max) : '');
  const find = (id) => jobs.find((j) => j.id === String(id));
  /** Keep the list short: the oldest finished rows go first. Files are never touched. */
  function trim() { let extra = jobs.length - KEEP; for (let i = jobs.length - 1; i >= 0 && extra > 0; i--) if (!ACTIVE.has(jobs[i].status)) { forget(jobs[i]); jobs.splice(i, 1); extra--; } }
  /** A row that leaves the list takes its half-saved pieces with it. A finished file, a pictures folder or a whole download stuck in its work folder is never touched. */
  function forget(job) { if (job.kind !== 'images' && job.status !== 'done' && job.errorCode !== 'move') cleanup(job); }

  /**
   * Put downloads in the queue. items: [{ url, choiceId, title?, channel?, duration?, thumbnail? }]. The
   * quality is looked up from what the link really offered (kept from the look-up); a playlist row, which
   * was never looked up on its own, uses the general choices and yt-dlp picks the closest it finds.
   * shared: { subs: { lang, auto } | null, clip: { start, end } | null }.
   */
  function add(items, shared = {}) {
    if (!available()) return { code: 'missing', ...needReply('ytdlp') };
    const rows = (Array.isArray(items) ? items : []).slice(0, 500);
    const dir = currentOutDir();
    const made = [];
    let skipped = 0;
    for (const it of rows) {
      const url = String((it && it.url) || '').trim();
      if (!core.validUrl(url)) continue;
      const known = cachedVideo(url);
      const choices = known ? known.choices : core.genericChoices();
      const choice = choices.find((c) => c.id === String(it.choiceId)) || choices[0];
      if (!choice) continue;
      const clipKey = (c) => (c ? `${c.start}-${c.end}` : '');
      const duration = known ? known.duration : (Number(it.duration) > 0 ? Number(it.duration) : null);
      const clip = rows.length === 1 ? core.normalizeClip(shared.clip, duration) : null;
      // A part of a video gets no subtitle file: the downloader cannot cut one, and a whole one would be out of step with the part.
      const subs = !clip && choice.kind === 'video' && shared.subs && typeof shared.subs.lang === 'string' && (!known || known.subs.some((s) => s.lang === shared.subs.lang && s.auto === !!shared.subs.auto))
        ? { lang: shared.subs.lang, auto: !!shared.subs.auto } : null;
      // The same link at the same quality is already on its way: one copy is enough.
      if (jobs.some((j) => ACTIVE.has(j.status) && j.url === url && j.choiceId === choice.id && clipKey(j.opts && j.opts.clip) === clipKey(clip))) { skipped++; continue; }
      const thumbUrl = known ? known.thumbnail : (core.validUrl(it.thumbnail) ? it.thumbnail : '');
      const job = {
        id: newId(), url, kind: choice.kind, choiceId: choice.id, choiceLabel: choice.label, choice,
        title: known ? known.title : clean(it.title), channel: known ? known.channel : clean(it.channel, 120), duration,
        thumb: (known && known.thumbFile) || '', platform: core.platformOf(url),
        status: 'queued', stage: 'Waiting', percent: null, speed: null, eta: null, downloaded: 0, total: clip ? null : choice.bytes || null, totalKnown: clip ? null : choice.known,
        file: null, bytes: null, error: null, errorCode: null, canUpdate: false, wantsSignIn: false, note: '',
        opts: { subs, clip, cookies: settings.cookies, outDir: dir },
        addedAt: now() + (seq++ % 1000) / 1000, startedAt: null, finishedAt: null,
      };
      jobs.unshift(job); made.push(job);
      if (!job.thumb && thumbUrl) cacheThumb(thumbUrl).then((f) => { if (f && !job.thumb) { job.thumb = f; save(); emitSoon(); } }).catch(() => {});
    }
    if (!made.length) return skipped ? { ok: false, code: 'duplicate', error: skipped === 1 ? 'That one is already in the queue.' : 'Those are already in the queue.' } : { ok: false, code: 'badlink', error: 'That does not look like a link. Copy it from the address bar.' };
    trim(); save(); emitNow(); pump();
    return { ok: true, added: made.length, skipped, jobs: made.map(publicJob) };
  }

  /** Every picture of a post, pin, board or gallery (gallery-dl), one folder per link. */
  function addImages(urls) {
    if (!imagesAvailable()) return { ok: false, code: 'missing', error: 'The picture downloader (gallery-dl) was not found on this PC.' };
    const made = [];
    for (const raw of (Array.isArray(urls) ? urls : [urls]).slice(0, 200)) {
      const url = String(raw || '').trim();
      if (!core.validUrl(url)) continue;
      const job = { id: newId(), url, kind: 'images', choiceId: '', choiceLabel: 'Images', title: '', channel: '', duration: null, thumb: '', platform: core.platformOf(url),
        status: 'queued', stage: 'Waiting', percent: null, speed: null, eta: null, downloaded: 0, total: null, totalKnown: null, count: 0,
        file: null, bytes: null, error: null, errorCode: null, canUpdate: false, wantsSignIn: false, note: '', opts: { outDir: currentOutDir() },
        addedAt: now() + (seq++ % 1000) / 1000, startedAt: null, finishedAt: null };
      jobs.unshift(job); made.push(job);
    }
    if (!made.length) return { ok: false, code: 'badlink', error: 'That does not look like a link. Copy it from the address bar.' };
    trim(); save(); emitNow(); pump();
    return { ok: true, added: made.length, jobs: made.map(publicJob) };
  }

  // A row whose old program is still closing (Cancel, then Try again) waits for it: finish() pumps again.
  function pump() { for (const id of core.nextToStart(jobs.filter((j) => j.status !== 'queued' || !procs.has(j.id)), settings.concurrency)) { const j = find(id); if (j) run(j); } }

  function fail(job, text) {
    const e = core.plainError(text);
    Object.assign(job, { status: 'failed', stage: 'Failed', error: e.message, errorCode: e.code, canUpdate: e.canUpdate, wantsSignIn: e.wantsSignIn, detail: clean(String(text || '').replace(/\s+/g, ' '), 400), speed: null, eta: null, finishedAt: now() });
  }

  function run(job) {
    Object.assign(job, { status: 'running', stage: 'Starting', error: null, errorCode: null, canUpdate: false, wantsSignIn: false, note: '', detail: '', speed: null, eta: null, finishedAt: null, startedAt: job.startedAt || now() });
    const images = job.kind === 'images';
    // The program can go missing between the click and the start (deleted, or held by an antivirus). Say so in plain words.
    if (images ? !imagesAvailable() : !available()) {
      fail(job, ''); job.errorCode = 'missing';
      job.error = images ? 'The picture downloader (gallery-dl) was not found on this PC. Put it back in its folder, then press Try again.' : SAY.ytdlp + ' Then press Try again.';
      save(); emitNow(); return;
    }
    let exe, args;
    try {
      // A row from an older version has no folder of its own yet: it gets today's, so it also gets its own work folder.
      job.opts = { subs: null, clip: null, cookies: '', ...(job.opts || {}) };
      if (!job.opts.outDir) job.opts.outDir = currentOutDir();
      const dir = job.opts.outDir;
      fs.mkdirSync(dir, { recursive: true });
      if (images) {
        if (!job.file) job.file = core.galleryFolder(dir, job.url, new Date(now()));
        fs.mkdirSync(job.file, { recursive: true });
        exe = galleryBin; args = core.buildGalleryArgs({ url: job.url, dir: job.file });
      } else {
        exe = bin;
        args = core.buildArgs({ url: job.url, choice: job.choice || core.genericChoices().find((c) => c.id === job.choiceId) || core.genericChoices()[0], outDir: workDir(job) || dir, ffmpeg, subs: job.opts.subs, clip: job.opts.clip, cookies: job.opts.cookies });
      }
    } catch (e) { fail(job, 'ERROR: ' + ((e && e.code === 'ENOSPC') ? 'No space left on device' : 'The folder could not be used: ' + (e && e.message))); save(); emitNow(); return; }
    let p;
    try { p = spawnFn(exe, args, { windowsHide: true }); } catch (e) { fail(job, 'ERROR: spawn ' + (e && e.message)); save(); emitNow(); return; }
    procs.set(job.id, p);
    save(); emitNow();

    let tracker = core.newTracker({ parts: (job.choice && job.choice.parts) || 1, expect: job.opts && job.opts.clip ? null : job.choice && job.choice.bytes });
    let buf = '';
    const errors = [];
    const seen = new Set(); // gallery-dl can list the same file twice: count each file once
    const own = { bytes: 0, at: 0, v: null }; // our own speed, for sites where yt-dlp reports none
    const onData = (chunk) => {
      if (job.status !== 'running') return; // paused or cancelled: late lines from the stopping program change nothing
      buf += chunk.toString();
      const lines = buf.split(/\r?\n/); buf = lines.pop();
      for (const line of lines) {
        if (images) {
          const u = core.parseGalleryLine(line);
          if (!u) continue;
          if (u.error) errors.push(u.error);
          else { seen.add(u.saved.toLowerCase()); job.count = seen.size; job.stage = 'Downloading'; }
          continue;
        }
        const u = core.parseLine(line);
        if (!u) continue;
        if (u.error) errors.push(u.error);
        else if (u.file) job.file = u.file;
        else if (u.post) { if (u.post.status === 'started') { job.stage = core.postWord(u.post.name); job.speed = null; job.eta = null; } }
        else if (u.progress) {
          tracker = core.track(tracker, u.progress);
          if (tracker.side) continue;
          const t = now();
          if (!own.at) { own.at = t; own.bytes = tracker.downloaded; }
          else if (t - own.at >= 700) { const inst = Math.max(0, tracker.downloaded - own.bytes) / ((t - own.at) / 1000); own.v = own.v == null ? inst : own.v * 0.6 + inst * 0.4; own.at = t; own.bytes = tracker.downloaded; }
          const speed = tracker.speed || (own.v && own.v > 0 ? own.v : null);
          Object.assign(job, { stage: job.opts.clip ? 'Cutting the part you picked' : 'Downloading', percent: tracker.percent, downloaded: tracker.downloaded, total: tracker.total || job.total, speed,
            eta: tracker.eta != null ? tracker.eta : speed && tracker.total ? Math.max(0, Math.round((tracker.total - tracker.downloaded) / speed)) : null });
        }
      }
      if (now() - lastSave > 2000) save();
      emitSoon();
    };
    p.stdout.on('data', onData);
    p.stderr.on('data', onData);
    let closed = false;
    const finish = (code, spawnError) => {
      if (closed) return; closed = true;
      if (buf) onData('\n');
      procs.delete(job.id);
      if (job.status === 'paused') {
        // Set by pause: the part already saved stays where it is. Resume pressed while the program was
        // still stopping is carried out now, so Pause all then Resume all loses nothing.
        if (resumeWhenStopped.delete(job.id)) Object.assign(job, { status: 'queued', stage: 'Waiting', note: '' });
      }
      else if (job.status === 'cancelled') cleanup(job);
      else if (job.status === 'queued') cleanup(job); // Try again pressed while it was stopping: start clean
      else if (spawnError) fail(job, 'ERROR: ' + spawnError);
      else if (images) {
        // gallery-dl exits non-zero when only some items failed: what it saved still counts.
        if (code === 0 && !job.count) { fail(job, ''); job.error = 'No pictures were found at that link.'; job.errorCode = 'nomedia'; }
        else if (code === 0 || job.count > 0) Object.assign(job, { status: 'done', stage: 'Done', percent: 100, finishedAt: now(), note: code !== 0 && errors.length ? 'Some pictures were skipped: ' + clean(errors[errors.length - 1], 160) : '' });
        else if (/^Unsupported URL/i.test(errors[errors.length - 1] || '')) { fail(job, ''); job.error = 'Pictures cannot be saved from this site yet. Try the video instead.'; job.errorCode = 'unsupported'; }
        else fail(job, errors.slice(-3).join(' ') || 'exit code ' + code);
        if (job.status !== 'done') { try { fs.rmdirSync(job.file); job.file = null; } catch { /* not empty or gone: keep */ } }
      } else if (code === 0 && job.file && fs.existsSync(job.file)) {
        let moved = null;
        try { moved = moveOut(job); } catch { /* handled below */ }
        if (!moved) {
          // The download is whole but could not leave its work folder (the folder is gone or read-only). Nothing is deleted.
          fail(job, ''); job.error = 'The download finished, but the file could not be put in the folder. It is still in ' + workDir(job); job.errorCode = 'move';
        } else {
          let bytes = null;
          try { bytes = fs.statSync(moved).size; } catch { /* keep null */ }
          Object.assign(job, { status: 'done', stage: 'Done', percent: 100, file: moved, bytes, speed: null, eta: null, finishedAt: now() });
          cleanup(job);
          if (!job.thumb) frameThumb(job).then((f) => { if (f) { job.thumb = f; save(); emitNow(); } }).catch(() => {});
        }
      } else if (code === 0) { fail(job, ''); job.error = 'The downloader finished, but no file was saved.'; }
      else fail(job, errors.slice(-3).join(' ') || 'exit code ' + code);
      save(); emitNow(); pump();
    };
    p.on('close', (code) => finish(code, null));
    p.on('error', (e) => finish(-1, (e && e.message) || 'could not start'));
  }

  // Downloads whose Resume arrived while their program was still stopping.
  const resumeWhenStopped = new Set();
  function pause(id) {
    const job = find(id);
    if (!job) return { ok: false, error: 'That download is not in the list any more.' };
    // Pause pressed again while it is stopping takes back a Resume that was waiting for the stop.
    if (job.status === 'paused' && resumeWhenStopped.delete(job.id)) { job.stage = 'Paused'; emitNow(); return { ok: true }; }
    if (job.status !== 'running' && job.status !== 'queued') return { ok: false, error: 'That download is not running.' };
    Object.assign(job, { status: 'paused', stage: 'Paused', speed: null, eta: null, note: '' });
    resumeWhenStopped.delete(job.id);
    const p = procs.get(job.id);
    if (p) kill(p);
    save(); emitNow(); if (!p) pump();
    return { ok: true };
  }
  function resume(id) {
    const job = find(id);
    if (!job) return { ok: false, error: 'That download is not in the list any more.' };
    if (job.status !== 'paused') return { ok: false, error: 'That download is not paused.' };
    if (procs.has(job.id)) { resumeWhenStopped.add(job.id); job.stage = 'Stopping, then it carries on'; emitNow(); return { ok: true, waiting: true }; }
    Object.assign(job, { status: 'queued', stage: 'Waiting', note: '' });
    save(); emitNow(); pump();
    return { ok: true };
  }
  function pauseAll() { for (const j of jobs) if (j.status === 'running' || j.status === 'queued') pause(j.id); return { ok: true }; }
  function resumeAll() { for (const j of [...jobs].reverse()) if (j.status === 'paused') resume(j.id); return { ok: true }; }

  function cancel(id) {
    const job = find(id);
    if (!job) return { ok: false, error: 'That download is not in the list any more.' };
    if (!ACTIVE.has(job.status)) return { ok: false, error: 'That download is not running.' };
    Object.assign(job, { status: 'cancelled', stage: 'Cancelled', speed: null, eta: null, note: '', finishedAt: now() });
    const p = procs.get(job.id);
    if (p) kill(p); else cleanup(job);
    save(); emitNow(); if (!p) pump();
    return { ok: true };
  }
  function retry(id) {
    const job = find(id);
    if (!job) return { ok: false, error: 'That download is not in the list any more.' };
    if (job.status !== 'failed' && job.status !== 'cancelled') return { ok: false, error: 'That download does not need another try.' };
    if (job.kind === 'images' ? !imagesAvailable() : !available()) return job.kind === 'images' ? { ok: false, code: 'missing', error: 'The picture downloader (gallery-dl) was not found on this PC.' } : { code: 'missing', ...needReply('ytdlp') };
    Object.assign(job, { status: 'queued', stage: 'Waiting', percent: null, downloaded: 0, speed: null, eta: null, error: null, errorCode: null, canUpdate: false, wantsSignIn: false, detail: '', note: '', finishedAt: null, startedAt: null,
      opts: { ...job.opts, cookies: settings.cookies } });
    save(); emitNow(); pump();
    return { ok: true, job: publicJob(job) };
  }
  function remove(id) {
    const job = find(id);
    if (!job) return { ok: true };
    if (ACTIVE.has(job.status)) return { ok: false, error: 'Cancel it first.' };
    resumeWhenStopped.delete(job.id);
    forget(job);
    jobs = jobs.filter((j) => j !== job); save(); emitNow();
    return { ok: true };
  }
  /** Empty the history. Files stay where they are. */
  function clear() { for (const j of jobs) if (!ACTIVE.has(j.status)) forget(j); jobs = jobs.filter((j) => ACTIVE.has(j.status)); save(); emitNow(); return { ok: true }; }

  function setConcurrency(n) { settings.concurrency = core.clampConcurrency(n); save(); emitNow(); pump(); return { ok: true, concurrency: settings.concurrency }; }
  function setFolder(dir) {
    if (!dir) { settings.outDir = ''; save(); return { ok: true, outDir: currentOutDir(), custom: false }; }
    const d = path.resolve(String(dir));
    if (!isDir(d)) return { ok: false, error: 'That folder is not there. Pick another one.' };
    settings.outDir = d; save();
    return { ok: true, outDir: d, custom: true };
  }
  function setCookies(browser) { settings.cookies = core.BROWSERS.includes(browser) ? browser : ''; save(); return { ok: true, cookies: settings.cookies }; }

  /** The saved file (or, for pictures, the folder) of a finished download, if it is still there. */
  function outputOf(id) { const j = find(id); return j && j.status === 'done' && j.file && fs.existsSync(j.file) ? j.file : null; }
  const folderOf = (id) => { const j = find(id); const d = j && j.opts && j.opts.outDir; return d && isDir(d) ? d : currentOutDir(); };

  function toLibrary(id) {
    const f = outputOf(id); const job = find(id);
    if (!f || job.kind === 'images') return { ok: false, error: 'That file is not there any more.' };
    if (!assets || !assets.add) return { ok: false, error: 'The Library is not available here.' };
    const a = assets.add(f, { origin: 'Downloader', title: job.title || path.basename(f).replace(/\.[^.]+$/, '') });
    if (!a) return { ok: false, error: 'The Library cannot hold this kind of file.' };
    job.inLibrary = true; save(); emitNow();
    return { ok: true, assetId: a.id };
  }

  /** Which yt-dlp this is and how old. yt-dlp names versions by date. Asked once, then remembered. */
  function version() {
    if (!available()) return Promise.resolve({ code: 'missing', ...needReply('ytdlp') });
    if (!versionPromise) versionPromise = capture(bin, ['--version'], { timeout: 30000 }).then((r) => (r.code === 0 && String(r.out).trim() ? { ok: true, ...core.versionInfo(String(r.out).trim().split(/\r?\n/).pop(), now()) } : { ok: false, error: 'The downloader did not say which version it is.' }));
    return versionPromise;
  }
  /** yt-dlp updates itself (yt-dlp -U). Only ever run by a click on Update. */
  async function update() {
    if (!available()) return { code: 'missing', ...needReply('ytdlp') };
    if (procs.size) return { ok: false, error: 'Pause or finish the downloads that are running, then update.' };
    const before = await version();
    const r = await capture(bin, ['-U'], { timeout: 180000 });
    versionPromise = null;
    if (r.code !== 0) {
      const t = String(r.err || r.out || '');
      return { ok: false, error: /permission|access is denied|errno 13/i.test(t) ? 'The downloader could not replace its own file. Close other apps that use it and try again.' : /getaddrinfo|timed out|connection|urlopen|ssl|unable to (fetch|obtain)/i.test(t) ? 'Could not reach the update site. Check the internet connection and try again.' : 'The update did not work. ' + clean(t.replace(/\s+/g, ' '), 200) };
    }
    const after = await version();
    const changed = before.ok && after.ok && before.version !== after.version;
    return { ok: true, changed, version: after.ok ? after : null, message: after.ok ? (changed ? `The downloader is now version ${after.version}.` : `The downloader is already the newest version (${after.version}).`) : 'The downloader was updated.' };
  }

  function status() {
    pruneThumbs();
    for (const j of jobs) if (j.status === 'done') j.missing = !(j.file && fs.existsSync(j.file));
    return { ok: true, available: available(), imagesAvailable: imagesAvailable(), jobs: list(), outDir: currentOutDir(), customFolder: currentOutDir() !== outDir, concurrency: settings.concurrency, cookies: settings.cookies, browsers: core.BROWSERS };
  }

  /** The app is closing: stop what runs and leave it as Paused, so the saved part can be carried on later. */
  function shutdown() {
    for (const [id, p] of procs) { const j = find(id); if (j && j.status === 'running') Object.assign(j, { status: 'paused', stage: 'Paused', note: CLOSED_NOTE, speed: null, eta: null }); kill(p); }
    for (const j of jobs) if (j.status === 'queued') Object.assign(j, { status: 'paused', stage: 'Paused', note: CLOSED_NOTE });
    save();
  }

  return {
    available, imagesAvailable, status, info, add, addImages, pause, resume, pauseAll, resumeAll, cancel, retry, remove, clear,
    setConcurrency, setFolder, setCookies, outputOf, folderOf, toLibrary, version, update, shutdown, list,
    get outDir() { return currentOutDir(); },
    onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
  };
}

module.exports = { createDownloader, ...core };
