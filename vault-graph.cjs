'use strict';
// Local vault API: no HTTP server, cloud request, renderer filesystem access,
// arbitrary root selection or IPC bridge expansion is required.
//
// Index: notes are read once into an in-memory index (title, path, tags,
// frontmatter, first 400 chars, lowercased full text for matching). The index
// is rebuilt when a top-level vault folder mtime changes, when this module
// writes to the vault, or at most every INDEX_TTL_MS. Search and chat
// retrieval both read from the index instead of re-reading every file.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const VAULT_CFG = require('./vault-config.cjs');
const { createVaultGuard } = require('./vault-guard.cjs');
const DEFAULT_VAULT = VAULT_CFG.VAULT;
const GET_ROUTES = new Set(['/api/memory/graph', '/api/memory/search', '/api/memory/read', '/api/memory/diag']);
const POST_ROUTES = new Set(['/api/memory/write', '/api/memory/create', '/api/memory/delete']);
const INDEX_TTL_MS = 60 * 1000;
const HEAD_CHARS = 400;
// The only folder the app may delete notes from. Everything else is read/update only.
const TEST_NAMESPACE = 'Inbox/_mission-control-tests/';
// Raw conversation dumps: searchable on request, excluded from chat retrieval by default.
const SOURCE_RECORDS = require('./vault-layout.cjs').names().sourceRecords + '/';

function parseFrontmatter(content) {
  const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { frontmatter: {}, body: content, tags: collectInlineTags(content) };
  const fm = {};
  let listKey = null;
  for (const raw of m[1].split(/\r?\n/)) {
    const item = raw.match(/^\s*-\s+(.+)$/);
    if (item && listKey) { fm[listKey].push(item[1].trim().replace(/^["']|["']$/g, '')); continue; }
    const kv = raw.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const [, key, value] = kv;
    if (value === '') { fm[key] = []; listKey = key; continue; }
    listKey = null;
    const inline = value.match(/^\[(.*)\]$/);
    fm[key] = inline ? inline[1].split(',').map(s => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean) : value.trim().replace(/^["']|["']$/g, '');
  }
  const body = content.slice(m[0].length);
  const tags = new Set(collectInlineTags(body));
  const fmTags = fm.tags || fm.tag;
  for (const t of Array.isArray(fmTags) ? fmTags : typeof fmTags === 'string' ? fmTags.split(/[,\s]+/) : []) if (t) tags.add(String(t).replace(/^#/, '').toLowerCase());
  return { frontmatter: fm, body, tags: [...tags] };
}
function collectInlineTags(text) {
  const tags = new Set();
  // Skip hex colours like #ffffff or #a332ff; they are not tags.
  for (const match of text.matchAll(/(^|\s)#([A-Za-z][\w/-]*)/g)) if (!/^[0-9a-f]{3,8}$/i.test(match[2])) tags.add(match[2].toLowerCase());
  return [...tags];
}

function createVaultGraph({ vault = DEFAULT_VAULT, guard = null } = {}) {
  const root = path.resolve(vault);
  // Upgrade 8: every create/update/remove asks the vault guard first. Actor 'owner' only from his own typing
  // (the note editor); everything else is an agent and may only write in the agent areas.
  const vaultGuard = guard || createVaultGuard({ vaultRoot: root });
  let writeQueue = Promise.resolve();
  let index = null;          // { builtAt, sig, docs }
  let indexBuild = null;     // in-flight build promise
  let lastGraphBuildMs = null;
  let lastIndexBuildMs = null;
  let lastError = null;
  const inside = p => { const rel = path.relative(root, p); return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep); };
  function noteError(error) { lastError = { at: Date.now(), message: String((error && error.message) || error) }; return error; }
  function splitRel(rel) {
    if (typeof rel !== 'string' || !rel || path.isAbsolute(rel) || /^[a-z]:/i.test(rel) || rel.includes('\0')) throw new Error('Only relative .md paths inside the vault are allowed');
    const parts = rel.replace(/\\/g, '/').split('/');
    if (parts.some(p => !p || p === '..' || p.startsWith('.')) || !/\.md$/i.test(rel)) throw new Error('Only visible .md notes inside the vault are allowed');
    const target = path.resolve(root, ...parts);
    if (!inside(target)) throw new Error('Note path is outside the vault');
    return { parts, target };
  }
  function assertRealInside(realRoot, real) {
    const relative = path.relative(realRoot, real);
    if (path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) throw new Error('Note path is outside the vault');
  }
  async function safePath(rel) {
    const { parts, target } = splitRel(rel);
    const realRoot = await fs.realpath(root);
    // No symlinks/junctions in any note path, including parent folders.
    let current = root;
    for (const part of parts) {
      current = path.join(current, part);
      const st = await fs.lstat(current);
      if (st.isSymbolicLink()) throw new Error('Linked files/folders are not allowed');
    }
    assertRealInside(realRoot, await fs.realpath(target));
    return target;
  }
  // Like safePath but for a note that does not exist yet: every existing part of
  // the path must be a real (non-link) entry that resolves inside the vault.
  async function safeNewPath(rel) {
    const { parts, target } = splitRel(rel);
    const realRoot = await fs.realpath(root);
    let current = root, deepestExisting = root;
    for (const part of parts) {
      current = path.join(current, part);
      let st;
      try { st = await fs.lstat(current); } catch (error) { if (error.code === 'ENOENT') break; throw error; }
      if (st.isSymbolicLink()) throw new Error('Linked files/folders are not allowed');
      deepestExisting = current;
    }
    assertRealInside(realRoot, await fs.realpath(deepestExisting));
    return target;
  }
  async function files() {
    const result = [];
    async function walk(dir) {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (entry.isFile() && /\.md$/i.test(entry.name)) result.push(path.relative(root, full).replace(/\\/g, '/'));
      }
    }
    await walk(root);
    return result;
  }
  async function read(rel) {
    const full = await safePath(rel);
    const handle = await fs.open(full, 'r');
    try {
      const stat = await handle.stat();
      const content = await handle.readFile('utf8');
      const { frontmatter, body, tags } = parseFrontmatter(content);
      const title = body.match(/^#{1,6}\s+(.+)$/m)?.[1]?.trim() || (typeof frontmatter.title === 'string' && frontmatter.title) || path.posix.basename(rel, path.posix.extname(rel));
      return { rel, path: rel, title, content, mtime: stat.mtimeMs / 1000, size: stat.size, tags, frontmatter };
    } finally { await handle.close(); }
  }
  async function docs() {
    const list = [];
    for (const rel of await files()) {
      try { list.push(await read(rel)); }
      catch (error) { if (error.code !== 'ENOENT') throw error; } // Deleted during a refresh.
    }
    return list;
  }
  // ---- index ----
  async function signature() {
    // Cheap change detector: root + top-level entry mtimes. Deeper edits are
    // caught by the TTL or by this module's own writes (which invalidate).
    const parts = [String((await fs.stat(root)).mtimeMs)];
    for (const entry of await fs.readdir(root, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      try { parts.push(entry.name + ':' + (await fs.stat(path.join(root, entry.name))).mtimeMs); } catch {}
    }
    return parts.join('|');
  }
  async function buildIndex() {
    const t0 = Date.now();
    const sig = await signature();
    const documents = await docs();
    const indexed = documents.map(d => ({
      rel: d.rel, title: d.title, tags: d.tags, frontmatter: d.frontmatter, mtime: d.mtime, size: d.size,
      head: d.content.slice(0, HEAD_CHARS), content: d.content, lower: d.content.toLowerCase(), relLower: d.rel.toLowerCase(), titleLower: d.title.toLowerCase(),
    }));
    lastIndexBuildMs = Date.now() - t0;
    index = { builtAt: Date.now(), sig, docs: indexed };
    return index;
  }
  async function getIndex({ force = false } = {}) {
    if (indexBuild) return indexBuild;
    let stale = force || !index || Date.now() - index.builtAt > INDEX_TTL_MS;
    if (!stale) { try { stale = (await signature()) !== index.sig; } catch (error) { throw noteError(error); } }
    if (!stale) return index;
    indexBuild = buildIndex().catch(error => { throw noteError(error); }).finally(() => { indexBuild = null; });
    return indexBuild;
  }
  function invalidate() { index = null; }
  async function graph() {
    const t0 = Date.now();
    // Folder map files (AGENTS.md, upgrade 16) are for agents, not graph nodes.
    const documents = (await getIndex()).docs.filter(d => !/(^|\/)AGENTS\.md$/i.test(d.rel));
    const nodes = documents.map(d => ({ id: d.rel, title: d.title, folder: path.posix.dirname(d.rel) === '.' ? '' : path.posix.dirname(d.rel), out: 0, in: 0, links: 0, size: d.size, tags: d.tags }));
    const byId = new Map(nodes.map(n => [n.id.toLowerCase(), n]));
    const names = new Map();
    for (const n of nodes) {
      for (const name of [path.posix.basename(n.id), path.posix.basename(n.id).replace(/\.md$/i, '')]) {
        const key = name.toLowerCase();
        names.set(key, [...(names.get(key) || []), n]);
      }
    }
    function resolve(raw, from, markdown) {
      let target = raw.split('|', 1)[0].trim().replace(/^<|>$/g, '');
      try { target = decodeURIComponent(target); } catch { return null; }
      target = target.split(/[?#]/, 1)[0].replace(/\\/g, '/');
      if (!target || /^[a-z][a-z\d+.-]*:/i.test(target)) return null;
      const addExt = p => /\.md$/i.test(p) ? p : p + '.md';
      const local = path.posix.normalize(path.posix.join(path.posix.dirname(from), target));
      const rooted = path.posix.normalize(target.replace(/^\//, ''));
      for (const candidate of markdown && !target.startsWith('/') ? [local, rooted] : [rooted, local]) {
        const node = byId.get(addExt(candidate).toLowerCase());
        if (node) return node;
      }
      const candidates = names.get(target.toLowerCase()) || [];
      if (candidates.length === 1) return candidates[0];
      // Ambiguous names: prefer same folder, never invent an arbitrary cross-folder edge.
      return candidates.find(n => path.posix.dirname(n.id) === path.posix.dirname(from)) || null;
    }
    const edges = [], seen = new Set();
    for (const doc of documents) {
      // Ignore fenced code, inline code and HTML comments; those aren't vault links.
      const content = doc.content.replace(/^( {0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}(?:`{3,}|~{3,})\s*$/gm, '').replace(/`+[^`]*`+/g, '').replace(/<!--[\s\S]*?-->/g, '');
      const targets = [];
      for (const match of content.matchAll(/\[\[([^\[\]]+)\]\]/g)) targets.push(resolve(match[1], doc.rel, false));
      for (const match of content.matchAll(/\[[^\]\n]*\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+"[^"]*")?\s*\)/g)) targets.push(resolve(match[1], doc.rel, true));
      for (const target of targets) {
        if (!target || target.id === doc.rel) continue;
        const key = JSON.stringify([doc.rel, target.id]);
        if (seen.has(key)) continue;
        seen.add(key);
        edges.push({ from: doc.rel, to: target.id });
        byId.get(doc.rel.toLowerCase()).out++;
        target.in++;
      }
    }
    for (const node of nodes) node.links = node.in + node.out;
    lastGraphBuildMs = Date.now() - t0;
    return { ok: true, source: 'local-vault', nodes, edges, total: nodes.length, linkCount: edges.length };
  }
  // Search over the index. Matches title, path, tags or full text (same reach
  // as the old full-file scan); title/path/tag hits rank above body hits, then newest first.
  async function search(q, { includeSourceRecords = true, limit = 50 } = {}) {
    const needle = String(q || '').trim().toLowerCase();
    if (!needle) return [];
    const tagNeedle = needle.replace(/^#/, '');
    const scored = [];
    for (const d of (await getIndex()).docs) {
      if (!includeSourceRecords && d.rel.startsWith(SOURCE_RECORDS)) continue;
      const inTitle = d.titleLower.includes(needle), inPath = d.relLower.includes(needle), inTags = d.tags.some(t => t.includes(tagNeedle)), inBody = d.lower.includes(needle);
      if (!inTitle && !inPath && !inTags && !inBody) continue;
      const pos = Math.max(0, d.lower.indexOf(needle));
      scored.push({ score: (inTitle ? 4 : 0) + (inPath ? 2 : 0) + (inTags ? 2 : 0) + (inBody ? 1 : 0), rel: d.rel, path: d.rel, title: d.title, tags: d.tags, mtime: d.mtime, snippet: d.content.slice(Math.max(0, pos - 70), pos + needle.length + 100).replace(/\s+/g, ' ') });
    }
    return scored.sort((a, b) => b.score - a.score || b.mtime - a.mtime).slice(0, limit).map(({ score, ...rest }) => rest);
  }
  async function write(body) {
    const { rel, content, baseMtime, actor = 'agent' } = body || {};
    if (typeof content !== 'string' || Buffer.byteLength(content) > 256 * 1024) throw new Error('Note content must be text no larger than 256 KiB');
    { const g = vaultGuard.check(String(rel || ''), { actor, op: 'update' }); if (!g.ok) return { ok: false, status: 403, refused: true, error: g.error }; }
    if (typeof baseMtime !== 'number' || !Number.isFinite(baseMtime)) throw new Error('A numeric baseMtime is required; reload the note before saving');
    const full = await safePath(rel);
    const stat = await fs.stat(full);
    if (Math.abs(stat.mtimeMs / 1000 - baseMtime) > 0.00001) return { ok: false, status: 409, error: 'stale: note changed on disk; reload before saving' };
    const backupDir = path.join(root, '.command-center-backups');
    await fs.mkdir(backupDir, { recursive: true });
    if ((await fs.lstat(backupDir)).isSymbolicLink()) throw new Error('Backup directory may not be a link');
    const backup = path.join(backupDir, `${Date.now()}-${crypto.randomUUID()}.md.bak`);
    await fs.copyFile(full, backup);
    // Recheck after backup: don't overwrite an external edit made meanwhile.
    if ((await fs.stat(full)).mtimeMs !== stat.mtimeMs) return { ok: false, status: 409, error: 'stale: note changed during save' };
    await fs.writeFile(full, content, 'utf8');
    invalidate();
    return { ok: true, rel, path: rel, mtime: (await fs.stat(full)).mtimeMs / 1000, backup };
  }
  function safeTitle(title) {
    const t = String(title || '').trim().replace(/[<>:"/\\|?*\0]/g, ' ').replace(/\s+/g, ' ').replace(/^\.+/, '').trim();
    if (!t || t.length > 120) throw new Error('Title must be 1 to 120 characters without / \\ : * ? " < > |');
    return t;
  }
  function frontmatterFor({ created, tags, extra }) {
    const lines = ['---', `created: ${created}`];
    if (tags.length) { lines.push('tags:'); for (const t of tags) lines.push(`  - ${t}`); }
    lines.push('source: mission-control');
    for (const [k, v] of Object.entries(extra || {})) if (/^[A-Za-z0-9_-]+$/.test(k) && !['created', 'tags', 'source'].includes(k) && typeof v === 'string' && !/\n/.test(v)) lines.push(`${k}: ${v}`);
    lines.push('---', '');
    return lines.join('\n');
  }
  // Create a new note: folder + title + body. Frontmatter carries created date, tags, source.
  async function create(body) {
    const { folder = 'Inbox', title, content = '', tags = [], extra, actor = 'agent' } = body || {};
    const cleanTitle = safeTitle(title);
    if (typeof content !== 'string' || Buffer.byteLength(content) > 256 * 1024) throw new Error('Note content must be text no larger than 256 KiB');
    const tagList = (Array.isArray(tags) ? tags : String(tags || '').split(/[,\s]+/)).map(t => String(t).trim().replace(/^#/, '').toLowerCase()).filter(t => /^[a-z0-9][\w/-]*$/i.test(t));
    const folderRel = String(folder || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const rel = (folderRel ? folderRel + '/' : '') + cleanTitle + '.md';
    { const g = vaultGuard.check(rel, { actor, op: 'create' }); if (!g.ok) return { ok: false, status: 403, refused: true, error: g.error }; }
    const full = await safeNewPath(rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    const created = new Date().toISOString().slice(0, 10);
    const trimmed = content.replace(/^\n+/, '');
    const text = frontmatterFor({ created, tags: tagList, extra }) + `# ${cleanTitle}\n\n${trimmed}${trimmed && !trimmed.endsWith('\n') ? '\n' : ''}`;
    // 'wx' refuses to overwrite: two creates with the same title cannot clobber each other.
    try { await fs.writeFile(full, text, { encoding: 'utf8', flag: 'wx' }); }
    catch (error) { if (error.code === 'EEXIST') throw new Error(`A note already exists at ${rel}`); throw error; }
    invalidate();
    const stat = await fs.stat(full);
    return { ok: true, rel, path: rel, title: cleanTitle, mtime: stat.mtimeMs / 1000, size: stat.size };
  }
  // Delete is restricted to the app's own test namespace so the UI can never remove user notes.
  async function remove(body) {
    const { rel } = body || {};
    const norm = typeof rel === 'string' ? rel.replace(/\\/g, '/') : '';
    if (!norm.startsWith(TEST_NAMESPACE)) throw new Error(`Delete is only allowed under ${TEST_NAMESPACE}`);
    { const g = vaultGuard.check(norm, { actor: 'agent', op: 'remove' }); if (!g.ok) return { ok: false, status: 403, refused: true, error: g.error }; }
    const full = await safePath(norm);
    const nsDir = path.resolve(root, ...TEST_NAMESPACE.replace(/\/$/, '').split('/'));
    if (!full.startsWith(nsDir + path.sep)) throw new Error(`Delete is only allowed under ${TEST_NAMESPACE}`);
    await fs.unlink(full);
    invalidate();
    // Remove the test folder when it is empty so the vault stays clean.
    let dir = path.dirname(full);
    while (dir === nsDir || dir.startsWith(nsDir + path.sep)) {
      try { if ((await fs.readdir(dir)).length) break; await fs.rmdir(dir); } catch { break; }
      dir = path.dirname(dir);
    }
    return { ok: true, rel: norm, deleted: true };
  }
  async function diag() {
    const out = {
      ok: true, vaultPath: root.replace(/\\/g, '/'), vaultName: VAULT_CFG.VAULT_NAME, exists: false, triedPaths: VAULT_CFG.TRIED,
      noteCount: 0, folderCounts: {}, indexedAt: index ? index.builtAt : null, indexAgeMs: index ? Date.now() - index.builtAt : null,
      lastGraphBuildMs, lastIndexBuildMs, lastError, testNamespace: TEST_NAMESPACE, error: null,
    };
    try { out.exists = (await fs.stat(root)).isDirectory(); } catch { out.exists = false; }
    if (!out.exists) {
      out.ok = false;
      out.error = `Vault folder not found at ${out.vaultPath}. Tried: ${VAULT_CFG.TRIED.join(', ')}. Set OBSIDIAN_VAULT_PATH (or restore the folder) and restart LimeSauce, then retry.`;
      return out;
    }
    try {
      const idx = await getIndex();
      out.noteCount = idx.docs.length;
      out.indexedAt = idx.builtAt;
      out.indexAgeMs = Date.now() - idx.builtAt;
      out.lastIndexBuildMs = lastIndexBuildMs;
      for (const d of idx.docs) { const top = d.rel.includes('/') ? d.rel.split('/')[0] : '(root)'; out.folderCounts[top] = (out.folderCounts[top] || 0) + 1; }
    } catch (error) { out.ok = false; out.error = `Index failed: ${error.message}`; }
    out.lastError = lastError;
    return out;
  }
  function canHandle(method, reqPath) {
    const route = String(reqPath || '').split('?', 1)[0];
    return (method === 'GET' && GET_ROUTES.has(route)) || (method === 'POST' && POST_ROUTES.has(route));
  }
  function queued(fn) { const job = writeQueue.then(fn); writeQueue = job.catch(() => {}); return job; }
  // opts.actor: 'owner' only for the owner's own typing (main.js note editor); anything else is an agent.
  async function request(method, reqPath, body, opts = {}) {
    if (!canHandle(method, reqPath)) return { ok: false, error: 'Local memory route not allowed' };
    try {
      const url = new URL(reqPath, 'http://local-vault.invalid');
      if (url.pathname === '/api/memory/graph') return await graph();
      if (url.pathname === '/api/memory/diag') return await diag();
      if (url.pathname === '/api/memory/read') return { ok: true, ...await read(url.searchParams.get('rel') || url.searchParams.get('path')) };
      if (url.pathname === '/api/memory/search') {
        return { ok: true, results: await search(url.searchParams.get('q') || '', { includeSourceRecords: url.searchParams.get('sources') !== '0' }) };
      }
      const as = { ...(body || {}), actor: opts.actor === 'owner' ? 'owner' : 'agent' };
      if (url.pathname === '/api/memory/create') return await queued(() => create(as));
      if (url.pathname === '/api/memory/delete') return await queued(() => remove(as));
      return await queued(() => write(as));
    } catch (error) { noteError(error); return { ok: false, error: `Local vault: ${error.message}` }; }
  }
  return { canHandle, request, graph, read, search, create, write, remove, diag, getIndex, invalidate, root, guard: vaultGuard, TEST_NAMESPACE, SOURCE_RECORDS };
}
let shared = null;
// One index per process: main.js and vault-memory.cjs share this instance.
function defaultVault() { if (!shared) shared = createVaultGraph(); return shared; }
module.exports = { createVaultGraph, defaultVault, parseFrontmatter, DEFAULT_VAULT, TEST_NAMESPACE, SOURCE_RECORDS };
