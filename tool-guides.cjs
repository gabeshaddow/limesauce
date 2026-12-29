'use strict';
// Plain-language guides + example media for the Tools cards.
// Guide data lives in config/tool-guides.json; this resolves the newest matching example file to a file:// URL.
const fs = require('node:fs');
const path = require('node:path');

const GUIDES = path.join(__dirname, 'config', 'tool-guides.json');
const SKIP_DIRS = /^(node_modules|\.git|\.venv|venv|__pycache__|dist|\.cache)$/i;

function guides() {
  try { return require('./paths.cjs').expand(JSON.parse(fs.readFileSync(GUIDES, 'utf8'))); } catch { return {}; }
}

function toRegex(rel) {
  // '**' matches any depth (including none), '*' within a segment, '?' one char.
  const esc = (s) => s.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]');
  const body = rel.split('/').map((seg) => (seg === '**' ? '\u0000' : esc(seg))).join('/').replace(/\u0000\//g, '(?:.*/)?').replace(/\u0000/g, '.*');
  return new RegExp('^' + body + '$', 'i');
}

// Walking example folders is slow (thousands of sync stats); results are reused for 30 s.
const globCache = new Map();
const GLOB_TTL_MS = 30000;

function globNewest(patterns, limit = 5000) {
  const key = JSON.stringify([patterns, limit]);
  const hit = globCache.get(key);
  if (hit && Date.now() - hit.at < GLOB_TTL_MS) return hit.value;
  const value = globNewestUncached(patterns, limit);
  globCache.set(key, { at: Date.now(), value });
  return value;
}

function globNewestUncached(patterns, limit) {
  let best = null;
  for (const pat of [].concat(patterns || [])) {
    const norm = String(pat).replace(/\\/g, '/');
    const wild = norm.search(/[*?]/);
    if (wild < 0) {
      try { const m = fs.statSync(norm).mtimeMs; if (!best || m > best.m) best = { p: norm, m }; } catch {}
      continue;
    }
    const root = norm.slice(0, norm.lastIndexOf('/', wild));
    const rel = norm.slice(root.length + 1);
    const deep = rel.includes('**');
    const re = toRegex(rel);
    let count = 0;
    const walk = (dir, depth) => {
      if (count > limit || depth > 6) return;
      let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        count++;
        const full = dir + '/' + e.name;
        if (e.isDirectory()) { if (deep && !SKIP_DIRS.test(e.name)) walk(full, depth + 1); continue; }
        if (re.test(full.slice(root.length + 1))) {
          try { const m = fs.statSync(full).mtimeMs; if (!best || m > best.m) best = { p: full, m }; } catch {}
        }
      }
    };
    walk(root, 0);
  }
  return best ? best.p : null;
}

function mediaKind(p) {
  if (/\.(mp4|webm|mov)$/i.test(p)) return 'video';
  if (/\.(png|jpe?g|webp|gif)$/i.test(p)) return 'image';
  if (/\.(mp3|wav|flac|ogg)$/i.test(p)) return 'audio';
  return 'file';
}

function withGuide(item) {
  const g = guides()[item.id] || {};
  const ex = g.example ? globNewest(g.example) : null;
  return {
    ...item,
    plain: g.plain || item.description,
    give: g.give || null,
    get: g.get || null,
    steps: g.steps || [],
    examplePath: ex,
    exampleKind: ex ? mediaKind(ex) : null,
    exampleUrl: ex ? 'file:///' + ex.replace(/^\/+/, '') : null,
  };
}

module.exports = { withGuide, globNewest, mediaKind, guides };
