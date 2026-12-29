'use strict';
const fs = require('node:fs');
const path = require('node:path');
const HASH = /^[a-f0-9]{64}$/;
function read(f) { try { if (fs.statSync(f).size > 4 * 1024 * 1024) return null; return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } }
function normalizeRating(value, endpoint) {
  const v = value || {}; let level = 'unknown';
  const numeric = { 1: 'safe', 2: 'soft', 4: 'adult', 8: 'adult', 16: 'adult', 32: 'blocked' };
  if (endpoint === 'model-gallery' && typeof v.nsfwLevel === 'number' && Object.hasOwn(numeric, v.nsfwLevel) && (v.nsfw === undefined || v.nsfw === (v.nsfwLevel !== 1))) level = numeric[v.nsfwLevel];
  if (endpoint === 'images') {
    const expected = { 1: 'None', 2: 'Soft', 4: 'Mature', 8: 'X', 16: 'X' };
    if (typeof v.browsingLevel === 'number' && Object.hasOwn(expected, v.browsingLevel) && expected[v.browsingLevel] === v.nsfwLevel && (v.nsfw === undefined || v.nsfw === (v.nsfwLevel !== 'None'))) level = numeric[v.browsingLevel];
  }
  return { level, endpoint, raw: { nsfwLevel: v.nsfwLevel, browsingLevel: v.browsingLevel, nsfw: v.nsfw } };
}
/** No traversal, ADS, symlinks/junctions, even for new write targets. */
function cachePath(browser, sha, rel) {
  if (!HASH.test(sha || '') || typeof rel !== 'string' || !rel.startsWith(`previews/${sha}/`) || rel.includes('\\') || rel.includes(':') || rel.split('/').some(s => !s || s === '.' || s === '..')) return null;
  try {
    let current = fs.realpathSync(browser);
    for (const part of rel.split('/')) {
      current = path.join(current, part);
      try { if (fs.lstatSync(current).isSymbolicLink() || fs.realpathSync(current).toLowerCase() !== current.toLowerCase()) return null; }
      catch (e) { if (e.code !== 'ENOENT') return null; }
    }
    return current;
  } catch { return null; }
}
/**
 * The same check as cachePath, for one batch of reads (one model catalog build). The folders a path goes
 * through are checked once per batch, not once per file, and the same file is answered from the batch.
 * Every path is still checked part by part; only repeats inside the batch are skipped. Make a new one for
 * each batch, so a folder changed later is checked again.
 */
function cachePathChecker() {
  const roots = new Map(), dirs = new Map(), answers = new Map();
  const realRoot = (browser) => { if (!roots.has(browser)) { let r = null; try { r = fs.realpathSync(browser); } catch { r = null; } roots.set(browser, r); } return roots.get(browser); };
  // 'ok' (a real folder or file), 'missing' (not there yet) or 'bad' (a link, or it resolves elsewhere).
  const partState = (current) => {
    if (dirs.has(current)) return dirs.get(current);
    let state = 'ok';
    try { if (fs.lstatSync(current).isSymbolicLink() || fs.realpathSync(current).toLowerCase() !== current.toLowerCase()) state = 'bad'; }
    catch (e) { state = e.code === 'ENOENT' ? 'missing' : 'bad'; }
    dirs.set(current, state);
    return state;
  };
  return function check(browser, sha, rel) {
    const key = browser + '\0' + sha + '\0' + rel;
    if (answers.has(key)) return answers.get(key);
    let out = null;
    if (HASH.test(sha || '') && typeof rel === 'string' && rel.startsWith(`previews/${sha}/`) && !rel.includes('\\') && !rel.includes(':') && !rel.split('/').some(s => !s || s === '.' || s === '..')) {
      let current = realRoot(browser);
      if (current) {
        for (const part of rel.split('/')) {
          current = path.join(current, part);
          if (partState(current) === 'bad') { current = null; break; }
        }
        out = current;
      }
    }
    answers.set(key, out);
    return out;
  };
}
const REPOST_MS = 60 * 86400000;
/**
 * The day a model version came out on Civitai, or ''. A version that is taken down and posted again gets a new date there,
 * so a date long after the version was made, or after its file was first scanned, is not its age and is left out.
 */
function publishedDate(version, now = Date.now()) {
  const at = Date.parse(version?.publishedAt || '');
  if (!Number.isFinite(at) || at < Date.UTC(2022, 7, 1) || at > now + 86400000) return '';
  const seen = [version.createdAt, ...(Array.isArray(version.files) ? version.files : []).map(f => f?.scannedAt)].map(d => Date.parse(d || '')).filter(Number.isFinite);
  return seen.some(d => d >= Date.UTC(2022, 7, 1) && at - d > REPOST_MS) ? '' : new Date(at).toISOString();
}
/** Signatures identify transport types, not a successful media decode. */
function sniff(b) {
  if (!b || b.length < 12) return null;
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) return { ext: '.jpg', type: 'image', mime: 'image/jpeg' };
  if (b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return { ext: '.png', type: 'image', mime: 'image/png' };
  if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return { ext: '.webp', type: 'image', mime: 'image/webp' };
  if (/^GIF8[79]a/.test(b.subarray(0, 6).toString())) return { ext: '.gif', type: 'image', mime: 'image/gif' };
  if (b.subarray(4, 8).toString() === 'ftyp') return { ext: '.mp4', type: 'video', mime: 'video/mp4' };
  if (b.subarray(0, 4).toString('hex') === '1a45dfa3') return { ext: '.webm', type: 'video', mime: 'video/webm' };
  return null;
}
module.exports = { HASH, read, normalizeRating, cachePath, cachePathChecker, publishedDate, sniff };
