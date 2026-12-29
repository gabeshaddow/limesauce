'use strict';
// Viral edit styles as data. Built-in presets live in config/viral-styles/<id>.json (measured targets +
// exact render parameters). The owner's own edited or new presets and the account -> style map live in
// <dataDir>/viral-styles.json, so built-ins can be updated without losing his changes.
const fs = require('node:fs');
const path = require('node:path');

const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'style';
const PASS_KEYS = ['pacing', 'hook', 'emphasis', 'zooms', 'captions', 'sfx', 'music', 'loudness', 'ending', 'finish', 'broll'];

// Looks that came from another product, or from one person's channel, left the app in v3 (2026-12-23). A project,
// recipe or setting that still names one gets the closest look we keep.
const RETIRED = {
  'story-faceless': 'story-voice',
  'fs-brat-lyrics': 'hiphop-interview', 'fs-bratcut': 'hiphop-interview', 'fs-classic-brat': 'hiphop-interview', 'fs-flashy': 'hiphop-interview', 'fs-inverted': 'hiphop-interview', 'fs-deep-grunge': 'hiphop-interview', 'fs-vhs-retro': 'hiphop-interview', 'fs-teal-orange': 'hiphop-interview', 'fs-cyan-stretch': 'hiphop-interview', 'fs-echo-brat': 'hiphop-interview', 'fs-invert-stretch': 'hiphop-interview',
  'fs-karaoke-pink': 'podcast-clip', 'fs-tiktok-default': 'hormozi-education', 'fs-disposable': 'hormozi-education',
  'fs-bw-mono': 'story-voice', 'fs-cinematic': 'story-voice', 'fs-dream-glow': 'story-voice', 'fs-elegant': 'story-voice', 'fs-flicker': 'story-voice', 'fs-fontcycle-echo': 'story-voice',
};

function isObj(x) { return x && typeof x === 'object' && !Array.isArray(x); }
function merge(a, b) { const o = { ...(a || {}) }; for (const [k, v] of Object.entries(b || {})) o[k] = isObj(v) && isObj(o[k]) ? merge(o[k], v) : v; return o; }

/** Apply targetOverrides on top of the measured targets. */
function effectiveTargets(p) { return merge(p.targets || {}, p.targetOverrides || {}); }

/** Normalise a preset (from disk or from the UI). Keeps only known render sections and plain data. */
function normalizeStyle(p) {
  const name = String((p && p.name) || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!name) return null;
  const render = {};
  for (const k of PASS_KEYS) if (isObj(p.render && p.render[k])) render[k] = JSON.parse(JSON.stringify(p.render[k]));
  if (p.render && typeof p.render.progressBar === 'boolean') render.progressBar = p.render.progressBar;
  return {
    id: slug(p.id || name), name, genre: String(p.genre || '').slice(0, 20),
    description: String(p.description || '').replace(/\u2014/g, ', ').slice(0, 300),
    accounts: Array.isArray(p.accounts) ? p.accounts.map(String).slice(0, 20) : [],
    render, targets: isObj(p.targets) ? p.targets : {}, targetOverrides: isObj(p.targetOverrides) ? p.targetOverrides : {},
    measured: isObj(p.measured) ? p.measured : null, version: Number(p.version) || 1,
  };
}

function createStyles({ configDir, dataDir }) {
  const userFile = path.join(dataDir, 'viral-styles.json');
  const readUser = () => { try { const j = JSON.parse(fs.readFileSync(userFile, 'utf8')); return { styles: Array.isArray(j.styles) ? j.styles : [], accounts: isObj(j.accounts) ? j.accounts : {} }; } catch { return { styles: [], accounts: {} }; } };
  const writeUser = (u) => { fs.mkdirSync(dataDir, { recursive: true }); const t = userFile + '.tmp'; fs.writeFileSync(t, JSON.stringify({ v: 1, ...u }, null, 1)); fs.renameSync(t, userFile); };
  function builtins() {
    const out = [];
    let names = [];
    try { names = fs.readdirSync(configDir).filter(n => n.endsWith('.json') && n !== 'metrics.json'); } catch { /* none */ }
    for (const n of names.sort()) { try { const s = normalizeStyle(JSON.parse(fs.readFileSync(path.join(configDir, n), 'utf8'))); if (s) out.push({ ...s, builtin: true }); } catch { /* skip */ } }
    return out;
  }
  function list() {
    const u = readUser();
    const byId = new Map(builtins().map(s => [s.id, s]));
    for (const s of u.styles) { const n = normalizeStyle(s); if (n) byId.set(n.id, { ...n, builtin: byId.has(n.id) && byId.get(n.id).builtin, edited: byId.has(n.id), updatedAt: s.updatedAt || 0 }); }
    return [...byId.values()].map(s => ({ ...s, effectiveTargets: effectiveTargets(s) }));
  }
  const get = (id) => { const all = list(), find = (x) => all.find(s => s.id === x) || null; return find(String(id)) || (Object.hasOwn(RETIRED, String(id)) ? find(RETIRED[id]) : null); };
  function save(p) {
    const n = normalizeStyle(p);
    if (!n) return { ok: false, error: 'Give the style a name.' };
    const u = readUser();
    const i = u.styles.findIndex(s => slug(s.id || s.name) === n.id);
    const rec = { ...n, updatedAt: Date.now() };
    if (i >= 0) u.styles[i] = rec; else u.styles.push(rec);
    if (u.styles.length > 60) return { ok: false, error: 'You have 60 saved styles. Remove one first.' };
    writeUser(u);
    return { ok: true, style: get(n.id), styles: list() };
  }
  /** Remove a user style, or reset an edited built-in back to the shipped version. */
  function remove(id) {
    const u = readUser();
    const next = u.styles.filter(s => slug(s.id || s.name) !== String(id));
    if (next.length === u.styles.length) return { ok: false, error: 'That style has no saved changes to remove.' };
    u.styles = next; writeUser(u);
    return { ok: true, styles: list() };
  }
  /** Account -> style id. Built-in accounts lists, then the personal pack, then the user's own choices. */
  function accounts() {
    const map = {};
    for (const s of builtins()) for (const a of s.accounts) if (!map[a]) map[a] = s.id;
    const pack = require('./personal-pack.cjs').read('viral-style-accounts', {});
    return { ...map, ...(pack && typeof pack === 'object' ? pack : {}), ...readUser().accounts };
  }
  function setAccount(account, styleId) {
    const a = String(account || '').trim().slice(0, 60);
    if (!a) return { ok: false, error: 'Pick an account.' };
    if (styleId && !get(styleId)) return { ok: false, error: 'No such style.' };
    const u = readUser();
    if (styleId) u.accounts[a] = String(styleId); else delete u.accounts[a];
    writeUser(u);
    return { ok: true, accounts: accounts() };
  }
  const forAccount = (account) => { const id = accounts()[account]; return id ? get(id) : null; };
  return { list, get, save, remove, accounts, setAccount, forAccount, userFile };
}

module.exports = { createStyles, RETIRED, normalizeStyle, effectiveTargets, merge, slug, PASS_KEYS };
