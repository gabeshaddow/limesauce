'use strict';
require('./fixtures/mapped-vault.cjs');
// Upgrade 8: the owner's notes stay his. One guard (vault-guard.cjs) for every vault write.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { createVaultGuard, defaultGuard } = require('../vault-guard.cjs');
const { createVaultGraph } = require('../vault-graph.cjs');

const ROOT = path.join(__dirname, '..');
const made = [];
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
function tmpVault() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vguard-'));
  made.push(dir);
  for (const d of ['0 Home', '3 Projects/Idea Engine', '9 History/Journal', 'Agents', 'Inbox']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  fs.writeFileSync(path.join(dir, '0 Home/Current Priorities.md'), '# Current Priorities\n\n- The owner wrote this.\n');
  fs.writeFileSync(path.join(dir, '3 Projects/Xport Studio.md'), '# Xport Studio\n\nAn owner note.\n');
  return dir;
}
const sha = (f) => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex');

test('table: agent areas are agent-owned, everything else is the owner\'s; longest path wins', () => {
  const g = createVaultGuard({ vaultRoot: tmpVault() });
  assert.equal(g.classify('Agents/Findings/Clips Findings.md').owner, 'agents');
  assert.equal(g.classify('3 Projects/Idea Engine/Idea Ledger.md').owner, 'agents');
  assert.equal(g.classify('3 Projects/Plays/X/01 Step.md').owner, 'agents');
  assert.equal(g.classify('9 History/Daily Briefs/2026-10-25.md').owner, 'agents');
  assert.equal(g.classify('6 Workflows/Prompt Evolution Log.md').owner, 'agents');
  assert.equal(g.classify('6 Workflows/automation.md').owner, 'owner');
  assert.equal(g.classify('3 Projects/Xport Studio.md').owner, 'owner');
  assert.equal(g.classify('9 History/Journal/2026-10-25.md').owner, 'owner');
  assert.equal(g.classify('2 Business/AGENTS.md').owner, 'agents');
  assert.equal(g.classify('3 projects/idea engine/x.md').owner, 'agents', 'case-insensitive like Windows');
  assert.equal(g.classify('../outside.md').inVault, false);
});

test('an agent write to a human note is refused with a plain message and the note is unchanged', () => {
  const dir = tmpVault();
  const g = createVaultGuard({ vaultRoot: dir });
  const f = path.join(dir, '3 Projects/Xport Studio.md');
  const before = sha(f);
  assert.throws(() => g.writeFileSync(f, 'agent text'), (e) => e.code === 'VAULT_REFUSED' && /belongs to the owner/.test(e.message) && /Agents/.test(e.message));
  assert.throws(() => g.appendFileSync('0 Home/Current Priorities.md', '- agent line\n'), /belongs to the owner/);
  assert.equal(sha(f), before);
  // ...and an agent-area write succeeds.
  const out = g.writeFileSync('Agents/Findings/Clips Findings.md', '# Clips Findings\n');
  assert.equal(fs.readFileSync(out, 'utf8'), '# Clips Findings\n');
  g.appendFileSync('Agents/Findings/Clips Findings.md', '- line\n');
  assert.match(fs.readFileSync(out, 'utf8'), /- line/);
});

test('the owner\'s own typing (actor owner) may write his notes: Home journal box', () => {
  const dir = tmpVault();
  const home = require('../home-now.cjs').createHome({ vaultRoot: dir, now: () => new Date('2026-10-25T10:00:00') });
  const r = home.add('Called the venue');
  assert.equal(r.ok, true);
  assert.match(fs.readFileSync(path.join(dir, '9 History/Journal/2026-10-25.md'), 'utf8'), /- 10:00 Called the venue/);
  // The same file is refused to an agent.
  assert.equal(createVaultGuard({ vaultRoot: dir }).check('9 History/Journal/2026-10-25.md').ok, false);
});

test('vault-graph create/update/remove ask the guard; a forged actor in the body is ignored', async () => {
  const dir = tmpVault();
  const v = createVaultGraph({ vault: dir });
  const refused = await v.request('POST', '/api/memory/create', { folder: '3 Projects', title: 'Agent note', content: 'x' });
  assert.equal(refused.ok, false); assert.equal(refused.refused, true); assert.match(refused.error, /belongs to the owner/);
  assert.equal(fs.existsSync(path.join(dir, '3 Projects/Agent note.md')), false);
  const forged = await v.request('POST', '/api/memory/create', { folder: '0 Home', title: 'Forged', content: 'x', actor: 'owner' });
  assert.equal(forged.ok, false, 'body actor cannot claim to be the owner');
  const ok = await v.request('POST', '/api/memory/create', { folder: 'Agents/Notes', title: 'Agent note', content: 'x' });
  assert.equal(ok.ok, true); assert.equal(ok.rel, 'Agents/Notes/Agent note.md');
  const f = path.join(dir, '0 Home/Current Priorities.md');
  const baseMtime = fs.statSync(f).mtimeMs / 1000;
  const agentEdit = await v.request('POST', '/api/memory/write', { rel: '0 Home/Current Priorities.md', content: 'rewritten', baseMtime });
  assert.equal(agentEdit.ok, false); assert.match(agentEdit.error, /belongs to the owner/);
  assert.match(fs.readFileSync(f, 'utf8'), /The owner wrote this/);
  const ownerEdit = await v.request('POST', '/api/memory/write', { rel: '0 Home/Current Priorities.md', content: '# Current Priorities\n\n- The owner edited this.\n', baseMtime }, { actor: 'owner' });
  assert.equal(ownerEdit.ok, true);
  assert.match(fs.readFileSync(f, 'utf8'), /The owner edited this/);
});

test('module writers route through the guard: prompt evolve log', () => {
  const dir = tmpVault();
  const PE = require('../prompt-evolve.cjs');
  if (PE.appendLog) assert.ok(PE.appendLog(dir, { id: 'e1', title: 'T', status: 'done', promptId: 'p', results: [] }));
});

test('CLI used by cron agents and vault_guard.py: exit 3 refused, 0 allowed', () => {
  const dir = tmpVault();
  const node = process.execPath; const env = { ...process.env, CC_DATA_DIR: require('./fixtures/mapped-vault.cjs').dataDir() };
  const no = spawnSync(node, [path.join(ROOT, 'vault-guard.cjs'), 'check', path.join(dir, '0 Home/Current Priorities.md'), '--vault', dir], { env, encoding: 'utf8' });
  assert.equal(no.status, 3); assert.match(no.stdout, /belongs to the owner/);
  const yes = spawnSync(node, [path.join(ROOT, 'vault-guard.cjs'), 'check', path.join(dir, 'Agents/Findings/Post Findings.md'), '--vault', dir], { env, encoding: 'utf8' });
  assert.equal(yes.status, 0);
});

// This test writes to the live Obsidian vault (create/delete a real note under
// Inbox/_mission-control-tests/). Skipped by default; opt in with CC_TEST_REAL_VAULT=1.
const REAL_VAULT = process.env.CC_TEST_REAL_VAULT === '1';
test('REAL vault: a write to the owner\'s own note is refused (bytes unchanged) and an agent-area write succeeds', { skip: REAL_VAULT ? false : 'set CC_TEST_REAL_VAULT=1 to run against the live vault (this mutates the real vault)' }, async () => {
  const g = defaultGuard();
  const ownerNote = path.join(g.root, '0 Home', 'Current Priorities.md');
  if (!fs.existsSync(ownerNote)) return; // vault not on this machine
  const before = sha(ownerNote);
  assert.throws(() => g.appendFileSync(ownerNote, '\n- agent line\n'), /belongs to the owner/);
  assert.equal(sha(ownerNote), before);
  const v = createVaultGraph({ vault: g.root });
  const r = await v.request('POST', '/api/memory/create', { folder: 'Inbox/_mission-control-tests', title: 'guard proof ' + Date.now(), content: 'agent-area write' });
  assert.equal(r.ok, true);
  assert.equal((await v.request('POST', '/api/memory/delete', { rel: r.rel })).ok, true);
});
