// LimeSauce: Knowledge lock (pure node, no electron deps).
// v3: the app opens freely. Only the Knowledge tab (the Obsidian brain: vault graph, brain
// capture, local-brain chat, memory) needs the password. The hash is stored in
// %APPDATA%\CommandCenter\security.json (override with CC_SECURITY_FILE for tests).
// Passwords are hashed with scrypt. An old SHA-256 record still unlocks once and is then
// rehashed with scrypt in place, so nobody has to reset their password.
// Unlock once and it stays open on this PC, also after a restart, until Lock is pressed or the password
// changes elsewhere. `keep` ({ get, set, clear }) holds that mark, encrypted for this Windows user
// (Electron safeStorage in main.js). It is made from the stored hash, never from the password.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MIN_LEN = 8;
const SALT_BYTES = 16;
const KEY_BYTES = 32;
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function defaultFile() {
  if (process.env.CC_SECURITY_FILE) return process.env.CC_SECURITY_FILE;
  const appData = process.env.APPDATA || path.join(process.env.USERPROFILE || '.', 'AppData', 'Roaming');
  return path.join(appData, 'CommandCenter', 'security.json');
}

function legacyHash(salt, pw) {
  return crypto.createHash('sha256').update(salt + ':' + String(pw)).digest('hex');
}
function scryptHash(salt, pw) {
  return crypto.scryptSync(String(pw), salt, KEY_BYTES, SCRYPT).toString('hex');
}
function same(a, b) {
  const x = Buffer.from(String(a), 'hex'), y = Buffer.from(String(b), 'hex');
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

/** What `keep` stores: proof that this very password record was unlocked here. */
const keepMark = (rec) => crypto.createHash('sha256').update('knowledge-open:' + rec.salt + ':' + rec.hash).digest('hex');

function createSecurity(file = defaultFile(), { keep = null } = {}) {
  let unlocked = false;
  // A set password only changes through this module, so the record is read once and then
  // served from memory: status() runs on every gated IPC call.
  let cached = null;

  function load() {
    if (cached) return cached;
    try { cached = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { cached = null; }
    return cached;
  }
  function write(rec) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(rec, null, 2), { mode: 0o600 });
    cached = rec;
  }

  function remembered(rec) {
    if (!keep || !rec || !rec.hash) return false;
    try { return same(keep.get() || '', keepMark(rec)); } catch { return false; }
  }
  // Keep Knowledge open across restarts (on), or ask again next time (off).
  function remember(on) {
    if (!keep) return { ok: false, error: 'not-available' };
    try {
      if (!on) { keep.clear(); return { ok: true }; }
      const rec = load();
      if (!rec || !rec.hash || !unlocked) return { ok: false, error: 'locked' };
      keep.set(keepMark(rec));
      return { ok: true };
    } catch { return { ok: false, error: 'This PC could not save it, so it asks again next time.' }; }
  }

  // { setupRequired: no password set yet, locked: set but Knowledge not unlocked right now }
  function status() {
    const rec = load();
    if (!rec || !rec.hash || !rec.salt) return { setupRequired: true, locked: false };
    if (!unlocked && remembered(rec)) unlocked = true;
    return { setupRequired: false, locked: !unlocked };
  }

  // First-run setup. Fails if a password already exists (no silent overwrite).
  function setPassword(pw) {
    if (load()) return { ok: false, error: 'A password is already set.' };
    const p = String(pw || '');
    if (p.length < MIN_LEN) return { ok: false, error: 'Password must be at least ' + MIN_LEN + ' characters.' };
    const salt = crypto.randomBytes(SALT_BYTES).toString('hex');
    write({ kdf: 'scrypt', salt, hash: scryptHash(salt, p), created: new Date().toISOString() });
    unlocked = true;
    return { ok: true };
  }

  function unlock(pw) {
    const rec = load();
    if (!rec || !rec.hash || !rec.salt) return { ok: false, error: 'no-password-set' };
    const p = String(pw || '');
    if (rec.kdf === 'scrypt') {
      if (!same(scryptHash(rec.salt, p), rec.hash)) return { ok: false, error: 'wrong-password' };
    } else {
      if (!same(legacyHash(rec.salt, p), rec.hash)) return { ok: false, error: 'wrong-password' };
      // Upgrade the old SHA-256 record in place with a fresh salt.
      try { const salt = crypto.randomBytes(SALT_BYTES).toString('hex'); write({ ...rec, kdf: 'scrypt', salt, hash: scryptHash(salt, p), upgraded: new Date().toISOString() }); } catch { /* stays legacy; still unlocks */ }
    }
    unlocked = true;
    return { ok: true };
  }

  // Relock Knowledge (idle timeout, window blur or the Lock button).
  function lock() { unlocked = false; remember(false); return { ok: true }; }

  // Change an already-set password: verify `current` first (so a stranger who
  // reached the dialog can't wipe the lock), then store `next` with a fresh salt.
  // Unlike setPassword this overwrites — the current-password check is the guard.
  function changePassword(current, next) {
    const rec = load();
    if (!rec || !rec.hash || !rec.salt) return { ok: false, error: 'no-password-set' };
    const c = String(current || '');
    const okCur = rec.kdf === 'scrypt'
      ? same(scryptHash(rec.salt, c), rec.hash)
      : same(legacyHash(rec.salt, c), rec.hash);
    if (!okCur) return { ok: false, error: 'wrong-password' };
    const p = String(next || '');
    const kept = remembered(rec);
    if (p.length < MIN_LEN) return { ok: false, error: 'Password must be at least ' + MIN_LEN + ' characters.' };
    const salt = crypto.randomBytes(SALT_BYTES).toString('hex');
    write({ kdf: 'scrypt', salt, hash: scryptHash(salt, p), created: rec.created || new Date().toISOString(), changed: new Date().toISOString() });
    unlocked = true; // the person who just proved the old password stays unlocked
    if (kept) remember(true);
    return { ok: true };
  }

  // Gate for protected handlers.
  function requireUnlock() {
    if (status().locked) return { ok: false, error: 'locked' };
    return { ok: true };
  }

  return { status, setPassword, unlock, lock, remember, changePassword, requireUnlock };
}

module.exports = { createSecurity, MIN_LEN };
