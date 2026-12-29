'use strict';
// Example media (creator samples in config/model-examples.json, the owner's own renders in the personal pack) are made on one PC,
// written as file:/// URLs with {MODELS_ROOT} or {HOME} in place of that PC's folders. On any other PC most
// of them are not there. present() fills in the folders for this PC and keeps only files that exist, so
// the app shows real examples or none, never a broken image.
const fs = require('node:fs');

const toFileUrl = (p) => 'file:///' + encodeURI(String(p).replace(/\\/g, '/')).replace(/#/g, '%23').replace(/\$/g, '%24');

/** One example URL for this PC, or null when it is not a local file or the file is missing. */
function resolveOne(url, { expand = require('./paths.cjs').expand, exists = fs.existsSync } = {}) {
  if (typeof url !== 'string' || !url.startsWith('file:///')) return null;
  let p;
  try { p = decodeURIComponent(url.slice('file:///'.length)); } catch { return null; }
  p = expand(p);
  if (/\{[A-Z_]+\}/.test(p)) return null;
  try { return exists(p) ? toFileUrl(p) : null; } catch { return null; }
}

/** { [asked url]: url on this PC } for the ones that exist. At most 400 per call. */
function present(urls, deps) {
  const out = {};
  for (const u of (Array.isArray(urls) ? urls : []).slice(0, 400)) {
    const r = resolveOne(u, deps);
    if (r) out[u] = r;
  }
  return out;
}

/**
 * The owner's own example lists from the personal pack: model-examples.json ({ examples }) overlays the
 * creator samples and notes in config; panel-examples.json ({ panels }) is the empty-state examples.
 * A fresh install has neither, so it shows creator samples and notes only.
 */
function packLists({ read = (n, f) => require('./personal-pack.cjs').read(n, f) } = {}) {
  const m = read('model-examples', {}) || {}; const p = read('panel-examples', {}) || {};
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  return { engines: obj(m.examples), panels: obj(p.panels) };
}

module.exports = { present, resolveOne, toFileUrl, packLists };
