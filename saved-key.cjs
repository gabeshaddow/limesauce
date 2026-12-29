'use strict';
// One key a person pasted, encrypted with the OS keychain on this PC only. The window can save it, never read it back.
const fs = require('node:fs');
const path = require('node:path');

function savedKey(file, storage = () => require('electron').safeStorage) {
  return {
    read() { try { const s = storage(); return s.isEncryptionAvailable() ? s.decryptString(fs.readFileSync(file)) : ''; } catch { return ''; } },
    /** An empty key forgets it. */
    save(value, name = 'service') {
      const key = String(value || '').trim();
      try {
        if (!key) { fs.rmSync(file, { force: true }); return { ok: true, hasKey: false }; }
        if (!/^[\x21-\x7e]{16,512}$/.test(key)) return { ok: false, error: `That does not look like a ${name} key.` };
        const s = storage();
        if (!s.isEncryptionAvailable()) return { ok: false, error: 'This PC cannot encrypt the key, so it was not saved.' };
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, s.encryptString(key));
        return { ok: true, hasKey: true };
      } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
    },
  };
}
module.exports = { savedKey };
