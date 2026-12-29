// One shared preset store for every panel (hardening Phase 6): %APPDATA%/CommandCenter/presets.json.
//
// A preset is the exact input of a run (seed included) under a name, filed under the panel that runs it:
//   { panel, id, name, input, seed, meta, builtin, fromJob, createdAt, updatedAt }
// Panels: studio (Create), studio-effects (Effects), clips (account presets of the old page), clips-look (My looks), clips-run (a Clips run: source
// and settings), fireplace, music,
// upscale, editor (export), recipe (any recipe; input.recipe names it), job (any other engine job).
// Each panel reads and writes only its own view. The old per-panel files (clips-presets.json,
// studio-presets-user.json) are migrated once into this store; each old file is first copied to
// <name>.bak-phase6 and is never deleted or changed.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PANELS = ['studio', 'studio-effects', 'clips', 'clips-look', 'clips-run', 'fireplace', 'music', 'upscale', 'editor', 'recipe', 'job'];
const PANEL_LABEL = { studio: 'Creative Studio', 'studio-effects': 'Effects', clips: 'Clips accounts', 'clips-look': 'Clips, my looks', 'clips-run': 'Clips', fireplace: 'Fireplace', music: 'Music', upscale: 'Make it sharper', editor: 'Editor export', recipe: 'Recipes', job: 'Jobs' };
const MAX_PER_PANEL = 200;

const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'preset';

function createPresetStore({ dataDir, now = () => Date.now(), migrate = true } = {}) {
  if (!dataDir) throw new Error('createPresetStore needs dataDir');
  const file = path.join(dataDir, 'presets.json');
  const last = file + '.bak'; // the save before this one
  const parse = (raw) => { try { const j = JSON.parse(raw); return j && Array.isArray(j.presets) ? j : null; } catch { return null; } };
  const put = (doc) => { fs.mkdirSync(dataDir, { recursive: true }); const t = file + '.tmp'; fs.writeFileSync(t, JSON.stringify(doc, null, 1)); fs.renameSync(t, file); };
  let keptRaw = null;
  /** null only when there is no file, or a damaged one with no good earlier save. A file that cannot be read right now throws, so it is never replaced. */
  function read() {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    const doc = parse(raw);
    if (doc) return doc;
    if (raw !== keptRaw) {
      const copy = `${file}.damaged-${now()}`;
      fs.copyFileSync(file, copy); keptRaw = raw;
      console.error('[presets] presets.json was damaged. A copy is kept at ' + copy);
    }
    let prev = null; try { prev = parse(fs.readFileSync(last, 'utf8')); } catch { /* no earlier save */ }
    if (prev) put(prev);
    return prev;
  }
  /** Saves after a good read, so the file being replaced is a good backup. */
  const write = (doc) => { if (fs.existsSync(file)) fs.copyFileSync(file, last); put(doc); };
  const iso = () => new Date(now()).toISOString();

  /** First open: build presets.json from the old per-panel files (each backed up first). */
  function migrateOld() {
    const doc = { v: 1, createdAt: iso(), seeded: {}, migrated: [], presets: [] };
    const backup = (f) => { const b = f + '.bak-phase6'; if (!fs.existsSync(b)) fs.copyFileSync(f, b); return b; };
    const clipsFile = path.join(dataDir, 'clips-presets.json');
    if (fs.existsSync(clipsFile)) {
      let j = null; try { j = JSON.parse(fs.readFileSync(clipsFile, 'utf8')); } catch { j = null; }
      const list = j && Array.isArray(j.presets) ? j.presets : [];
      const b = backup(clipsFile);
      for (const p of list) if (p && p.name) doc.presets.push({ panel: 'clips', id: slug(p.id || p.name), name: String(p.name).slice(0, 80), input: p.settings || {}, meta: { account: p.account || '' }, builtin: !!p.builtin, createdAt: iso(), updatedAt: p.updatedAt ? new Date(Number(p.updatedAt)).toISOString() : iso() });
      doc.seeded.clips = true;
      doc.migrated.push({ from: clipsFile.replace(/\\/g, '/'), backup: b.replace(/\\/g, '/'), panel: 'clips', count: list.length });
    }
    const userFile = path.join(dataDir, 'studio-presets-user.json');
    if (fs.existsSync(userFile)) {
      let j = null; try { j = JSON.parse(fs.readFileSync(userFile, 'utf8')); } catch { j = null; }
      const list = Array.isArray(j) ? j : j && Array.isArray(j.presets) ? j.presets : [];
      const b = backup(userFile);
      for (const p of list) if (p && p.id && p.name) { const { id, name, ...rest } = p; doc.presets.push({ panel: 'studio-effects', id: String(id), name: String(name).slice(0, 80), input: rest, createdAt: iso(), updatedAt: iso() }); }
      doc.migrated.push({ from: userFile.replace(/\\/g, '/'), backup: b.replace(/\\/g, '/'), panel: 'studio-effects', count: list.length });
    }
    put(doc); // not write(): a damaged file must not become the backup
    return doc;
  }
  const load = () => read() || (migrate ? migrateOld() : { v: 1, createdAt: iso(), seeded: {}, migrated: [], presets: [] });

  function view(panel) {
    if (!PANELS.includes(panel)) throw new Error('Unknown preset panel: ' + panel);
    const mine = (d) => d.presets.filter((p) => p.panel === panel);
    return {
      panel,
      list: () => mine(load()),
      get: (id) => mine(load()).find((p) => p.id === String(id)) || null,
      /** Never written before (lets Clips seed its built-in account presets exactly once). */
      seeded: () => !!(load().seeded || {})[panel],
      save(p = {}) {
        const name = String(p.name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
        if (!name) return { ok: false, error: 'Give the preset a name.' };
        if (p.input == null || typeof p.input !== 'object') return { ok: false, error: 'This preset has no settings to save.' };
        const d = load();
        const id = String(p.id || `${slug(name)}-${crypto.randomBytes(2).toString('hex')}`).slice(0, 80);
        const i = d.presets.findIndex((x) => x.panel === panel && x.id === id);
        const prev = i >= 0 ? d.presets[i] : null;
        if (!prev && mine(d).length >= MAX_PER_PANEL) return { ok: false, error: `You have ${MAX_PER_PANEL} presets here. Remove one first.` };
        const rec = { panel, id, name, input: JSON.parse(JSON.stringify(p.input)), ...(p.seed != null ? { seed: p.seed } : {}), ...(p.meta ? { meta: p.meta } : {}), ...(p.fromJob ? { fromJob: String(p.fromJob) } : {}), builtin: prev ? !!prev.builtin : !!p.builtin, createdAt: prev ? prev.createdAt : iso(), updatedAt: iso() };
        if (i >= 0) d.presets[i] = rec; else d.presets.unshift(rec);
        d.seeded = { ...(d.seeded || {}), [panel]: true };
        write(d);
        return { ok: true, preset: rec };
      },
      remove(id) {
        const d = load(); const n = d.presets.length;
        d.presets = d.presets.filter((x) => !(x.panel === panel && x.id === String(id)));
        if (d.presets.length === n) return { ok: false, error: 'No such preset.' };
        write(d); return { ok: true };
      },
      /** Replace this panel's whole list (keeps the panel's order), used by modules that edit in bulk. */
      replaceAll(list) {
        const d = load();
        d.presets = [...d.presets.filter((x) => x.panel !== panel), ...(list || []).map((p) => ({ ...p, panel }))];
        d.seeded = { ...(d.seeded || {}), [panel]: true };
        write(d); return { ok: true };
      },
    };
  }
  /** Additive schema migration owned by the store: `fn(doc)` must return a superset document.
   * presets.json is copied byte-for-byte to presets.json.bak-<label> before the first change
   * (never overwritten, never deleted); a no-op migration writes nothing. Refuses any result that
   * drops or alters an existing preset so user state can never be lost through this path. */
  function migrateDocument(fn, label) {
    if (!/^[a-z0-9-]{1,40}$/.test(String(label || ''))) throw new Error('migrateDocument needs a short label');
    const cur = read();
    if (!cur) return { ok: true, changed: false, reason: 'No saved presets yet.' };
    const next = fn(JSON.parse(JSON.stringify(cur)));
    if (!next || !Array.isArray(next.presets) || next.presets.length !== cur.presets.length || next.presets.some((p, i) => JSON.stringify(p) !== JSON.stringify(cur.presets[i])) || Object.keys(cur).some((k) => !Object.hasOwn(next, k) || (k !== 'templateContract' && JSON.stringify(next[k]) !== JSON.stringify(cur[k])))) return { ok: false, changed: false, error: 'Migration was not additive; nothing written.' };
    if (JSON.stringify(next) === JSON.stringify(cur)) return { ok: true, changed: false };
    const backup = file + '.bak-' + label;
    if (!fs.existsSync(backup)) fs.copyFileSync(file, backup);
    write(next);
    return { ok: true, changed: true, backup: backup.replace(/\\/g, '/') };
  }
  const all = () => load().presets;
  const info = () => { const d = load(); return { file: file.replace(/\\/g, '/'), migrated: d.migrated || [], counts: PANELS.reduce((o, k) => ({ ...o, [k]: d.presets.filter((p) => p.panel === k).length }), {}) }; };
  return { view, all, info, file, load, migrateDocument };
}

module.exports = { createPresetStore, PANELS, PANEL_LABEL, slug };
