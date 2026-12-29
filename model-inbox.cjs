'use strict';
// Models a person downloaded in their own browser. A file from civitai.com lands in the Downloads folder, where
// the Studio never looks. This finds finished model files there and, on a click, brings one in: it is checked,
// moved to the model library, looked up on Civitai by its checksum (kind, base model, trigger words, picture) and
// shows up like a model that was downloaded inside LimeSauce. Nothing moves without that click, and a file is only
// taken out of Downloads once its copy in the library has been read back and matches.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

// Only .safetensors is offered: the older .ckpt and .pt files can run code when they are opened.
const MODEL_FILE = /\.safetensors$/i;
const HEADER_MAX = 16 * 1024 * 1024; // real ones are a few MB at most
const RESERVE = 1024 * 1024 * 1024; // keep 1 GB free on the model drive
const STILL_LOADING = ['.aria2', '.part', '.crdownload']; // left next to a file by a download that is not over
const TYPES = { Checkpoint: 'model', LORA: 'style', LoCon: 'style', DoRA: 'style' };
const gb = (b) => (b / 1073741824).toFixed(1) + ' GB';

/** Reads only the list at the start of a .safetensors file. Null when it is not one, or not all of it is there yet. */
function readHeader(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size, head = Buffer.alloc(8);
    if (fs.readSync(fd, head, 0, 8, 0) !== 8) return null;
    const n = Number(head.readBigUInt64LE(0));
    if (!(n > 1 && n <= HEADER_MAX && n + 8 <= size)) return null;
    const buf = Buffer.alloc(n);
    if (fs.readSync(fd, buf, 0, n, 8) !== n) return null;
    const j = JSON.parse(buf.toString('utf8'));
    let end = 0;
    const keys = [];
    for (const [k, v] of Object.entries(j)) {
      if (k === '__metadata__') continue;
      keys.push(k);
      if (v && Array.isArray(v.data_offsets)) end = Math.max(end, Number(v.data_offsets[1]) || 0);
    }
    return keys.length && 8 + n + end === size ? { keys } : null;
  } catch { return null; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
}

/** 'style', 'model', or '' when the file is something else, such as a chat model. */
function kindOf(keys) {
  if (keys.some((k) => /(^|[._])(lora_(up|down|A|B|a|b|unet|te)|lokr_|loha_|hada_|dora_scale)/.test(k))) return 'style';
  // Helper files: a ControlNet, or a network that recognises pictures instead of making them.
  if (keys.some((k) => /^(controlnet_|control_model\.)|(^|\.)controlnet_/.test(k)) || (keys.some((k) => /(^|\.)cls_token$/.test(k)) && keys.some((k) => /attn\.qkv\./.test(k)))) return '';
  if (keys.some((k) => /^model\.diffusion_model\.|^diffusion_model\.|(^|\.)(double_blocks|single_blocks|joint_blocks|transformer_blocks|single_transformer_blocks)\.|^(input|down)_blocks\.|^blocks\.\d+\.(cross_attn|self_attn|attn|ffn|mlp|adaln)/.test(k))) return 'model';
  return '';
}

/** An error whose words are meant for the person. Anything else gets one plain sentence, and its detail goes to the log. */
const plain = (text) => Object.assign(new Error(text), { plain: true });
function sayError(e) {
  if (e && e.plain) return e.message;
  const code = e && e.code;
  if (code === 'ENOSPC') return 'The model drive is full. Your file is still in Downloads.';
  if (code === 'ENOENT') return 'That file is not in Downloads any more.';
  if (['EBUSY', 'EPERM', 'EACCES'].includes(code)) return 'Another program is using this file. Close it, then try again.';
  return 'This file could not be brought in. Try again.';
}
const CHANGED = 'This file changed while it was being checked. Try again.';

function createModelInbox({ dirs = [], modelsRoot, stateFile, place, register, remember, lookup, hashOf = null, enrich = null, onChanged = () => {}, freeBytes = () => null, move = fs.renameSync, now = () => Date.now(), settleMs = 10000, retryMs = 300, log = (...a) => console.warn(...a) }) {
  const jobs = new Map(), seen = new Map(), notYet = new Map();
  let queue = Promise.resolve();
  const mark = (f, st) => `${path.resolve(f).toLowerCase()}|${st.size}|${Math.round(st.mtimeMs)}`;
  /** The page gets this short code, never the folder names in the mark. */
  const idOf = (key) => crypto.createHash('sha256').update(key).digest('hex').slice(0, 24);
  const same = (a, b) => a.size === b.size && a.mtimeMs === b.mtimeMs && a.ino === b.ino;
  const unchanged = (f, st) => { try { return same(fs.lstatSync(f), st); } catch { return false; } };
  const hidden = () => { try { const a = JSON.parse(fs.readFileSync(stateFile, 'utf8')); return Array.isArray(a.hidden) ? a.hidden : []; } catch { return []; } };
  function hide(key) {
    const list = [...hidden().filter((k) => k !== key), key].slice(-300), tmp = stateFile + '.tmp';
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ hidden: list }, null, 1)); fs.renameSync(tmp, stateFile);
  }
  const tryHide = (key) => { try { hide(key); } catch (e) { log('model inbox: the list of hidden files could not be saved', e); } };
  const busy = (f) => [...jobs.values()].some((j) => j.path === f && j.state === 'working');
  const loading = (f, st) => { const age = now() - st.mtimeMs; return (settleMs > 0 && age > -2000 && age < settleMs) || STILL_LOADING.some((x) => fs.existsSync(f + x)); };

  /** Finished model files in Downloads that are not in the library yet. Looks at the top folder only. */
  function scan() {
    const out = [], skip = new Set(hidden()), root = path.resolve(modelsRoot).toLowerCase();
    for (const dir of dirs) {
      if (path.resolve(dir).toLowerCase() === root) continue;
      let names = []; try { names = fs.readdirSync(dir); } catch { continue; }
      for (const name of names) {
        if (!MODEL_FILE.test(name)) continue;
        const file = path.join(dir, name);
        let st; try { st = fs.lstatSync(file); } catch { continue; }
        if (!st.isFile() || busy(file) || loading(file, st)) continue;
        const key = mark(file, st);
        if (skip.has(key)) continue;
        try { if (fs.statSync(path.join(modelsRoot, name)).size === st.size) continue; } catch {}
        // A finished file is read once. One that is not finished is read again when it changes, or after a minute.
        let kind = seen.get(key);
        if (kind === undefined) {
          if (now() - (notYet.get(key) ?? -Infinity) < 60000) continue;
          const h = readHeader(file);
          if (!h) { notYet.set(key, now()); continue; }
          kind = kindOf(h.keys); seen.set(key, kind);
        }
        if (kind) out.push({ id: idOf(key), name, kind, sizeMB: Math.max(1, Math.round(st.size / 1048576)), folder: path.basename(dir) });
      }
    }
    return out;
  }
  function find(id) {
    for (const dir of dirs) {
      let names = []; try { names = fs.readdirSync(dir); } catch { continue; }
      for (const n of names) if (MODEL_FILE.test(n)) { const f = path.join(dir, n); try { const st = fs.lstatSync(f), key = mark(f, st); if (st.isFile() && idOf(key) === id) return { file: f, st, key }; } catch {} }
    }
    return null;
  }
  async function hashFile(file, tick) {
    const h = crypto.createHash('sha256');
    await pipeline(fs.createReadStream(file), async function (src) { for await (const c of src) { h.update(c); tick && tick(c.length); } });
    return h.digest('hex');
  }
  /** The same model in the library under any name: browsers call a second download "ink (1)". */
  async function already(sha, size) {
    let names = []; try { names = fs.readdirSync(modelsRoot); } catch { return ''; }
    for (const n of names) {
      if (!MODEL_FILE.test(n)) continue;
      const f = path.join(modelsRoot, n);
      try { const st = fs.statSync(f); if (st.isFile() && st.size === size && await (hashOf || hashFile)(f) === sha) return f; } catch {}
    }
    return '';
  }
  /** Writes the model's details. The file is already in the library here, so a list that is in use is tried again. */
  async function record(write) {
    for (let i = 0; ; i++) {
      try { write(); return true; } catch (e) { if (i === 3) { log('model inbox: the details could not be saved', e); return false; } }
      await new Promise((r) => setTimeout(r, retryMs));
    }
  }

  async function run(job, st, key) {
    let part = null;
    try {
      const step = (from, span) => { let got = 0; return (n) => { got += n; job.progress = Math.min(from + span, from + span * (got / Math.max(1, st.size))); }; };
      if (!unchanged(job.path, st)) throw plain(fs.existsSync(job.path) ? CHANGED : 'That file is not in Downloads any more.');
      job.step = 'Checking the file';
      const sha = await hashFile(job.path, step(0, 0.3));
      const mine = await already(sha, st.size);
      const have = (f) => { tryHide(key); Object.assign(job, { state: 'done', progress: 1, file: path.basename(f), note: 'You already have this one. The copy in Downloads was left alone.' }); };
      if (mine) return have(mine);
      job.step = 'Looking it up on Civitai';
      let v = null, offline = false;
      try { v = await lookup(sha); } catch { offline = true; }
      const type = v && v.model && v.model.type;
      if (type && !TYPES[type]) throw plain('This one is a helper file, not a model or a style. It stays in your Downloads folder.');
      fs.mkdirSync(modelsRoot, { recursive: true });
      // Finding a free name can take a while, so look again until the name is free right now.
      const spot = async () => { let to; do { to = await place(job.name, v ? v.id : sha.slice(0, 8), sha); } while (!to.have && fs.existsSync(to.dest)); return to; };
      let to = await spot();
      if (to.have) return have(to.dest);
      job.step = 'Moving it in';
      if (!unchanged(job.path, st)) throw plain(fs.existsSync(job.path) ? CHANGED : 'That file is not in Downloads any more.');
      let moved = false;
      try { move(job.path, to.dest); moved = true; } catch (e) { if (e.code !== 'EXDEV') throw e; }
      if (moved && !unchanged(to.dest, st)) {
        // Swapped in the very last moment: what moved is not what was checked, so it goes back.
        if (!fs.existsSync(job.path)) move(to.dest, job.path);
        throw plain(CHANGED);
      }
      if (!moved) {
        const free = freeBytes(modelsRoot);
        if (free !== null && st.size + RESERVE > free) throw plain(`Not enough free space: this needs ${gb(st.size)} and the model drive has ${gb(free)} free.`);
        part = to.dest + '.part';
        const tick = step(0.3, 0.4);
        await pipeline(fs.createReadStream(job.path), new Transform({ transform(c, enc, cb) { tick(c.length); cb(null, c); } }), fs.createWriteStream(part));
        if (await hashFile(part, step(0.7, 0.25)) !== sha) throw plain('The copy did not come out right, so it was thrown away. Your file is still in Downloads. Try again.');
        if (fs.existsSync(to.dest)) { to = await spot(); if (to.have) { fs.rmSync(part, { force: true }); part = null; return have(to.dest); } }
        fs.renameSync(part, to.dest); part = null;
        // Only the file that was checked is taken out of Downloads. Another one under its name stays.
        if (unchanged(job.path, st)) { try { fs.rmSync(job.path); } catch { job.note = 'It is in your library. The copy in Downloads is in use, so you can delete that one yourself.'; tryHide(key); } }
        else if (fs.existsSync(job.path)) job.note = 'It is in your library. The file in Downloads changed meanwhile, so it was left alone.';
      }
      // From here on the model is in the library, whatever else goes wrong.
      job.file = path.basename(to.dest);
      const saved = await record(() => (v
        ? register(to.dest, sha, v, { id: v.modelId, name: v.model && v.model.name || '', type: type || (job.kind === 'style' ? 'LORA' : 'Checkpoint'), creator: v.model && v.model.creator, tags: v.model && v.model.tags })
        : remember(to.dest, sha)));
      if (!saved) job.note = job.note || 'It is in your library, but its details could not be saved.';
      else if (!v) job.note = job.note || (offline ? 'It is in. Civitai did not answer, so its picture and details are missing for now.' : 'It is in. Civitai does not know this file, so we cannot say what it works with.');
      const tell = () => { try { onChanged(); } catch (e) { log('model inbox: the model list could not be refreshed', e); } };
      tell();
      if (v && saved && enrich) { job.step = 'Getting its picture'; try { await enrich({ file: to.dest, sha256: sha }); } catch { job.note = job.note || 'It is in. Its picture could not be fetched yet.'; } }
      Object.assign(job, { state: 'done', progress: 1 });
      tell();
    } catch (e) {
      if (part) try { fs.rmSync(part, { force: true }); } catch {}
      if (!(e && e.plain)) log('model inbox: a file could not be brought in', e);
      Object.assign(job, { state: 'error', error: sayError(e) });
    } finally { job.endedAt = now(); job.step = ''; }
  }
  const view = (j) => { const { path: _p, ...rest } = j; return rest; };
  function bringIn(id) {
    const hit = find(String(id || ''));
    if (!hit) return { ok: false, error: 'That file is not in Downloads any more.' };
    if (busy(hit.file)) return { ok: true };
    const h = readHeader(hit.file), kind = h && kindOf(h.keys);
    if (!kind) return { ok: false, error: 'That file is not a finished picture or video model.' };
    const job = { id: idOf(hit.key), path: hit.file, name: path.basename(hit.file), kind, state: 'working', step: 'Waiting', progress: 0, startedAt: now() };
    jobs.delete(job.id); jobs.set(job.id, job);
    // One at a time: these are files of many GB.
    queue = queue.then(() => run(job, hit.st, hit.key));
    return { ok: true, job: view(job) };
  }
  function notNow(id) { const hit = find(String(id || '')); if (hit) hide(hit.key); return { ok: true }; }
  /** Every file still being brought in, and the last ten that are over. */
  function list() {
    const all = [...jobs.values()], over = new Set(all.filter((j) => j.state !== 'working').slice(-10));
    return { ok: true, found: scan(), jobs: all.filter((j) => j.state === 'working' || over.has(j)).map(view) };
  }
  return { scan, bringIn, notNow, list, wait: () => queue };
}

module.exports = { createModelInbox, readHeader, kindOf };
