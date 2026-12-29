'use strict';
require('./fixtures/mapped-vault.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createVaultGraph } = require('../vault-graph.cjs');
const SCRATCH = require('../paths.cjs').HERMES_HOME + '/cache/scratch';

test('offline graph resolves real markdown files, aliases, relative links and excludes code/hidden files', async () => {
  await fs.mkdir(SCRATCH, { recursive: true });
  const root = await fs.mkdtemp(path.join(SCRATCH, 'vault-graph-test-'));
  try {
    await fs.mkdir(path.join(root, 'Folder'));
    await fs.mkdir(path.join(root, '.obsidian'));
    await fs.writeFile(path.join(root, 'Home.md'), '# Home\n[[Folder/Alpha|A]] [[Folder/Alpha]] [[Missing]]\n[Beta](Folder/Beta%20Note.md#heading)\n```md\n[[Ghost]]\n```\n`[[Ghost]]`');
    await fs.writeFile(path.join(root, 'Folder', 'Alpha.md'), '# Alpha\n[[Beta Note]]\n[home](../Home.md)');
    await fs.writeFile(path.join(root, 'Folder', 'Beta Note.md'), '# Beta\n[[Home#heading]]');
    await fs.writeFile(path.join(root, 'Ghost.md'), '# Ghost');
    await fs.writeFile(path.join(root, '.obsidian', 'Hidden.md'), '# Hidden');
    const api = createVaultGraph({ vault: root });
    const graph = await api.request('GET', '/api/memory/graph');
    assert.equal(graph.ok, true);
    assert.equal(graph.total, 4);
    assert.equal(graph.linkCount, 5);
    assert.equal(graph.nodes.find(n => n.id === 'Ghost.md').links, 0);
    assert.ok(graph.edges.some(e => e.from === 'Folder/Alpha.md' && e.to === 'Home.md'));
    assert.equal(graph.source, 'local-vault');
    assert.equal(api.canHandle('GET', '/api/memory/graph'), true);
    assert.equal(api.canHandle('GET', '/api/agents'), false);
    const doc = await api.request('GET', '/api/memory/read?rel=Home.md');
    assert.equal(doc.rel, 'Home.md');
    assert.ok(doc.content.includes('# Home'));
    assert.equal((await api.request('GET', '/api/memory/read?rel=../outside.md')).ok, false);
    const search = await api.request('GET', '/api/memory/search?q=Alpha');
    assert.ok(search.results.some(n => n.rel === 'Folder/Alpha.md'));
    // The note editor's save is the owner's own typing (actor owner); agents are refused outside agent areas (vault-guard.test.cjs).
    const write = await api.request('POST', '/api/memory/write', { rel: 'Home.md', content: '# Updated', baseMtime: doc.mtime }, { actor: 'owner' });
    assert.equal(write.ok, true);
    assert.ok(write.backup);
    assert.equal((await api.request('GET', '/api/memory/read?rel=Home.md')).content, '# Updated');
    assert.equal((await api.request('POST', '/api/memory/write', { rel: 'Home.md', content: 'stale', baseMtime: doc.mtime - 2 })).ok, false);
    assert.equal((await api.request('POST', '/api/memory/write', { rel: 'Home.md', content: 'unguarded' })).ok, false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('missing vault reports an actionable failure rather than an empty graph', async () => {
  const api = createVaultGraph({ vault: path.join(SCRATCH, 'nonexistent-graph-vault') });
  const result = await api.request('GET', '/api/memory/graph');
  assert.equal(result.ok, false);
  assert.match(result.error, /vault|ENOENT/i);
});

test('offline graph does not silently truncate vaults at 500 notes', async () => {
  await fs.mkdir(SCRATCH, { recursive: true });
  const root = await fs.mkdtemp(path.join(SCRATCH, 'vault-graph-large-'));
  try {
    for (let i = 0; i < 501; i++) await fs.writeFile(path.join(root, `Note-${i}.md`), `# Note ${i}`);
    const graph = await createVaultGraph({ vault: root }).graph();
    assert.equal(graph.total, 501);
    assert.equal(graph.nodes.length, 501);
    assert.equal(graph.linkCount, 0);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('index: frontmatter tags, ranking, source-record flag, invalidation on write', async () => {
  await fs.mkdir(SCRATCH, { recursive: true });
  const root = await fs.mkdtemp(path.join(SCRATCH, 'vault-index-'));
  try {
    await fs.mkdir(path.join(root, '9 History', 'Source Records'), { recursive: true });
    await fs.mkdir(path.join(root, '3 Projects'));
    await fs.writeFile(path.join(root, '3 Projects', 'Xport Studio.md'), '---\ncreated: 2026-01-01\ntags:\n  - project\n  - claude-memory\n---\n# Xport Studio\n\nAudio tool. Colour #a332ff is not a tag. #inline-tag\n');
    await fs.writeFile(path.join(root, '9 History', 'Source Records', 'Dump.md'), '# Dump\nxport raw conversation dump');
    await fs.writeFile(path.join(root, 'Other.md'), '# Other\nmentions xport in the body only');
    const api = createVaultGraph({ vault: root });
    const doc = await api.read('3 Projects/Xport Studio.md');
    assert.deepEqual(doc.tags.sort(), ['claude-memory', 'inline-tag', 'project']);
    assert.equal(doc.frontmatter.created, '2026-01-01');
    assert.equal(doc.title, 'Xport Studio');
    const all = await api.search('xport');
    assert.equal(all.length, 3);
    assert.equal(all[0].rel, '3 Projects/Xport Studio.md', 'title match ranks first');
    const filtered = await api.search('xport', { includeSourceRecords: false });
    assert.deepEqual(filtered.map(r => r.rel).sort(), ['3 Projects/Xport Studio.md', 'Other.md']);
    const viaRoute = await api.request('GET', '/api/memory/search?q=xport&sources=0');
    assert.equal(viaRoute.results.length, 2);
    assert.ok((await api.search('#claude-memory')).some(r => r.rel === '3 Projects/Xport Studio.md'), 'tag search');
    const idx1 = await api.getIndex();
    assert.equal(await api.getIndex(), idx1, 'index is reused between calls');
    const w = await api.write({ rel: 'Other.md', content: '# Other\nnow says zebra', baseMtime: (await api.read('Other.md')).mtime, actor: 'owner' });
    assert.equal(w.ok, true);
    assert.equal((await api.search('zebra')).length, 1, 'write invalidates the index');
    const d = await api.diag();
    assert.equal(d.exists, true);
    assert.equal(d.noteCount, 3);
    assert.deepEqual(d.folderCounts, { '3 Projects': 1, '9 History': 1, '(root)': 1 });
    assert.equal(d.lastError, null);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('create/update/delete: frontmatter, no overwrite, traversal rejected, delete only in test namespace', async () => {
  await fs.mkdir(SCRATCH, { recursive: true });
  const root = await fs.mkdtemp(path.join(SCRATCH, 'vault-crud-'));
  try {
    await fs.mkdir(path.join(root, 'Inbox'));
    await fs.writeFile(path.join(root, 'Inbox', 'Keep.md'), '# Keep');
    const api = createVaultGraph({ vault: root });
    const c = await api.request('POST', '/api/memory/create', { folder: 'Inbox/_mission-control-tests', title: 'Probe: one/two', content: 'hello', tags: ['Test', '#mc'] });
    assert.equal(c.ok, true);
    assert.equal(c.rel, 'Inbox/_mission-control-tests/Probe one two.md');
    const text = await fs.readFile(path.join(root, c.rel), 'utf8');
    assert.match(text, /^---\ncreated: \d{4}-\d{2}-\d{2}\ntags:\n  - test\n  - mc\nsource: mission-control\n---\n# Probe one two\n\nhello\n$/);
    assert.equal((await api.request('POST', '/api/memory/create', { folder: 'Inbox/_mission-control-tests', title: 'Probe: one/two' })).ok, false, 'no overwrite');
    for (const folder of ['../outside', '..', 'Inbox/../../x', '.hidden', 'C:/Windows']) {
      const r = await api.request('POST', '/api/memory/create', { folder, title: 'Evil' });
      assert.equal(r.ok, false, 'traversal rejected: ' + folder);
    }
    assert.equal((await api.request('POST', '/api/memory/create', { folder: 'Inbox', title: '' })).ok, false);
    const u = await api.request('POST', '/api/memory/write', { rel: c.rel, content: '# Probe one two\n\nupdated', baseMtime: c.mtime });
    assert.equal(u.ok, true);
    assert.equal((await api.read(c.rel)).content, '# Probe one two\n\nupdated');
    assert.equal((await api.request('POST', '/api/memory/delete', { rel: 'Inbox/Keep.md' })).ok, false, 'delete outside namespace refused');
    assert.equal((await api.request('POST', '/api/memory/delete', { rel: 'Inbox/_mission-control-tests/../Keep.md' })).ok, false, 'traversal in delete refused');
    const d = await api.request('POST', '/api/memory/delete', { rel: c.rel });
    assert.equal(d.ok, true);
    await assert.rejects(fs.stat(path.join(root, c.rel)));
    await assert.rejects(fs.stat(path.join(root, 'Inbox', '_mission-control-tests')), 'empty test folder removed');
    assert.ok(await fs.stat(path.join(root, 'Inbox', 'Keep.md')));
    assert.equal(api.canHandle('POST', '/api/memory/delete'), true);
    assert.equal(api.canHandle('GET', '/api/memory/diag'), true);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('diag on a missing vault is actionable', async () => {
  const api = createVaultGraph({ vault: path.join(SCRATCH, 'nonexistent-diag-vault') });
  const d = await api.diag();
  assert.equal(d.ok, false);
  assert.equal(d.exists, false);
  assert.match(d.error, /not found/);
  assert.match(d.error, /OBSIDIAN_VAULT_PATH/);
  assert.ok(Array.isArray(d.triedPaths));
});
