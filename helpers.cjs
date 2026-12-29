'use strict';
// Get helpers: fetches the outside programs LimeSauce runs (ffmpeg, yt-dlp and a word listener) for a person
// who presses the button. Nothing here starts by itself.
//  - What can be fetched, from where, how big and with which SHA-256 is fixed in config/helpers.json.
//  - A file is saved as a part, so a stopped download carries on. It is only used when its size and its
//    SHA-256 are exactly right; anything else is thrown away and says so.
//  - Programs are unpacked next to their final place, started once to see that they run, and only then moved
//    in. Everything lives in <data folder>/helpers, never in the folder LimeSauce is installed in.
//  - Remove deletes that one helper's folder and nothing else.
// paths.cjs falls back to these folders, so a fetched ffmpeg or yt-dlp works at once, without a restart.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { unpackZip } = require('./zip-safe.cjs');

const NEEDS = ['ffmpeg', 'ytdlp', 'speech'];
const MB = 1048576;
const VC_PAGE = 'https://aka.ms/vs/17/release/vc_redist.x64.exe';
const plain = (m, more = {}) => Object.assign(new Error(m), { plain: true, ...more });

function defaultRun(file, args, { timeout = 90000, cwd, signal } = {}) {
  return new Promise((resolve) => execFile(file, args, { timeout, cwd, signal, windowsHide: true, maxBuffer: 8 * MB }, (err, out, errOut) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, out: String(out || ''), err: String(errOut || (err && err.message) || '') })));
}
function freeOn(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    try { const s = fs.statfsSync(d); return Number(s.bavail) * Number(s.bsize); } catch { if (path.dirname(d) === d) return null; }
  }
}

/** Move a folder or file into place. Windows can hold a new program for a moment while it is scanned. */
async function move(a, b, tries = 12) {
  for (let n = 0; ; n++) {
    try { await fs.promises.rename(a, b); return; } catch (e) { if (n >= tries || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e; await new Promise((r) => setTimeout(r, 250)); }
  }
}
const drop = (p) => fs.promises.rm(p, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });

/** Works out how fast a download goes and how long it still takes. Returns a function for every new byte count. */
function speedMeter(job, now) {
  let mark = { t: now(), got: null };
  return (got) => {
    job.got = got;
    const t = now();
    if (mark.got == null || got < mark.got) mark = { t, got };
    else if (t - mark.t >= 1000) {
      const s = (got - mark.got) / ((t - mark.t) / 1000);
      job.speed = Math.round(job.speed ? job.speed * 0.6 + s * 0.4 : s);
      job.left = job.speed > 0 ? Math.round((job.total - got) / job.speed) : null;
      mark = { t, got };
    }
  };
}

/** The download itself, for helpers and for ComfyUI (comfy-install.cjs): parts that carry on, size and SHA-256 checked. parts() = the folder for half files. */
function createFetcher({ parts, fetchFn = globalThis.fetch, backupFetch = null, allowHttp = false, stallMs = 45000, tries = 3, waitMs = 1500, log = () => {}, who = 'helpers' }) {
  const partOf = (f) => path.join(parts(), f.sha256.slice(0, 24) + '.part');
  const partBytes = (f) => { try { return Math.min(fs.statSync(partOf(f)).size, f.bytes); } catch { return 0; } };
  function checkUrl(url) {
    let u; try { u = new URL(url); } catch { throw plain('The download address is wrong.'); }
    if (u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:' && u.hostname === '127.0.0.1')) throw plain('The download was sent to an address that is not safe, so it was stopped.');
  }
  async function sha256(file, signal) {
    const h = crypto.createHash('sha256');
    for await (const c of fs.createReadStream(file, { signal, highWaterMark: MB })) h.update(c);
    return h.digest('hex');
  }

  /** One go at a file: carries on from the part when the server allows it, else starts it again. */
  async function pull(f, onBytes, signal, ask = fetchFn) {
    const part = partOf(f);
    let have = 0; try { have = fs.statSync(part).size; } catch { /* new */ }
    if (have > f.bytes) { fs.rmSync(part, { force: true }); have = 0; }
    onBytes(have);
    if (have === f.bytes) return;
    checkUrl(f.url);
    // A server that goes quiet is given up on, so the bar never stands still for ever.
    const quiet = new AbortController();
    let watch = null;
    const beat = () => { clearTimeout(watch); watch = setTimeout(() => quiet.abort(), stallMs); };
    const both = AbortSignal.any([signal, quiet.signal]);
    let fd = null;
    try {
      beat();
      const r = await ask(f.url, { headers: { 'Accept-Encoding': 'identity', ...(have ? { Range: `bytes=${have}-` } : {}) }, redirect: 'follow', signal: both });
      if (r.url) checkUrl(r.url);
      if (r.status === 416) { fs.rmSync(part, { force: true }); throw new Error('the part did not fit'); }
      if (r.status === 404 || r.status === 410) throw plain('This file is not there any more. A newer LimeSauce will know the new place.');
      if (!r.ok || !r.body) throw new Error('the server answered ' + r.status);
      const range = /^bytes (\d+)-/.exec(r.headers.get('content-range') || '');
      const goOn = r.status === 206 && have > 0 && !!range && Number(range[1]) === have;
      if (r.status === 206 && !goOn) { fs.rmSync(part, { force: true }); throw new Error('the server sent another part'); }
      if (!goOn) have = 0;
      fd = await fs.promises.open(part, goOn ? 'a' : 'w');
      for await (const chunk of r.body) {
        beat();
        if (both.aborted) throw new Error('stopped');
        have += chunk.length;
        if (have > f.bytes) { await fd.close(); fd = null; fs.rmSync(part, { force: true }); throw plain('The file is not the one LimeSauce knows, so it was thrown away.'); }
        await fd.write(chunk);
        onBytes(have);
      }
      if (have !== f.bytes) throw new Error('the connection ended early');
    } finally { clearTimeout(watch); if (fd) await fd.close(); }
  }

  /** The whole file, checked. Tries again by itself a few times when the connection breaks. */
  async function fetchFile(f, onBytes, onCheck, signal) {
    fs.mkdirSync(parts(), { recursive: true });
    for (let n = 1; ; n++) {
      // Every second go uses the window's own way to the internet: it knows the proxy and the certificates Windows is
      // set up with (schools, offices, virus checkers that look into the line), which plain Node does not.
      try { await pull(f, onBytes, signal, backupFetch && n % 2 === 0 ? backupFetch : fetchFn); break; } catch (e) {
        if (signal.aborted) throw e;
        if (e.code === 'ENOSPC') throw plain('This PC is out of space.');
        if (e.plain) throw e;
        log(who + ': ' + f.id + ' try ' + n + ': ' + ((e.cause && e.cause.message) || e.message));
        if (n >= tries) throw plain('The download stopped. Check your internet, then press Try again. It carries on from where it was.');
        await new Promise((r) => { const t = setTimeout(r, waitMs * n); signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); });
        if (signal.aborted) throw e;
      }
    }
    onCheck();
    if ((await sha256(partOf(f), signal)) !== f.sha256) {
      fs.rmSync(partOf(f), { force: true });
      throw plain('The file that came is not the one LimeSauce knows, so it was thrown away. Press Try again to get a new copy.');
    }
    return partOf(f);
  }
  return { partOf, partBytes, fetchFile };
}

function createHelpers({
  dataDir, P = {}, manifest = require('./config/helpers.json'), speechPython = null, speechScript = null, fetchFn = globalThis.fetch, backupFetch = null, run = defaultRun,
  systemDir = path.join(process.env.SystemRoot || 'C:/Windows', 'System32'), allowHttp = false, stallMs = 45000, tries = 3, waitMs = 1500, now = () => Date.now(), free = freeOn, log = () => {},
} = {}) {
  const root = path.join(dataDir, 'helpers');
  const parts = path.join(root, '.parts');
  const listeners = new Set();
  let job = null, aborter = null, timer = null;

  const item = (id) => manifest.items.find((i) => i.id === id) || null;
  const has = (f) => { try { return !!f && fs.statSync(f).isFile(); } catch { return false; } };
  const homeOf = (id) => path.join(root, id);
  const inside = (f) => !!f && path.resolve(String(f)).toLowerCase().startsWith(path.resolve(root).toLowerCase() + path.sep);
  const { partOf, partBytes, fetchFile } = createFetcher({ parts: () => parts, fetchFn, backupFetch, allowHttp, stallMs, tries, waitMs, log });
  const allFiles = (it) => [...it.files, ...(it.models || [])];
  const fileDone = (it, f) => (f.kind === 'model' ? has(path.join(homeOf(it.id), 'models', f.file)) : f.must.every((m) => has(path.join(homeOf(it.id), f.dir, m))));

  /** The listening model in use: the better one when it is here. */
  function modelHere() { const it = item('speech'); return [...it.models].reverse().find((m) => fileDone(it, m)) || null; }
  /** Parts of Windows itself (Microsoft Visual C++) that the program needs and that a bare PC may not have. */
  const windowsPartsMissing = (it) => (it.needsWindowsParts || []).filter((n) => !has(path.join(systemDir, n)) && !has(path.join(homeOf(it.id), it.files[0].dir, n)));

  /** The fetched word listener, ready to run, or null: { exe, dir, model: { id, file, dtw, name } }. */
  function whisper() {
    const it = item('speech'), m = modelHere();
    if (!m || !fileDone(it, it.files[0]) || windowsPartsMissing(it).length) return null;
    return { exe: path.join(homeOf('speech'), it.files[0].dir, 'whisper-cli.exe'), version: it.version, model: { id: m.id, name: m.name, dtw: m.dtw, file: path.join(homeOf('speech'), 'models', m.file) } };
  }
  /** Where the working copy of a helper comes from: 'pc' (it was here already), 'app' (fetched here) or null. */
  function from(id) {
    if (id === 'ffmpeg') return has(path.join(P.FFMPEG_DIR || '', 'ffmpeg.exe')) && has(path.join(P.FFMPEG_DIR || '', 'ffprobe.exe')) ? (inside(P.FFMPEG_DIR) ? 'app' : 'pc') : null;
    if (id === 'ytdlp') return has(P.YTDLP) ? (inside(P.YTDLP) ? 'app' : 'pc') : null;
    if (id === 'speech') return has(speechPython) && has(speechScript) ? 'pc' : whisper() ? 'app' : null;
    return null;
  }
  const ready = (id) => !!from(id);
  const missing = (need) => (Array.isArray(need) ? need : [need]).filter((id) => NEEDS.includes(id) && !ready(id));

  /** What still has to come down for one helper. model: which listening model ('small' or 'better'). */
  function filesFor(it, model) {
    const m = (it.models || []).find((x) => x.id === model) || (modelHere() ? null : (it.models || [])[0]);
    return [...it.files, ...(m ? [m] : [])].filter((f) => !fileDone(it, f));
  }

  function status() {
    return {
      ok: true, job: job ? { ...job } : null,
      items: manifest.items.map((it) => {
        const where = from(it.id), fetched = it.files.every((f) => fileDone(it, f)) && (!it.models || !!modelHere());
        const lacks = fetched && it.needsWindowsParts ? windowsPartsMissing(it) : [];
        return {
          id: it.id, name: it.name, program: it.program, version: it.version, what: it.what, use: it.use, licence: it.licence, licenceUrl: it.licenceUrl, source: it.source, sourceUrl: it.sourceUrl,
          ready: !!where, from: where, fetched, bytes: it.files.reduce((n, f) => n + f.bytes, 0),
          half: allFiles(it).reduce((n, f) => n + (fileDone(it, f) ? 0 : partBytes(f)), 0),
          restart: fetched && !where && !lacks.length,
          ...(lacks.length ? { fix: { text: 'Windows is missing a small part this needs, called Microsoft Visual C++. Get it from Microsoft, then check again.', label: 'Get it from Microsoft', url: VC_PAGE } } : {}),
          ...(it.models ? { model: (modelHere() || {}).id || null, engineHere: fileDone(it, it.files[0]), engineHalf: partBytes(it.files[0]), models: it.models.map((m) => ({ id: m.id, name: m.name, hint: m.hint, bytes: m.bytes, here: fileDone(it, m), half: partBytes(m) })) } : {}),
        };
      }),
    };
  }
  const emitNow = () => { clearTimeout(timer); timer = null; const s = status(); for (const cb of listeners) { try { cb(s); } catch { /* a listener must not stop a download */ } } };
  const emitSoon = () => { if (!timer) { timer = setTimeout(emitNow, 200); if (timer.unref) timer.unref(); } };

  // ---------- putting it in place ----------

  async function putInPlace(it, f, part, signal, setStep) {
    const home = homeOf(it.id);
    if (f.kind === 'model') {
      const dir = path.join(home, 'models');
      fs.mkdirSync(dir, { recursive: true });
      await move(part, path.join(dir, f.file));
      return;
    }
    const fresh = path.join(root, '.new-' + it.id + '-' + crypto.randomBytes(4).toString('hex'));
    try {
      setStep('unpack');
      if (f.kind === 'zip') {
        const names = (await unpackZip(part, fresh, f.take, { signal })).map((n) => n.toLowerCase());
        if (f.must.some((m) => !names.includes(m.toLowerCase()))) throw plain('The download does not hold the program LimeSauce needs.');
      } else { fs.mkdirSync(fresh, { recursive: true }); await fs.promises.copyFile(part, path.join(fresh, f.as)); }
      setStep('start');
      // A program that lacks a part of Windows cannot start yet; status() says how to get that part.
      if (!windowsPartsMissing(it).length) for (const [exe, ...args] of f.try || []) {
        const r = await run(path.join(fresh, exe), args, { cwd: fresh });
        if (signal.aborted) throw new Error('stopped');
        if (r.code !== 0) { log('helpers: ' + exe + ' did not start: ' + r.code + ' ' + r.err.slice(-300)); throw plain(has(path.join(fresh, exe)) ? 'It came down fine, but it does not start on this PC.' : 'Your virus checker took the program away. Allow it there, then press Try again.'); }
      }
      if (signal.aborted) throw new Error('stopped');
      const place = f.dir ? path.join(home, f.dir) : home;
      const old = path.join(root, '.old-' + crypto.randomBytes(4).toString('hex'));
      fs.mkdirSync(path.dirname(place), { recursive: true });
      const hadOld = fs.existsSync(place);
      if (hadOld) await move(place, old);
      try { await move(fresh, place); } catch (e) { if (hadOld) await move(old, place); throw e; }
      if (hadOld) await drop(old).catch(() => {});
      await drop(part).catch(() => {});
    } finally { await drop(fresh).catch(() => {}); }
  }

  // ---------- the button ----------

  /** Fetch these helpers, one after another. Answers at once; progress comes through onChange. */
  function start({ need = [], model = 'small' } = {}) {
    if (job && job.state === 'running') return { ok: false, error: 'Helpers are already on their way.' };
    const ids = NEEDS.filter((id) => need.includes(id));
    if (!ids.length) return { ok: false, error: 'Pick at least one helper.' };
    const todo = ids.flatMap((id) => filesFor(item(id), id === 'speech' ? model : null).map((f) => ({ it: item(id), f })));
    if (!todo.length) { emitNow(); return { ok: true, already: true }; }
    const total = todo.reduce((n, x) => n + x.f.bytes, 0);
    // A zip needs its own size, plus room for what is inside it.
    const room = todo.reduce((n, x) => n + x.f.bytes * (x.f.kind === 'zip' ? 3 : 1) - partBytes(x.f), 0) + 50 * MB;
    const left = free(root);
    if (left != null && left < room) return { ok: false, error: `This needs about ${Math.ceil(room / MB)} MB free, and only ${Math.max(0, Math.floor(left / MB))} MB is left on the drive.` };
    job = { state: 'running', need: ids, model, item: todo[0].it.id, name: todo[0].it.name, step: 'download', got: 0, total, speed: null, left: null, error: '' };
    aborter = new AbortController();
    emitNow();
    void work(todo, aborter.signal);
    return { ok: true };
  }
  async function work(todo, signal) {
    let before = 0;
    const meter = speedMeter(job, now);
    const setStep = (step) => { job.step = step; emitNow(); };
    try {
      for (const { it, f } of todo) {
        Object.assign(job, { item: it.id, name: it.name, step: 'download' });
        const part = await fetchFile(f, (n) => { meter(before + n); emitSoon(); }, () => setStep('check'), signal);
        await putInPlace(it, f, part, signal, setStep);
        before += f.bytes; job.got = before;
        fs.writeFileSync(path.join(homeOf(it.id), 'installed.json'), JSON.stringify({ program: it.program, version: it.version, from: it.files[0].url, at: new Date().toISOString() }, null, 1));
      }
      Object.assign(job, { state: 'done', step: '', speed: null, left: null, got: job.total });
    } catch (e) {
      const stopped = signal.aborted;
      if (!stopped) log('helpers: ' + ((e && e.stack) || e));
      Object.assign(job, { state: stopped ? 'stopped' : 'failed', speed: null, left: null, error: stopped ? '' : e.plain ? e.message : e.code === 'ENOSPC' ? 'This PC is out of space.' : e.code === 'BAD_ZIP' ? 'The download could not be unpacked. Press Try again to get a new copy.' : ['EPERM', 'EBUSY', 'EACCES'].includes(e.code) ? 'Windows would not let the files be saved. A virus checker may be holding them. Wait a minute, then press Try again.' : 'Something went wrong while setting this up. Press Try again.' });
      if (e.code === 'BAD_ZIP') await drop(parts).catch(() => {});
    } finally { aborter = null; emitNow(); }
  }
  /** Stop. What came down so far is kept, so the next go carries on. */
  function cancel() { if (!aborter) return { ok: false, error: 'Nothing is being fetched.' }; aborter.abort(); return { ok: true }; }

  /** Delete one fetched helper, its half-done parts included. A copy that was on the PC before is never touched. */
  async function remove(id) {
    const it = NEEDS.includes(id) ? item(id) : null;
    if (!it) return { ok: false, error: 'Unknown helper.' };
    if (job && job.state === 'running') return { ok: false, error: 'Wait until the helpers are here, or press Stop first.' };
    try {
      for (const f of allFiles(it)) await drop(partOf(f));
      // Renamed first: when a program in it is still running nothing is half deleted.
      if (fs.existsSync(homeOf(id))) { const gone = path.join(root, '.old-' + crypto.randomBytes(4).toString('hex')); await fs.promises.rename(homeOf(id), gone); await drop(gone); }
    } catch { return { ok: false, error: 'It is being used right now. Let the running job finish, then press Remove again.' }; }
    if (job) job = null;
    emitNow();
    return { ok: true };
  }
  /** Forget the last result, so the window opens clean next time. */
  function clear() { if (job && job.state !== 'running') { job = null; emitNow(); } return { ok: true }; }
  /** Leftovers of a run that was cut off when LimeSauce closed (copied sound included, never the parts: those carry on). */
  function tidy() { try { for (const n of fs.readdirSync(root)) if (/^\.(new|old)-|^\.work$/.test(n)) fs.rmSync(path.join(root, n), { recursive: true, force: true }); } catch { /* nothing fetched yet */ } }
  tidy();

  return { status, start, cancel, remove, clear, ready, missing, from, whisper, onChange: (cb) => { listeners.add(cb); return () => listeners.delete(cb); }, shutdown: () => { if (aborter) aborter.abort(); }, root };
}

/** What a page says when a helper is not here, and what the Get helpers window should offer. */
const SAY = {
  ffmpeg: 'The video and sound helper is not on this PC yet. Press Get helpers to add it.',
  ytdlp: 'The link helper is not on this PC yet. Press Get helpers to add it.',
  speech: 'The word listener is not on this PC yet. Press Get helpers to add it.',
};
const needReply = (id) => ({ ok: false, need: [id], error: SAY[id] });

/** Chromium's own fetch, in a session of its own that keeps nothing and refuses plain http, also after a redirect. */
let ownSession = null;
function windowFetch(session) {
  if (!ownSession) {
    ownSession = session.fromPartition('limesauce-helpers');
    ownSession.webRequest.onBeforeRequest((d, answer) => answer({ cancel: !/^https:|^http:\/\/127\.0\.0\.1:/.test(d.url) }));
  }
  return (url, o) => ownSession.fetch(url, { ...o, credentials: 'omit', cache: 'no-store' });
}

module.exports = { createHelpers, createFetcher, speedMeter, defaultRun, freeOn, move, drop, plain, needReply, SAY, NEEDS, windowFetch };
