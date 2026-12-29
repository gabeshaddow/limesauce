'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { read, cachePath: checkPath, cachePathChecker, normalizeRating } = require('./civitai-cache.cjs');
const { readPreference, levelAllowed } = require('./preview-preference.cjs');
/**
 * Trust only a current size+mtime exact-file hash and its version response. Never name-match.
 * batch (optional, from previewBatch): one catalog build shares the preference, the hash index and the path checks.
 */
function creatorPreview(file, stat, browser, blocked = {}, batch = null) {
  const preference = batch ? batch.preference : readPreference(browser);
  const index = (batch ? batch.index : read(path.join(browser, 'sha256-index.json'))) || {};
  const cachePath = batch ? batch.cachePath : checkPath;
  const ix = index[path.resolve(file).toLowerCase()];
  if (!ix || ix.size !== stat.size || ix.mtimeMs !== Math.round(stat.mtimeMs) || !/^[a-f0-9]{64}$/i.test(ix.sha256 || '')) return { status: 'unavailable', label: 'Creator preview unavailable: exact file hash not verified' };
  const metaFile = cachePath(browser, ix.sha256, `previews/${ix.sha256}/meta.json`);
  const meta = metaFile && read(metaFile);
  if (!meta || meta.sha256 !== ix.sha256) return { status: 'unavailable', label: 'Creator preview unavailable: exact hash not checked', items: [] };
  const present = rel => { const p = cachePath(browser, ix.sha256, rel); return p && !blocked[rel] && fs.existsSync(p) && fs.statSync(p).isFile(); };
  let withheld = ['gated', 'adult-only'].includes(meta.status); // the creator has pictures, but the owner's setting (or Civitai) holds them back
  const items = (meta.civitai?.matched === true && !['gated', 'unavailable'].includes(meta.status) && Array.isArray(meta.items) ? meta.items : []).filter(i => {
    if (!i || i.source !== 'civitai by-hash' || !present(i.local)) return false;
    if (meta.schemaVersion === undefined) return i.nsfw === 1; // Legacy: safe-only nsfw===1 bytes; no invented creator/uploader or thumbnail.
    const ok = meta.schemaVersion === 2 && Number.isSafeInteger(meta.modelId) && meta.modelId > 0 && Number.isSafeInteger(meta.versionId) && meta.versionId > 0 && i.modelId === meta.modelId && i.versionId === meta.versionId && i.gallery === 'modelVersions.images' && ['image', 'video'].includes(i.type) && i.thumbnail?.type === 'image' && present(i.thumbnail.local);
    if (!ok) return false;
    if (levelAllowed(normalizeRating(i.rating?.raw, 'model-gallery').level, preference.maxLevel)) return true;
    withheld = true;
    return false;
  }).slice(0, 4);
  const sample = items[0];
  const status = sample ? 'available' : ['gated', 'adult-only', 'unavailable'].includes(meta.status) ? meta.status : 'unavailable';
  const provenance = { schemaVersion: meta.schemaVersion || 1, source: 'civitai', sha256: ix.sha256, modelId: meta.modelId, versionId: meta.versionId, creator: meta.creator || null, sourceUrl: meta.sourceUrl, preference: preference.maxLevel, stale: meta.stale === true, fetchedAt: meta.fetchedAt, refresh: meta.refresh };
  return { sample, items, status, withheld: withheld && !sample, provenance, label: sample ? `Civitai official model gallery · ${meta.model || ''} / ${meta.version || ''} · exact SHA256${meta.stale ? ' · stale cache' : ''}` : `Creator preview ${status}: ${meta.reason || 'no verified safe creator media'}`, sourceUrl: meta.sourceUrl, sha256: ix.sha256, publishedAt: meta.publishedAt };
}
const SAVED_SOURCES = new Set(['own', 'hf', 'sample']);
const SAVED_TYPES = { '.mp4': 'video', '.webm': 'video', '.jpg': 'image', '.jpeg': 'image', '.png': 'image', '.webp': 'image', '.gif': 'image' };
/**
 * A saved example for a model with no Civitai picture: the owner's own render with this file, or a picture from the
 * model's own page (cache.json `previews`, made by scripts/model-previews-fallback.cjs and checked by eye).
 * It is never the creator's Civitai picture, so it only comes back with its own label and never with Civitai provenance.
 * Same trust as creatorPreview: exact file name AND exact current sha256, path inside that hash's folder, not blocked.
 * creator is creatorPreview's answer for the same file: any Civitai picture, shown or held back, wins over this.
 */
function savedExample(file, entry, creator, browser, blocked = {}, batch = null) {
  const sha = creator && creator.sha256;
  if (!sha || creator.sample || creator.withheld || !entry || entry.file !== path.basename(file) || entry.sha256 !== sha) return null;
  const cachePath = batch ? batch.cachePath : checkPath;
  for (const p of Array.isArray(entry.previews) ? entry.previews : []) {
    if (!p || p.checkedByEye !== true || !SAVED_SOURCES.has(p.source)) continue;
    const label = String(p.label || '').trim();
    if (!label || /civitai/i.test(label)) continue;
    const full = cachePath(browser, sha, p.local);
    if (!full || blocked[p.local] || SAVED_TYPES[path.extname(full).toLowerCase()] !== p.type) continue;
    try { if (!fs.statSync(full).isFile()) continue; } catch { continue; }
    return { full, type: p.type, label, source: p.source, sourceUrl: /^https:\/\//i.test(p.sourceUrl || '') ? p.sourceUrl : undefined };
  }
  return null;
}
/** What one catalog build reads once and shares across every model (see creatorPreview). */
function previewBatch(browser) {
  return { preference: readPreference(browser), index: read(path.join(browser, 'sha256-index.json')), cachePath: cachePathChecker() };
}
module.exports = { creatorPreview, savedExample, previewBatch, cachePath: checkPath, normalizeRating, ...require('./preview-preference.cjs'), ...require('./civitai-client.cjs'), ...require('./civitai-enrichment.cjs') };
