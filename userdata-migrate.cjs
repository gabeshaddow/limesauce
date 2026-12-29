// One-time carry-over of Electron's browser data (local storage, IndexedDB, cookies and
// signed-in web partitions) after the app was renamed from "Command Center" to "LimeSauce".
// Copies, never moves: the old folder stays untouched (the old app may still use it).
// Runs only when the new folder has no marker yet. Caches are skipped: Chromium rebuilds them.
'use strict';
const fs = require('fs');
const path = require('path');

const MARKER = '.migrated-from';
const SKIP = new Set([
  'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'ShaderCache', 'GrShaderCache',
  'Crashpad', 'blob_storage', 'SingletonLock', 'SingletonCookie', 'SingletonSocket', 'lockfile',
]);

function copyTree(src, dst, report) {
  let entries;
  try { entries = fs.readdirSync(src, { withFileTypes: true }); } catch (e) { report.failed.push(src); return; }
  fs.mkdirSync(dst, { recursive: true });
  for (const e of entries) {
    if (SKIP.has(e.name)) { report.skipped++; continue; }
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyTree(s, d, report);
    else if (e.isFile()) {
      try { fs.copyFileSync(s, d); report.copied++; } catch { report.failed.push(s); }
    }
  }
}

/** Copies oldDir into newDir once. Returns { migrated, reason?, copied, skipped, failed }. */
function migrateUserData({ oldDir, newDir }) {
  const report = { migrated: false, copied: 0, skipped: 0, failed: [] };
  if (!oldDir || !newDir || path.resolve(oldDir) === path.resolve(newDir)) return { ...report, reason: 'same folder' };
  if (fs.existsSync(path.join(newDir, MARKER))) return { ...report, reason: 'already done' };
  if (!fs.existsSync(oldDir)) return { ...report, reason: 'nothing to carry over' };
  // A new folder that already holds real data was set up on its own: leave it alone.
  if (fs.existsSync(newDir) && fs.readdirSync(newDir).some(n => n !== MARKER)) {
    fs.writeFileSync(path.join(newDir, MARKER), JSON.stringify({ from: oldDir, at: new Date().toISOString(), skippedBecause: 'new folder already in use' }));
    return { ...report, reason: 'new folder already in use' };
  }
  copyTree(oldDir, newDir, report);
  fs.writeFileSync(path.join(newDir, MARKER), JSON.stringify({ from: oldDir, at: new Date().toISOString(), copied: report.copied, failed: report.failed.length }));
  return { ...report, migrated: true };
}

module.exports = { migrateUserData, SKIP, MARKER };
