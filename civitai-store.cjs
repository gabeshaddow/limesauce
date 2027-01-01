'use strict';
// Civitai inside LimeSauce: search the public catalog and download a model version straight into the model
// library. The repo never ships model weights; this is where they come from. A finished download is checked
// against Civitai's own SHA256, hash-indexed, written to the model cache with its Civitai details, and its
// preview images are fetched at once, so it shows in Models and the Create picker with its real example.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const API = 'https://civitai.com/api/v1';
// Photo and video model types LimeSauce can load. LoCon and DoRA are LoRA variants.
const TYPES = ['Checkpoint', 'LORA', 'LoCon', 'DoRA'];
const SORTS = ['Highest Rated', 'Most Downloaded', 'Newest'];
const PERIODS = ['AllTime', 'Year', 'Month', 'Week', 'Day'];
// Whether a model runs here is the Studio's own rule, so a card never promises what the Studio then refuses.
const { publishedDate } = require('./civitai-cache.cjs');
const { checkpointFit, inferBaseFromName, kinOf, NO_RUNNER, videoEngineFor, WAN22_NAME_RE } = require('./local-models/routing.cjs');
const STARTERS = path.join(__dirname, 'config', 'starter-models.json');

const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const safeName = n => String(n || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+/, '').slice(0, 180);
/** Creators reuse file names. A second model with the same name is kept as name-<version id>. */
const ownName = (name, versionId) => { const e = path.extname(name); return `${path.basename(name, e)}-${versionId}${e}`; };

/** A small still for a Civitai media URL: images at 450 px, videos as a still frame. */
function thumbUrl(url, type) {
  if (typeof url !== 'string' || !/^https:\/\/image\.civitai\.com\//.test(url)) return null;
  const parts = url.split('/');
  if (parts.length < 6) return null;
  parts[parts.length - 2] = type === 'video' ? 'anim=false,transcode=true,width=450' : 'width=450';
  if (type === 'video') parts[parts.length - 1] = parts[parts.length - 1].replace(/\.[a-z0-9]+$/i, '.jpeg');
  return parts.join('/');
}

/** The file to download for a version: the primary SafeTensor, else any SafeTensor, else the primary, and then only when
 *  Civitai's own scans found nothing. The older formats can carry a program. */
function pickFile(files) {
  const list = (files || []).filter(f => f && f.type === 'Model' || f && f.type === undefined);
  const st = f => (f.metadata && f.metadata.format) === 'SafeTensor' || /\.safetensors$/i.test(f.name || '');
  return list.find(f => f.primary && st(f)) || list.find(st) || list.filter(f => f.pickleScanResult === 'Success' && f.virusScanResult === 'Success').sort((a, b) => !!b.primary - !!a.primary)[0] || null;
}

/**
 * The creator's Civitai license terms as plain sentences, shown before a download.
 * Civitai sends allowCommercialUse as a list (Image, RentCivit, Rent, Sell) or one string, plus
 * allowNoCredit and allowDerivatives. No fields at all means Civitai did not say.
 */
function licenseLines(m) {
  const raw = m && m.allowCommercialUse;
  if (raw === undefined && (!m || (m.allowNoCredit === undefined && m.allowDerivatives === undefined))) return ['Civitai does not list license terms for this model. Check its page before using it for money.'];
  const c = new Set((Array.isArray(raw) ? raw : [raw]).filter(Boolean).map(String));
  const out = [];
  if (c.has('Sell')) out.push('You may sell this model and what you make with it.');
  else if (c.has('Image')) out.push('You may sell images and videos you make. You may not sell the model.');
  else out.push('No commercial use: personal use only.');
  if (m.allowNoCredit === false) out.push('Credit the creator if you share the model or a merge of it.');
  if (m.allowDerivatives === false) out.push('Do not share merges or retrains of it.');
  return out;
}

const gb = (b) => (b / 1073741824 >= 10 ? Math.round(b / 1073741824) : (b / 1073741824).toFixed(1)) + ' GB';
const RESERVE = 1024 * 1024 * 1024; // keep 1 GB free on the model drive

/** Free bytes on the drive that holds dir (or its nearest existing parent). null when the OS does not say. */
function freeBytes(dir, statfs = fs.statfsSync) {
  let d = path.resolve(dir);
  for (let i = 0; i < 40; i++) {
    try { const s = statfs(d); return Number(s.bavail) * Number(s.bsize); } catch { const up = path.dirname(d); if (up === d) break; d = up; }
  }
  return null;
}

/** Plain record for the renderer. `installedBases` lets a LoRA say whether a matching checkpoint is here. */
function mapModel(m, installed = { bases: new Set(), files: new Set() }) {
  const versions = (m.modelVersions || []).slice(0, 6).map(v => {
    const f = pickFile(v.files);
    const isCkpt = m.type === 'Checkpoint';
    const fit = isCkpt ? checkpointFit(v.baseModel, f ? safeName(f.name) : undefined, installed.files) : null;
    // A Wan 2.2 add-on fits the photo to video model by name, but that model runs only with its own two.
    const names = { name: f ? safeName(f.name) : '', base: v.baseModel || '', action: 'lora-load' };
    const dead = !isCkpt && (WAN22_NAME_RE.test(names.name) || WAN22_NAME_RE.test(names.base)) && !videoEngineFor(names);
    const runs = isCkpt ? fit.runs : !dead && kinOf(v.baseModel).some(b => installed.bases.has(norm(b)));
    const local = f ? safeName(f.name).toLowerCase() : '', sha = String(f && f.hashes && f.hashes.SHA256 || '').toLowerCase();
    const known = installed.hashes && installed.hashes.get(local); // checksums of the local files with this name
    const localFile = !f ? '' : installed.files.has(ownName(local, v.id)) ? ownName(safeName(f.name), v.id) : installed.files.has(local) && (!sha || !known || known.has(sha)) ? safeName(f.name) : '';
    const why = runs ? '' : isCkpt ? fit.why : dead ? NO_RUNNER : `Works with ${v.baseModel || 'another kind of'} models. You do not have one yet.`;
    return {
      id: v.id, name: v.name, baseModel: v.baseModel || '', trainedWords: (v.trainedWords || []).slice(0, 12),
      publishedAt: publishedDate(v),
      earlyAccess: !!(v.availability && v.availability !== 'Public'),
      file: f ? { name: f.name, sizeMB: Math.round((f.sizeKB || 0) / 1024), sha256: String(f.hashes && f.hashes.SHA256 || '').toLowerCase(), format: f.metadata && f.metadata.format || '' } : null,
      installed: !!localFile, localFile,
      runsHere: runs, why,
      images: (v.images || []).slice(0, 6).map(im => ({ thumb: thumbUrl(im.url, im.type), type: im.type, adult: Number(im.nsfwLevel) >= 4, width: im.width, height: im.height })).filter(im => im.thumb),
    };
  });
  return {
    id: m.id, name: m.name, type: m.type, creator: m.creator && m.creator.username || '',
    url: `https://civitai.com/models/${m.id}`, downloads: m.stats && m.stats.downloadCount || 0, likes: m.stats && m.stats.thumbsUpCount || 0,
    tags: (m.tags || []).slice(0, 6), nsfw: !!m.nsfw, versions, license: licenseLines(m),
  };
}

function searchUrl(o = {}) {
  const q = new URLSearchParams({ limit: String(Math.min(40, Math.max(1, Number(o.limit) || 24))), nsfw: o.sfw ? 'false' : 'true' });
  const types = (Array.isArray(o.types) ? o.types : o.type ? [o.type] : ['Checkpoint', 'LORA']).filter(t => TYPES.includes(t));
  for (const t of types) q.append('types', t);
  if (o.query) q.set('query', String(o.query).slice(0, 120));
  // `fits`: add-ons for this base and for every base whose add-ons run on it too.
  for (const b of o.base ? (o.fits ? kinOf(o.base) : [o.base]) : []) q.append('baseModels', String(b).slice(0, 60));
  if (o.tag) q.set('tag', String(o.tag).slice(0, 40));
  q.set('sort', SORTS.includes(o.sort) ? o.sort : 'Most Downloaded');
  if (PERIODS.includes(o.period)) q.set('period', o.period);
  if (o.cursor) q.set('cursor', String(o.cursor).slice(0, 200));
  return `${API}/models?${q}`;
}

/** Trouble with the drive, not the connection: trying again would not help. */
const DISK = new Set(['ENOSPC', 'EISDIR', 'EPERM', 'EACCES', 'EROFS', 'EIO', 'EBUSY', 'ENOENT', 'ENOTDIR']);

function createCivitaiStore({ modelsRoot, browserDir, catalog = () => [], onChanged = () => {}, getKey = () => '', enrich = null, fetchImpl = globalThis.fetch, statfs = fs.statfsSync, retryMs = 3000 }) {
  const jobs = new Map();
  const indexFile = path.join(browserDir, 'sha256-index.json');
  const installed = () => {
    const bases = new Set(), files = new Set();
    for (const it of catalog() || []) {
      files.add(String(it.name || '').toLowerCase());
      if (it.action === 'generate' || it.action === 'load') { bases.add(norm(it.base)); bases.add(norm(inferBaseFromName(it.name))); }
    }
    bases.delete('');
    try { for (const n of fs.readdirSync(modelsRoot)) files.add(n.toLowerCase()); } catch {}
    const hashes = new Map();
    for (const [file, e] of Object.entries(readJson(indexFile, {}))) { const sha = e && hashIn(e, file); if (sha) { const n = path.basename(file).toLowerCase(); hashes.set(n, (hashes.get(n) || new Set()).add(sha)); } }
    return { bases, files, hashes };
  };
  /** The checksum in an index entry, only while the file is still the one that was hashed. */
  function hashIn(e, file) { try { const st = fs.statSync(file); return st.size === e.size && Math.round(st.mtimeMs) === Math.round(e.mtimeMs) ? String(e.sha256 || '').toLowerCase() : ''; } catch { return ''; } }
  async function hashOf(file, signal) {
    const e = readJson(indexFile, {})[path.resolve(file).toLowerCase()], known = e && hashIn(e, file);
    if (known) return known;
    const hash = crypto.createHash('sha256');
    await pipeline(fs.createReadStream(file), hash, { signal });
    const sha = hash.digest('hex');
    remember(file, sha);
    return sha;
  }
  /** Where this version goes, and whether it is already there. A file of that name with other weights is never touched. */
  async function place(name, versionId, sha, signal) {
    const dest = path.join(modelsRoot, name), own = path.join(modelsRoot, ownName(name, versionId));
    if (fs.existsSync(own)) return { dest: own, have: true };
    if (!fs.existsSync(dest)) return { dest, have: false };
    if (!sha || await hashOf(dest, signal) === sha) return { dest, have: true };
    return { dest: own, have: false };
  }
  const authHeaders = () => { const k = String(getKey() || '').trim(); return k ? { Authorization: `Bearer ${k}` } : {}; };

  async function search(o = {}) {
    const r = await fetchImpl(searchUrl(o), { headers: { Accept: 'application/json', ...authHeaders() }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) return { ok: false, error: `Civitai answered ${r.status}. Try again in a moment.` };
    const j = await r.json();
    const have = installed();
    return { ok: true, items: (j.items || []).map(m => mapModel(m, have)), nextCursor: j.metadata && j.metadata.nextCursor || null };
  }

  /** The few first models offered to someone who has none, with today's size, licence and pictures from Civitai. */
  async function starters() {
    const list = (readJson(STARTERS, {}).models || []);
    const q = new URLSearchParams({ nsfw: 'true', limit: String(list.length) });
    for (const s of list) q.append('ids', String(s.modelId));
    const r = await fetchImpl(`${API}/models?${q}`, { headers: { Accept: 'application/json', ...authHeaders() }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) return { ok: false, error: `Civitai answered ${r.status}. Try again in a moment.` };
    const j = await r.json(), have = installed();
    const items = list.map(s => {
      const m = (j.items || []).find(x => x.id === s.modelId);
      const versions = m && (m.modelVersions || []).filter(v => v.id === s.versionId);
      return versions && versions.length ? { ...mapModel({ ...m, modelVersions: versions }, have), name: s.name, good: s.good, first: !!s.first } : null;
    });
    return { ok: true, items: items.filter(m => m && m.versions[0].file && m.versions[0].runsHere) };
  }

  async function versionInfo(versionId) {
    const r = await fetchImpl(`${API}/model-versions/${Number(versionId)}`, { headers: { Accept: 'application/json', ...authHeaders() }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw Object.assign(new Error(`Civitai could not find that version (${r.status}).`), { status: r.status });
    return r.json();
  }

  function writeJson(file, data) { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(data, null, 1)); fs.renameSync(tmp, file); }
  function readJson(file, d) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return d; } }

  function remember(file, sha) {
    const st = fs.statSync(file), index = readJson(indexFile, {});
    fs.mkdirSync(browserDir, { recursive: true });
    index[path.resolve(file).toLowerCase()] = { file: path.basename(file), size: st.size, mtimeMs: Math.round(st.mtimeMs), sha256: sha, hashedAt: new Date().toISOString() };
    writeJson(indexFile, index);
  }

  /** Record the finished file so the catalog knows its base, kind and hash before any preview arrives. */
  function register(dest, sha, v, m) {
    const st = fs.statSync(dest), name = path.basename(dest);
    const cacheFile = path.join(browserDir, 'cache.json');
    remember(dest, sha);
    const cache = readJson(cacheFile, {});
    const isLora = m.type !== 'Checkpoint';
    cache[name] = { ...(cache[name] || {}), file: name, size: st.size, kind: isLora ? 'LoRA' : 'Checkpoint / base model', title_local: m.name || name, sha256: sha, preview_dir: `previews/${sha}`,
      civitai: { model_name: m.name, version_name: v.name, type: m.type, base: v.baseModel, published_at: publishedDate(v) || undefined, trained_words: v.trainedWords || [], url: `https://civitai.com/models/${m.id}?modelVersionId=${v.id}`, creator: m.creator && m.creator.username || '', tags: (m.tags || []).slice(0, 8), images: [] },
      downloaded_from: 'civitai', downloaded_at: new Date().toISOString() };
    writeJson(cacheFile, cache);
  }

  async function run(job) {
    const { versionId } = job;
    let part = null, keep = false; // this job's own unfinished file; kept when the next try can go on from it
    try {
      const v = await versionInfo(versionId);
      const m = { id: v.modelId, name: v.model && v.model.name || '', type: v.model && v.model.type || 'Checkpoint', creator: v.model && v.model.creator, tags: v.model && v.model.tags };
      if (!TYPES.includes(m.type)) throw new Error(`${m.type} files are not photo or video models LimeSauce can load.`);
      const f = pickFile(v.files);
      if (!f && (v.files || []).length) throw new Error('This model only comes in an older file type that can carry a program, and Civitai has not cleared it. Pick another version.');
      if (!f || !f.downloadUrl) throw new Error('That version has no model file to download.');
      const want = String(f.hashes && f.hashes.SHA256 || '').toLowerCase();
      const name = safeName(f.name);
      if (!/\.(safetensors|ckpt|pt|bin)$/i.test(name)) throw new Error('That file is not a model weight file.');
      Object.assign(job, { name, model: m.name, version: v.name, base: v.baseModel, total: Math.round((f.sizeKB || 0) * 1024) });
      const have = (dest) => { Object.assign(job, { name: path.basename(dest), state: 'done', note: 'Already in your library.', progress: 1 }); onChanged(); };
      let to = await place(name, versionId, want, job.abort.signal);
      if (to.have) return have(to.dest);
      const free = freeBytes(modelsRoot, statfs);
      if (free !== null && job.total + RESERVE > free) throw new Error(`Not enough free space: this needs ${gb(job.total)} and the model drive has ${gb(free)} free. Free some space or pick another model library folder in Settings.`);
      fs.mkdirSync(modelsRoot, { recursive: true });
      job.state = 'downloading';
      part = path.join(modelsRoot, `${name}.${versionId}.part`);
      // What came in before the connection dropped is used again. Only with a checksum, which proves the whole file at the end.
      let hash, got = 0, lastTick = 0;
      for (let again = 0; ; again++) {
        try { await fetchRest(); break; } catch (e) {
          if (!want || job.abort.signal.aborted || !e || e.fatal || DISK.has(e.code)) throw e;
          if (again < 4) { await new Promise((ok) => setTimeout(ok, retryMs * (again + 1))); continue; }
          keep = true; throw new Error(`The connection dropped${got ? ` after ${gb(got)}` : ''}. Try again and it goes on from there.`);
        }
      }
      async function fetchRest() {
      const stop = (m) => Object.assign(new Error(m), { fatal: true });
      hash = crypto.createHash('sha256'); got = 0; lastTick = 0;
      if (want && fs.existsSync(part)) { const size = fs.statSync(part).size; if (job.total && size < job.total * 1.02) { for await (const c of fs.createReadStream(part)) { hash.update(c); if (job.abort.signal.aborted) throw new Error('Cancelled.'); } got = size; } }
      const r = await fetchImpl(f.downloadUrl, { headers: { ...authHeaders(), ...(got ? { Range: `bytes=${got}-` } : {}) }, redirect: 'follow', signal: job.abort.signal });
      if (got && r.status === 416) { fs.rmSync(part, { force: true }); throw new Error('start over'); }
      if (got && r.status !== 206) { hash = crypto.createHash('sha256'); got = 0; }
      const before = got, began = Date.now();
      if (r.status === 401 || r.status === 403) throw stop('Civitai wants you signed in for this one. Add your Civitai API key above, then try again.');
      if (!r.ok || !r.body) throw Object.assign(new Error(`Civitai answered ${r.status} for the download.`), { fatal: r.status < 500 && r.status !== 429 });
      if (/text\/html/i.test(r.headers.get('content-type') || '')) throw stop('Civitai sent a web page instead of the file. Add your Civitai API key above, then try again.');
      const len = Number(r.headers.get('content-length')); if (len) job.total = before + len;
      const count = new Transform({ transform(chunk, enc, cb) {
        hash.update(chunk); got += chunk.length;
        job.received = got; job.progress = job.total ? Math.min(0.999, got / job.total) : 0;
        const now = Date.now(); if (now - lastTick > 500) { lastTick = now; job.speed = (got - before) / Math.max(1, (now - began) / 1000); }
        cb(null, chunk);
      } });
      // pipeline closes the file and reports a full or unplugged drive as a normal error.
      await pipeline(Readable.fromWeb(r.body), count, fs.createWriteStream(part, { flags: before ? 'a' : 'w' }), { signal: job.abort.signal });
      }
      const sha = hash.digest('hex');
      if (want && sha !== want) throw new Error('The download did not match Civitai\'s checksum, so it was thrown away. Try again.');
      // Another download may have taken the name meanwhile: look again, and once more right before the move.
      do { to = await place(name, versionId, sha, job.abort.signal); } while (!to.have && fs.existsSync(to.dest));
      if (to.have) { fs.rmSync(part, { force: true }); return have(to.dest); }
      const dest = to.dest;
      fs.renameSync(part, dest);
      job.name = path.basename(dest);
      register(dest, sha, v, m);
      job.state = 'previews'; job.progress = 1; onChanged();
      if (enrich) { try { const meta = await enrich({ file: dest, sha256: sha }); job.previews = (meta && meta.items || []).length; } catch (e) { job.note = 'Downloaded. The preview could not be fetched yet: ' + (e.message || e); } }
      job.state = 'done'; onChanged();
    } catch (e) {
      if (part && !keep) try { fs.rmSync(part, { force: true }); } catch {}
      job.state = job.abort.signal.aborted ? 'cancelled' : 'error';
      job.error = job.state === 'cancelled' ? 'Cancelled.' : e && e.code === 'ENOSPC' ? 'The model drive is full. Free some space, then try again.' : String(e && e.message || e);
    } finally { job.endedAt = Date.now(); }
  }

  function download({ versionId } = {}) {
    const id = Number(versionId);
    if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, error: 'Pick a model version to download.' };
    for (const j of jobs.values()) if (j.versionId === id && ['queued', 'downloading', 'previews'].includes(j.state)) return { ok: true, job: view(j) };
    const job = { id: 'civ-' + id + '-' + Date.now(), versionId: id, state: 'queued', progress: 0, received: 0, total: 0, startedAt: Date.now(), abort: new AbortController() };
    jobs.set(job.id, job);
    void run(job);
    return { ok: true, job: view(job) };
  }
  /** Where downloads go and how much room is left, for the plan shown before a download. */
  function space() { const free = freeBytes(modelsRoot, statfs); return { ok: true, root: modelsRoot, freeMB: free === null ? null : Math.floor(free / 1048576), reserveMB: RESERVE / 1048576 }; }
  function cancel(jobId) { const j = jobs.get(jobId); if (!j) return { ok: false, error: 'No such download.' }; j.abort.abort(); return { ok: true }; }
  const view = j => { const { abort, ...rest } = j; return rest; };
  function list() { return [...jobs.values()].sort((a, b) => b.startedAt - a.startedAt).slice(0, 30).map(view); }

  /** This exact file on Civitai, found by its checksum. Null when Civitai does not know it. */
  async function lookup(sha) {
    const r = await fetchImpl(`${API}/model-versions/by-hash/${sha}`, { headers: { Accept: 'application/json', ...authHeaders() }, signal: AbortSignal.timeout(20000) });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`Civitai answered ${r.status}.`);
    const v = await r.json();
    return v && v.id ? v : null;
  }
  /** What model-inbox.cjs needs to take in a file that was downloaded outside the app, by the same rules as above. */
  const intake = { place, hashOf, register, remember, lookup, enrich, onChanged, freeBytes: (dir) => freeBytes(dir, statfs) };

  return { search, starters, download, cancel, list, space, intake, TYPES, SORTS, PERIODS };
}

module.exports = { createCivitaiStore, licenseLines, freeBytes, mapModel, pickFile, thumbUrl, searchUrl };
