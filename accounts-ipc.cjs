'use strict';
// Accounts: the one door between the window and the account store, the updater and the key vault.
// IPC channel 'cc:accounts' (op, arg). Every change is pushed on the event stream as 'cc:accounts:changed',
// so Home, the Accounts panel and the Welcome steps all show the same data without asking again.
// Read only towards the platforms: nothing here posts, follows, signs in or spends.
const fs = require('node:fs');
const path = require('node:path');
const { PLATFORMS, platformId, keyScopeFor, readAccount, platformList } = require('./accounts-platforms.cjs');
const { createAccountStore, totals } = require('./accounts-store.cjs');
const { createUpdater } = require('./accounts-updater.cjs');

const AVATAR_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
const AVATAR_MAX = 1024 * 1024;

/** Save the account's real picture next to the data, so it shows offline and signed links never expire on screen. */
async function cacheAvatar({ dir, account, url, fetchImpl }) {
  if (!/^https:\/\//.test(String(url || ''))) return '';
  const r = await fetchImpl(url, { signal: AbortSignal.timeout(10000), redirect: 'follow' });
  if (!r.ok) return '';
  const ext = AVATAR_TYPES[String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()];
  if (!ext) return '';
  const buf = Buffer.from(await r.arrayBuffer());
  if (!buf.length || buf.length > AVATAR_MAX) return '';
  fs.mkdirSync(dir, { recursive: true });
  const base = account.id.replace(/[^a-z0-9._-]+/gi, '_');
  for (const e of Object.values(AVATAR_TYPES)) if (e !== ext) fs.rmSync(path.join(dir, `${base}.${e}`), { force: true });
  const file = path.join(dir, `${base}.${ext}`);
  fs.writeFileSync(file, buf);
  return file;
}

function createAccounts({ dataDir, keys, fetchImpl = globalThis.fetch, isOnline = () => true, now = () => Date.now(), emit = () => {}, extraReadings = null, onAccountsChanged = null, updaterOptions = {}, timers = {}, pause = undefined }) {
  const store = createAccountStore({ dataDir, now });
  const avatarDir = path.join(dataDir, 'account-avatars');

  async function read(account) {
    if (extraReadings) {
      try { for (const row of (await extraReadings(account)) || []) store.addReading(account.id, row, { saveNow: false }); } catch { /* optional history, the read below still runs */ }
    }
    const res = await readAccount(account, { fetchImpl, getKey: (scope) => keys.get(scope), now, ...(pause ? { pause } : {}) });
    if (res.ok && res.avatarUrl) {
      const st = store.state(account.id);
      const have = st && st.avatarFile && st.avatarUrl === res.avatarUrl && fs.existsSync(st.avatarFile);
      // Signed picture links change on every read; one saved picture a day is enough.
      const recent = st && st.avatarFile && fs.existsSync(st.avatarFile) && now() - (Date.parse(st.avatarAt || '') || 0) < 24 * 3600000;
      if (!have && !recent) {
        try { const file = await cacheAvatar({ dir: avatarDir, account, url: res.avatarUrl, fetchImpl }); if (file) store.setState(account.id, { avatarFile: file, avatarAt: new Date(now()).toISOString() }, { saveNow: false }); } catch { /* no picture is fine: the tile shows the initial */ }
      }
    }
    return res;
  }

  const online = () => { try { return !!isOnline(); } catch { return true; } };
  const snapshot = () => {
    const accounts = store.view().map((v) => {
      const scope = keyScopeFor(v);
      return { ...v, busy: updater.isBusy(v.id), hasKey: scope ? keys.has(scope) : false, avatarFile: v.avatarFile && fs.existsSync(v.avatarFile) ? v.avatarFile : '' };
    });
    return { ok: true, at: new Date(now()).toISOString(), accounts, totals: totals(accounts), offline: updater.isOffline() && !online(), trash: store.trash(), platformKeys: Object.fromEntries(Object.keys(PLATFORMS).filter((p) => PLATFORMS[p].keyScope === 'platform').map((p) => [p, keys.has('platform:' + p)])) };
  };
  const push = () => { try { emit('cc:accounts:changed', snapshot()); } catch { /* window gone */ } };
  const listChanged = () => { try { if (onAccountsChanged) onAccountsChanged(store.list()); } catch { /* the mirror is best effort */ } push(); };
  const updater = createUpdater({ store, read, now, isOnline, onChange: push, options: updaterOptions, ...timers });

  const scopeOf = (a) => {
    if (a && a.id) { const acc = store.get(String(a.id)); return acc ? keyScopeFor(acc) : null; }
    const p = platformId(a && a.platform);
    return p && PLATFORMS[p].keyScope === 'platform' ? 'platform:' + p : null;
  };
  /**
   * A token that belongs to one account goes when the account goes. It is kept for a day after a remove, so Undo
   * (and adding the account again soon) still has it; after that it is deleted from the key file.
   */
  const KEEP_REMOVED_KEY_MS = 24 * 3600000;
  function purgeKeys() {
    try {
      const live = new Set(store.list().map((a) => 'account:' + a.id));
      const held = new Set(store.trash().filter((t) => now() - (Date.parse(t.removedAt) || 0) < KEEP_REMOVED_KEY_MS).map((t) => 'account:' + t.id));
      for (const scope of keys.scopes()) if (scope.startsWith('account:') && !live.has(scope) && !held.has(scope)) keys.clear(scope);
    } catch { /* tidying only: the next start tries again */ }
  }
  purgeKeys();
  /** After a key changes: read the accounts that use it straight away. */
  const recheck = (scope) => { for (const acc of store.list()) if (keyScopeFor(acc) === scope) void updater.refresh(acc.id, { force: true }); };

  const OPS = {
    list: () => snapshot(),
    platforms: () => ({ ok: true, platforms: platformList() }),
    add(a) {
      const r = store.add(a || {});
      if (!r.ok) return { ...snapshot(), ...r };
      listChanged();
      void updater.refresh(r.account.id); // first read starts now; the result arrives on the event stream
      return { ...snapshot(), id: r.account.id };
    },
    rename(a) { const r = store.rename(String((a && a.id) || ''), a && a.label); if (r.ok) push(); return { ...snapshot(), ...(r.ok ? {} : r) }; },
    reorder(a) { store.reorder(a && a.ids); listChanged(); return snapshot(); },
    remove(a) { const r = store.remove(String((a && a.id) || '')); if (r.ok) { purgeKeys(); listChanged(); updater.schedule(); } return { ...snapshot(), ...(r.ok ? { removedId: r.removed.id } : r) }; },
    restore(a) { const r = store.restore(a && a.id ? String(a.id) : ''); if (r.ok) { listChanged(); updater.schedule(); } return { ...snapshot(), ...(r.ok ? {} : r) }; },
    async refresh(a) { const r = await updater.refresh(a && a.id ? String(a.id) : ''); return { ...snapshot(), ok: r.ok, error: r.error || undefined, checked: r.checked || 0, skipped: r.skipped || [] }; },
    history(a) { const id = String((a && a.id) || ''); return store.has(id) ? { ok: true, id, readings: store.readings(id).slice(-1500) } : { ok: false, error: 'That account is not in the list.' }; },
    setKey(a) {
      const scope = scopeOf(a);
      if (!scope) return { ok: false, error: 'This account does not take a key.' };
      const r = keys.set(scope, a && a.key);
      if (!r.ok) return r;
      recheck(scope);
      return snapshot();
    },
    clearKey(a) {
      const scope = scopeOf(a);
      if (!scope) return { ok: false, error: 'This account does not take a key.' };
      const r = keys.clear(scope);
      if (!r.ok) return r;
      recheck(scope);
      return snapshot();
    },
  };
  return { store, updater, snapshot, push, purgeKeys, OPS, call: (op, a) => (Object.prototype.hasOwnProperty.call(OPS, String(op)) ? OPS[String(op)](a) : { ok: false, error: 'Unknown accounts action.' }) };
}

function registerAccountsIpc({ ipcMain, isLocked = () => false, lockedReply = () => ({ ok: false, locked: true }), ...opts }) {
  const accounts = createAccounts(opts);
  ipcMain.handle('cc:accounts', async (_e, op, a) => {
    if (isLocked()) return lockedReply();
    try { return await accounts.call(op, a); } catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
  });
  return accounts;
}

module.exports = { createAccounts, registerAccountsIpc, cacheAvatar };
