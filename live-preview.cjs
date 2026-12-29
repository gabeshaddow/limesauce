// Live previews: shared helpers for the short, cached preview renders (Clips editor style swap and text
// removal, style-card loops). Pure helpers plus a tiny ffprobe; the renders themselves go through the same
// builders as the exports (viral-engine renderArgs, source-clean delogoFilter).
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { run } = require('./clips-post.cjs');

// Bump when the preview render path changes so every cached preview is rebuilt.
const PIPELINE_VERSION = 'viral-preview-1';

/** Stable JSON (sorted keys) so the same inputs always hash the same. */
function stable(v) {
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}
function cacheKey(parts) {
  return crypto.createHash('sha256').update(PIPELINE_VERSION + '|' + stable(parts)).digest('hex').slice(0, 32);
}
/** A file's identity for cache keys: path + size + mtime (a re-render changes it). */
function fileId(file) {
  try { const st = fs.statSync(file); return `${path.resolve(file).toLowerCase()}|${st.size}|${Math.round(st.mtimeMs)}`; } catch { return String(file); }
}
/** Region fractions, clamped, tiny ones dropped (same rules as the full removal). */
function cleanRegions(list) {
  return (Array.isArray(list) ? list : [])
    .filter(r => r && ['x1', 'y1', 'x2', 'y2'].every(k => Number.isFinite(r[k])))
    .map(r => ({ x1: Math.max(0, Math.min(1, r.x1)), y1: Math.max(0, Math.min(1, r.y1)), x2: Math.max(0, Math.min(1, r.x2)), y2: Math.max(0, Math.min(1, r.y2)) }))
    .filter(r => r.x2 - r.x1 > 0.005 && r.y2 - r.y1 > 0.005)
    .slice(0, 12);
}
/** ffmpeg args for the removal preview: the full-resolution delogo chain on a short window, then scaled down. */
function delogoWindowArgs({ input, output, filter, start = 0, seconds = 2.5, height = 540 }) {
  const h = Math.max(120, Math.round(height / 2) * 2);
  return ['-y', '-hide_banner', '-loglevel', 'error', '-ss', String(Math.max(0, start)), '-t', String(seconds), '-i', input,
    '-vf', `${filter},scale=-2:${h}:flags=bilinear,format=yuv420p`, '-an',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-movflags', '+faststart', output];
}
async function probeSize(ffprobe, file) {
  const r = await run(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', file], { timeoutMs: 30000 });
  if (r.code !== 0) throw new Error('ffprobe could not read ' + path.basename(file));
  const s = JSON.parse(r.out).streams[0];
  return { W: s.width, H: s.height };
}
/** Keep the newest `max` files in a cache folder. */
function prune(dir, max = 400) {
  try {
    const files = fs.readdirSync(dir).filter(n => /\.(mp4|jpg)$/i.test(n)).map(n => ({ f: path.join(dir, n), t: fs.statSync(path.join(dir, n)).mtimeMs })).sort((a, b) => b.t - a.t);
    for (const x of files.slice(max)) fs.rmSync(x.f, { force: true });
  } catch { /* nothing to prune */ }
}

module.exports = { PIPELINE_VERSION, stable, cacheKey, fileId, cleanRegions, delogoWindowArgs, probeSize, prune };
