'use strict';
// A personal pack: one person's own lists and settings that only make sense on their PC
// (their brands and post accounts, the channels they watch, their notes-vault layout, the
// home services they run). It lives in <data dir>/personal/<name>.json, never in the repo.
// A fresh install has no pack, so every caller must work with the fallback it passes in.
// Read once per name per process; useForThisProcess() replaces it in tests.
const fs = require('node:fs');
const path = require('node:path');

let override = null;     // test hook: { name: value } or null
const cache = new Map();

function dir() { return path.join(require('./paths.cjs').DATA_DIR, 'personal'); }

/** True when this PC has a personal pack folder with at least one file. */
function has() {
  if (override) return Object.keys(override).length > 0;
  try { return fs.readdirSync(dir()).some((f) => f.endsWith('.json')); } catch { return false; }
}

/** The parsed <name>.json from the pack, or `fallback` when missing or unreadable. */
function read(name, fallback = null) {
  if (!/^[a-z0-9-]+$/.test(String(name))) throw new Error('bad pack name: ' + name);
  if (override) return Object.prototype.hasOwnProperty.call(override, name) ? override[name] : fallback;
  if (!cache.has(name)) {
    let v; try { v = JSON.parse(fs.readFileSync(path.join(dir(), name + '.json'), 'utf8')); } catch { v = undefined; }
    cache.set(name, v);
  }
  const v = cache.get(name);
  return v === undefined ? fallback : v;
}

/** True when the pack has this file, also when it cannot be read. */
function present(name) {
  if (override) return override[name] != null;
  return fs.existsSync(path.join(dir(), name + '.json'));
}
/** Read this one again next time (it was just written). */
function forget(name) { cache.delete(name); }

/** Path of a pack file, for callers that hand a file to another tool. */
function file(name) { return path.join(dir(), name + '.json'); }

function useForThisProcess(map) { override = map; cache.clear(); }

module.exports = { has, read, present, forget, file, dir, useForThisProcess };
