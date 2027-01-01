// safe-json.cjs: how LimeSauce reads and writes the files that hold people's work (projects, history, kits).
// A file that is missing means "nothing yet". A file that is there but cannot be read does not: writing a new list
// over it would wipe what it held. So:
//   read   a busy file is tried again for a moment; a damaged one falls back to the last good copy (<file>.bak)
//   write  a busy file is never written over; a damaged one is copied aside first (<name>.damaged-<time>.json)
//   every write goes to a temporary file, is flushed to the disk, and is then moved into place
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const TRIES = 6;
const state = new Map(); // file -> 'ok' | 'damaged' | 'busy'
const key = (f) => path.resolve(String(f)).toLowerCase();
const pause = (ms) => { const until = Date.now() + ms; while (Date.now() < until) { /* a moment for another program to let go */ } };
const isMissing = (e) => !!e && (e.code === 'ENOENT' || e.code === 'ENOTDIR');
const isData = (v) => v !== null && typeof v === 'object';

function retry(fn) {
  for (let i = 1; ; i++) {
    try { return fn(); } catch (e) { if (isMissing(e) || i >= TRIES) throw e; pause(20 * i); }
  }
}
function parse(raw, valid) { try { const v = JSON.parse(raw); return valid(v) ? v : undefined; } catch { return undefined; } }
function lastGood(file, valid) { try { return parse(fs.readFileSync(file + '.bak', 'utf8'), valid); } catch { return undefined; } }

/** The value in the file, or the fallback when there is none. valid(value) says whether it is the shape this store keeps. */
function readJson(file, fallback = null, valid = isData) {
  let raw;
  try { raw = retry(() => fs.readFileSync(file, 'utf8')); } catch (e) {
    if (isMissing(e)) { state.delete(key(file)); return fallback; }
    state.set(key(file), 'busy');
    const kept = lastGood(file, valid);
    return kept === undefined ? fallback : kept;
  }
  const value = parse(raw, valid);
  if (value !== undefined) { state.set(key(file), 'ok'); return value; }
  state.set(key(file), 'damaged');
  const kept = lastGood(file, valid);
  return kept === undefined ? fallback : kept;
}

/** Copies the file as it is to a name of its own. Throws when that cannot be done. */
function keepAside(file, word) {
  const ext = path.extname(file); const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const copy = `${file.slice(0, file.length - ext.length)}.${word}-${stamp}${ext}`;
  fs.copyFileSync(file, copy, fs.constants.COPYFILE_EXCL);
  return copy;
}

/**
 * Saves the value. once: this store reads its file only when it starts, so a file that was busy then is copied aside
 * now instead of blocking every later save.
 */
function writeJson(file, value, { space = 1, once = false, mode } = {}) {
  const k = key(file); const was = state.get(k);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (was === 'busy' && !once) throw new Error('Another program is using ' + path.basename(file) + ', so nothing was saved over it. Try again.');
  if (was === 'damaged' || was === 'busy') { try { keepAside(file, was === 'busy' ? 'before' : 'damaged'); } catch (e) { if (!isMissing(e)) throw new Error(path.basename(file) + ' could not be read or copied, so nothing was saved over it.'); } }
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    const fd = fs.openSync(tmp, 'w', mode);
    try { fs.writeFileSync(fd, JSON.stringify(value, null, space)); try { fs.fsyncSync(fd); } catch { /* some drives cannot */ } } finally { fs.closeSync(fd); }
    if (was === 'ok') {
      try { fs.copyFileSync(file, file + '.bak'); } catch { /* the save matters more */ }
    }
    retry(() => fs.renameSync(tmp, file));
  } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* gone */ } throw e; }
  state.set(k, 'ok');
}

module.exports = { readJson, writeJson };
