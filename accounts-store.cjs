'use strict';
// Accounts: where every connected account, its readings and its refresh state are kept.
// One file, <data dir>/accounts.json. Any number of accounts per platform; the list order is the order shown.
//
// Readings are the only source of numbers: a count shown anywhere in the app is the newest reading that was
// really fetched, with the time it was fetched. No reading means no number (null), never zero and never a guess.
//
// First run moves in what older versions kept, without changing or deleting the old files:
//   owner.json            social handles and the YouTube handle
//   home-accounts.json    the follower history Home had collected
//   post-accounts.json    the handles of each Post account
const fs = require('node:fs');
const path = require('node:path');
const { PLATFORMS, platformId, cleanHandle, accountId, int } = require('./accounts-platforms.cjs');

const VERSION = 2;
const MAX_READINGS = 3000; // per account: years of history at four reads a day
const MAX_TRASH = 20;
const DAY = 86400000;
const STALE_MS = 36 * 3600000;
const STATUSES = ['waiting', 'fine', 'needs_key', 'could_not_read', 'rate_limited'];

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const iso = (ms) => new Date(ms).toISOString();
const validAt = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v));
const str = (v, max) => (typeof v === 'string' ? v.replace(/[\r\n\t]+/g, ' ').trim().slice(0, max) : '');

/** One reading, or null when it holds no real follower count or no real time. */
function cleanReading(r) {
  if (!r || typeof r !== 'object' || !validAt(r.at)) return null;
  const followers = int(r.followers);
  if (followers == null) return null;
  return { at: iso(Date.parse(r.at)), followers, views: int(r.views), likes: int(r.likes), posts: int(r.posts), source: str(r.source, 60) || 'unknown', precision: r.precision === 'rounded' ? 'rounded' : 'exact' };
}

/**
 * Change over a number of days, from real readings only: the newest reading minus the last one at least that
 * many days older. `full` is true only when that really is the period named: the base is at most a quarter of a
 * period further back (half a day for the day), and (when the time now is given) the newest reading is not an old one.
 * A shorter history, a gap in the readings or an old newest reading gives `full: false`, so the screen names
 * the real date it started from instead of claiming "in 7 days". Null when there is nothing to compare.
 */
function changeOver(readings, days, nowMs = null) {
  const list = readings || [];
  const latest = list[list.length - 1];
  if (!latest || list.length < 2) return null;
  const cut = Date.parse(latest.at) - days * DAY;
  let base = null;
  for (const r of list) { if (Date.parse(r.at) <= cut) base = r; else break; }
  let full = !!base && Date.parse(base.at) >= cut - Math.max(days * 0.25, 0.5) * DAY;
  if (full && nowMs != null && nowMs - Date.parse(latest.at) > STALE_MS) full = false;
  if (!base) base = list[0];
  if (base === latest) return null;
  return { delta: latest.followers - base.followers, since: base.at, full };
}

function blankDoc() { return { version: VERSION, accounts: [], readings: {}, state: {}, pause: {}, trash: [], migrated: null }; }
const blankState = () => ({ status: 'waiting', error: null, attemptedAt: null, lastSuccessAt: null, nextAt: null, failures: 0, name: '', avatarUrl: '', avatarFile: '' });

/** Read the older files (never written to) and return the accounts and readings they hold. */
function legacyImport(dataDir) {
  const found = []; // { platform, handle, label, readings, legacy }
  const from = [];
  const skipped = []; // what an old file named but could not become an account: kept word for word, never dropped silently
  const skip = (file, platformRaw, handleRaw) => { const row = { from: file, platform: str(String(platformRaw == null ? '' : platformRaw), 40), handle: str(String(handleRaw == null ? '' : handleRaw), 200) }; if ((row.platform || row.handle) && skipped.length < 200 && !skipped.some((x) => x.from === row.from && x.platform === row.platform && x.handle === row.handle)) skipped.push(row); };
  let file = '';
  const add = (platformRaw, handleRaw, label = '') => {
    const platform = platformId(platformRaw);
    if (!platform) { skip(file, platformRaw, handleRaw); return null; }
    const c = cleanHandle(platform, handleRaw);
    if (!c.ok) { skip(file, platformRaw, handleRaw); return null; }
    const id = accountId(platform, c.handle);
    let row = found.find((x) => x.id === id);
    if (!row) { row = { id, platform, handle: c.handle, label: '', readings: [], legacy: [] }; found.push(row); }
    if (label && !row.label) row.label = str(label, 60);
    return row;
  };
  const owner = readJson(path.join(dataDir, 'owner.json'));
  if (owner && typeof owner === 'object') {
    let n = 0; file = 'owner.json';
    for (const s of Array.isArray(owner.socials) ? owner.socials : []) if (s && add(s.platform, s.handle)) n++;
    if (owner.youtube && owner.youtube.handle && add('youtube', owner.youtube.handle, owner.youtube.name)) n++;
    if (n) from.push('owner.json');
  }
  const home = readJson(path.join(dataDir, 'home-accounts.json'));
  if (home && home.accounts && typeof home.accounts === 'object') {
    let n = 0; file = 'home-accounts.json';
    for (const [oldId, s] of Object.entries(home.accounts)) {
      // Old ids were "<platform>-<handle>" in lower case.
      const cut = String(oldId).indexOf('-');
      const platform = cut > 0 ? platformId(oldId.slice(0, cut)) : '';
      if (!platform) { skip(file, '', oldId); continue; }
      const row = found.find((x) => x.id === accountId(platform, oldId.slice(cut + 1))) || add(platform, oldId.slice(cut + 1));
      if (!row) continue;
      for (const h of Array.isArray(s && s.history) ? s.history : []) {
        // A number the user typed in ("user snapshot") was never fetched, so it is not a reading, dated or not.
        const typed = !!h && h.source === 'user snapshot';
        // The old public reads took YouTube's and Instagram's short forms ("33.3K") as whole numbers.
        const rounded = !!h && ((platform === 'youtube' && h.count >= 1000) || (platform === 'instagram' && h.count >= 10000));
        const r = typed ? null : cleanReading({ at: h && h.at, followers: h && h.count, source: (h && h.source) || 'public profile', precision: rounded ? 'rounded' : 'exact' });
        if (r) { row.readings.push(r); n++; } else if (h && int(h.count) != null) row.legacy.push({ count: h.count, source: str(h.source, 60) || 'unknown', ...(validAt(h.at) ? { at: h.at } : {}) }); // kept, never shown as a reading
      }
    }
    if (n || Object.keys(home.accounts).length) from.push('home-accounts.json');
  }
  const post = readJson(path.join(dataDir, 'post-accounts.json'));
  if (post && Array.isArray(post.accounts)) {
    let n = 0; file = 'post-accounts.json';
    for (const a of post.accounts) for (const [p, h] of Object.entries((a && a.handles) || {})) {
      if (typeof h !== 'string' || /^Needs /.test(h)) continue;
      if (add(p, h, a.name)) n++;
    }
    if (n) from.push('post-accounts.json');
  }
  for (const row of found) {
    row.readings.sort((x, y) => Date.parse(x.at) - Date.parse(y.at));
    row.readings = row.readings.filter((r, i, all) => i === 0 || r.at !== all[i - 1].at);
  }
  return { found, from, skipped };
}

function createAccountStore({ dataDir, now = () => Date.now() }) {
  const file = path.join(dataDir, 'accounts.json');
  let doc = readJson(file);
  let fresh = false;
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.accounts)) { doc = blankDoc(); fresh = true; }
  doc = { ...blankDoc(), ...doc, version: VERSION };
  for (const k of ['readings', 'state', 'pause']) if (!doc[k] || typeof doc[k] !== 'object') doc[k] = {};
  if (!Array.isArray(doc.trash)) doc.trash = [];

  function save() {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(doc, null, 1));
    fs.renameSync(file + '.tmp', file);
  }
  const has = (id) => doc.accounts.some((a) => a.id === id);
  const get = (id) => doc.accounts.find((a) => a.id === id) || null;
  const stateOf = (id) => (doc.state[id] ||= blankState());
  const readingsOf = (id) => (doc.readings[id] ||= []);

  if (fresh) {
    const { found, from, skipped } = legacyImport(dataDir);
    for (const row of found) {
      doc.accounts.push({ id: row.id, platform: row.platform, handle: row.handle, label: row.label, addedAt: iso(now()) });
      doc.readings[row.id] = row.readings;
      const st = stateOf(row.id);
      const last = row.readings[row.readings.length - 1];
      if (last) { st.status = 'fine'; st.lastSuccessAt = last.at; }
      if (row.legacy.length) st.legacy = row.legacy;
    }
    doc.migrated = { at: iso(now()), from, accounts: found.length, readings: found.reduce((n, r) => n + r.readings.length, 0), skipped };
    if (found.length || skipped.length) save();
  }

  function add({ platform, handle, label = '' } = {}) {
    const p = platformId(platform);
    if (!p) return { ok: false, error: 'Pick a platform first.' };
    const c = cleanHandle(p, handle);
    if (!c.ok) return c;
    const id = accountId(p, c.handle);
    if (has(id)) return { ok: false, error: `${PLATFORMS[p].label} ${c.handle} is already in your accounts.`, id };
    const account = { id, platform: p, handle: c.handle, label: str(label, 60), addedAt: iso(now()) };
    doc.accounts.push(account); stateOf(id); readingsOf(id);
    // The same account removed earlier and added again gets its own history back.
    const i = doc.trash.findIndex((t) => t.account.id === id);
    if (i >= 0) { const t = doc.trash.splice(i, 1)[0]; doc.readings[id] = t.readings || []; doc.state[id] = { ...blankState(), ...(t.state || {}), nextAt: null, failures: 0 }; }
    save();
    return { ok: true, account };
  }
  function rename(id, label) {
    const a = get(id); if (!a) return { ok: false, error: 'That account is not in the list.' };
    a.label = str(label, 60); save();
    return { ok: true, account: a };
  }
  /** New order: the ids given come first in that order; any not named keep their place after them. */
  function reorder(ids) {
    const want = (Array.isArray(ids) ? ids : []).filter((id, i, all) => has(id) && all.indexOf(id) === i);
    doc.accounts = [...want.map(get), ...doc.accounts.filter((a) => !want.includes(a.id))];
    save();
    return { ok: true };
  }
  /** Remove an account. Its readings go to the trash with it, so Undo brings everything back. */
  function remove(id) {
    const index = doc.accounts.findIndex((a) => a.id === id);
    if (index < 0) return { ok: false, error: 'That account is not in the list.' };
    const [account] = doc.accounts.splice(index, 1);
    doc.trash.unshift({ account, readings: doc.readings[id] || [], state: doc.state[id] || blankState(), index, removedAt: iso(now()) });
    doc.trash = doc.trash.slice(0, MAX_TRASH);
    delete doc.readings[id]; delete doc.state[id];
    save();
    return { ok: true, removed: account };
  }
  /** Undo a remove: the account returns to its old place with its history. */
  function restore(id) {
    const i = id ? doc.trash.findIndex((t) => t.account.id === id) : 0;
    const t = doc.trash[i];
    if (!t) return { ok: false, error: 'Nothing to bring back.' };
    doc.trash.splice(i, 1);
    if (has(t.account.id)) return { ok: false, error: 'That account is already in the list.' };
    doc.accounts.splice(Math.min(t.index, doc.accounts.length), 0, t.account);
    doc.readings[t.account.id] = t.readings || [];
    doc.state[t.account.id] = { ...blankState(), ...(t.state || {}) };
    save();
    return { ok: true, account: t.account };
  }
  /** Add one real reading. Returns false (and stores nothing) when it has no real count or time. */
  function addReading(id, reading, { saveNow = true } = {}) {
    if (!has(id)) return false;
    const r = cleanReading(reading);
    if (!r) return false;
    const list = readingsOf(id);
    if (list.some((x) => x.at === r.at)) return false;
    list.push(r);
    list.sort((x, y) => Date.parse(x.at) - Date.parse(y.at));
    if (list.length > MAX_READINGS) list.splice(0, list.length - MAX_READINGS);
    if (saveNow) save();
    return true;
  }
  function setState(id, patch, { saveNow = true } = {}) {
    if (!has(id)) return null;
    const st = Object.assign(stateOf(id), patch);
    if (!STATUSES.includes(st.status)) st.status = 'could_not_read';
    if (saveNow) save();
    return st;
  }
  const pausedUntil = (platform) => { const t = Date.parse(doc.pause[platform] || ''); return Number.isFinite(t) && t > now() ? t : 0; };
  function pause(platform, untilMs) { if (untilMs > pausedUntil(platform)) { doc.pause[platform] = iso(untilMs); save(); } }

  /** One account as the screens show it. Every number is from a stored reading or is null. */
  function viewOf(a) {
    const p = PLATFORMS[a.platform];
    const st = stateOf(a.id), list = readingsOf(a.id), latest = list[list.length - 1] || null;
    // Views, likes and posts come from the newest reading only: an older value is not carried forward.
    return {
      id: a.id, platform: a.platform, platformLabel: p.label, handle: a.handle, label: a.label || '', name: st.name || '', url: p.url(a.handle),
      word: p.word, viewsWord: p.viewsWord || 'views',
      followers: latest ? latest.followers : null, views: latest ? latest.views : null, likes: latest ? latest.likes : null, posts: latest ? latest.posts : null,
      precision: latest ? latest.precision : null, source: latest ? latest.source : null,
      lastSuccessAt: latest ? latest.at : null, attemptedAt: st.attemptedAt, nextAt: st.nextAt,
      status: st.status, error: st.error || null,
      stale: !!latest && now() - Date.parse(latest.at) > STALE_MS,
      change: { day: changeOver(list, 1, now()), week: changeOver(list, 7, now()), month: changeOver(list, 30, now()) },
      readings: list.length,
      spark: list.slice(-120).map((r) => ({ at: r.at, followers: r.followers })),
      pausedUntil: pausedUntil(a.platform) ? iso(pausedUntil(a.platform)) : null,
      avatarFile: st.avatarFile || '',
    };
  }
  const view = () => doc.accounts.map(viewOf);

  return {
    file, list: () => doc.accounts.slice(), get, has, add, rename, reorder, remove, restore,
    addReading, setState, state: (id) => (has(id) ? stateOf(id) : null), readings: (id) => (has(id) ? readingsOf(id).slice() : []),
    pause, pausedUntil, view, viewOf, save, migrated: () => doc.migrated, trash: () => doc.trash.map((t) => ({ id: t.account.id, platform: t.account.platform, handle: t.account.handle, removedAt: t.removedAt })),
  };
}

/** Totals across accounts, from readings only. An account with no reading is counted as "not read", not as zero. */
function totals(views) {
  const read = views.filter((v) => v.followers != null);
  // Only accounts with a full week of readings count towards "this week": a shorter history is not a week.
  const week = read.filter((v) => v.change && v.change.week && v.change.week.full);
  return {
    accounts: views.length, read: read.length,
    rounded: read.filter((v) => v.precision === 'rounded').length, // how many of the numbers the platform itself rounded
    followers: read.length ? read.reduce((n, v) => n + v.followers, 0) : null,
    weekDelta: week.length ? week.reduce((n, v) => n + v.change.week.delta, 0) : null, weekFrom: week.length,
    oldestReadAt: read.length ? read.map((v) => v.lastSuccessAt).sort()[0] : null,
  };
}

module.exports = { createAccountStore, legacyImport, cleanReading, changeOver, totals, blankState, VERSION, STALE_MS, STATUSES };
