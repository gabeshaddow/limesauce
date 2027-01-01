'use strict';
// Keeps working files from growing for ever. Only things LimeSauce can make or fetch again, never a finished picture or video:
//  - work folders a crash left in the temp folder, after 3 days
//  - half done upscales nobody went back to, after 30 days
//  - downloaded source videos and other caches, only when their folder is over its limit: longest unused first, never under 30 days
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DAY = 864e5, GB = 1024 ** 3;
const TEMP = /^limesauce-(clip|est|shrink|gif|lyric|listen)-[A-Za-z0-9]{6}$/;

const names = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => !d.isSymbolicLink()); } catch { return []; } };
/** Bytes and the last time anything in it was written. Links are not followed. */
function measure(p) {
  const s = fs.lstatSync(p);
  let bytes = s.isFile() ? s.size : 0, at = s.mtimeMs;
  if (s.isDirectory()) for (const d of names(p)) { const m = measure(path.join(p, d.name)); bytes += m.bytes; at = Math.max(at, m.at); }
  return { bytes, at };
}
function removeOld(dir, match, days, now) {
  let bytes = 0;
  for (const d of names(dir)) {
    if (!d.isDirectory() || !match.test(d.name)) continue;
    const p = path.join(dir, d.name);
    try { const m = measure(p); if (now - m.at > days * DAY) { fs.rmSync(p, { recursive: true, force: true }); bytes += m.bytes; } } catch { /* in use: next time */ }
  }
  return bytes;
}
function keepUnder(dir, max, days, now) {
  const rows = [];
  for (const d of names(dir)) { const p = path.join(dir, d.name); try { rows.push({ p, ...measure(p) }); } catch { /* gone */ } }
  let total = rows.reduce((n, r) => n + r.bytes, 0), freed = 0;
  for (const r of rows.sort((a, b) => a.at - b.at)) {
    if (total <= max || now - r.at <= days * DAY) break;
    try { fs.rmSync(r.p, { recursive: true, force: true }); total -= r.bytes; freed += r.bytes; } catch { /* in use */ }
  }
  return freed;
}
function sweep({ dataDir, temp = os.tmpdir(), now = Date.now(), limits = {} }) {
  const at = (...p) => path.join(dataDir, ...p);
  return {
    temp: removeOld(temp, TEMP, 3, now),
    upscales: removeOld(at('upscaler', '_work'), /^ups-/, 30, now),
    sources: keepUnder(at('cache', 'clip-sources'), limits.sources || 10 * GB, 30, now),
    scenes: keepUnder(at('hyperframes-work'), limits.scenes || 2 * GB, 30, now),
    youtube: ['watch', 'thumbs', 'thumbimg'].reduce((n, d) => n + keepUnder(at('yt-cache', d), limits.youtube || GB / 2, 30, now), 0),
  };
}
module.exports = { sweep };
