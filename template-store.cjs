'use strict';
// IO adapter for the pure template contract (template-contract.cjs). Read-only except the
// store-owned, backed-up, additive preset migration. No dispatch, no network, no deletes.
const fs = require('node:fs');
const path = require('node:path');
const T = require('./template-contract.cjs');
const { read, cachePath, HASH } = require('./civitai-cache.cjs');

const DEFAULT_FILE = path.join(__dirname, 'config', 'templates.json');

/** The versioned template document. Missing/corrupt files fail closed to "no document templates". */
function loadTemplateDocument(file = DEFAULT_FILE) {
  try { return { ok: true, doc: JSON.parse(fs.readFileSync(file, 'utf8')), file }; }
  catch (e) { return { ok: false, doc: null, file, error: e.code === 'ENOENT' ? 'Template document not found.' : 'Template document is not valid JSON.' }; }
}

/** Verified preview records from the creator-preview cache (<browser>/previews/<sha256>/meta.json).
 * Media must exist as regular files through the traversal-safe cachePath; nothing is fetched. */
function loadPreviewRecords(browser) {
  const metas = [];
  const dir = path.join(browser || '', 'previews');
  let names = [];
  try { names = fs.readdirSync(dir).filter(n => HASH.test(n)); } catch { return new Map(); }
  for (const sha of names) {
    const p = cachePath(browser, sha, `previews/${sha}/meta.json`);
    const meta = p && read(p);
    if (meta && meta.sha256 === sha) metas.push(meta);
  }
  const present = rel => {
    const sha = String(rel).split('/')[1];
    const p = cachePath(browser, sha, rel);
    try { return !!p && fs.statSync(p).isFile(); } catch { return false; }
  };
  return T.previewRecordsFrom(metas, { present });
}

/** Additive template-contract migration of saved presets, backed up by the store before writing. */
function migrateSavedPresets(store) {
  return store.migrateDocument(doc => T.migratePresetDocument(doc), 'template-v' + T.SCHEMA_VERSION);
}

module.exports = { DEFAULT_FILE, loadTemplateDocument, loadPreviewRecords, migrateSavedPresets };
