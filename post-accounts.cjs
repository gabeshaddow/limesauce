'use strict';
// Post Studio account map: who posts where, in what voice, when, with which Clips edit style.
// Stored in <dataDir>/post-accounts.json. First run seeds it from the personal pack
// (personal/post-accounts.json: { accounts, artists }) when there is one, else from the owner profile.
// Anything still unknown is marked NEEDS and listed in plain words.
const fs = require('node:fs');
const path = require('node:path');
const { PLATFORMS } = require('./post-platforms.cjs');

const NEEDS = 'Needs your input';
const OWN_ID = 'my-posts';
const NEEDS_RE = /^Needs (your input|[A-Z][a-z]+)/; // older account files say 'Needs' and a name
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; // this PC's time zone
const BASE_AVOID = ['\u2014', 'game-changer', 'unlock', 'elevate', 'dive in', 'delve', 'tag a friend', 'comment below', 'like and share', 'link in bio below', 'smash that'];
const ENGAGEMENT_BAIT = ['tag a friend', 'comment yes', 'like if', 'share if', 'follow for follow', 'f4f', 'like and share', 'smash that'];



const isNeeds = (v) => typeof v === 'string' && NEEDS_RE.test(v);
const afterNeeds = (v) => v.replace(NEEDS_RE, '');

/** The personal pack's accounts and artists, or null on a PC without one. */
function packSeed() {
  const p = require('./personal-pack.cjs').read('post-accounts', null);
  return p && Array.isArray(p.accounts) ? { accounts: p.accounts, artists: p.artists && typeof p.artists === 'object' ? p.artists : {} } : null;
}

/** Collect every field still marked as needing input, as plain sentences. */
function needsList(accounts, artists = {}) {
  const out = [];
  for (const a of accounts) {
    for (const [p, h] of Object.entries(a.handles || {})) if (isNeeds(h)) out.push(`${a.name}: ${p} handle (${afterNeeds(h).replace(/^:\s*/, '') || 'not filled in'})`);
    if (isNeeds(a.linkInBio)) out.push(`${a.name}: link in bio`);
    if (a.viralStyleNote && isNeeds(a.viralStyleNote)) out.push(`${a.name}: Clips edit style (${afterNeeds(a.viralStyleNote).trim()})`);
  }
  for (const art of Object.values(artists || {})) if (isNeeds(art.handle)) out.push(`${art.name}: social handle for credits and mentions`);
  return out;
}

function validateAccount(a) {
  const errors = [];
  if (!a || typeof a !== 'object') return ['not an object'];
  if (!a.id || !/^[a-z0-9_-]{2,60}$/.test(a.id)) errors.push('id must be lowercase letters, digits, _ or -');
  if (!a.name) errors.push('name missing');
  if (!Array.isArray(a.platforms) || !a.platforms.length) errors.push('no platforms');
  const known = new Set(['youtube', 'tiktok', 'instagram', 'facebook', 'threads', 'x', 'bluesky', 'linkedin', 'pinterest', ...Object.keys(PLATFORMS)]);
  for (const p of a.platforms || []) if (!known.has(p)) errors.push('unknown platform ' + p);
  for (const w of Object.values(a.windows || {})) for (const r of w) if (!/^\d{2}:\d{2}-\d{2}:\d{2}$/.test(r)) errors.push('bad window ' + r);
  const text = JSON.stringify({ ...a, voice: { ...(a.voice || {}), avoid: [] } });
  if (text.includes('\u2014')) errors.push('em dash in account text');
  return errors;
}

/** First-run accounts for a new install: one account built from the owner profile (Settings > Profile), or none. */
function ownerAccounts(o) {
  const me = o || {};
  const id = String(me.mainAccount || '').toLowerCase().replace(/[^a-z0-9_-]+/g, '');
  const socials = Array.isArray(me.socials) ? me.socials : [];
  if (id.length < 2 && !socials.length) return [];
  const handles = {};
  for (const s of socials) { const p = String(s.platform || '').toLowerCase(); if (p && !handles[p]) handles[p] = s.handle; }
  const platforms = Object.keys(handles);
  if (!platforms.length) return [];
  return [{
    id: id.length >= 2 ? id : String(socials[0].handle).toLowerCase().replace(/[^a-z0-9_-]+/g, '').slice(0, 60) || 'me',
    name: me.artist || me.name || me.mainAccount || socials[0].handle, group: 'Main', active: true,
    platforms, handles,
    voice: { tone: 'plain, specific, first person', use: [], avoid: BASE_AVOID, emoji: 'low' },
    audience: me.about || '', pillars: [],
    windows: { default: ['18:00-21:00'] },
    hashtags: { core: [], rotate: [] },
    linkInBio: '',
  }];
}

function createPostAccounts({ dataDir, styles = null, seed = null, artists = null }) {
  const pack = seed ? null : packSeed();
  const seedAccounts = seed || (pack && pack.accounts) || [];
  const seedArtists = artists || (pack && pack.artists) || {};
  const file = path.join(dataDir, 'post-accounts.json');
  const write = (doc) => { fs.mkdirSync(dataDir, { recursive: true }); const t = file + '.tmp'; fs.writeFileSync(t, JSON.stringify(doc, null, 1)); fs.renameSync(t, file); };
  function read() {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (j && Array.isArray(j.accounts)) return j;
    } catch { /* first run */ }
    const doc = { v: 1, tz: TZ, seededFrom: pack ? 'personal pack' : 'owner profile', seededAt: new Date().toISOString(), accounts: seedAccounts, artists: seedArtists };
    write(doc);
    return doc;
  }
  const list = () => read().accounts;
  const get = (id) => list().find(a => a.id === id) || null;
  function save(account) {
    const errors = validateAccount(account);
    if (errors.length) return { ok: false, error: errors.join('; ') };
    const doc = read();
    const i = doc.accounts.findIndex(a => a.id === account.id);
    if (i >= 0) doc.accounts[i] = account; else doc.accounts.push(account);
    write(doc);
    return { ok: true, account };
  }
  /** Somebody with no account yet only ticks the places they post to: one plain account of their own, kept for next time. */
  function own(platforms) {
    const known = ['youtube', 'tiktok', 'instagram', 'facebook', 'threads', 'x', 'bluesky', 'linkedin', 'pinterest'];
    const picked = [...new Set((Array.isArray(platforms) ? platforms : []).map(String))].filter(p => known.includes(p));
    if (!picked.length) return { ok: false, error: 'Tick at least one place to post first.' };
    const have = get(OWN_ID);
    return save(have ? { ...have, platforms: picked } : {
      id: OWN_ID, name: 'My posts', group: 'Main', active: true, platforms: picked, handles: {},
      voice: { tone: 'plain, specific, first person', use: [], avoid: BASE_AVOID, emoji: 'low' }, audience: '', pillars: [],
      windows: { default: ['18:00-21:00'] }, hashtags: { core: [], rotate: [] }, linkInBio: '',
    });
  }
  /** Account with its Clips style resolved (styles = viral-styles createStyles instance). */
  function resolved(id) {
    const a = get(id);
    if (!a) return null;
    let style = null;
    if (styles) { try { style = (a.viralStyle && styles.get(a.viralStyle)) || styles.forAccount(a.name) || null; } catch { style = null; } }
    return { ...a, style: style ? { id: style.id, name: style.name } : null };
  }
  return { file, list, get, save, own, resolved, artists: () => read().artists || {}, needs: () => { const d = read(); return needsList(d.accounts, d.artists); }, tz: () => read().tz || TZ };
}

module.exports = { OWN_ID, createPostAccounts, ownerAccounts, validateAccount, needsList, isNeeds, packSeed, NEEDS, TZ, ENGAGEMENT_BAIT, BASE_AVOID };
