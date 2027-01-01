'use strict';
// The owner's Claude, OpenAI and Google keys, locked with the operating system's keychain (Electron safeStorage) in
// llm-keys.bin. Before 0.3.3 they were in llm-keys.json as plain text: that file is taken over once and then deleted,
// only after the locked copy was read back and is the same. A PC that cannot lock them keeps what it has, and refuses new ones.
const fs = require('node:fs');
const path = require('node:path');

const NO_LOCK = 'This PC cannot encrypt the key, so it was not saved.';

function createLlmKeys({ file, oldFiles = [], storage = () => require('electron').safeStorage }) {
  let moved = false;
  const can = () => { try { return !!storage().isEncryptionAvailable(); } catch { return false; } }; // false until the app is ready
  const plain = (f) => { try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : null; } catch { return null; } };
  const unlock = () => JSON.parse(storage().decryptString(fs.readFileSync(file)));
  function write(keys) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, storage().encryptString(JSON.stringify(keys)), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  /** Old plain files -> the locked file. What is already locked wins. */
  function takeOver() {
    if (moved || !can()) return;
    moved = true;
    const old = oldFiles.map((f) => [f, plain(f)]).filter(([, j]) => j);
    if (!old.length) return;
    try {
      const have = fs.existsSync(file) ? unlock() : {};
      const all = Object.assign({}, ...old.map(([, j]) => j).reverse(), have);
      write(all);
      if (JSON.stringify(unlock()) !== JSON.stringify(all)) return;
      for (const [f] of old) fs.rmSync(f, { force: true });
    } catch { /* the plain file stays and is still read */ }
  }
  function read() {
    takeOver();
    if (can() && fs.existsSync(file)) { try { return unlock(); } catch { /* locked on another PC or by another person */ } }
    for (const f of oldFiles) { const j = plain(f); if (j) return j; }
    return {};
  }
  function change(fn) {
    if (!can()) return { ok: false, error: NO_LOCK };
    const keys = { ...read() };
    fn(keys);
    try {
      // A file that does not open here is put aside, not written over.
      if (fs.existsSync(file)) { try { unlock(); } catch { fs.renameSync(file, file + '.unreadable'); } }
      write(keys);
      for (const f of oldFiles) fs.rmSync(f, { force: true });
      return { ok: true };
    } catch (e) { return { ok: false, error: 'The key could not be saved: ' + String((e && e.message) || e) }; }
  }
  return { read, set: (id, key) => change((k) => { k[id] = key; }), drop: (id) => change((k) => { delete k[id]; }) };
}
module.exports = { createLlmKeys };
