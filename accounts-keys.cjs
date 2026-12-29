'use strict';
// Accounts: the user's own API keys and tokens. The same way the app already keeps its other keys: encrypted
// with the operating system's keychain (Electron safeStorage) into one file in the data folder. A key is typed
// by the user, sent straight here, and never goes back to the window, into a plain file or into a log.
// When this PC cannot encrypt, the key is refused rather than saved in the open.
const fs = require('node:fs');
const path = require('node:path');

const SCOPE = /^(platform:[a-z]+|account:[a-z]+:[^\s]{1,90})$/;
/** A key or token as pasted: one line of visible characters, no spaces. */
function cleanKey(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  return s.length >= 8 && s.length <= 4096 && /^[\x21-\x7E]+$/.test(s) ? s : '';
}

/** crypto: { available(): boolean, encrypt(text): Buffer, decrypt(Buffer): text } (safeStorage in the app). */
function createKeyVault({ file, crypto }) {
  let cache = null;
  function load() {
    if (cache) return cache;
    try { cache = crypto.available() ? JSON.parse(crypto.decrypt(fs.readFileSync(file))) : {}; } catch { cache = {}; }
    if (!cache || typeof cache !== 'object') cache = {};
    return cache;
  }
  function write() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!Object.keys(cache).length) { fs.rmSync(file, { force: true }); return; }
    fs.writeFileSync(file + '.tmp', crypto.encrypt(JSON.stringify(cache)));
    fs.renameSync(file + '.tmp', file);
  }
  return {
    get: (scope) => (SCOPE.test(String(scope)) ? load()[scope] || '' : ''),
    has: (scope) => !!load()[scope],
    /** Which scopes hold a key. Names only, never the keys. */
    scopes: () => Object.keys(load()),
    set(scope, key) {
      if (!SCOPE.test(String(scope))) return { ok: false, error: 'Unknown key slot.' };
      const k = cleanKey(key);
      if (!k) return { ok: false, error: 'That does not look like a key. Paste it as one line with no spaces.' };
      if (!crypto.available()) return { ok: false, error: 'This PC cannot encrypt the key, so it was not saved.' };
      load()[scope] = k;
      try { write(); } catch { delete cache[scope]; return { ok: false, error: 'The key could not be saved on this PC.' }; }
      return { ok: true };
    },
    clear(scope) {
      if (!load()[scope]) return { ok: true };
      delete cache[scope];
      try { write(); } catch { return { ok: false, error: 'The key could not be removed.' }; }
      return { ok: true };
    },
  };
}

module.exports = { createKeyVault, cleanKey };
