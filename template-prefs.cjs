'use strict';
// Control > Settings > Templates: which Figgsfield templates show, in what order, and template folders
// The owner imports. Saved in DATA_DIR/template-prefs.json; config/templates.json is never edited.
// A template folder holds template.json (one entry, or { templates: [...] }, in the config/templates.json
// entry format) and optionally preview.mp4/webm/webp/png/jpg. Imported entries must add a new
// template (id "tpl:<words>"): they can never overlay or replace a built-in one. The folder is re-read on
// every gallery load, so editing its template.json updates the card. The preview file is copied once into
// LimeSauce's own folder and added to the Library (origin "Templates"), so the card shows it like any
// other real output. The template contract still validates every entry before a card can launch.
const fs = require('node:fs');
const path = require('node:path');

const ID_RE = /^tpl:[a-z0-9][a-z0-9-]{1,60}$/;
const PREVIEW_RE = /^preview\.(mp4|webm|webp|png|jpe?g|gif)$/i;
const VIDEO_EXT = new Set(['.mp4', '.webm']);

function readEntries(dir) {
  let doc;
  try { doc = JSON.parse(fs.readFileSync(path.join(dir, 'template.json'), 'utf8')); }
  catch (e) { return { entries: [], error: e.code === 'ENOENT' ? 'No template.json in this folder.' : 'template.json is not valid JSON.' }; }
  const list = Array.isArray(doc && doc.templates) ? doc.templates : [doc];
  const entries = [], errors = [];
  for (const e of list) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) { errors.push('An entry is not an object.'); continue; }
    if (e.extends != null) { errors.push(`${e.id || 'An entry'} uses "extends": imported templates cannot change built-in ones.`); continue; }
    if (!ID_RE.test(String(e.id || ''))) { errors.push(`"${e.id || ''}" is not a valid id. Use tpl: then lowercase words joined by dashes.`); continue; }
    entries.push(e);
  }
  return { entries, error: errors.length ? errors.join(' ') : null };
}

function createTemplatePrefs({ file, previewsDir, addAsset = null }) {
  const load = () => { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; } };
  const norm = (p) => ({ hidden: Array.isArray(p.hidden) ? p.hidden.filter((x) => typeof x === 'string') : [], order: Array.isArray(p.order) ? p.order.filter((x) => typeof x === 'string') : [], folders: Array.isArray(p.folders) ? p.folders.filter((f) => f && typeof f.path === 'string') : [], uses: p.uses && typeof p.uses === 'object' && !Array.isArray(p.uses) ? p.uses : {} });
  let prefs = norm(load());
  const save = () => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(prefs, null, 1)); };

  // id -> folder for the entries the last merge really added (a folder entry that collides is not "imported").
  let merged = new Map();
  /** config/templates.json plus every imported folder's entries (with their preview rule). */
  function mergeDocument(doc) {
    merged = new Map();
    if (!doc || !Array.isArray(doc.templates) || !prefs.folders.length) return doc;
    const extra = [];
    const taken = new Set(doc.templates.map((t) => t && (t.id || t.extends)).filter(Boolean));
    for (const f of prefs.folders) {
      const { entries } = readEntries(f.path);
      for (const e of entries) {
        if (taken.has(e.id)) continue; // never shadow a built-in or an earlier folder
        taken.add(e.id);
        merged.set(e.id, f);
        const withPreview = f.previews && f.previews[e.id] && e.example == null ? { ...e, example: f.previews[e.id] } : e;
        extra.push(withPreview);
      }
    }
    return { ...doc, templates: [...doc.templates, ...extra] };
  }

  /** Gallery order and on/off. New templates join at the end, shown. */
  function arrange(templates) {
    const pos = new Map(prefs.order.map((id, i) => [id, i]));
    const hidden = new Set(prefs.hidden);
    return templates
      .map((t, i) => { const f = merged.get(t.id); return { t: { ...t, enabled: !hidden.has(t.id), imported: !!f, addedAt: f ? f.at || null : null }, i }; })
      .sort((a, b) => (pos.has(a.t.id) ? pos.get(a.t.id) : 1e6 + a.i) - (pos.has(b.t.id) ? pos.get(b.t.id) : 1e6 + b.i))
      .map((x) => x.t);
  }

  // Uses: one per "Use template" click that passed its check. HOT = the top 3 with at least 3 uses in 14 days.
  const DAY = 86400000;
  function recordUse(id, at = Date.now()) {
    const key = String(id || '');
    if (!key) return;
    const keep = (prefs.uses[key] || []).filter((t) => at - Date.parse(t) < 30 * DAY);
    keep.push(new Date(at).toISOString());
    prefs.uses[key] = keep.slice(-200); save();
  }
  function hotIds(now = Date.now()) {
    return Object.entries(prefs.uses)
      .map(([id, ts]) => [id, (Array.isArray(ts) ? ts : []).filter((t) => now - Date.parse(t) < 14 * DAY).length])
      .filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id]) => id);
  }

  function setEnabled(id, on) {
    const s = new Set(prefs.hidden);
    if (on) s.delete(String(id)); else s.add(String(id));
    prefs.hidden = [...s]; save();
    return { ok: true };
  }
  function setOrder(ids) {
    if (!Array.isArray(ids)) return { ok: false, error: 'Order must be a list.' };
    prefs.order = [...new Set(ids.map(String))].slice(0, 500); save();
    return { ok: true };
  }

  async function importFolder(dir, { takenIds = [] } = {}) {
    const d = path.resolve(String(dir || ''));
    if (!dir || !fs.existsSync(d) || !fs.statSync(d).isDirectory()) return { ok: false, error: 'Pick a folder.' };
    if (prefs.folders.some((f) => path.resolve(f.path) === d)) return { ok: false, error: 'That folder is already imported.' };
    const read = readEntries(d);
    const taken = new Set(takenIds);
    const entries = read.entries.filter((e) => !taken.has(e.id));
    const clash = read.entries.filter((e) => taken.has(e.id)).map((e) => e.id);
    const error = [read.error, clash.length ? `${clash.join(', ')} already exist${clash.length === 1 ? 's' : ''}: imported templates cannot change built-in ones.` : null].filter(Boolean).join(' ') || null;
    if (!entries.length) return { ok: false, error: error || 'No templates in template.json.' };
    const previews = {};
    const pv = fs.readdirSync(d).find((n) => PREVIEW_RE.test(n));
    if (pv) {
      const ext = path.extname(pv).toLowerCase();
      for (const e of entries) {
        const slug = 'template-' + e.id.slice(4);
        const dest = path.join(previewsDir, slug + ext);
        fs.mkdirSync(previewsDir, { recursive: true });
        fs.copyFileSync(path.join(d, pv), dest);
        if (addAsset) { try { await addAsset(dest, { origin: 'Templates', title: (e.name || e.id) + ' preview' }); } catch { /* the card then shows the first-run tile */ } }
        previews[e.id] = { origin: 'Templates', type: VIDEO_EXT.has(ext) ? 'video' : 'image', match: '^' + slug.replace(/[-]/g, '\\-') + '\\.' };
      }
    }
    prefs.folders.push({ path: d, ids: entries.map((e) => e.id), previews, at: new Date().toISOString() });
    save();
    return { ok: true, added: entries.map((e) => e.id), note: error };
  }

  function removeFolder(dir) {
    const d = path.resolve(String(dir || ''));
    const n = prefs.folders.length;
    prefs.folders = prefs.folders.filter((f) => path.resolve(f.path) !== d);
    if (prefs.folders.length === n) return { ok: false, error: 'That folder is not imported.' };
    save();
    return { ok: true };
  }

  function folders() {
    return prefs.folders.map((f) => { const r = readEntries(f.path); return { path: f.path, ids: r.entries.map((e) => e.id), error: fs.existsSync(f.path) ? r.error : 'The folder is gone.' }; });
  }

  return { mergeDocument, arrange, recordUse, hotIds, setEnabled, setOrder, importFolder, removeFolder, folders, get: () => ({ ...prefs }) };
}

module.exports = { createTemplatePrefs, readEntries };
