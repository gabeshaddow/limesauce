'use strict';
// Whose vault is it: a person with a folder map keeps every path, a new person gets one folder for the agents, and
// without a list the guard refuses every agent write. All on made-up profiles.
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const made = []; const tmp = (n) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), n)); made.push(d); return d; };
const DATA = tmp('layout-data-'); process.env.CC_DATA_DIR = DATA; // before paths.cjs is read
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const pack = require('../personal-pack.cjs');
const L = require('../vault-layout.cjs');
const F = require('../folders-core.cjs');
const { createVaultGuard } = require('../vault-guard.cjs');
const { map } = { map: { folders: ['0 Home', '1 Personal', '2 Business', '3 Projects', '4 People', '6 Workflows', '7 Tasks', '8 Reference', '9 History', 'Agents', 'Inbox'].map((dir) => ({ dir })) } };
const put = (name, v) => { fs.mkdirSync(path.join(DATA, 'personal'), { recursive: true }); fs.writeFileSync(path.join(DATA, 'personal', name + '.json'), typeof v === 'string' ? v : JSON.stringify(v)); pack.forget(name); };
beforeEach(() => { fs.rmSync(path.join(DATA, 'personal'), { recursive: true, force: true }); fs.rmSync(path.join(DATA, 'folders.json'), { force: true }); pack.forget('vault-map'); pack.forget('vault-layout'); });
const vault = (...dirs) => { const v = tmp('layout-vault-'); for (const d of dirs) fs.mkdirSync(path.join(v, d), { recursive: true }); fs.writeFileSync(path.join(v, 'Mine.md'), 'my words'); return v; };

test('a mapped vault: the same places as always, and not one more', () => {
  put('vault-map', map);
  const t = L.ownership('C:/any');
  assert.deepEqual(t.areas.map((a) => a.path).sort(), ['3 Projects/Auto Research/', '3 Projects/Brain/', '3 Projects/Idea Engine/', '3 Projects/Plays/', '3 Projects/Post Log/', '3 Projects/Studio IQ/', '6 Workflows/Prompt Evolution Log.md',
    '8 Reference/Agent OS/Conversation Archive/', '8 Reference/Agent OS/Hermes Memory Snapshots/', '9 History/Conversations/', '9 History/Daily Briefs/', 'Agents/', 'Inbox/_mission-control-tests/'].sort());
  assert.deepEqual([t.agentArea, t.agentFileNames], ['Agents', ['AGENTS.md']]);
  const N = L.layout('C:/any').names;
  assert.deepEqual([N.journal, N.priorities, N.openLoops, N.business, L.fill('{brain}', N), L.fill('{other}', N)], ['9 History/Journal', '0 Home/Current Priorities.md', '7 Tasks/Open Loops.md', '2 Business', '3 Projects/Brain', '{other}']);
});

test('no list: an agent may write nowhere, the person still may, and the message says what to do', () => {
  const v = vault('Agents', 'LimeSauce'); const g = createVaultGuard({ vaultRoot: v });
  for (const p of ['Mine.md', 'Agents/x.md', 'LimeSauce/x.md', 'AGENTS.md', 'Inbox/_mission-control-tests/x.md', 'New/x.md']) { const r = g.check(p); assert.equal(r.ok, false, p); assert.match(r.error, /pick your Notes folder once/); }
  assert.equal(g.check('Mine.md', { actor: 'owner' }).ok, true);
  assert.equal(g.check('Mine.md', { actor: 'someone' }).ok, false, 'an unknown writer counts as an agent');
});

test('a folder map that is broken, or has no agents folder, or two, refuses too, whatever else is noted', () => {
  const v = vault('LimeSauce');
  put('vault-layout', { vaults: { [v.replace(/\\/g, '/').toLowerCase()]: 'LimeSauce' } });
  assert.equal(createVaultGuard({ vaultRoot: v }).check('LimeSauce/x.md').ok, true);
  for (const m of ['{ broken', { folders: [{ dir: 'Notes' }] }, { folders: [{ dir: 'Agents' }, { dir: 'Agents' }] }, { folders: [{ dir: '../Agents' }] }]) { put('vault-map', m); assert.equal(createVaultGuard({ vaultRoot: v }).check('LimeSauce/x.md').ok, false, JSON.stringify(m)); }
  fs.rmSync(path.join(DATA, 'personal', 'vault-map.json')); pack.forget('vault-map');
  for (const bad of ['', '..', 'a/b', '.', 5]) { put('vault-layout', { vaults: { [v.replace(/\\/g, '/').toLowerCase()]: bad } }); assert.equal(createVaultGuard({ vaultRoot: v }).check('Mine.md').ok, false, String(bad)); }
});

test('a new person: picking or making a vault gives the agents one new folder, never one that is there', () => {
  const v = vault('Journal', 'LimeSauce');
  assert.equal(F.saveFolder(DATA, 'vaultRoot', v).ok, true);
  const g = createVaultGuard({ vaultRoot: v });
  assert.equal(g.check('LimeSauce/mine.md').ok, false, 'their own folder of that name stays theirs'); assert.equal(g.check('LimeSauce 2/Findings/x.md').ok, true); assert.equal(g.check('AGENTS.md').ok, false);
  fs.mkdirSync(path.join(v, 'LimeSauce 2')); F.saveFolder(DATA, 'vaultRoot', v); assert.equal(createVaultGuard({ vaultRoot: v }).table.agentArea, 'LimeSauce 2', 'picked again: the same folder');
  const other = vault(); assert.equal(createVaultGuard({ vaultRoot: other }).check('LimeSauce 2/x.md').ok, false, 'the list is for that vault only');
  const c = F.createVault(DATA, tmp('layout-docs-')); assert.equal(c.ok, true); assert.equal(c.agents, 'LimeSauce'); assert.equal(createVaultGuard({ vaultRoot: c.path }).check('LimeSauce/a.md').ok, true);
  for (const p of Object.values(L.layout(c.path).names)) assert.ok(!/^\d/.test(p), p);
});

test('carry over: a vault picked in an older LimeSauce gets its folder once; a vault with rules for agents, or a map, is left alone', () => {
  const v = vault(); fs.writeFileSync(path.join(DATA, 'folders.json'), JSON.stringify({ vaultRoot: v }));
  assert.equal(L.carryOver(DATA), 'LimeSauce'); assert.equal(createVaultGuard({ vaultRoot: v }).check('LimeSauce/a.md').ok, true);
  const f = path.join(DATA, 'personal', 'vault-layout.json'); const at = fs.statSync(f).mtimeMs; assert.equal(L.carryOver(DATA), 'LimeSauce'); assert.equal(fs.statSync(f).mtimeMs, at, 'written once');
  assert.deepEqual(fs.readdirSync(v), ['Mine.md'], 'nothing is made in the vault');
  const w = vault(); fs.writeFileSync(path.join(w, 'AGENTS.md'), 'rules'); fs.writeFileSync(path.join(DATA, 'folders.json'), JSON.stringify({ vaultRoot: w }));
  assert.equal(L.carryOver(DATA), null); assert.equal(createVaultGuard({ vaultRoot: w }).check('LimeSauce/a.md').ok, false);
  put('vault-map', map); fs.writeFileSync(path.join(DATA, 'folders.json'), JSON.stringify({ vaultRoot: vault() })); assert.equal(L.carryOver(DATA), null);
});

test('the mapped vault is found among the vaults Obsidian knows, by its folders, and only for a person with a map', () => {
  const appdata = tmp('layout-app-'); const right = vault(...map.folders.map((f) => f.dir)), wrong = vault('0 Home');
  fs.mkdirSync(path.join(appdata, 'obsidian')); fs.writeFileSync(path.join(appdata, 'obsidian', 'obsidian.json'), JSON.stringify({ vaults: { a: { path: wrong }, b: { path: right } } }));
  assert.equal(L.findMapped({ appdata }), null);
  put('vault-map', map); assert.equal(L.findMapped({ appdata }), right.replace(/\\/g, '/'));
  fs.writeFileSync(path.join(appdata, 'obsidian', 'obsidian.json'), JSON.stringify({ vaults: { a: { path: wrong } } })); assert.equal(L.findMapped({ appdata }), null);
});
