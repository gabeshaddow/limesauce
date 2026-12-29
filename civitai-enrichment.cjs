'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { HASH, read, normalizeRating, cachePath, publishedDate, sniff } = require('./civitai-cache.cjs');
const { readPreference, levelAllowed } = require('./preview-preference.cjs');
const { createCivitaiClient, allowedUrl } = require('./civitai-client.cjs');
// Civitai image URLs carry a transform segment (e.g. "original=true"). Ask for a sized image, or a still JPEG for video.
function sized(url, type) {
  let u; try { u = new URL(url); } catch { return null; }
  const parts = u.pathname.split('/');
  if (parts.length < 4) return null;
  const i = parts.length - 2;
  if (!/=/.test(parts[i])) return null;
  parts[i] = type === 'video' ? 'anim=false,transcode=true,width=450' : 'width=1024';
  if (type === 'video') parts[parts.length - 1] = parts[parts.length - 1].replace(/\.[a-z0-9]+$/i, '') + '.jpeg';
  u.pathname = parts.join('/');
  return u.href;
}
const validId = n => Number.isSafeInteger(n) && n > 0;
const person = username => typeof username === 'string' && username ? { username, sourceUrl: `https://civitai.com/user/${encodeURIComponent(username)}` } : null;
/** Additive schema migration at the existing hash cache, never rewrite/delete source weights. */
async function enrichCivitai({ browser, file, sha256: sha, client = createCivitaiClient(), force = false, ttlMs = 86400000, maxCacheBytes = 256 * 1024 * 1024, byteBudget }) {
  if (!HASH.test(sha || '')) throw Error('Invalid SHA256');
  const rel = `previews/${sha}/meta.json`, metaFile = cachePath(browser, sha, rel);
  if (!metaFile) throw Error('Unsafe Civitai cache path');
  const old = read(metaFile), now = client.now();
  if (old?.refresh?.retryAt > now || (!force && old?.schemaVersion === 2 && old.refresh?.checkedAt + Math.max(0, ttlMs) > now)) return old;
  const blocked = (read(path.join(browser, 'bad-previews.json')) || {}).blocked || {};
  const blockedUrls = new Set((old?.items || []).filter(x => blocked[x.local] || blocked[x.thumbnail?.local]).map(x => x.url));
  const base = { schemaVersion: 2, sha256: sha, file: file ? path.basename(file) : undefined, source: 'civitai', items: [], status: 'unavailable', civitai: { matched: false }, refresh: { checkedAt: now } };
  const write = meta => {
    fs.mkdirSync(path.dirname(metaFile), { recursive: true });
    const tmp = cachePath(browser, sha, rel + '.tmp');
    if (!tmp || cachePath(browser, sha, rel) !== metaFile) throw Error('Unsafe Civitai cache path');
    fs.writeFileSync(tmp, JSON.stringify(meta, null, 2)); fs.renameSync(tmp, metaFile); return meta;
  };
  // url is the item's identity (cache reuse, block list); fetchUrl is what is downloaded (a sized copy when Civitai offers one).
  const save = async (url, expectedType, fetchUrl = url) => {
    allowedUrl(url, true); allowedUrl(fetchUrl, true);
    const previous = (old?.items || []).flatMap(x => [x, x.thumbnail]).find(x => x?.url === url && x.type === expectedType && !blocked[x.local] && cachePath(browser, sha, x.local) && fs.existsSync(cachePath(browser, sha, x.local)));
    const bytes = previous ? fs.readFileSync(cachePath(browser, sha, previous.local)) : await client.media(fetchUrl).catch(e => { if (fetchUrl === url) throw e; return client.media(url); });
    const kind = sniff(bytes); if (!kind || kind.type !== expectedType) throw Error('Civitai media type mismatch');
    const local = `previews/${sha}/creator-${crypto.createHash('sha256').update(url).digest('hex').slice(0, 20)}${kind.ext}`;
    const dest = cachePath(browser, sha, local); if (!dest || blocked[local]) throw Error('Blocked Civitai media');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (!fs.existsSync(dest)) {
      const used = fs.readdirSync(path.dirname(dest)).reduce((n, name) => { const p = path.join(path.dirname(dest), name); const st = fs.lstatSync(p); return n + (st.isFile() ? st.size : 0); }, 0);
      if (used + bytes.length > maxCacheBytes) throw Error('Civitai hash-cache size limit (retained bytes are never pruned)');
      if (byteBudget && byteBudget.used + bytes.length > byteBudget.limit) throw Error('Civitai run media byte budget');
      fs.writeFileSync(dest, bytes, { flag: 'wx' });
      if (byteBudget) byteBudget.used += bytes.length;
    }
    return { url, local, type: kind.type, mime: kind.mime, bytes: bytes.length, contentSha256: crypto.createHash('sha256').update(bytes).digest('hex') };
  };
  try {
    const version = await client.get('https://civitai.com/api/v1/model-versions/by-hash/' + sha);
    if (!validId(version?.id) || !validId(version?.modelId) || !version.files?.some(f => typeof f.hashes?.SHA256 === 'string' && /^[a-f0-9]{64}$/i.test(f.hashes.SHA256) && f.hashes.SHA256.toLowerCase() === sha)) return write({ ...base, reason: 'Exact response SHA256 not verified' });
    const model = await client.get('https://civitai.com/api/v1/models/' + version.modelId);
    const gallery = model?.modelVersions?.find(v => v.id === version.id);
    if (model?.id !== version.modelId || !gallery || (gallery.modelId !== undefined && gallery.modelId !== model.id)) return write({ ...base, reason: 'Model/version identity mismatch' });
    const sourceUrl = `https://civitai.com/models/${model.id}?modelVersionId=${version.id}`;
    const meta = { ...base, modelId: model.id, versionId: version.id, model: model.name, version: version.name, baseModel: version.baseModel, sourceUrl, publishedAt: publishedDate({ ...gallery, ...version }, now) || undefined, creator: person(model.creator?.username), fetchedAt: new Date(now).toISOString(), civitai: { matched: true }, reason: 'No official-gallery media within the preview setting' };
    // Exposure ceiling is the persisted user preference (safe by default). Unknown/malformed ratings never pass; cached bytes are retained when the preference later narrows.
    const exposable = im => levelAllowed(normalizeRating(im, 'model-gallery').level, readPreference(browser).maxLevel);
    const safe = (gallery.images || []).filter(im => exposable(im) && ['image', 'video'].includes(im.type) && typeof im.url === 'string' && !blockedUrls.has(im.url)).slice(0, 4);
    let uploads = [];
    // Bounded, single-page lookup for exact gallery URLs. Community results NEVER supply gallery media.
    if (safe.length) { const page = await client.get(`https://civitai.com/api/v1/images?modelVersionId=${version.id}&nsfw=${readPreference(browser).maxLevel === 'safe' ? 'false' : 'X'}&limit=100`); uploads = Array.isArray(page?.items) ? page.items : []; }
    for (const im of safe) {
      const matchingUploads = uploads.filter(u => u.url === im.url);
      if (matchingUploads.some(u => !levelAllowed(normalizeRating(u, 'images').level, readPreference(browser).maxLevel))) continue;
      const upload = matchingUploads.find(u => levelAllowed(normalizeRating(u, 'images').level, readPreference(browser).maxLevel) && (!Array.isArray(u.modelVersionIds) || u.modelVersionIds.includes(version.id)));
      // Still frame: the upload's own thumbnail, else Civitai's server-rendered still of the same video.
      // One failed item never costs the model its other previews.
      let media, thumbnail = null;
      try {
        if (im.type === 'video') {
          thumbnail = await save(upload?.thumbnail?.url || sized(im.url, 'video'), 'image');
          try { media = await save(im.url, 'video'); } catch { media = { ...thumbnail }; }
        } else media = await save(im.url, 'image', sized(im.url, 'image') || im.url);
      } catch { continue; }
      const still = media.type === 'image' ? { ...media } : thumbnail;
      if (!still) continue;
      meta.items.push({ ...media, thumbnail: still, width: im.width, height: im.height, nsfw: normalizeRating(im, 'model-gallery').level === 'safe' ? 1 : 0, rating: normalizeRating(im, 'model-gallery'), source: 'civitai by-hash', gallery: 'modelVersions.images', modelId: model.id, versionId: version.id, sourceUrl, uploader: person(upload?.username), imageId: validId(upload?.id) ? upload.id : null });
    }
    meta.status = meta.items.length ? 'available' : 'unavailable';
    if (meta.items.length) meta.reason = '';
    return write(meta);
  } catch (error) {
    const revoked = [401, 403, 404].includes(error.status);
    return write({ ...(revoked ? { ...base, publishedAt: old?.publishedAt } : old || base), schemaVersion: old ? old.schemaVersion : 2, sha256: sha, items: revoked ? [] : old?.items || [], status: revoked ? (error.status === 404 ? 'unavailable' : 'gated') : old?.status || (old?.items?.length ? 'available' : 'unavailable'), stale: !revoked, reason: revoked ? 'Civitai source unavailable; cached bytes retained without exposure' : 'Civitai refresh failed; cached media may be stale', refresh: { checkedAt: now, status: error.status || 'error', retryAt: error.retryAt || now + 300000 } });
  }
}
module.exports = { enrichCivitai };
