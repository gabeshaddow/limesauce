'use strict';
// Upgrade 16: the vault map (AGENTS.md at the root plus one per top folder) is read first, then only the folder the question needs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('../personal-pack.cjs').useForThisProcess({ 'vault-map': require('./fixtures/vault-map-sample.json') });
require('../owner-core.cjs').useForThisProcess({ name: 'Sam' });
const VM = require('../vault-map.cjs');
const { buildContextPack, routeFolders } = require('../brain-context.cjs');
const { loadTable } = require('../vault-guard.cjs');

const doc = (rel, content) => ({ rel, title: path.posix.basename(rel, '.md'), titleLower: path.posix.basename(rel, '.md').toLowerCase(), content, lower: content.toLowerCase(), tags: [], mtime: 1 });
function docs() {
  const t = loadTable();
  const out = [doc('AGENTS.md', VM.renderRoot(t))];
  for (const f of VM.FOLDERS) out.push(doc(f.dir + '/AGENTS.md', VM.renderFolder(t, f)));
  out.push(doc('2 Business/Beat Lab and Xport Studio.md', '# Xport\nLive pricing: Free $0, Pro $79 one-time, Early bird lifetime $300.'));
  out.push(doc('3 Projects/Xport Browser Tools and Store Launch.md', '# Xport browser tools\nStore launch notes about xport pricing pages.'));
  out.push(doc('5 Decisions/2026-10-12 Hermes setup.md', '# Hermes setup decisions\nLocal model Qwen 27B.'));
  return out;
}

test('the root map lists every folder, its owner and the routing topics; each folder AGENTS.md says owner and use', () => {
  const t = loadTable();
  const root = VM.renderRoot(t);
  for (const f of VM.FOLDERS) assert.ok(root.includes(`| ${f.dir} |`), f.dir);
  assert.match(root, /never edit, summarize into, move or delete/);
  assert.equal(VM.parseMap(root).length, VM.FOLDERS.length);
  const p = VM.renderFolder(t, VM.FOLDERS.find((f) => f.dir === '3 Projects'));
  assert.match(p, /\*\*Owner:\*\* Sam\./);
  assert.match(p, /3 Projects\/Idea Engine\//);
  assert.match(VM.renderFolder(t, VM.FOLDERS.find((f) => f.dir === 'Agents')), /\*\*Owner:\*\* Agents\./);
  assert.ok(!/[\u2014]/.test(root), 'no em dashes');
});

test('writeAll writes the map files through the guard (agent-owned) into a vault', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vmap-'));
  try {
    for (const d of ['0 Home', '2 Business']) fs.mkdirSync(path.join(dir, d));
    const w = VM.writeAll(dir);
    assert.ok(w.includes('AGENTS.md') && w.includes('2 Business/AGENTS.md') && w.includes('Agents/AGENTS.md'));
    assert.ok(!w.includes('5 Decisions/AGENTS.md'), 'only folders that exist (plus the agent area)');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('brain context reads the map first, then only the folder the question needs', () => {
  const d = docs();
  const r = routeFolders(d, 'What is the live pricing for Xport Studio?');
  assert.equal(r.folders[0], '2 Business');
  const pack = buildContextPack({ message: 'What is the live pricing for Xport Studio?', docs: d, modeConfig: { context: { include: [] } } });
  assert.equal(pack.chunks[0].id, 'map');
  assert.ok(pack.chunks.some((c) => c.id === 'folder:2 Business'));
  assert.ok(pack.text.includes('$79'));
  assert.ok(!pack.chunks.some((c) => c.id === 'note:5 Decisions/2026-10-12 Hermes setup.md'));
  assert.deepEqual(pack.route.folders.includes('2 Business'), true);
  const old = buildContextPack({ message: 'What is the live pricing for Xport Studio?', docs: d, modeConfig: { context: { include: [] } }, useMap: false });
  assert.ok(!old.chunks.some((c) => c.id === 'map'));
  assert.equal(old.route, null);
  const dec = buildContextPack({ message: 'What local model did the Hermes setup decision pick?', docs: d, modeConfig: { context: { include: [] } } });
  assert.equal(dec.route.folders[0], '5 Decisions');
  assert.ok(dec.text.includes('Qwen'));
});

test('without a vault layout in the personal pack, writeAll refuses instead of writing an empty map', () => {
  require('../personal-pack.cjs').useForThisProcess({});
  delete require.cache[require.resolve('../vault-map.cjs')];
  const fresh = require('../vault-map.cjs');
  assert.equal(fresh.FOLDERS.length, 0);
  assert.throws(() => fresh.writeAll(os.tmpdir()), /No vault layout/);
});
