'use strict';
// Easy video: type some words, get a video. FreeVideo (a ComfyUI add-on on this PC) makes it; this module asks it,
// one video at a time, and puts the finished MP4 in Videos/Mission Control/Easy videos and in the Library.
//
// FreeVideo is driven through its own agent API (/freevideo/agent/v1), not by queueing its node through /prompt:
//   - it is the door its makers document for other programs, with a versioned contract. The node's inputs change
//     between releases.
//   - it keeps a record per job, so a lost reply never starts a second video (Idempotency-Key), a finished one is
//     still there after LimeSauce was closed, and failures have a fixed code instead of a Python error.
//   - stop, progress and time left come from the same place, for the whole job.
// The API needs the token FreeVideo keeps in its own folder. It is read when it is needed, sent only to our own
// engine on this PC, and never logged, saved or passed to a page.
//
// The rules (choices, prompt form, plain words) are in easy-video-core.cjs.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Readable } = require('node:stream');
const C = require('./easy-video-core.cjs');

const API = '/freevideo/agent/v1';
const MAX_ROWS = 60;
const PICTURE_MAX = 40 * 1024 * 1024;
const ENDED = new Set(['done', 'failed', 'cancelled']);
const REMOTE_ENDED = new Set(['succeeded', 'failed', 'cancelled', 'interrupted']);
const CLOSED = 'LimeSauce was closed before this video was ready. Press Try again.';

/** A stop with a code easy-video-core has plain words for. `detail` is for the log only. */
const fault = (code, detail = '') => Object.assign(new Error(String(detail || code)), { code });
const stopped = () => Object.assign(new Error('stopped'), { stopped: true });

/** Where FreeVideo keeps its files, from its own settings next to the add-on. '' when the add-on is not there. */
function freeVideoHome(comfyRoot, env = process.env) {
  const addon = path.join(comfyRoot, 'custom_nodes', 'FreeVideo');
  if (!fs.existsSync(path.join(addon, '__init__.py'))) return '';
  let home = env.FREEVIDEO_HOME || '';
  if (!home) { try { home = JSON.parse(fs.readFileSync(path.join(addon, 'comfyui.json'), 'utf8')).installation || ''; } catch { home = ''; } }
  return home ? path.resolve(addon, home) : addon;
}

function createEasyVideo({
  base, outDir, dataDir, comfyRoot, ffprobe,
  ensureEngine, isUp,                       // comfy-start.cjs
  cannotRun = async () => '',               // why this PC cannot make videos, once the engine is up
  acquire = async () => () => {},           // the app's one graphics card queue: ({ owner, label, signal, onWait }) -> release
  othersWaiting = () => false,              // is anything else in that queue?
  freeCard = async () => {},                // puts an idle chat model away: ({ signal, step })
  claimCard = () => () => {},               // a chat model that is not loaded waits while this is held
  keepCardFree = () => () => {},            // another program may load an idle chat model back while a video is made: puts it away again. Returns stop
  assets = null, log = () => {}, capture = null, fetchImpl = globalThis.fetch, now = () => Date.now(), readToken = null,
  pollMs = 1000, retryMs = 1500, lostMs = 180000, stallMs = 30 * 60000, settleMs = 60000, keepLoadedMs = 120000, setupCacheMs = 10000,
}) {
  const store = path.join(dataDir, 'easy-video.json');
  const run = capture || require('./file-shrinker.cjs').captureRun;
  const listeners = new Set();
  let jobs = [], loaded = false, current = null, closing = false, starting = false, unloadTimer = null, setup = { at: -Infinity, value: null, busy: null };

  const pub = (j) => { const o = {}; for (const k of Object.keys(j)) if (k[0] !== '_' && k !== 'remote') o[k] = j[k]; return o; };
  const list = () => { load(); return [...jobs].reverse().map(pub); };
  const emit = () => { const l = list(); for (const cb of listeners) { try { cb(l); } catch { /* a page went away */ } } };
  function save() {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const rows = jobs.map((j) => ({ ...pub(j), ...(j.remote ? { remote: j.remote } : {}) }));
      fs.writeFileSync(store + '.tmp', JSON.stringify({ jobs: rows })); fs.renameSync(store + '.tmp', store);
    } catch (e) { log('warn', 'the list could not be saved', { error: e.message }); }
  }
  function load() {
    if (loaded) return; loaded = true;
    try { jobs = (JSON.parse(fs.readFileSync(store, 'utf8')).jobs || []).filter((j) => j && j.id && j.prompt && j.status); } catch { jobs = []; }
    let cut = false;
    // Nothing starts by itself after a restart: the graphics card may be wanted for something else.
    for (const j of jobs) if (!ENDED.has(j.status)) { Object.assign(j, { status: 'failed', error: CLOSED, stage: '', percent: null, eta: null }); cut = true; }
    // A half-copied file from a run that was cut off. The name is this tool's own.
    try { for (const n of fs.readdirSync(outDir)) if (/^\.easy-[0-9a-f]{12}\.part\.mp4$/.test(n)) fs.rmSync(path.join(outDir, n), { force: true }); } catch { /* no folder yet */ }
    if (cut) save();
  }
  const find = (id) => { load(); return jobs.find((j) => j.id === String(id)) || null; };
  function set(j, patch) {
    if (!Object.keys(patch).some((k) => j[k] !== patch[k])) return;
    const hard = 'status' in patch || 'remote' in patch;
    Object.assign(j, patch);
    if (hard) save();
    emit();
  }

  // ---------- talking to FreeVideo ----------
  function token() {
    if (readToken) return readToken();
    const home = freeVideoHome(comfyRoot);
    let t = '';
    try { t = fs.readFileSync(path.join(home, 'agent', 'token'), 'utf8').trim(); } catch { t = ''; }
    if (!home || !/^[A-Za-z0-9_-]{32,128}$/.test(t)) throw fault('no_token');
    return t;
  }
  async function send(method, route, { body = null, form = null, key = null, signal = null, ms = 20000 } = {}) {
    const t = token();
    const timeout = AbortSignal.timeout(ms);
    let r;
    try {
      r = await fetchImpl(base + API + route, {
        method, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout, body: form || (body ? JSON.stringify(body) : undefined),
        headers: { Authorization: 'Bearer ' + t, 'X-FreeVideo-Client': 'LimeSauce', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(key ? { 'Idempotency-Key': key } : {}) },
      });
    } catch (e) {
      if (signal && signal.aborted) throw stopped();
      throw fault('unreachable', `${method} ${route.split('/')[1]}: ${e.name}`); // never the request itself: it holds the token
    }
    return r;
  }
  async function api(method, route, opts = {}) {
    const r = await send(method, route, opts);
    let d = null; try { d = await r.json(); } catch { d = null; }
    if (!r.ok) { const e = (d && d.error) || {}; throw Object.assign(fault(e.code || (r.status === 404 ? 'setup' : 'internal_error'), `HTTP ${r.status} ${e.message || ''} ${JSON.stringify(e.details || '').slice(0, 400)}`), { status: r.status }); }
    if (!d) throw fault('unreachable', 'the answer was not readable');
    return d;
  }

  /** Is FreeVideo there and set up? Asked once every few seconds at most. */
  function readSetup(fresh = false) {
    if (setup.busy) return setup.busy;
    if (!fresh && setup.value && now() - setup.at < setupCacheMs) return Promise.resolve(setup.value);
    setup.busy = (async () => {
      let v;
      try {
        const r = await fetchImpl(base + '/freevideo/setup', { signal: AbortSignal.timeout(8000) });
        if (r.status === 404) v = { engine: 'setup', text: 'The video maker is not on this computer yet.' };
        else if (!r.ok) v = { engine: 'error', text: 'The video maker is not answering right now. Try again in a minute.' };
        else v = C.readSetup(await r.json());
      } catch { v = { engine: 'error', text: 'The video maker is not answering right now. Try again in a minute.' }; }
      setup = { at: now(), value: v, busy: null };
      return v;
    })();
    return setup.busy;
  }
  const installed = () => !!freeVideoHome(comfyRoot);

  async function status() {
    load();
    const out = (engine, text) => ({ ok: true, engine, text, workspaceUrl: base + '/?freevideo=launch', jobs: list() });
    if (!installed()) return out('setup', 'The video maker is not on this computer yet.');
    if (starting) return out('starting', 'Starting the video maker.');
    if (!(await isUp())) return current && current._sent ? out('ready', 'Making your video.') : out('off', 'The video maker starts by itself when you make a video.');
    const v = await readSetup();
    // A big render can keep the engine too busy to answer. That is not a fault.
    return v.engine === 'error' && current ? out('ready', 'Making your video.') : out(v.engine, v.text);
  }

  // ---------- one video ----------
  const sleep = (ms, signal) => new Promise((res, rej) => {
    if (signal && signal.aborted) return rej(stopped());
    const end = () => { clearTimeout(t); rej(stopped()); };
    const t = setTimeout(() => { if (signal) signal.removeEventListener('abort', end); res(); }, ms);
    if (signal) signal.addEventListener('abort', end, { once: true });
  });
  const orStop = (promise, signal) => new Promise((res, rej) => {
    if (signal.aborted) { promise.catch(() => {}); return rej(stopped()); }
    const end = () => rej(stopped());
    signal.addEventListener('abort', end, { once: true });
    promise.then(res, rej).finally(() => signal.removeEventListener('abort', end));
  });

  async function startEngine(signal) {
    if (!(await isUp())) { starting = true; emit(); }
    try { await orStop(Promise.resolve(ensureEngine()), signal); } catch (e) {
      if (e.stopped) throw e;
      throw Object.assign(fault('engine', e.message), { plain: /not on this PC/i.test(e.message) ? 'The video maker is not on this computer yet. Set it up in Settings, then try again.' : /^Another program is using/.test(e.message) ? 'Another program is in the way of the video maker. Close other programs, then try again.' : 'The video maker did not start. Close other programs, then try again.' });
    } finally { if (starting) { starting = false; emit(); } }
    const why = await cannotRun();
    if (why) throw Object.assign(fault('setup', why), { plain: why });
    let v = await readSetup(true);
    for (let i = 0; v.engine === 'error' && i < 5; i++) { await sleep(retryMs, signal); v = await readSetup(true); }
    if (v.engine !== 'ready') throw Object.assign(fault('setup', v.text), { plain: v.text });
  }

  async function sendPicture(file, signal) {
    let data;
    try { data = await fs.promises.readFile(file); } catch { throw Object.assign(fault('invalid_media', 'picture missing'), { plain: 'The picture is not there any more. Pick it again.' }); }
    if (data.length > PICTURE_MAX) throw fault('too_large');
    const form = new FormData();
    form.append('file', new Blob([data]), 'picture' + path.extname(file).toLowerCase()); // the person's file name stays here
    const r = await api('POST', '/media', { form, signal, ms: 60000 });
    if (!r.file) throw fault('invalid_media', 'no name for the uploaded picture');
    return r.file;
  }

  /** Send the job. When the reply is lost the same key is used again, so it can never become two videos. */
  async function submit(body, key, signal) {
    for (let i = 0; ; i++) {
      try { const r = await api('POST', '/jobs', { body, key, signal, ms: 60000 }); return r.job; } catch (e) {
        if (e.stopped || i >= 4 || !['unreachable', 'capabilities_computing', 'busy'].includes(e.code)) throw e;
        await sleep(retryMs * (i + 1), signal);
      }
    }
  }

  async function follow(job, signal) {
    let seen = {}, heard = now(), moved = now(), mark = '';
    for (;;) {
      let v = null;
      try { v = await api('GET', '/jobs/' + job.remote, { signal }); heard = now(); } catch (e) {
        if (e.stopped) throw e;
        if (e.code !== 'unreachable') throw e;
        if (now() - heard > lostMs) throw e; // it can be deaf for a while during a heavy render
      }
      if (v) {
        if (REMOTE_ENDED.has(v.status)) return v;
        const p = C.readProgress(v, seen); seen = p.seen;
        const m = JSON.stringify(v.progress || v.status);
        if (m !== mark || v.status === 'waiting') { mark = m; moved = now(); }
        if (now() - moved > stallMs) { await stopRemote(job); throw fault('timeout', 'no progress'); }
        set(job, { stage: p.stage, percent: p.percent == null ? job.percent : Math.max(job.percent || 0, p.percent), eta: p.eta });
      }
      await sleep(pollMs, signal);
    }
  }

  /** Tell FreeVideo to stop, and wait until it has, so the next video does not start beside it. */
  async function stopRemote(job) {
    if (!job.remote) return;
    const until = now() + settleMs;
    let told = false;
    while (now() < until) {
      try {
        const v = await api(told ? 'GET' : 'POST', '/jobs/' + job.remote + (told ? '' : '/cancel'), told ? {} : { body: {} });
        told = true;
        if (REMOTE_ENDED.has((v.job || v).status)) return;
      } catch (e) { if (e.code !== 'unreachable') { log('warn', 'stop was refused', { code: e.code, detail: e.message }); return; } }
      await sleep(pollMs);
    }
    log('warn', 'FreeVideo had not stopped yet', { job: job.id });
  }

  /** The finished MP4: fetched next to where it will live, checked, then given a name nobody has yet. */
  async function collect(job, view, signal) {
    const video = view.result && view.result.video, url = video && video.url;
    if (typeof url !== 'string' || !url.startsWith(API + '/')) throw fault('invalid_output', 'the job has no video address');
    fs.mkdirSync(outDir, { recursive: true });
    const part = path.join(outDir, `.easy-${job.id}.part.mp4`);
    try {
      const r = await send('GET', url.slice(API.length), { signal, ms: 10 * 60000 });
      if (!r.ok || !r.body) throw fault('invalid_output', 'HTTP ' + r.status);
      try { await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(part)); } catch (e) { if (signal.aborted) throw stopped(); throw fault(e.code === 'ENOSPC' ? 'storage_unavailable' : 'invalid_output', e.message); }
      const p = await run(ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', part], { timeout: 30000 });
      const facts = p.code === 0 ? C.readProbe(p.out) : null, wrong = C.checkVideo(facts, job);
      if (wrong) throw fault('invalid_output', wrong);
      if (signal.aborted) throw stopped();
      const stem = C.fileStem(job.prompt);
      for (let i = 1; i < 10000; i++) {
        const file = path.join(outDir, `${stem}${i > 1 ? ` (${i})` : ''}.mp4`);
        try { fs.linkSync(part, file); return { file, facts }; } catch (e) {
          if (e.code === 'EEXIST') continue;
          // A drive that has no links: copy, still refusing to replace anything.
          try { fs.copyFileSync(part, file, fs.constants.COPYFILE_EXCL); return { file, facts }; } catch (e2) { if (e2.code === 'EEXIST') continue; throw fault('storage_unavailable', e2.message); }
        }
      }
      throw fault('storage_unavailable', 'no free name');
    } catch (e) {
      if (e.code === 'EACCES' || e.code === 'EPERM' || e.code === 'ENOSPC') throw fault('storage_unavailable', e.message);
      throw e;
    } finally { fs.rmSync(part, { force: true }); }
  }

  /** After LimeSauce was closed: did FreeVideo keep going, or even finish? Then that one is used. */
  async function pickUp(job, signal) {
    if (!job.remote) return null;
    try { const v = await api('GET', '/jobs/' + job.remote, { signal }); if (v.status === 'succeeded' || !REMOTE_ENDED.has(v.status)) return v; } catch (e) { if (e.stopped) throw e; }
    return null;
  }

  async function make(job) {
    const ac = new AbortController(), signal = ac.signal;
    current = job; job._ac = ac; clearTimeout(unloadTimer);
    const began = now();
    let release = () => {}, unclaim = () => {}, letGo = () => {};
    set(job, { status: 'running', stage: 'Getting ready', percent: null, eta: null, error: undefined, startedAt: new Date(began).toISOString() });
    try {
      // The queue looks again only every few seconds, so Cancel does not wait for it. A slot that still comes is given straight back.
      const slot = Promise.resolve(acquire({ owner: 'easy-video:' + job.id, label: 'Easy video', signal, onWait: (w) => { if (!signal.aborted) set(job, { stage: C.waitText(w) }); } }));
      slot.then((r) => { if (signal.aborted) r(); }, () => {});
      release = await orStop(slot, signal);
      if (signal.aborted) throw stopped();
      unclaim = claimCard();
      await orStop(freeCard({ signal, step: (t) => set(job, { stage: C.readyText(t) }) }), signal);
      set(job, { stage: 'Starting the video maker' });
      await startEngine(signal);
      letGo = keepCardFree();
      const kept = job._resume ? await pickUp(job, signal) : null;
      if (!kept) {
        set(job, { stage: job.picture ? 'Reading your picture' : 'Getting ready' });
        const first = job.picture ? await sendPicture(job.picture, signal) : null;
        // From here a stop has to reach FreeVideo too, so the send itself is not cut off half way.
        const sent = await submit(C.jobBody(job, { first }), 'limesauce-' + job.id + '-' + crypto.randomBytes(4).toString('hex'), null);
        set(job, { remote: sent.id });
      }
      job._sent = true;
      const view = await follow(job, signal);
      if (view.status === 'cancelled') throw stopped();
      if (view.status !== 'succeeded') { const e = view.error || {}; throw fault(C.errorCode(e) || view.status, `${e.message || ''} ${e.error_en || ''} report ${e.report_id || 'none'}`); }
      set(job, { stage: 'Saving your video', percent: 99, eta: null });
      const { file, facts } = await collect(job, view, signal);
      if (assets && assets.add) { try { assets.add(file, { origin: 'Mission Control', title: path.basename(file, '.mp4'), source: { tool: 'Easy video', jobId: job.id } }); } catch (e) { log('warn', 'the Library did not take the video', { error: e.message }); } }
      if (!facts.sound) log('warn', 'the video has no sound', { job: job.id });
      set(job, { status: 'done', stage: '', percent: 100, eta: null, file, width: facts.width, height: facts.height, length: facts.seconds, sound: facts.sound, took: Math.round((now() - began) / 1000), endedAt: new Date(now()).toISOString() });
      log('info', 'video ready', { job: job.id, took: job.took, seconds: facts.seconds });
    } catch (e) {
      if (closing) return; // the row is marked by shutdown()
      if (signal.aborted) await stopRemote(job).catch(() => {});
      if (e.stopped || signal.aborted) set(job, { status: 'cancelled', stage: '', percent: null, eta: null, endedAt: new Date(now()).toISOString() });
      else {
        log('error', 'the video failed', { job: job.id, code: e.code || '', detail: String(e.message || '').slice(0, 800) });
        set(job, { status: 'failed', stage: '', percent: null, eta: null, error: e.plain || C.plainError(e.code), endedAt: new Date(now()).toISOString() });
      }
    } finally {
      job._ac = null; job._sent = false; job._resume = false; current = null;
      if (closing) letGo();
      else {
        // The video model stays loaded for the next video. When nothing follows, the card is given back.
        if (!jobs.some((j) => j.status === 'queued')) {
          if (othersWaiting()) await unload(); else { unloadTimer = setTimeout(unload, keepLoadedMs); if (unloadTimer.unref) unloadTimer.unref(); }
        }
        letGo(); unclaim(); release(); setImmediate(pump);
      }
    }
  }
  async function unload() { clearTimeout(unloadTimer); if (current) return; try { if (await isUp()) await api('POST', '/gpu/release', { body: {} }); } catch { /* it lets go by itself when another program needs the card */ } }

  function pump() { if (current || closing) return; const next = jobs.find((j) => j.status === 'queued'); if (next) void make(next); }

  // ---------- what the page can ask ----------
  const waitingStage = () => (current || jobs.some((j) => j.status === 'queued') ? 'Waiting for its turn' : 'Getting ready');
  function start(input) {
    load();
    const r = C.readRequest(input);
    if (!r.ok) return r;
    if (!installed()) return { ok: false, error: 'The video maker is not on this computer yet.' };
    if (r.request.picture) { let s = null; try { s = fs.statSync(r.request.picture); } catch { s = null; } if (!s || !s.isFile()) return { ok: false, error: 'That picture is not there any more. Pick it again.' }; if (s.size > PICTURE_MAX) return { ok: false, error: C.plainError('too_large') }; }
    const job = { id: crypto.randomBytes(6).toString('hex'), status: 'queued', stage: waitingStage(), percent: null, eta: null, ...r.request, createdAt: new Date(now()).toISOString() };
    jobs.push(job);
    const old = jobs.filter((j) => ENDED.has(j.status));
    for (const j of old.slice(0, Math.max(0, jobs.length - MAX_ROWS))) jobs.splice(jobs.indexOf(j), 1);
    save(); emit(); setImmediate(pump);
    return { ok: true, id: job.id };
  }
  function cancel(id) {
    const j = find(id);
    if (!j) return { ok: false, error: 'That video is not in the list any more.' };
    if (j.status === 'queued') { set(j, { status: 'cancelled', stage: '', endedAt: new Date(now()).toISOString() }); return { ok: true }; }
    if (j.status !== 'running') return { ok: false, error: 'That video is not being made right now.' };
    set(j, { stage: 'Stopping', eta: null });
    if (j._ac) j._ac.abort();
    return { ok: true };
  }
  function retry(id) {
    const j = find(id);
    if (!j) return { ok: false, error: 'That video is not in the list any more.' };
    if (!['failed', 'cancelled'].includes(j.status)) return { ok: false, error: j.status === 'done' ? 'This video is already made.' : 'This video is already on its way.' };
    // Only a video that was cut off by closing LimeSauce may still be going, or be ready, inside FreeVideo.
    j._resume = j.error === CLOSED && !!j.remote;
    const stage = waitingStage();
    jobs.splice(jobs.indexOf(j), 1); jobs.push(j);
    for (const k of ['error', 'startedAt', 'endedAt', 'took', ...(j._resume ? [] : ['remote'])]) delete j[k];
    set(j, { status: 'queued', stage, percent: null, eta: null });
    setImmediate(pump);
    return { ok: true, id: j.id };
  }
  function remove(id) {
    const j = find(id);
    if (!j) return { ok: true };
    if (j.status === 'running') return { ok: false, error: 'Stop this video first.' };
    jobs.splice(jobs.indexOf(j), 1); save(); emit();
    return { ok: true };
  }
  /** A finished video's file, only while it is still there. Open and Show in folder go through this. */
  function outputOf(id) { const j = find(id); return j && j.status === 'done' && j.file && fs.existsSync(j.file) ? j.file : null; }

  function shutdown() {
    if (closing) return;
    closing = true; clearTimeout(unloadTimer);
    if (!loaded) return;
    let cut = false;
    for (const j of jobs) if (!ENDED.has(j.status)) { Object.assign(j, { status: 'failed', error: CLOSED, stage: '', percent: null, eta: null }); cut = true; }
    if (cut) save();
    if (current && current._ac) current._ac.abort();
  }

  return { outDir, status, start, cancel, retry, remove, outputOf, list, shutdown, onChange(cb) { listeners.add(cb); return () => listeners.delete(cb); } };
}

module.exports = { createEasyVideo, freeVideoHome, API, CLOSED };
