'use strict';
// Persisted user preference for model preview content. LimeSauce is uncensored: every Civitai
// preview is shown by default (adult included), so every Civitai model has its real example.
// Safe or Safe and suggestive narrow it. A missing file means the default; a malformed one
// fails closed to safe. Civitai's own blocked rating is never shown. Changing the
// preference never deletes cached bytes.
const fs = require('node:fs');
const path = require('node:path');
const RANK = { safe: 1, soft: 2, adult: 3 };
const DEFAULT_LEVEL = 'adult';
const FILE = 'model-preview-preference.json';
function preferenceFile(browser) { return path.join(browser, FILE); }
function readPreference(browser) {
  const file = preferenceFile(browser);
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink()) return { maxLevel: 'safe', file };
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    const level = doc && doc.maxLevel;
    return { maxLevel: Object.hasOwn(RANK, level) ? level : 'safe', file };
  } catch (e) { return { maxLevel: e && e.code === 'ENOENT' ? DEFAULT_LEVEL : 'safe', file }; }
}
function writePreference(browser, maxLevel) {
  if (!Object.hasOwn(RANK, maxLevel)) throw Error('Unknown preview preference level: ' + String(maxLevel) + '; only safe, soft or adult (default) may be persisted');
  const file = preferenceFile(browser);
  const tmp = file + '.tmp';
  fs.mkdirSync(browser, { recursive: true }); // a new PC has no model folder yet
  fs.writeFileSync(tmp, JSON.stringify({ maxLevel, updatedAt: new Date().toISOString() }, null, 2));
  fs.renameSync(tmp, file);
  return { maxLevel, file };
}
/** A rating is exposable only when it is known and within the persisted ceiling. */
function levelAllowed(level, maxLevel) {
  const ceiling = Object.hasOwn(RANK, maxLevel) ? maxLevel : 'safe';
  return Object.hasOwn(RANK, level) && RANK[level] <= RANK[ceiling];
}
module.exports = { RANK, DEFAULT_LEVEL, FILE, preferenceFile, readPreference, writePreference, levelAllowed };
