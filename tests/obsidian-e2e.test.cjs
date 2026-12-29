'use strict';
require('./fixtures/mapped-vault.cjs');
// Phase 2 (Obsidian) success requirement, scripted against the REAL vault, no Electron.
// Read an existing note, search, create a test note under Inbox/_mission-control-tests/,
// update it, re-read to confirm persistence, delete it, confirm it is gone and the
// test folder is removed. Run: node --test tests/obsidian-e2e.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const VAULT_CFG = require('../vault-config.cjs');
const { defaultVault, TEST_NAMESPACE } = require('../vault-graph.cjs');
const vaultMemory = require('../vault-memory.cjs');

const log = (...a) => console.log('[obsidian-e2e]', ...a);
// This test MUTATES the live Obsidian vault (creates, updates and deletes a real
// note under Inbox/_mission-control-tests/). It is skipped by default so a plain
// `node --test tests/*.test.cjs` never touches the owner's notes; opt in explicitly with
// CC_TEST_REAL_VAULT=1 when you actually want to prove the real-vault behavior.
const REAL_VAULT = process.env.CC_TEST_REAL_VAULT === '1';
const realVaultSkip = REAL_VAULT ? false : 'set CC_TEST_REAL_VAULT=1 to run against the live vault (this mutates the real vault)';

test('Phase 2 success requirement: read, search, create, update, persist, delete against the real vault', { skip: realVaultSkip }, async () => {
  const vault = defaultVault();
  const diag = await vault.diag();
  log('vault:', diag.vaultPath, 'name:', diag.vaultName, 'exists:', diag.exists, 'notes:', diag.noteCount);
  assert.equal(diag.exists, true, 'vault folder must exist: ' + diag.error);
  assert.equal(diag.vaultName, VAULT_CFG.VAULT_NAME);
  assert.ok(diag.noteCount > 100, 'expected a populated vault');
  log('folders:', JSON.stringify(diag.folderCounts));
  log('index built in', diag.lastIndexBuildMs, 'ms');

  // 1. Read an existing note.
  const home = await vault.request('GET', '/api/memory/read?rel=' + encodeURIComponent(process.env.CC_TEST_NOTE || 'Home.md'));
  assert.equal(home.ok, true, home.error);
  assert.ok(home.content.length > 200);
  assert.equal(typeof home.mtime, 'number');
  log('read one note:', home.title, '|', home.content.length, 'chars |', home.tags.length, 'tags');

  // 2. Search.
  const t0 = Date.now();
  const search = await vault.request('GET', '/api/memory/search?q=Xport');
  const searchMs = Date.now() - t0;
  assert.equal(search.ok, true);
  assert.ok(search.results.length >= 3, 'expected Xport notes');
  assert.ok(search.results.some(r => /xport/i.test(r.title)), 'a title match should be present');
  log('search "Xport":', search.results.length, 'results in', searchMs, 'ms; top:', search.results.slice(0, 3).map(r => r.rel));
  const noSources = await vault.request('GET', '/api/memory/search?q=Xport&sources=0');
  log('search "Xport" without Source Records:', noSources.results.length, 'results');
  assert.ok(noSources.results.every(r => !r.rel.startsWith('9 History/Source Records/')));

  // Chat retrieval excludes Source Records by default and uses the shared index.
  const retrieved = await vaultMemory.retrieve('what is xport studio');
  assert.ok(retrieved.sources.length >= 2);
  assert.ok(retrieved.sources.every(s => !s.startsWith('9 History/Source Records/')));
  log('chat retrieval sources:', retrieved.sources);

  // 3. Create a test note in the app-owned namespace only.
  const title = 'E2E Probe ' + new Date().toISOString().replace(/[:.]/g, '-');
  const created = await vault.request('POST', '/api/memory/create', { folder: TEST_NAMESPACE.replace(/\/$/, ''), title, content: 'created by tests/obsidian-e2e.test.cjs', tags: ['mission-control', 'e2e'] });
  assert.equal(created.ok, true, created.error);
  assert.ok(created.rel.startsWith(TEST_NAMESPACE));
  const abs = path.join(VAULT_CFG.VAULT, created.rel);
  const onDisk = await fs.readFile(abs, 'utf8');
  assert.match(onDisk, /^---\ncreated: \d{4}-\d{2}-\d{2}\ntags:\n  - mission-control\n  - e2e\nsource: mission-control\n---\n# E2E Probe /);
  log('created:', created.rel, '| mtime', created.mtime);

  // The new note is immediately searchable (index invalidated by the write path).
  const found = await vault.request('GET', '/api/memory/search?q=' + encodeURIComponent(title));
  assert.ok(found.results.some(r => r.rel === created.rel), 'new note should be indexed');
  log('new note searchable:', found.results.filter(r => r.rel === created.rel).length === 1);

  // 4. Update with optimistic concurrency.
  const stale = await vault.request('POST', '/api/memory/write', { rel: created.rel, content: 'stale attempt', baseMtime: created.mtime - 5 });
  assert.equal(stale.ok, false);
  assert.equal(stale.status, 409);
  log('stale write refused:', stale.error);
  const updatedBody = `# ${title}\n\nupdated by e2e at ${new Date().toISOString()}\n`;
  const updated = await vault.request('POST', '/api/memory/write', { rel: created.rel, content: updatedBody, baseMtime: created.mtime });
  assert.equal(updated.ok, true, updated.error);
  log('updated:', created.rel, '| new mtime', updated.mtime, '| backup', path.basename(updated.backup));

  // 5. Re-read to confirm persistence (fresh read from disk, not from the index).
  const reread = await vault.request('GET', '/api/memory/read?rel=' + encodeURIComponent(created.rel));
  assert.equal(reread.ok, true);
  assert.equal(reread.content, updatedBody);
  assert.equal(await fs.readFile(abs, 'utf8'), updatedBody);
  log('re-read matches update:', reread.content === updatedBody);

  // 6. Delete (only allowed inside the test namespace) and confirm it is gone.
  const refused = await vault.request('POST', '/api/memory/delete', { rel: '0 Home/Home.md' });
  assert.equal(refused.ok, false);
  log('delete outside namespace refused:', refused.error);
  const deleted = await vault.request('POST', '/api/memory/delete', { rel: created.rel });
  assert.equal(deleted.ok, true, deleted.error);
  await assert.rejects(fs.stat(abs), 'note file must be gone');
  await assert.rejects(fs.stat(path.join(VAULT_CFG.VAULT, TEST_NAMESPACE)), 'test folder must be removed');
  const gone = await vault.request('GET', '/api/memory/read?rel=' + encodeURIComponent(created.rel));
  assert.equal(gone.ok, false);
  const afterSearch = await vault.request('GET', '/api/memory/search?q=' + encodeURIComponent(title));
  assert.equal(afterSearch.results.some(r => r.rel === created.rel), false);
  log('deleted and gone from disk, read and search:', true);

  // Backup produced by the update lives in the vault's hidden backup dir; remove this test's copy.
  if (updated.backup) await fs.rm(updated.backup, { force: true });

  const after = await vault.diag();
  assert.equal(after.noteCount, diag.noteCount, 'note count unchanged after cleanup');
  log('note count unchanged:', after.noteCount);
});
