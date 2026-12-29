'use strict';
// Prompt library: saved prompts with version history, scores and one approved (current)
// version each, plus tags, favourites, duplicate, undo, and import and export as JSON.
// File: %APPDATA%/CommandCenter/prompt-library.json. Features read the approved text with
// current(id). Pure store with an injectable clock.
//
// Storage is version 3. An older file (1: no tags or favourites, 2: no model, settings, picture,
// link or run) is copied once to prompt-library.v1.backup.json or .v2.backup.json and then
// upgraded in place; nothing in it is dropped. Every field added in 3 is optional.
// A file that cannot be read is copied aside before anything is written over it.
const fs = require('node:fs');
const path = require('node:path');

const FILE = 'prompt-library.json';
const backupName = (v) => 'prompt-library.v' + v + '.backup.json';
const V1_BACKUP = backupName(1);
const STORE_VERSION = 3;
const MAX_TEXT = 12000;
const MAX_TITLE = 120;
const MAX_TAGS = 12;
const MAX_TAG = 32;
const MAX_IMPORT = 2000;
const KINDS = ['image', 'video', 'music', 'text'];
const EVALUATORS = ['yt-title', 'caption', 'judge'];

function slug(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'prompt'; }

/** Which kind of thing a prompt makes, from its target id (image-sdxl, video-wan, music, chat ...). */
function kindOf(target) {
  const t = String(target || '').toLowerCase();
  if (t.startsWith('image')) return 'image';
  if (t.startsWith('video')) return 'video';
  if (t.startsWith('music')) return 'music';
  return 'text';
}

/** Tags as typed: trimmed, no '#' or commas, no repeats (case ignored), at most 12 of 32 characters. */
function cleanTags(tags) {
  const list = Array.isArray(tags) ? tags : typeof tags === 'string' ? tags.split(',') : [];
  const out = []; const seen = new Set();
  for (const raw of list) {
    const t = String(raw == null ? '' : raw).replace(/[#,]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_TAG).trim();
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase()); out.push(t);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

// A blank is {name}, [name] or [name: what to use when nothing is typed]. The page has the same rule (lib/promptLibrary.ts).
const VAR_RE = /\{([A-Za-z][A-Za-z0-9_ -]{0,39})\}|\[(\p{L}[\p{L}\p{N}_ '&\/-]{0,39})(?::([^\[\]\n]{0,300}))?\](?!\()/gu;
// [name: words] is only a blank where it was meant as one. Older prompts, and the words of a run or of a file from
// elsewhere, keep such brackets as written ("plain"). So do [Shot 1: ...] and prompt switching like [cat:dog:0.5].
// Every function here takes the words alone, or a saved version, which knows where its words came from.
const wordsOf = (w) => (typeof w === 'string' ? w : (w && w.text) || '');
const isPlain = (w) => !!w && typeof w === 'object' && (w.plain === true || ['run', 'import', 'built in'].includes(w.source));
const NOT_A_DEFAULT = /^\d*\.\d+$|[^\d\s]\s*:\s*\d*\.?\d+\s*$/;
function blankMatches(w) {
  const plain = isPlain(w);
  return [...wordsOf(w).matchAll(VAR_RE)].filter(m => m[3] === undefined || !(plain || /\d\s*$/.test(m[2]) || NOT_A_DEFAULT.test(m[3])));
}
/** The blanks in a prompt, once each, in the order they first appear: [{ name, value }]. `value` is the default, or ''. */
function blanksOf(text) {
  const out = new Map();
  for (const m of blankMatches(text)) {
    const name = (m[1] || m[2]).trim(); const value = (m[3] || '').trim(); const was = out.get(name.toLowerCase());
    if (!was) out.set(name.toLowerCase(), { name, value }); else if (!was.value) was.value = value;
  }
  return [...out.values()];
}
/** The fill-in names in a prompt, like {subject} or [subject], in the order they first appear. */
function variablesOf(text) { return blanksOf(text).map(b => b.name); }
/** Puts values in place of the blanks. One with no value takes its default; with no default it stays as it is. */
function fillVariables(text, values) {
  const map = new Map(Object.entries(values || {}).map(([k, v]) => [k.trim().toLowerCase(), String(v == null ? '' : v)]));
  const defaults = new Map(blanksOf(text).map(b => [b.name.toLowerCase(), b.value]));
  const s = wordsOf(text); let out = '', last = 0;
  for (const m of blankMatches(text)) { const k = (m[1] || m[2]).trim().toLowerCase(); const v = map.get(k); out += s.slice(last, m.index) + (v && v.trim() ? v : defaults.get(k) || m[0]); last = m.index + m[0].length; }
  return out + s.slice(last);
}
/** The fixed words between the blanks. */
function fixedParts(text) {
  const s = wordsOf(text); const out = []; let last = 0;
  for (const m of blankMatches(text)) { out.push(s.slice(last, m.index)); last = m.index + m[0].length; }
  out.push(s.slice(last));
  return out;
}

// ---- real previews: which past runs were made with a saved prompt ----
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const CONTAINS_MIN = 24;
/**
 * A test for "this run used that prompt". True when the run's words are the saved prompt, or
 * hold all of it (a model preset may add its own words around a prompt). A prompt with {names}
 * matches a run where the names were filled in. Short prompts must match whole, so two words
 * in common never count.
 */
function runMatcher(text) { const test = normalisedMatcher(text); return (run) => test(norm(run)); }
/** The same test for run words that are already lower case with single spaces. */
function normalisedMatcher(text) {
  const want = norm(wordsOf(text));
  if (!want) return () => false;
  const saved = { text: want, plain: isPlain(text) };
  const vars = variablesOf(saved);
  if (!vars.length) return (r) => !!r && (r === want || (want.length >= CONTAINS_MIN && r.includes(want)));
  const parts = fixedParts(saved);
  const fixed = parts.join('').replace(/\s+/g, '');
  if (fixed.length < 8) return () => false; // nearly all blanks: it would match anything
  const canSitInside = fixed.length >= CONTAINS_MIN;
  return (r) => !!r && (inOrder(r, parts, true) || (canSitInside && inOrder(r, parts, false)));
}
/**
 * Are the fixed parts in the text, in order, with at least one character where each name was?
 * `whole`: the first part starts the text and the last part ends it. Plain left to right
 * searching, so the time grows with the length of the text and never more.
 */
function inOrder(r, parts, whole) {
  let pos;
  if (whole) { if (!r.startsWith(parts[0])) return false; pos = parts[0].length; }
  else { const i = r.indexOf(parts[0]); if (i < 0) return false; pos = i + parts[0].length; }
  for (let k = 1; k < parts.length; k++) {
    if (whole && k === parts.length - 1) return r.length - parts[k].length >= pos + 1 && r.endsWith(parts[k]);
    const i = r.indexOf(parts[k], pos + 1);
    if (i < 0) return false;
    pos = i + parts[k].length;
  }
  return true;
}

/**
 * For each saved prompt, the real outputs made with it. `runs` are generation records
 * ({ ts, prompt, request: { prompt }, status, modelTitle, media: [{ url, type, filename, subfolder }] }).
 * `exists(media)` says whether the file is on disk; a run whose file is gone is counted but
 * gives no picture. Returns { [promptId]: { runs, items: [{ url, type, file, ts, model }] } }
 * for prompts with at least one run. Nothing is invented: no run, no entry.
 */
function previewsFor(prompts, runs, { exists = () => true, max = 4 } = {}) {
  const out = {};
  const good = (Array.isArray(runs) ? runs : []).filter(r => r && r.status === 'success' && Array.isArray(r.media))
    .map(r => ({ r, texts: [...new Set([r.prompt, r.request && r.request.prompt].filter(t => typeof t === 'string' && t.trim()).map(norm))] }))
    .filter(x => x.texts.length).sort((a, b) => (Number(b.r.ts) || 0) - (Number(a.r.ts) || 0));
  if (!good.length) return out;
  for (const p of Array.isArray(prompts) ? prompts : []) {
    if (!p || !Array.isArray(p.versions)) continue;
    const tests = [...new Map(p.versions.filter(v => v && v.text).map(v => [isPlain(v) + v.text, v])).values()].map(normalisedMatcher);
    if (!tests.length) continue;
    let count = 0; const items = [];
    for (const { r, texts } of good) {
      if (!tests.some(t => texts.some(x => t(x)))) continue;
      count++;
      if (items.length >= max) continue;
      for (const m of r.media) {
        if (items.length >= max) break;
        if (!m || !m.url || !['image', 'video'].includes(m.type) || !exists(m)) continue;
        items.push({ url: String(m.url), type: m.type, file: String(m.filename || ''), ts: Number(r.ts) || 0, model: String(r.modelTitle || r.modelName || '') });
      }
    }
    if (count) out[p.id] = { runs: count, items };
  }
  return out;
}

// ---- reading what is on disk, and files from elsewhere ----
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const str = (x, max) => (typeof x === 'string' ? x.slice(0, max) : '');
const isoOr = (x, fallback) => (typeof x === 'string' && !Number.isNaN(Date.parse(x)) ? x : fallback);

// ---- the optional facts a prompt can carry: model, settings, picture, link, run ----
const PICTURE = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;
const VIDEO = /\.(mp4|webm|mov|m4v|mkv)$/i;
/** The model it was made with or is meant for: { id, name }. */
function cleanModel(m) {
  if (!isObj(m)) return undefined;
  const id = str(m.id, 300).trim(); const name = str(m.name, MAX_TITLE).trim() || id;
  return name ? { id, name } : undefined;
}
/** Settings as plain values (text, number, yes or no), at most 40. Anything else is left out. */
function cleanSettings(s) {
  if (!isObj(s)) return undefined;
  const out = [];
  for (const [k, v] of Object.entries(s)) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(k)) continue;
    if ((typeof v === 'string' && v.length <= 2000 && v.trim()) || Number.isFinite(v) || typeof v === 'boolean') out.push([k, v]);
    if (out.length >= 40) break;
  }
  return out.length ? Object.fromEntries(out) : undefined;
}
/** A web address, http or https only, or ''. */
function webLink(x) {
  try { const u = new URL(String(x || '').trim()); return (u.protocol === 'https:' || u.protocol === 'http:') && u.href.length <= 2000 ? u.href : ''; } catch { return ''; }
}
/** Where a prompt was found: { url, by }. */
function cleanSource(s) {
  if (typeof s === 'string') s = { url: s };
  if (!isObj(s)) return undefined;
  const url = webLink(s.url); const by = str(s.by, MAX_TITLE).trim();
  return url || by ? { ...(url ? { url } : {}), ...(by ? { by } : {}) } : undefined;
}
/**
 * The saved Studio result shown on the card: { type, file }. `file` is the path inside ComfyUI's output folder
 * ("sub/name.png"). A link to this PC's media server is never kept, because its port changes on every start;
 * a ComfyUI /view link is read for its file name. The file itself is never copied.
 */
function cleanPreview(p) {
  if (!isObj(p)) return undefined;
  let file = str(p.file, 500);
  if (!file && typeof p.url === 'string') {
    try {
      const u = new URL(p.url);
      if (['127.0.0.1', 'localhost'].includes(u.hostname) && (u.searchParams.get('type') || 'output') === 'output' && u.searchParams.get('filename')) file = [u.searchParams.get('subfolder'), u.searchParams.get('filename')].filter(Boolean).join('/');
    } catch { /* not a link */ }
  }
  file = file.replace(/\\/g, '/').trim();
  if (!file || file.startsWith('/') || file.includes(':') || file.split('/').some(x => !x || x === '.' || x === '..')) return undefined;
  const type = VIDEO.test(file) ? 'video' : PICTURE.test(file) ? 'image' : '';
  return type ? { type, file } : undefined;
}
const cleanRun = (x) => (typeof x === 'string' || Number.isFinite(x) ? String(x).trim().slice(0, 200) || undefined : undefined);
const EXTRAS = { model: cleanModel, settings: cleanSettings, preview: cleanPreview, source: cleanSource, fromRun: cleanRun };
/** The optional facts of a prompt, checked; a fact that is not there is left out. */
function extrasOf(p) {
  const out = {};
  for (const [k, clean] of Object.entries(EXTRAS)) { const v = clean(p[k]); if (v !== undefined) out[k] = v; }
  return out;
}

/**
 * One stored prompt with every field the app expects. Unknown fields are kept. Returns null for
 * something that is not a prompt. A version keeps its own number (a number is only given where one
 * is missing or used twice), so the version in use stays the version in use.
 */
function normalisePrompt(p, at) {
  if (!isObj(p)) return null;
  const id = typeof p.id === 'string' ? p.id : Number.isFinite(p.id) ? String(p.id) : '';
  if (!id) return null;
  const versions = (Array.isArray(p.versions) ? p.versions : []).filter(v => isObj(v) && typeof v.text === 'string' && v.text.trim());
  const wasCurrent = versions.find(v => v.v === p.current);
  const taken = new Set(); const unnumbered = [];
  for (const v of versions) { if (Number.isInteger(v.v) && v.v > 0 && !taken.has(v.v)) taken.add(v.v); else unnumbered.push(v); }
  let n = taken.size ? Math.max(...taken) : 0;
  for (const v of unnumbered) { v.v = ++n; }
  const current = wasCurrent ? wasCurrent.v : (versions.length ? versions[versions.length - 1].v : null);
  versions.forEach(v => { v.approved = v.v === current; });
  const rest = { ...p }; for (const k of Object.keys(EXTRAS)) delete rest[k];
  return { ...rest, ...extrasOf(p), id, title: str(p.title, MAX_TITLE) || (versions[0] ? versions[0].text.slice(0, 50) : id), target: str(p.target, 40) || 'chat',
    feature: p.feature || null, evaluator: p.evaluator || null, createdAt: isoOr(p.createdAt, at), updatedAt: isoOr(p.updatedAt, at),
    tags: cleanTags(p.tags), favorite: p.favorite === true, current, versions };
}

/**
 * Reads prompts out of a file from elsewhere. Takes this app's own export, a raw library file,
 * a list of prompts ({ title, text | prompt, tags, target | kind, negative }) or a plain list of
 * strings. Returns { prompts, invalid } and never throws.
 */
function parseImport(data, at = new Date().toISOString()) {
  let d = data;
  if (typeof d === 'string') { try { d = JSON.parse(d.replace(/^\uFEFF/, '')); } catch { return { ok: false, error: 'That file is not JSON.', prompts: [], invalid: 0 }; } }
  const list = Array.isArray(d) ? d : isObj(d) && Array.isArray(d.prompts) ? d.prompts : null;
  if (!list) return { ok: false, error: 'No prompts found in that file.', prompts: [], invalid: 0 };
  // A library file from before version 3 knew no [name: default] blanks.
  const old = isObj(d) && Number(d.version) < 3;
  const prompts = []; let invalid = 0;
  for (const raw of list.slice(0, MAX_IMPORT)) {
    let p = null;
    if (typeof raw === 'string') p = { text: raw };
    else if (isObj(raw)) p = raw;
    if (!p) { invalid++; continue; }
    let versions;
    if (Array.isArray(p.versions) && p.versions.length) {
      versions = p.versions.filter(v => isObj(v) && typeof v.text === 'string' && v.text.trim() && v.text.trim().length <= MAX_TEXT)
        .map(v => ({ v: v.v, text: v.text.trim(), negative: str(v.negative, MAX_TEXT) || undefined, source: str(v.source, 40) || 'import', date: isoOr(v.date, at),
          approved: false, score: Number.isFinite(v.score) ? v.score : null, scoreLabel: str(v.scoreLabel, 80) || undefined, note: str(v.note, 400) || undefined, approvedAt: isoOr(v.approvedAt, undefined), ...(old || v.plain === true ? { plain: true } : {}) }));
    } else {
      const text = [p.text, p.prompt, p.content, p.body].find(t => typeof t === 'string' && t.trim());
      versions = text && text.trim().length <= MAX_TEXT ? [{ v: 1, text: text.trim(), negative: str(p.negative || p.negative_prompt, MAX_TEXT) || undefined, source: 'import', date: at, approved: true, score: null }] : [];
    }
    if (!versions.length) { invalid++; continue; }
    const title = str(p.title, MAX_TITLE) || str(p.name, MAX_TITLE) || versions[versions.length - 1].text.slice(0, 50);
    const kind = KINDS.includes(String(p.kind || p.type || '').toLowerCase()) ? String(p.kind || p.type).toLowerCase() : null;
    const target = str(p.target, 40) || (kind === 'image' ? 'image-sdxl' : kind === 'video' ? 'video-wan' : kind === 'music' ? 'music' : 'chat');
    const n = normalisePrompt({ id: typeof p.id === 'string' && p.id ? slug(p.id) : slug(title), title, target, feature: null,
      evaluator: EVALUATORS.includes(p.evaluator) ? p.evaluator : null, createdAt: p.createdAt, updatedAt: p.updatedAt,
      tags: p.tags, favorite: p.favorite === true || p.favourite === true, current: p.current, versions, ...extrasOf(p) }, at);
    if (n) prompts.push(n); else invalid++;
  }
  return { ok: true, prompts, invalid: invalid + Math.max(0, list.length - MAX_IMPORT) };
}

function createLibrary({ dataDir, now = () => Date.now(), seeds = [], readOnly = false } = {}) {
  const file = path.join(dataDir, FILE);
  let db = null;
  let damagedCopy = null;
  let cleanupCopy = null;
  let writeBlocked = '';
  const stamp = () => new Date(now()).toISOString();

  /** Keeps a copy of the file as it is on disk, before the app writes a changed one. Returns the copy's path, or null. */
  function keepCopy(raw, word) {
    const copy = path.join(dataDir, 'prompt-library.' + word + '-' + stamp().replace(/[:.]/g, '-') + '.json');
    try { fs.writeFileSync(copy, raw); return copy; } catch { return null; }
  }

  function load() {
    if (db) return db;
    let raw = null; let parsed = null;
    try { raw = fs.readFileSync(file, 'utf8'); } catch { raw = null; }
    if (raw != null) { try { parsed = JSON.parse(raw); } catch { parsed = null; } }
    const usable = isObj(parsed) && Array.isArray(parsed.prompts);
    let changed = false;
    if (raw != null && raw.trim() && !usable && !readOnly) {
      // Never write over something we could not read: keep a copy first, and write nothing if the copy cannot be made.
      damagedCopy = keepCopy(raw, 'unreadable');
      if (!damagedCopy) writeBlocked = 'The saved prompt library could not be read and a copy of it could not be made, so nothing is being saved. Close LimeSauce and check ' + file;
    }
    if (!usable) { db = { version: STORE_VERSION, prompts: [] }; }
    else {
      const from = Number(parsed.version) || 1;
      if (from < STORE_VERSION && !readOnly) {
        const backup = path.join(dataDir, backupName(from));
        try { if (!fs.existsSync(backup)) fs.writeFileSync(backup, raw); } catch {}
      }
      const at = stamp(); const seen = new Set(); const prompts = []; let dropped = 0;
      for (const item of parsed.prompts) {
        const p = normalisePrompt(item, at);
        if (!p) { dropped++; continue; }
        // Before version 3 only {name} was a blank, so brackets saved back then stay as they were written.
        if (from < 3) for (const v of p.versions) if (!isPlain(v) && blanksOf(v.text).some(b => b.value)) v.plain = true;
        // Two prompts with one id: both are kept, the later one under a new id.
        while (seen.has(p.id)) p.id += '-2';
        seen.add(p.id); prompts.push(p);
        if (isObj(item) && Array.isArray(item.versions) && item.versions.length !== p.versions.length) dropped++;
      }
      // Something in the file is not a prompt and will not be written back: keep the file as it was first.
      if (dropped && !readOnly) {
        cleanupCopy = keepCopy(raw, 'before-cleanup');
        if (!cleanupCopy) writeBlocked = 'Part of the saved prompt library could not be read and a copy of it could not be made, so nothing is being saved. Close LimeSauce and check ' + file;
      }
      db = { ...parsed, version: Math.max(from, STORE_VERSION), prompts };
      changed = from < STORE_VERSION;
    }
    for (const s of seeds) {
      if (db.prompts.some(p => p.id === s.id)) continue;
      const at = stamp();
      db.prompts.push({ id: s.id, title: s.title, target: s.target, feature: s.feature || null, evaluator: s.evaluator || null, createdAt: at, updatedAt: at, tags: [], favorite: false, current: 1,
        versions: [{ v: 1, text: s.text, source: 'built in', date: at, approved: true, score: null, note: s.note || 'The prompt the app shipped with.' }] });
      changed = true;
    }
    if (changed && !readOnly && !writeBlocked) persist();
    return db;
  }
  function persist() {
    if (writeBlocked) throw new Error(writeBlocked);
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, file);
  }
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const find = (id) => load().prompts.find(p => p.id === id);
  const freshId = (base) => { let nid = slug(base); while (find(nid)) nid = nid + '-2'; return nid; };

  // The stock script prompt of the removed Faceless maker has no reader left: hidden while untouched, never deleted. An edited one stays.
  const unusedStock = (p) => p.id === 'faceless-script' && p.versions.length === 1 && p.versions[0].source === 'built in' && !p.favorite && !(p.tags || []).length;
  function list() { return clone(load().prompts.filter((p) => !unusedStock(p))).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))); }
  function get(id) { const p = find(String(id)); return p ? clone(p) : null; }
  /** Where the file is, how many prompts it holds, and the copy kept when the file could not be read. */
  function status() { const d = load(); return { ok: true, file, version: d.version, count: d.prompts.filter((p) => !unusedStock(p)).length, unreadableCopy: damagedCopy, cleanupCopy, writeBlocked: writeBlocked || null }; }

  /** Puts the given facts (model, settings, preview, source) on a prompt; null takes one off. True when something changed. */
  function setExtras(p, patch) {
    let changed = false;
    for (const k of ['model', 'settings', 'preview', 'source']) {
      if (patch[k] === undefined) continue;
      const v = patch[k] === null ? undefined : EXTRAS[k](patch[k]);
      if (JSON.stringify(v) === JSON.stringify(p[k])) continue;
      if (v === undefined) delete p[k]; else p[k] = v;
      changed = true;
    }
    return changed;
  }
  /** Why the link to where a prompt was found cannot be kept, or ''. */
  const badLink = (s) => (isObj(s) && str(s.url, 4000).trim() && !webLink(s.url) ? 'The link must start with http:// or https://.' : '');

  /**
   * New prompt, or a new version of an existing one (same text = no new version). `source` as a word says how the
   * wording came to be (typed, edited, enhance ...); as { url, by } it says where the prompt was found. With
   * `fromRun`, a run that is already in the library gives back that prompt and saves nothing.
   */
  function save({ id, title, target, text, negative, source = 'typed', score = null, scoreLabel, note, approve = false, feature, evaluator, tags, favorite, model, settings, preview, fromRun } = {}) {
    const body = String(text || '').trim();
    if (!body) return { ok: false, error: 'Nothing to save.' };
    if (body.length > MAX_TEXT) return { ok: false, error: 'That prompt is longer than ' + MAX_TEXT.toLocaleString('en-US') + ' characters.' };
    const found = isObj(source) ? source : undefined;
    if (found) { if (badLink(found)) return { ok: false, error: badLink(found) }; source = 'typed'; }
    const at = stamp();
    let p = id ? find(String(id)) : null;
    const run = cleanRun(fromRun);
    if (!p && run) { const mine = load().prompts.find(x => x.fromRun === run); if (mine) return { ok: true, prompt: clone(mine), version: mine.current, existed: true }; }
    let created = false;
    if (!p) {
      const nid = freshId(id || title || body.slice(0, 40));
      p = { id: nid, title: String(title || body.slice(0, 50)).slice(0, MAX_TITLE), target: String(target || 'chat'), feature: feature || null, evaluator: evaluator || null, createdAt: at, updatedAt: at, tags: cleanTags(tags), favorite: favorite === true, current: null, versions: [] };
      if (run) p.fromRun = run;
      load().prompts.push(p);
      created = true;
    }
    const changed = setExtras(p, { model, settings, preview, source: found });
    const same = p.versions.find(v => v.text === body && (v.negative || '') === (negative || ''));
    if (same) { if (approve) { p.current = same.v; p.versions.forEach(v => { v.approved = v.v === same.v; }); p.updatedAt = at; } if (approve || changed) persist(); return { ok: true, prompt: clone(p), version: same.v, existed: true }; }
    const v = (p.versions.reduce((m, x) => Math.max(m, x.v), 0) || 0) + 1;
    // Rewording a prompt whose brackets are plain text keeps them so, until a new [name: default] is written into it.
    const was = p.versions.find(x => x.v === p.current);
    const plain = isPlain(was) && blankMatches(body).every(m => m[3] === undefined || was.text.includes(m[0]));
    p.versions.push({ v, text: body, negative: negative || undefined, source, date: at, approved: false, score: Number.isFinite(score) ? score : null, scoreLabel, note, ...(plain ? { plain: true } : {}) });
    if (approve || p.current == null) { p.current = v; p.versions.forEach(x => { x.approved = x.v === v; }); }
    p.updatedAt = at;
    persist();
    return { ok: true, prompt: clone(p), version: v, created };
  }

  /** Changes the title, target, tags, favourite mark, or a fact (model, settings, preview, source; null takes it off). The text is changed with save(), which keeps the old version. */
  function update(id, patch = {}) {
    const p = find(String(id));
    if (!p) return { ok: false, error: 'No prompt with that id.' };
    if (badLink(patch.source)) return { ok: false, error: badLink(patch.source) };
    let touched = false;
    if (typeof patch.title === 'string') { const t = patch.title.trim().slice(0, MAX_TITLE); if (!t) return { ok: false, error: 'Give it a name.' }; if (t !== p.title) { p.title = t; touched = true; } }
    if (typeof patch.target === 'string' && patch.target.trim() && patch.target.trim() !== p.target) { p.target = patch.target.trim().slice(0, 40); touched = true; }
    if (patch.tags !== undefined) p.tags = cleanTags(patch.tags);
    if (typeof patch.favorite === 'boolean') p.favorite = patch.favorite;
    setExtras(p, patch);
    // Starring or tagging does not move a prompt to the top of the list; renaming does.
    if (touched) p.updatedAt = stamp();
    persist();
    return { ok: true, prompt: clone(p) };
  }

  /** A copy of the version in use, as a new prompt of its own. The copy is not wired to any app feature. */
  function duplicate(id) {
    const p = find(String(id));
    if (!p) return { ok: false, error: 'No prompt with that id.' };
    const cur = p.versions.find(x => x.v === p.current) || p.versions[p.versions.length - 1];
    if (!cur) return { ok: false, error: 'That prompt has no text.' };
    const at = stamp();
    const title = (p.title + ' copy').slice(0, MAX_TITLE);
    const copy = { id: freshId(title), title, target: p.target, feature: null, evaluator: p.evaluator || null, createdAt: at, updatedAt: at, tags: cleanTags(p.tags), favorite: false, current: 1,
      versions: [{ v: 1, text: cur.text, negative: cur.negative || undefined, source: 'copy', date: at, approved: true, score: null, note: 'Copied from ' + p.title, ...(isPlain(cur) ? { plain: true } : {}) }] };
    setExtras(copy, clone(p)); // the run stays with the prompt that was saved from it
    load().prompts.push(copy);
    persist();
    return { ok: true, prompt: clone(copy) };
  }

  function approve(id, v) {
    const p = find(String(id));
    if (!p) return { ok: false, error: 'No prompt with that id.' };
    const ver = p.versions.find(x => x.v === Number(v));
    if (!ver) return { ok: false, error: 'No version ' + v + '.' };
    p.current = ver.v;
    p.versions.forEach(x => { x.approved = x.v === ver.v; });
    ver.approvedAt = stamp();
    p.updatedAt = ver.approvedAt;
    persist();
    return { ok: true, prompt: clone(p) };
  }

  function setScore(id, v, score, scoreLabel) {
    const p = find(String(id)); const ver = p && p.versions.find(x => x.v === Number(v));
    if (!ver) return { ok: false, error: 'Not found.' };
    ver.score = Number.isFinite(score) ? score : null; if (scoreLabel) ver.scoreLabel = scoreLabel;
    persist();
    return { ok: true };
  }

  /** Removes a saved prompt and hands it back, so the caller can put it back with restore(). */
  function remove(id) {
    const d = load(); const i = d.prompts.findIndex(p => p.id === String(id));
    if (i < 0) return { ok: false, error: 'No prompt with that id.' };
    const [removed] = d.prompts.splice(i, 1); persist();
    return { ok: true, removed: clone(removed) };
  }

  /**
   * Puts back a prompt exactly as it was, with its whole history: after remove() (undo of a
   * delete), or with `replace` over the prompt that is there now (undo of an edit).
   */
  function restore(record, { replace = false } = {}) {
    const p = normalisePrompt(isObj(record) ? clone(record) : null, stamp());
    if (!p || !p.versions.length) return { ok: false, error: 'Nothing to put back.' };
    const d = load(); const i = d.prompts.findIndex(x => x.id === p.id);
    if (i >= 0 && !replace) return { ok: false, error: 'A prompt with that id is already there.' };
    if (i < 0 && replace) return { ok: false, error: 'That prompt is no longer in the library.' };
    if (i >= 0) d.prompts[i] = p; else d.prompts.push(p);
    persist();
    return { ok: true, prompt: clone(p) };
  }

  /** The approved text a feature should use, or null. */
  function current(id) {
    const p = find(String(id)); if (!p) return null;
    const v = p.versions.find(x => x.v === p.current) || p.versions[p.versions.length - 1];
    return v ? { id: p.id, v: v.v, text: v.text, negative: v.negative, score: v.score } : null;
  }

  /** Everything (or the named prompts) as one plain object to write to a file. */
  function exportData({ ids } = {}) {
    const want = Array.isArray(ids) && ids.length ? new Set(ids.map(String)) : null;
    const prompts = list().filter(p => !want || want.has(p.id));
    return { app: 'LimeSauce', kind: 'prompt-library', version: STORE_VERSION, exportedAt: stamp(), count: prompts.length, prompts };
  }

  /**
   * Adds prompts from a file. Nothing already saved is replaced and the version in use never
   * changes: a prompt that is already here (same id and made at the same moment, or sharing a
   * version word for word) gains only the versions it lacks; anything else comes in as a new
   * prompt, renamed in the id if the id is taken.
   */
  function importData(data) {
    const parsed = parseImport(data, stamp());
    if (!parsed.ok) return { ok: false, error: parsed.error };
    let added = 0, updated = 0, skipped = 0;
    const ids = [];
    for (const inc of parsed.prompts) {
      const mine = find(inc.id);
      const sameOne = mine && (mine.createdAt === inc.createdAt || mine.versions.some(a => inc.versions.some(b => a.text === b.text)));
      if (sameOne) {
        let grew = false;
        for (const v of inc.versions) {
          if (mine.versions.some(a => a.text === v.text && (a.negative || '') === (v.negative || ''))) continue;
          const n = mine.versions.reduce((m, x) => Math.max(m, x.v), 0) + 1;
          mine.versions.push({ ...v, v: n, approved: false, source: v.source === 'built in' ? 'import' : v.source });
          grew = true;
        }
        const tags = cleanTags([...(mine.tags || []), ...inc.tags]);
        if (tags.length !== (mine.tags || []).length) { mine.tags = tags; grew = true; }
        if (inc.favorite && !mine.favorite) { mine.favorite = true; grew = true; }
        for (const k of Object.keys(EXTRAS)) if (inc[k] !== undefined && mine[k] === undefined) { mine[k] = inc[k]; grew = true; }
        if (grew) { updated++; ids.push(mine.id); } else skipped++;
        continue;
      }
      const p = { ...inc, id: mine ? freshId(inc.id) : inc.id };
      load().prompts.push(p); added++; ids.push(p.id);
    }
    if (added || updated) persist();
    return { ok: true, added, updated, skipped, invalid: parsed.invalid, ids };
  }

  return { list, get, status, save, update, duplicate, approve, setScore, remove, restore, current, exportData, importData, file };
}

/** The library text a feature should use instead of its built-in text: the approved version when the owner approved one
 * other than the built-in seed (v1), else null (the feature keeps its own text). Never throws; never seeds; never writes. */
function approvedText(dataDir, id) {
  try {
    if (!dataDir) return null;
    const lib = createLibrary({ dataDir, readOnly: true });
    const p = lib.get(id); const cur = lib.current(id);
    if (!cur || !p || p.current == null || cur.v <= 1 || !String(cur.text || '').trim()) return null;
    return { id, v: cur.v, text: String(cur.text) };
  } catch { return null; }
}

module.exports = { createLibrary, slug, FILE, V1_BACKUP, STORE_VERSION, MAX_TEXT, KINDS, blanksOf, webLink, cleanPreview, approvedText, kindOf, cleanTags, variablesOf, fillVariables, runMatcher, previewsFor, parseImport, normalisePrompt };
