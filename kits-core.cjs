// Kits: one folder per artist, client or account (DIRECTIVE-UPGRADES-16 item 2).
// A kit holds face references, a character sheet, a brand kit (colours, fonts, logo), style reference
// clips and screenshots, a motion note, the voice, a backstory, a findings link and default settings
// per tool (Clips style, Fireplace artist and scene, Creative Studio model and LoRA, Post account).
//
// Storage is plain and readable so an agent can be pointed at a kit folder:
//   <dataDir>/kits.json                 index (id, name, kind, folder, updatedAt)
//   <dataDir>/kits/<id>/kit.json        every field
//   <dataDir>/kits/<id>/README.md       the same in plain words (rewritten on every save)
//   <dataDir>/kits/<id>/faces/ character-sheet/ brand/ style-refs/   the files
// Unknown values are the literal string "TODO ..." and are listed as to-dos; nothing is invented.
// Uses: skills brandkit, obsidian, comfyui-local-generation (character sheet); repo ComfyUI.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 1)); fs.renameSync(t, f); };
const slash = (p) => String(p || '').replace(/\\/g, '/');
const isTodo = (v) => v == null || v === '' || (typeof v === 'string' && /^TODO\b/i.test(v.trim()));
const KINDS = ['artist', 'person', 'account', 'client'];
/** File slots: folder name inside the kit and the kit.json field that lists them. */
const SLOTS = {
  face: { dir: 'faces', field: 'faces', types: ['png', 'jpg', 'jpeg', 'webp'] },
  styleRef: { dir: 'style-refs', field: 'styleRefs', types: ['png', 'jpg', 'jpeg', 'webp', 'mp4', 'mov', 'webm', 'mkv'] },
  logo: { dir: 'brand', field: 'brand.logo', types: ['png', 'jpg', 'jpeg', 'webp', 'svg'] },
  sheetPanel: { dir: 'character-sheet', field: 'characterSheet.panels', types: ['png', 'jpg', 'jpeg', 'webp'] },
  sheet: { dir: 'character-sheet', field: 'characterSheet.sheet', types: ['png', 'jpg', 'jpeg', 'webp'] },
};
const DEFAULT_KEYS = ['clipsStyle', 'fireplaceArtist', 'fireplaceScene', 'studioModel', 'studioLora', 'postAccount'];

function slug(s) { return String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'kit'; }

/** A complete kit record with every field present (missing ones are TODO). */
function blankKit({ id, name, kind = 'artist', group = '' }) {
  return {
    v: 1, id, name, kind: KINDS.includes(kind) ? kind : 'artist', group,
    about: '',
    faces: [],
    characterSheet: { sheet: null, panels: [], from: null, model: null, at: null, check: null },
    brand: { colors: [], fonts: ['TODO: brand fonts'], logo: 'TODO: logo file' },
    styleRefs: [],
    motionNote: 'TODO: how this person moves on screen (camera, pace, transitions)',
    voice: { kokoro: 'TODO: Kokoro voice id', tone: 'TODO: how this person writes and speaks' },
    backstory: 'TODO: backstory or bio',
    findings: 'TODO: findings note for this person',
    defaults: { clipsStyle: 'TODO: Clips style', fireplaceArtist: null, fireplaceScene: 'TODO: Fireplace scene', studioModel: 'TODO: Creative Studio model', studioLora: 'TODO: Creative Studio LoRA', postAccount: 'TODO: Post account' },
    links: {},
    uses: { skills: ['brandkit', 'obsidian'], repos: [] },
    sources: {},
    createdAt: null, updatedAt: null,
  };
}

/** Everything still marked TODO (or empty where a value is needed), as {where, text}. */
function todosOf(k) {
  const out = [];
  const add = (where, v, text) => { if (isTodo(v)) out.push({ where, text: typeof v === 'string' && v.trim() ? todoWords(v).replace(/^TODO:?\s*/i, '') : text }); };
  if (!(k.faces || []).length) out.push({ where: 'faces', text: 'No face reference yet' });
  if (!(k.characterSheet && k.characterSheet.sheet)) out.push({ where: 'characterSheet', text: 'No character sheet yet' });
  if (!(k.brand && k.brand.colors && k.brand.colors.length)) out.push({ where: 'brand.colors', text: 'No brand colours yet' });
  (k.brand && k.brand.colors || []).forEach((c, i) => { if (c && isTodo(c.note) && c.note) add('brand.colors.' + i, c.note, 'confirm colour'); });
  [].concat(k.brand && k.brand.fonts || []).forEach((f, i) => add('brand.fonts.' + i, f, 'brand font'));
  add('brand.logo', k.brand && k.brand.logo, 'logo file');
  if (!(k.styleRefs || []).length) out.push({ where: 'styleRefs', text: 'No style reference clips or screenshots yet' });
  add('motionNote', k.motionNote, 'motion note');
  for (const key of ['kokoro', 'tone']) add('voice.' + key, k.voice && k.voice[key], 'voice ' + key);
  add('backstory', k.backstory, 'backstory');
  add('findings', k.findings, 'findings link');
  for (const key of DEFAULT_KEYS) if (!key.startsWith('fireplace') && k.defaults && k.defaults[key] !== null) add('defaults.' + key, k.defaults && k.defaults[key], key);
  return out;
}

/** Older records hold to-do lines that say "this kit"; people read "this person". */
const todoWords = (v) => (isTodo(v) ? String(v).replace(/\bthis kit\b/g, 'this person') : String(v));
function line(v) { return v == null ? '(none)' : todoWords(v); }
/** README.md: the kit in plain words, for the owner and for agents pointed at the folder. */
function readmeOf(k, folder) {
  const todos = todosOf(k);
  const files = (list) => (list && list.length ? list.map((f) => `- ${f}`).join('\n') : '- (none yet)');
  const d = k.defaults || {};
  return [
    `# Person: ${k.name}`,
    '',
    `This folder is everything LimeSauce needs to make content for one ${k.kind}: faces, look, voice, story and the settings each tool starts from.`,
    '',
    `- Kind: ${k.kind}${k.group ? ` (${k.group})` : ''}`,
    `- Folder: ${slash(folder)}`,
    `- Full data: kit.json in this folder (this file is rewritten from it on every save).`,
    k.about ? `- About: ${k.about}` : null,
    '',
    '## Faces', files(k.faces),
    '',
    '## Character sheet',
    k.characterSheet && k.characterSheet.sheet ? `- Sheet: ${k.characterSheet.sheet}` : '- Sheet: (none yet)',
    ...((k.characterSheet && k.characterSheet.panels) || []).map((p) => `- Panel: ${p}`),
    k.characterSheet && k.characterSheet.from ? `- Made from: ${k.characterSheet.from} with ${line(k.characterSheet.model)} on ${line(k.characterSheet.at)}` : null,
    k.characterSheet && k.characterSheet.check ? `- Identity check: ${k.characterSheet.check}` : null,
    '',
    '## Brand',
    `- Colours: ${(k.brand.colors || []).map((c) => `${c.hex}${c.use ? ` (${c.use})` : ''}${c.note ? ` [${c.note}]` : ''}`).join(', ') || '(none yet)'}`,
    `- Fonts: ${[].concat(k.brand.fonts || []).join(', ') || '(none yet)'}`,
    `- Logo: ${line(k.brand.logo)}`,
    '',
    '## Style references', files(k.styleRefs),
    '',
    '## Motion note', line(k.motionNote),
    '',
    '## Voice',
    `- Tone: ${line(k.voice.tone)}`,
    `- Kokoro voice: ${line(k.voice.kokoro)}`,
    '',
    '## Backstory', line(k.backstory),
    '',
    '## Findings', line(k.findings),
    '',
    '## Defaults per tool',
    `- Clips style: ${line(d.clipsStyle)}`,
    `- Creative Studio model: ${line(d.studioModel)}`,
    `- Creative Studio LoRA: ${line(d.studioLora)}`,
    `- Post account: ${line(d.postAccount)}`,
    '',
    '## Links', ...(Object.entries(k.links || {}).map(([a, b]) => `- ${a}: ${b}`)), Object.keys(k.links || {}).length ? null : '- (none)',
    '',
    '## Uses', `- Skills: ${(k.uses.skills || []).join(', ') || '(none)'}`, `- Repos: ${(k.uses.repos || []).join(', ') || '(none)'}`,
    '',
    ...((k.rules || []).length ? ['## Rules', ...k.rules.map((r) => `- ${r}`), ''] : []),
    ...((k.handlesNeeded || []).length ? ['## Handles still to fill in', ...k.handlesNeeded.map((r) => `- ${r}`), ''] : []),
    `## Still to fill in (${todos.length})`, ...(todos.length ? todos.map((t) => `- ${t.where}: ${t.text}`) : ['- Nothing.']),
    '',
    'Rule: values the vault or config does not hold stay TODO. Never invent age, birthplace, collaborators, links or credentials.',
    '',
  ].filter((x) => x !== null).join('\n');
}

/** The short vault note for a kit (agent area, rewritten on every save; kits-core owns it). */
function kitNoteText(k, folder) {
  const todo = todosOf(k);
  return [
    '---', `title: "${String(k.name).replace(/"/g, "'")}"`, 'type: "kit"', `kit_id: "${k.id}"`, `kit_folder: "${slash(folder)}"`, 'written_by: "LimeSauce people"', `updated: "${String(k.updatedAt || '').slice(0, 10)}"`, '---', '',
    `# ${k.name}`, '',
    `One folder per person (an artist, client or account) with their faces, look, voice, story and the settings every tool starts from.`, '',
    `- Kind: ${k.kind}`,
    `- Folder: \`${slash(folder)}\` (agents read README.md and kit.json there first)`,
    `- Edit it in LimeSauce: Library, then People.`,
    `- Voice: ${isTodo(k.voice && k.voice.tone) ? 'not set yet' : k.voice.tone}`,
    `- Still to fill in: ${todo.length}`, '',
    'Written by LimeSauce from this person\'s folder; changes made here are replaced on the next save.', '',
  ].join('\n');
}
const kitNoteRel = (k) => `Kits/${String(k.name).replace(/[<>:"/\\|?*#^[\]]+/g, '-').trim() || k.id}.md`;

function createKits({ dataDir, kitsDir = null, now = () => new Date().toISOString(), vaultGuard = null, agentArea = require('./vault-layout.cjs').names().agents }) {
  if (!dataDir) throw new Error('kits need a dataDir');
  const root = kitsDir || path.join(dataDir, 'kits');
  const indexFile = path.join(dataDir, 'kits.json');
  const folderOf = (id) => path.join(root, id);
  const fileOf = (id) => path.join(folderOf(id), 'kit.json');
  const index = () => readJson(indexFile, { v: 1, about: 'LimeSauce people index. One folder per person under the kits folder; kit.json holds every field.', kitsDir: slash(root), kits: [] });
  const validId = (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(id);

  function writeIndexEntry(k) {
    const ix = index(); ix.kitsDir = slash(root);
    const e = { id: k.id, name: k.name, kind: k.kind, group: k.group || '', folder: slash(folderOf(k.id)), updatedAt: k.updatedAt };
    const i = ix.kits.findIndex((x) => x.id === k.id);
    if (i >= 0) ix.kits[i] = e; else ix.kits.push(e);
    writeJson(indexFile, ix);
  }
  function persist(k) {
    const folder = folderOf(k.id);
    for (const s of new Set(Object.values(SLOTS).map((x) => x.dir))) fs.mkdirSync(path.join(folder, s), { recursive: true });
    k.updatedAt = now(); if (!k.createdAt) k.createdAt = k.updatedAt;
    writeJson(fileOf(k.id), k);
    fs.writeFileSync(path.join(folder, 'README.md'), readmeOf(k, folder));
    writeIndexEntry(k);
    // The kit's vault note lives in the agent area, written only through the vault guard.
    if (vaultGuard) {
      const rel = `${agentArea}/${kitNoteRel(k)}`;
      try { vaultGuard.writeFileSync(rel, kitNoteText(k, folder), { actor: 'agent', op: 'write' }); if (k.links.kitNote !== rel) { k.links = { ...k.links, kitNote: rel }; writeJson(fileOf(k.id), k); fs.writeFileSync(path.join(folder, 'README.md'), readmeOf(k, folder)); } } catch { /* a refused or offline vault never blocks the kit */ }
    }
    return k;
  }
  function raw(id) { if (!validId(id)) return null; const k = readJson(fileOf(id), null); return k && k.id === id ? k : null; }
  /** A kit for the UI: the record plus folder, absolute file paths and its to-do list. */
  function view(k) {
    const folder = folderOf(k.id);
    const abs = (rel) => (rel && !isTodo(rel) ? slash(path.join(folder, rel)) : null);
    const exists = (rel) => { const a = abs(rel); return !!(a && fs.existsSync(a)); };
    return {
      ...k, folder: slash(folder),
      files: {
        faces: (k.faces || []).filter(exists).map(abs),
        styleRefs: (k.styleRefs || []).filter(exists).map(abs),
        logo: exists(k.brand && k.brand.logo) ? abs(k.brand.logo) : null,
        sheet: exists(k.characterSheet && k.characterSheet.sheet) ? abs(k.characterSheet.sheet) : null,
        panels: ((k.characterSheet && k.characterSheet.panels) || []).filter(exists).map(abs),
      },
      todo: todosOf(k),
    };
  }
  function list() {
    return index().kits.map((e) => raw(e.id)).filter(Boolean).map((k) => {
      const v = view(k);
      return { id: v.id, name: v.name, kind: v.kind, group: v.group, folder: v.folder, about: v.about, face: v.files.faces[0] || v.files.sheet || null, faces: v.files.faces.length, hasSheet: !!v.files.sheet, todo: v.todo.length, defaults: v.defaults, voiceTone: v.voice && v.voice.tone, updatedAt: v.updatedAt };
    });
  }
  function get(id) { const k = raw(String(id || '')); return k ? view(k) : null; }

  function create({ id = null, name, kind = 'artist', group = '' } = {}) {
    const n = String(name || '').trim(); if (!n) return { ok: false, error: 'Give the person a name.' };
    let kid = id && validId(id) ? id : slug(n);
    if (raw(kid)) { if (id) return { ok: false, error: 'A person with that id exists.' }; let i = 2; while (raw(`${kid}-${i}`)) i++; kid = `${kid}-${i}`; }
    const k = persist(blankKit({ id: kid, name: n, kind, group }));
    return { ok: true, kit: view(k) };
  }
  const EDITABLE = ['name', 'kind', 'group', 'about', 'motionNote', 'backstory', 'findings'];
  /** Plain field edits from the Kits page. Files go through addFile. */
  function save(id, patch = {}) {
    const k = raw(String(id || '')); if (!k) return { ok: false, error: 'No such person.' };
    for (const f of EDITABLE) if (typeof patch[f] === 'string') k[f] = f === 'kind' && !KINDS.includes(patch[f]) ? k.kind : patch[f].slice(0, 8000);
    if (patch.voice && typeof patch.voice === 'object') for (const v of ['kokoro', 'tone']) if (typeof patch.voice[v] === 'string') k.voice[v] = patch.voice[v].slice(0, 2000);
    if (patch.defaults && typeof patch.defaults === 'object') for (const d of DEFAULT_KEYS) if (typeof patch.defaults[d] === 'string' || patch.defaults[d] === null) k.defaults[d] = patch.defaults[d];
    if (patch.brand && typeof patch.brand === 'object') {
      if (Array.isArray(patch.brand.colors)) k.brand.colors = patch.brand.colors.filter((c) => c && /^#[0-9a-f]{3,8}$/i.test(String(c.hex || ''))).map((c) => ({ hex: String(c.hex).toUpperCase(), use: String(c.use || '').slice(0, 120), ...(c.note ? { note: String(c.note).slice(0, 300) } : {}) }));
      if (Array.isArray(patch.brand.fonts)) k.brand.fonts = patch.brand.fonts.map((f) => String(f).slice(0, 200)).filter(Boolean);
    }
    return { ok: true, kit: view(persist(k)) };
  }
  /** Copy a file into the kit (originals are never moved). Returns the kit. */
  function addFile(id, slot, src, { name = null } = {}) {
    const k = raw(String(id || '')); if (!k) return { ok: false, error: 'No such person.' };
    const s = SLOTS[slot]; if (!s) return { ok: false, error: 'Unknown kind of file.' };
    const file = String(src || ''); if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) return { ok: false, error: 'That file is not on disk.' };
    const ext = path.extname(file).slice(1).toLowerCase(); if (!s.types.includes(ext)) return { ok: false, error: `That kind of file does not fit here (${s.types.join(', ')}).` };
    const base = slug(name || path.basename(file, path.extname(file))) + '.' + ext;
    let rel = `${s.dir}/${base}`; let i = 2;
    while (fs.existsSync(path.join(folderOf(k.id), rel))) rel = `${s.dir}/${base.replace(/\.[^.]+$/, '')}-${i++}.${ext}`;
    fs.mkdirSync(path.join(folderOf(k.id), s.dir), { recursive: true });
    fs.copyFileSync(file, path.join(folderOf(k.id), rel));
    if (s.field === 'brand.logo') k.brand.logo = rel;
    else if (s.field === 'characterSheet.sheet') k.characterSheet.sheet = rel;
    else if (s.field === 'characterSheet.panels') k.characterSheet.panels = [...(k.characterSheet.panels || []), rel];
    else k[s.field] = [...(k[s.field] || []), rel];
    return { ok: true, rel, kit: view(persist(k)) };
  }
  function removeFile(id, rel) {
    const k = raw(String(id || '')); if (!k) return { ok: false, error: 'No such person.' };
    const r = slash(rel); if (!r || r.includes('..')) return { ok: false, error: 'Bad file.' };
    k.faces = (k.faces || []).filter((x) => x !== r); k.styleRefs = (k.styleRefs || []).filter((x) => x !== r);
    if (k.brand.logo === r) k.brand.logo = 'TODO: logo file';
    if (k.characterSheet.sheet === r) k.characterSheet.sheet = null;
    k.characterSheet.panels = (k.characterSheet.panels || []).filter((x) => x !== r);
    // The file stays in the folder (nothing the owner added is deleted); it is only unlisted.
    return { ok: true, kit: view(persist(k)) };
  }
  /** Record a finished character sheet (character-sheet.cjs copies the files in first). */
  function setSheet(id, sheet) {
    const k = raw(String(id || '')); if (!k) return { ok: false, error: 'No such person.' };
    k.characterSheet = { ...k.characterSheet, ...sheet };
    return { ok: true, kit: view(persist(k)) };
  }

  /** The lines an agent job gets: where the kit is, what to read, what it uses. */
  function jobText(id) {
    const k = get(id); if (!k) return null;
    return [
      `Person: ${k.name} (${k.kind}). Folder: ${k.folder}`,
      'Read README.md and kit.json in that folder first. Use its faces, brand colours, voice and defaults; anything marked TODO is unknown, so ask instead of inventing it.',
      `Uses: skills ${(k.uses.skills || []).join(', ') || 'none'}; repos ${(k.uses.repos || []).join(', ') || 'none'}.`,
    ].join('\n');
  }
  /** Recipe input a kit fills in (explicit input still wins; recipes.cjs applies it). */
  function recipeInput(id, recipeId) {
    const k = raw(String(id || '')); if (!k) return {};
    const d = k.defaults || {}; const ok = (v) => (isTodo(v) ? undefined : v);
    const o = { kitId: k.id };
    if (recipeId === 'long-to-shorts') Object.assign(o, { account: ok(d.postAccount), style: ok(d.clipsStyle) });
    else if (recipeId === 'release-song') Object.assign(o, { artist: k.name, account: ok(d.postAccount) });
    else if (recipeId === 'fireplace-video') Object.assign(o, { artist: ok(d.fireplaceArtist), scene: ok(d.fireplaceScene), account: ok(d.postAccount) });
    else if (recipeId === 'character-reel') Object.assign(o, { account: ok(d.postAccount), voice: ok(k.voice && k.voice.kokoro), character: k.name });
    return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ''));
  }
  /** Which kit points at this Post account or Fireplace artist (for pages that already pick those). */
  function forDefault(key, value) { return list().find((k) => k.defaults && k.defaults[key] === value) || null; }

  return { root, indexFile, list, get, create, save, addFile, removeFile, setSheet, jobText, recipeInput, forDefault, folderOf: (id) => slash(folderOf(id)) };
}

module.exports = { createKits, blankKit, todosOf, readmeOf, kitNoteText, kitNoteRel, isTodo, slug, SLOTS, KINDS, DEFAULT_KEYS };
