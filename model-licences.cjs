'use strict';
// Models > licences. For each model file: Civitai by its exact SHA256 (the response must name the same
// hash), else Hugging Face by its exact file name (a repo must hold a file with that exact name). Only the
// hash or the file name leaves this PC, and only when the owner presses "Look up licences". Results are cached
// in _model_browser/licences.json. Nothing is guessed: no match says "Not found".
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const HASH = /^[a-f0-9]{64}$/;

/** Civitai's permission flags in plain words. */
function civitaiLicence(model, version) {
  const raw = model && model.allowCommercialUse;
  const uses = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? (raw === 'None' ? [] : [raw]) : null;
  const has = (k) => (uses ? uses.includes(k) : null);
  return {
    source: 'civitai',
    name: 'Civitai permissions set by the creator',
    url: `https://civitai.com/models/${model.id}${version && version.id ? '?modelVersionId=' + version.id : ''}`,
    model: model.name || null,
    baseModel: (version && version.baseModel) || null,
    sellImages: uses ? has('Image') || has('Sell') : null,
    rentModel: uses ? has('Rent') || has('RentCivit') || has('Sell') : null,
    sellModel: uses ? has('Sell') : null,
    creditRequired: typeof model.allowNoCredit === 'boolean' ? !model.allowNoCredit : null,
    mergesAllowed: typeof model.allowDerivatives === 'boolean' ? model.allowDerivatives : null,
  };
}

/** A Hugging Face repo's licence tag in plain words. */
function hfLicence(repo) {
  const tag = (repo.tags || []).find((t) => /^license:/.test(t));
  const id = tag ? tag.slice(8) : (repo.cardData && repo.cardData.license) || null;
  return { source: 'huggingface', name: id || 'No licence tag on the repo', licenceId: id, url: 'https://huggingface.co/' + repo.id, model: repo.id };
}

/** One line for the card. */
function licenceLine(l) {
  if (!l) return ''
  if (l.status === 'none') return 'Licence: not found on Civitai or Hugging Face';
  if (l.status === 'error') return 'Licence: lookup failed (' + l.error + ')';
  if (l.source === 'huggingface') return 'Licence: ' + (l.licenceId || 'no licence tag') + ', from ' + l.model + ' on Hugging Face (same file name; check it is the original, not a re-upload)';
  const yn = (v, y, n) => (v === true ? y : v === false ? n : null);
  return ['Licence (Civitai, exact file):', [yn(l.sellImages, 'sell images ok', 'no selling images'), yn(l.sellModel, 'sell model ok', null), yn(l.creditRequired, 'credit required', 'no credit needed'), yn(l.mergesAllowed, 'merges ok', 'no merges')].filter(Boolean).join(', ') || 'permissions not stated'].join(' ');
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file, { highWaterMark: 8 << 20 }).on('data', (b) => h.update(b)).on('error', reject).on('end', () => resolve(h.digest('hex')));
  });
}

async function getJson(fetchImpl, url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !['civitai.com', 'huggingface.co'].includes(u.hostname)) throw new Error('Disallowed host');
  const r = await fetchImpl(u.href, { redirect: 'error', signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'LimeSauce-licence-lookup/1', Accept: 'application/json' } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

/** Look one file up. sha may be null (then only the name is used). */
async function lookupOne({ file, sha, fetchImpl = globalThis.fetch, now = Date.now }) {
  const at = new Date(now()).toISOString();
  const name = path.basename(file);
  try {
    if (sha && HASH.test(sha)) {
      const v = await getJson(fetchImpl, 'https://civitai.com/api/v1/model-versions/by-hash/' + sha);
      const ok = v && Number.isSafeInteger(v.modelId) && (v.files || []).some((f) => String(f.hashes && f.hashes.SHA256 || '').toLowerCase() === sha);
      if (ok) {
        const m = await getJson(fetchImpl, 'https://civitai.com/api/v1/models/' + v.modelId);
        if (m && m.id === v.modelId) return { status: 'found', matchedBy: 'exact file hash', checkedAt: at, ...civitaiLicence(m, v) };
      }
    }
    // Hugging Face search matches repo names, so try the whole name, then its first word (wan2.1_vace_14B -> wan2.1).
    const stem = name.replace(/\.[^.]+$/, '');
    let repo = null;
    for (const q of [...new Set([stem, stem.split(/[_\-\s]/)[0]])].filter((x) => x.length >= 3)) {
      const list = await getJson(fetchImpl, 'https://huggingface.co/api/models?search=' + encodeURIComponent(q) + '&sort=downloads&limit=40&full=true');
      repo = (Array.isArray(list) ? list : []).find((r) => (r.siblings || []).some((s) => path.posix.basename(String(s.rfilename || '')).toLowerCase() === name.toLowerCase())) || null;
      if (repo) break;
    }
    if (repo) return { status: 'found', matchedBy: 'exact file name', checkedAt: at, ...hfLicence(repo) };
    return { status: 'none', checkedAt: at };
  } catch (e) {
    return { status: 'error', error: String(e && e.message || e).slice(0, 120), checkedAt: at };
  }
}

/** The cache plus a background run over many files, one at a time. */
function createLicences({ browserDir, fetchImpl = globalThis.fetch, hashFile = sha256File, now = Date.now }) {
  const file = path.join(browserDir, 'licences.json');
  const indexFile = path.join(browserDir, 'sha256-index.json');
  const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  let state = { running: false, done: 0, total: 0, current: null };
  const all = () => read(file, { byPath: {} }).byPath || {};
  const save = (byPath) => { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify({ schemaVersion: 1, byPath }, null, 2)); fs.renameSync(tmp, file); };
  const key = (p) => path.resolve(p).toLowerCase();

  async function shaOf(p) {
    const idx = read(indexFile, {});
    const hit = idx[key(p)];
    let st = null; try { st = fs.statSync(p); } catch { return null; }
    if (hit && HASH.test(hit.sha256 || '') && hit.size === st.size) return hit.sha256;
    const sha = await hashFile(p);
    // Keep the hash for next time, in the same index the preview fetch uses.
    const fresh = read(indexFile, {});
    fresh[key(p)] = { file: path.basename(p), size: st.size, mtimeMs: st.mtimeMs, sha256: sha, hashedAt: new Date(now()).toISOString() };
    try { fs.writeFileSync(indexFile + '.tmp', JSON.stringify(fresh, null, 2)); fs.renameSync(indexFile + '.tmp', indexFile); } catch { /* the lookup still works */ }
    return sha;
  }

  /** Start looking up every listed file that has no answer yet (or all, when force). Returns at once. */
  function start(paths, { force = false } = {}) {
    if (state.running) return { ok: true, already: true, ...state };
    const have = all();
    const todo = [...new Set((paths || []).map(String))].filter((p) => fs.existsSync(p) && (force || !have[key(p)] || have[key(p)].status === 'error'));
    state = { running: true, done: 0, total: todo.length, current: null };
    (async () => {
      for (const p of todo) {
        state.current = path.basename(p);
        let sha = null; try { sha = await shaOf(p); } catch { sha = null; }
        const r = await lookupOne({ file: p, sha, fetchImpl, now });
        const cur = all(); cur[key(p)] = { ...r, file: path.basename(p) }; save(cur);
        state.done++;
      }
      state.running = false; state.current = null;
    })();
    return { ok: true, ...state };
  }
  return { start, status: () => ({ ok: true, ...state }), list: () => ({ ok: true, byPath: Object.fromEntries(Object.entries(all()).map(([k, v]) => [k, { ...v, line: licenceLine(v) }])) }), key };
}

module.exports = { civitaiLicence, hfLicence, licenceLine, lookupOne, createLicences };
