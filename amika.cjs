'use strict';
// Amika on Home: her animated Live2D model beside the composer.
//
// Her character, art, voice and Live2D model belong to MekaHime Inc. under a personal-use licence
// (personal use only, 18+, no redistribution or re-hosting): LimeSauce never ships them. The owner
// ticks her licence in the app, then only her Live2D model (live2d/Amika, about 88 MB) is fetched from
// MekaHime's own Hugging Face repository at a pinned revision, sizes checked, into this PC's data folder.
// The three player libraries come from their official sources at pinned versions:
//   PixiJS 6.5.8 (MIT), pixi-live2d-display 0.4.0 (MIT), Live2D Cubism Core (Live2D's own licence).
// OpenAmika (MIT, MekaHime Inc.) showed how: https://github.com/zeekk0/OpenAmika

const fs = require('fs');
const crypto = require('crypto');
const path = require('path');

const REPO = 'MekaHime/MekaHime_Amika';
const REV = 'a3934e5a83dcb0192901f69536c66b837414e822';
const MODEL_PATH = 'live2d/Amika';
const MODEL_FILE = 'AmikaV4.model3.json';
const LICENCE_URL = 'https://huggingface.co/MekaHime/MekaHime_Amika/blob/main/LICENSE';
// sha256: these run inside the app, so a file that is not exactly the one that was checked is thrown away.
const VENDOR = Object.freeze([
  { name: 'live2dcubismcore.min.js', url: 'https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js', sha256: '25ae938cb4fe282ce189b357bcc97e603d1e1f7ec78bf04150d401c23cdc792f' },
  { name: 'pixi-legacy.min.js', url: 'https://cdn.jsdelivr.net/npm/pixi.js-legacy@6.5.8/dist/browser/pixi-legacy.min.js', sha256: '1714eac75755fc617d0e954c633b9813407d391fb0c1ea157d799258cf4fcabd' },
  // PixiJS's WebGL shaders are built with eval, which the app's security policy blocks; this
  // official PixiJS add-on (MIT) swaps in eval-free versions. Without it she cannot be drawn.
  { name: 'unsafe-eval.min.js', url: 'https://cdn.jsdelivr.net/npm/@pixi/unsafe-eval@6.5.8/dist/browser/unsafe-eval.min.js', sha256: 'd5444d5b9e0852f5ff38b5606e5b9f7a7a99482c63f24f79c9f72dc041cb0258' },
  { name: 'cubism4.min.js', url: 'https://cdn.jsdelivr.net/npm/pixi-live2d-display@0.4.0/dist/cubism4.min.js', sha256: 'af1267e6d52759b245766c578d905bfa025b532d5c3cc727c370957c4409e21b' },
]);

const slash = (p) => String(p).split(path.sep).join('/');

function createAmika({ dataDir, extraRoots = [], fetchImpl = fetch, playerFiles = VENDOR }) {
  const root = path.join(dataDir, 'amika');
  let job = null; // { done, total, bytes, error }

  const modelDirs = () => [path.join(root, 'Amika'), ...extraRoots.map(r => path.join(r, 'avatar', 'models', 'Amika'))];
  const vendorDirs = () => [path.join(root, 'vendor'), ...extraRoots.map(r => path.join(r, 'ui', 'vendor'))];
  const modelDir = () => modelDirs().find(d => fs.existsSync(path.join(d, MODEL_FILE))) || null;
  /** Each player library from our own folder first, then an OpenAmika install's. */
  const lib = (v) => vendorDirs().map(d => path.join(d, v.name)).find(f => fs.existsSync(f)) || null;

  /** Her model (our own download first, then an OpenAmika install the owner already has) and every library. */
  function find() {
    const model = modelDir();
    if (!model) return null;
    const libs = playerFiles.map(lib);
    return libs.every(Boolean) ? { model, libs } : null;
  }

  /** Her model is here but a player library is missing, e.g. one added in an app update. */
  function missingLibs() { return modelDir() ? playerFiles.filter(v => !lib(v)) : []; }

  function status() {
    const f = find();
    return {
      ok: true, ready: !!f, licenceUrl: LICENCE_URL, needsLibs: !f && missingLibs().length > 0,
      model: f ? slash(path.join(f.model, MODEL_FILE)) : null,
      vendor: f ? f.libs.map(slash) : [],
      downloading: job && !job.finished ? { done: job.done, total: job.total, bytes: job.bytes } : null,
      error: job && job.error ? job.error : null,
    };
  }

  async function getLib(v) {
    const r = await fetchImpl(v.url, { signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw new Error('Could not get ' + v.name + ' (' + r.status + ')');
    const buf = Buffer.from(await r.arrayBuffer());
    if (crypto.createHash('sha256').update(buf).digest('hex') !== v.sha256) throw new Error(v.name + ' is not the file LimeSauce knows, so it was not used. A newer LimeSauce may fix this.');
    fs.writeFileSync(path.join(root, 'vendor', v.name), buf);
  }

  async function listModel() {
    const out = [];
    const walk = async (dir) => {
      const r = await fetchImpl(`https://huggingface.co/api/models/${REPO}/tree/${REV}/${dir}`, { signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error('Hugging Face said ' + r.status);
      for (const e of await r.json()) {
        if (e.type === 'directory') await walk(e.path);
        else if (e.type === 'file') out.push({ path: e.path, size: e.size });
      }
    };
    await walk(MODEL_PATH);
    return out;
  }

  /** Starts the download. accepted must be the owner's own tick in the app. */
  function download({ accepted } = {}) {
    if (accepted !== true) return { ok: false, error: 'Tick the box to accept her licence first.' };
    if (job && !job.finished) return { ok: true, started: false };
    job = { done: 0, total: 0, bytes: 0, error: null, finished: false };
    const j = job;
    (async () => {
      try {
        const files = await listModel();
        j.total = files.length + playerFiles.length;
        const tmp = path.join(root, 'Amika.part');
        for (const f of files) {
          const dst = path.join(tmp, f.path.slice(MODEL_PATH.length + 1));
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          const r = await fetchImpl(`https://huggingface.co/${REPO}/resolve/${REV}/${f.path.split('/').map(encodeURIComponent).join('/')}`, { signal: AbortSignal.timeout(120000) });
          if (!r.ok) throw new Error('Could not get ' + f.path + ' (' + r.status + ')');
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.length !== f.size) throw new Error(f.path + ' came down the wrong size.');
          fs.writeFileSync(dst, buf); j.done++; j.bytes += buf.length;
        }
        fs.mkdirSync(path.join(root, 'vendor'), { recursive: true });
        for (const v of playerFiles) {
          await getLib(v); j.done++;
        }
        fs.rmSync(path.join(root, 'Amika'), { recursive: true, force: true });
        fs.renameSync(tmp, path.join(root, 'Amika'));
        fs.writeFileSync(path.join(root, 'SOURCE.txt'), `Amika's Live2D model: ${REPO} at ${REV}, ${MODEL_PATH}. Personal use only under MekaHime's licence: ${LICENCE_URL}\nDownloaded ${new Date().toISOString()} after the owner accepted the licence in LimeSauce.\n`);
      } catch (e) { j.error = String(e.message || e); }
      j.finished = true;
    })();
    return { ok: true, started: true };
  }

  /** Fetches only the missing player libraries (open-source code, not her files); her licence was already accepted. */
  function repair() {
    const miss = missingLibs();
    if (!miss.length) return { ok: true, started: false };
    if (job && !job.finished) return { ok: true, started: false };
    job = { done: 0, total: miss.length, bytes: 0, error: null, finished: false };
    const j = job;
    (async () => {
      try {
        fs.mkdirSync(path.join(root, 'vendor'), { recursive: true });
        for (const v of miss) {
          await getLib(v); j.done++;
        }
      } catch (e) { j.error = String(e.message || e); }
      j.finished = true;
    })();
    return { ok: true, started: true };
  }

  /** Removes our own copy (never an OpenAmika install). */
  function remove() { fs.rmSync(root, { recursive: true, force: true }); return { ok: true }; }

  return { status, download, repair, remove, find };
}

module.exports = { createAmika, REPO, REV, VENDOR, LICENCE_URL, MODEL_FILE };
