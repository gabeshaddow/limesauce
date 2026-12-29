// Studio history merge: folds the Figgsfield page's renderer-side run log
// (IndexedDB "openhiggsfield" -> history.v1) into the main-process engine log
// (_model_browser/studio-generations.json). Pure functions, no I/O, so the
// rules are unit-testable (tests/studio-history.test.cjs).
//
// Engine records look like:
//   { id: <comfy prompt_id|null>, ts, modelId, modelName, modelTitle, prompt,
//     usedImage, usedVideo, media:[{url,type,filename,subfolder?}], status:'success'|'error'|'running', error? }
// UI records (RunRow in renderer2/src/figgsfield/core/runRows.ts) look like:
//   { id, requestId?, surface, modelId, modelLabel, prompt, ratio, meta, kind, urls:[],
//     status:'running'|'completed'|'failed', error?, createdAt, favorite?, settings? }
//
// Every UI record was produced by an engine run, so most of them already have a
// twin in the engine log under a different id. Dedupe therefore goes:
//   1. same id                         -> skip (merge UI-only fields onto the twin)
//   2. same output filename            -> merge UI-only fields onto the twin
//   3. same model + prompt, started within MATCH_WINDOW_MS -> merge
//   4. otherwise                        -> import as a new record, source 'studio-ui'
// UI-only fields carried over: favorite, ratio, surface, settings, uiId.

const MATCH_WINDOW_MS = 2 * 60 * 1000;

function statusFromUi(status) {
  if (status === 'completed') return 'success';
  if (status === 'failed') return 'error';
  return 'running';
}

function filenameFromUrl(url) {
  try {
    const u = new URL(String(url));
    const q = u.searchParams.get('filename');
    if (q) return { filename: q, subfolder: u.searchParams.get('subfolder') || '' };
  } catch {}
  return null;
}

/** Convert a UI RunRecord to the engine shape. resolveUrl(url) may return
    { filename, subfolder } for media-port URLs it can map back to a file. */
function fromRunRecord(rec, resolveUrl) {
  const media = [];
  for (const url of Array.isArray(rec.urls) ? rec.urls : []) {
    const hit = filenameFromUrl(url) || (resolveUrl ? resolveUrl(url) : null);
    const type = rec.surface === 'video' || rec.kind === 'video' ? 'video' : 'image';
    media.push({ url: String(url), type, filename: hit ? hit.filename : '', subfolder: hit ? (hit.subfolder || '') : '' });
  }
  return {
    id: rec.id,
    ts: Number(rec.createdAt) || Date.now(),
    modelId: String(rec.modelId || ''),
    modelName: String(rec.modelLabel || ''),
    modelTitle: String(rec.modelLabel || ''),
    prompt: String(rec.prompt || ''),
    usedImage: false,
    usedVideo: false,
    media,
    status: statusFromUi(rec.status),
    error: rec.error,
    source: 'studio-ui',
    uiId: rec.id,
    favorite: rec.favorite === true || undefined,
    ratio: rec.ratio,
    surface: rec.surface,
    settings: rec.settings,
  };
}

function carryUiFields(target, ui) {
  if (ui.favorite === true) target.favorite = true;
  if (ui.ratio && !target.ratio) target.ratio = ui.ratio;
  if (ui.surface && !target.surface) target.surface = ui.surface;
  if (ui.settings && !target.settings) target.settings = ui.settings;
  if (!target.uiId) target.uiId = ui.id;
  if (!target.error && ui.error && target.status === 'error') target.error = ui.error;
}

function isValidUiRecord(rec) {
  return rec && typeof rec === 'object' && typeof rec.id === 'string' && typeof rec.prompt === 'string'
    && Array.isArray(rec.urls) && typeof rec.createdAt === 'number'
    && (rec.status === 'completed' || rec.status === 'failed' || rec.status === 'running');
}

/**
 * @param {Array} existing engine log (newest-first or not; re-sorted on return)
 * @param {Array} incoming UI RunRecords
 * @param {{resolveUrl?: (url:string)=>({filename:string,subfolder?:string}|null)}} opts
 */
function mergeImported(existing, incoming, opts = {}) {
  const list = Array.isArray(existing) ? existing.map(r => ({ ...r })) : [];
  const byId = new Map();
  const byFile = new Map();
  for (const r of list) {
    if (r.id) byId.set(String(r.id), r);
    if (r.uiId) byId.set(String(r.uiId), r);
    for (const m of Array.isArray(r.media) ? r.media : []) if (m && m.filename) byFile.set(String(m.filename).toLowerCase(), r);
  }
  let imported = 0, merged = 0, skipped = 0, invalid = 0;
  for (const raw of Array.isArray(incoming) ? incoming : []) {
    if (!isValidUiRecord(raw)) { invalid++; continue; }
    if (raw.status === 'running') { skipped++; continue; } // transient; the UI resumes or fails these itself
    const ui = fromRunRecord(raw, opts.resolveUrl);
    const twinById = byId.get(String(raw.id)) || (raw.requestId ? byId.get(String(raw.requestId)) : undefined);
    if (twinById) { carryUiFields(twinById, raw); merged++; continue; }
    const twinByFile = ui.media.map(m => m.filename && byFile.get(m.filename.toLowerCase())).find(Boolean);
    if (twinByFile) { carryUiFields(twinByFile, raw); byId.set(String(raw.id), twinByFile); merged++; continue; }
    const twinByPrompt = list.find(r => r.modelId === ui.modelId && r.prompt === ui.prompt && Math.abs((Number(r.ts) || 0) - ui.ts) <= MATCH_WINDOW_MS);
    if (twinByPrompt) { carryUiFields(twinByPrompt, raw); byId.set(String(raw.id), twinByPrompt); merged++; continue; }
    list.push(ui);
    byId.set(String(raw.id), ui);
    for (const m of ui.media) if (m.filename) byFile.set(m.filename.toLowerCase(), ui);
    imported++;
  }
  list.sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0));
  return { list, imported, merged, skipped, invalid };
}

/** Jobs and History view: every image/video record, newest-first, with a
    source label. Songs and sound effects live in the Music Generator tab. */
function historyView(list) {
  return (Array.isArray(list) ? list : [])
    .filter(r => r && !/^music-/.test(String(r.modelId || '')))
    .map(r => ({ ...r, source: r.source || 'engine', media: Array.isArray(r.media) ? r.media : [] }))
    .sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0));
}

module.exports = { mergeImported, fromRunRecord, historyView, filenameFromUrl, MATCH_WINDOW_MS };
