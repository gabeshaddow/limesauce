'use strict';
// Bounded production mode of the existing exact-hash fetcher. No weight reads/hashing.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createCivitaiClient, enrichCivitai, cachePath } = require('../creator-previews.cjs');
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function indexedFiles(browser) {
  const index = JSON.parse(fs.readFileSync(path.join(browser, 'sha256-index.json'), 'utf8'));
  const seen = new Set(), rows = [];
  for (const [file, ix] of Object.entries(index)) {
    if (!/^[a-f0-9]{64}$/.test(ix.sha256 || '') || seen.has(ix.sha256)) continue;
    let st; try { st = fs.statSync(file); } catch { continue; }
    if (!st.isFile() || st.size !== ix.size || Math.round(st.mtimeMs) !== ix.mtimeMs) continue;
    seen.add(ix.sha256); rows.push({ file, sha256: ix.sha256 });
  }
  return rows;
}
function backupMetadata(browser) {
  const directory = path.join(browser, 'metadata-backups', new Date().toISOString().replace(/[:.]/g, '-') + '-' + crypto.randomBytes(3).toString('hex'));
  const names = fs.readdirSync(browser).filter(n => n.endsWith('.json'));
  const previews = path.join(browser, 'previews');
  if (fs.existsSync(previews)) for (const sha of fs.readdirSync(previews)) {
    if (/^[a-f0-9]{64}$/.test(sha) && cachePath(browser, sha, `previews/${sha}/meta.json`) && fs.existsSync(path.join(previews, sha, 'meta.json'))) names.push(`previews/${sha}/meta.json`);
  }
  const files = [];
  for (const name of names) {
    const original = path.join(browser, name), st = fs.lstatSync(original);
    if (!st.isFile() || st.isSymbolicLink()) throw Error('Unsafe metadata backup input');
    const bytes = fs.readFileSync(original), target = path.join(directory, name);
    fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, bytes, { flag: 'wx' });
    if (digest(fs.readFileSync(target)) !== digest(bytes)) throw Error('Backup readback mismatch');
    files.push({ name, bytes: bytes.length, sha256: digest(bytes) });
  }
  fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(files, null, 2), { flag: 'wx' });
  return { directory, files };
}
function boundedClient({ maxRequests = 200, maxNewBytes = 256 * 1024 * 1024, fetchImpl = globalThis.fetch, minIntervalMs = 600, priorStats, onProgress = () => {} } = {}) {
  if (!Number.isSafeInteger(maxRequests) || maxRequests < 1 || maxRequests > 200 || !Number.isSafeInteger(maxNewBytes) || maxNewBytes < 0 || maxNewBytes > 256 * 1024 * 1024) throw Error('Invalid finite refresh budget');
  const stats = priorStats || { jsonRequests: 0, mediaRequests: 0, newBytes: 0, stopped: null, requests: [] };
  if (!Number.isSafeInteger(stats.jsonRequests) || stats.jsonRequests < 0 || stats.jsonRequests > maxRequests || !Number.isSafeInteger(stats.newBytes) || stats.newBytes < 0 || stats.newBytes > maxNewBytes) throw Error('Invalid persisted refresh ledger');
  const fetchBounded = async (url, options) => {
    const media = new URL(url).hostname === 'image.civitai.com';
    if (stats.stopped) throw Error('Refresh stopped: ' + stats.stopped);
    if (!media && stats.jsonRequests >= maxRequests) { stats.stopped = 'JSON request budget'; throw Error(stats.stopped); }
    if (media) stats.mediaRequests++; else stats.jsonRequests++;
    const row = { url, kind: media ? 'media' : 'json' }; stats.requests.push(row); onProgress(); // Count durably BEFORE sending; interrupted requests still consume budget.
    try {
      const response = await fetchImpl(url, options); row.status = response.status;
      if (response.status === 429) stats.stopped = 'HTTP 429';
      onProgress(); return response;
    } catch (e) { row.error = e.message; onProgress(); throw e; }
  };
  // Zero automatic retries: 429 stops this run immediately; adapter persists Retry-After/stale state.
  const client = createCivitaiClient({ fetchImpl: fetchBounded, retries: 0, minIntervalMs });
  return { client, stats, byteBudget: { limit: maxNewBytes, get used() { return stats.newBytes; }, set used(n) { stats.newBytes = n; onProgress(); } } };
}
async function refreshProduction(browser, reportFile) {
  // Resuming the same report NEVER resets its aggregate budget or a 429 stop.
  const previous = fs.existsSync(reportFile) ? JSON.parse(fs.readFileSync(reportFile, 'utf8')) : null;
  if (previous && previous.browser !== browser) throw Error('Refresh ledger browser mismatch');
  const backup = previous?.backup || backupMetadata(browser);
  let report;
  const save = () => { if (report) { const tmp = reportFile + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(report, null, 2)); fs.renameSync(tmp, reportFile); } };
  const { client, stats, byteBudget } = boundedClient({ priorStats: previous?.stats, onProgress: save });
  report = previous || { kind: 'production exact-index refresh; existing adapter; no weight reads', at: new Date().toISOString(), browser, backup, maxJsonRequests: 200, maxNewBytes: byteBudget.limit, hashedWeightBytes: 0, rows: [], stats };
  save();
  for (const row of indexedFiles(browser)) {
    if (stats.stopped) break;
    const start = stats.jsonRequests;
    const meta = await enrichCivitai({ browser, ...row, client, byteBudget });
    report.rows.push({ ...row, requests: stats.jsonRequests - start, schemaVersion: meta.schemaVersion || 1, status: meta.status, stale: meta.stale === true, reason: meta.reason, refresh: meta.refresh, modelId: meta.modelId, versionId: meta.versionId, creator: meta.creator, media: (meta.items || []).map(i => ({ type: i.type, url: i.url, uploader: i.uploader, thumbnail: i.thumbnail?.url })) });
    save(); console.log(JSON.stringify(report.rows.at(-1)));
  }
  report.finishedAt = new Date().toISOString(); save();
  const readback = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  console.log('REFRESH', JSON.stringify({ processed: readback.rows.length, ...readback.stats, requests: undefined, backup: backup.directory }));
  return report;
}
module.exports = { indexedFiles, backupMetadata, boundedClient, refreshProduction };
