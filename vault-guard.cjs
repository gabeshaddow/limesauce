'use strict';
// Vault write guard: the ONE place that decides who may write where in the owner's
// Obsidian vault (upgrade 8, "the owner's notes stay theirs").
//
// Rule: agents (every module, recipe, cron agent and script) may READ any note
// but may only WRITE under the agent-owned areas vault-layout.cjs gives for that vault
// (the agents' folder, plus named machine-output folders in a mapped vault). Everything
// else is the owner's. The owner's own typing (Home journal box, Capture, the note
// editor) is actor 'owner' and may write anywhere. A vault without such a list: every
// agent write is refused.
//
// Used by vault-graph.cjs (create/update/remove), home-now, pipeline-ipc,
// post-ipc, prompt-evolve, fireplace, studio-iq-coach-weekly, vault-memory,
// findings.cjs, main.js Capture, the Hermes Python scripts (vault_guard.py runs
// this file's CLI) and the cron agent prompts:
//   node vault-guard.cjs check "<path>" [--actor owner]   (exit 0 allowed, 3 refused)
//   node vault-guard.cjs table
const fs = require('node:fs');
const path = require('node:path');

const ACTORS = new Set(['agent', 'owner']);

/** The list for this vault. No list, or one without an agent folder: nothing is the agents'. */
function loadTable(vaultRoot = null) {
  let t = null; try { t = require('./vault-layout.cjs').ownership(vaultRoot); } catch { /* no list */ }
  if (!t || !t.agentArea) return { missing: true, areas: [], agentArea: '', agentFileNames: [] };
  const areas = (t.areas || []).map((a) => ({ ...a, path: String(a.path).replace(/\\/g, '/').replace(/^\/+/, '') }));
  return { ...t, areas, agentArea: t.agentArea, agentFileNames: t.agentFileNames || [] };
}

const norm = (p) => String(p || '').replace(/\\/g, '/');
const lower = (p) => norm(p).toLowerCase();

/** createVaultGuard({ vaultRoot, table? }) -> { classify, check, assert, writeFileSync, appendFileSync, agentAreas, table } */
function createVaultGuard({ vaultRoot, table = null } = {}) {
  if (!vaultRoot) throw new Error('vault guard needs vaultRoot');
  const root = path.resolve(vaultRoot);
  const T = table || loadTable(root);
  // Longest path first so a file entry beats its folder.
  const areas = T.areas.slice().sort((a, b) => b.path.length - a.path.length);

  /** Path (absolute, or relative to the vault) -> vault-relative forward-slash path, or null when outside the vault. */
  function relOf(p) {
    const s = norm(p).trim();
    if (!s) return null;
    const abs = path.isAbsolute(s) || /^[A-Za-z]:\//.test(s) ? path.resolve(s) : path.resolve(root, s);
    const rel = norm(path.relative(root, abs));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) return rel === '' ? '' : null;
    return rel;
  }

  /** Who owns a path: { rel, inVault, owner: 'agents'|'owner', area, why } */
  function classify(p) {
    const rel = relOf(p);
    if (rel === null) return { rel: norm(p), inVault: false, owner: null, area: null, why: 'Outside the vault.' };
    const l = rel.toLowerCase();
    const base = path.posix.basename(l);
    if (T.agentFileNames.some((n) => n.toLowerCase() === base)) return { rel, inVault: true, owner: 'agents', area: base, why: 'Folder map file (written by scripts/vault-map.cjs).' };
    for (const a of areas) {
      const ap = a.path.toLowerCase();
      const hit = ap.endsWith('/') ? (l.startsWith(ap) || l + '/' === ap) : l === ap;
      if (hit) return { rel, inVault: true, owner: a.owner === 'agents' ? 'agents' : 'owner', area: a.path, why: a.why || '' };
    }
    return { rel, inVault: true, owner: 'owner', area: null, why: "The owner's note. Agents may read it, never edit it." };
  }

  function refusal(c, op) {
    if (T.missing) return `Refused: LimeSauce has no list of what agents may write in this vault, so it writes nothing. Open Settings, Folders and files, and pick your Notes folder once.`;
    const verb = op === 'remove' ? 'delete' : op === 'create' ? 'create notes in' : 'edit';
    return `Refused: "${c.rel || '(vault root)'}" belongs to the owner. Agents may read their notes but never ${verb} them. Write under "${T.agentArea}/" or another agent folder listed in AGENTS.md at the vault root.`;
  }

  /** check(path, { actor: 'agent'|'owner', op }) -> { ok, rel, owner, error? } */
  function check(p, { actor = 'agent', op = 'write' } = {}) {
    const who = ACTORS.has(actor) ? actor : 'agent';
    const c = classify(p);
    if (!c.inVault) return { ok: true, rel: c.rel, owner: null, outside: true };
    if (c.rel === '' ) return { ok: false, rel: '', owner: 'owner', error: 'Refused: the vault root itself cannot be written.' };
    if (who === 'owner' || c.owner === 'agents') return { ok: true, rel: c.rel, owner: c.owner, actor: who };
    return { ok: false, rel: c.rel, owner: c.owner, actor: who, error: refusal(c, op) };
  }

  /** Throws a plain Error (code VAULT_REFUSED) when the write is not allowed; returns the vault-relative path. */
  function assert(p, opts = {}) {
    const r = check(p, opts);
    if (!r.ok) { const e = new Error(r.error); e.code = 'VAULT_REFUSED'; e.rel = r.rel; throw e; }
    return r.rel;
  }

  const full = (p) => { const rel = relOf(p); return rel === null ? path.resolve(norm(p)) : path.join(root, ...rel.split('/')); };
  function writeFileSync(p, text, { actor = 'agent', op = 'write', flag } = {}) {
    assert(p, { actor, op });
    const f = full(p);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text, flag ? { encoding: 'utf8', flag } : 'utf8');
    return f;
  }
  function appendFileSync(p, text, { actor = 'agent', header = null } = {}) {
    assert(p, { actor, op: 'append' });
    const f = full(p);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    if (header != null && !fs.existsSync(f)) fs.writeFileSync(f, header, 'utf8');
    fs.appendFileSync(f, text, 'utf8');
    return f;
  }
  const agentAreas = () => areas.filter((a) => a.owner === 'agents').map((a) => a.path).sort();
  return { root, classify, check, assert, writeFileSync, appendFileSync, agentAreas, relOf, full, table: T };
}

let _default = null;
/** The guard over the real vault (vault-config.cjs is the single source of the vault path). */
function defaultGuard() {
  if (!_default) _default = createVaultGuard({ vaultRoot: require('./vault-config.cjs').VAULT });
  return _default;
}

module.exports = { createVaultGuard, defaultGuard, loadTable };

if (require.main === module) {
  const [cmd, target, ...rest] = process.argv.slice(2);
  const actor = rest.includes('--actor') ? rest[rest.indexOf('--actor') + 1] : 'agent';
  const vi = rest.indexOf('--vault');
  const g = vi >= 0 ? createVaultGuard({ vaultRoot: rest[vi + 1] }) : defaultGuard();
  if (cmd === 'check' && target) {
    const r = g.check(target, { actor });
    process.stdout.write(JSON.stringify(r) + '\n');
    process.exit(r.ok ? 0 : 3);
  } else if (cmd === 'table') {
    process.stdout.write(JSON.stringify({ vault: g.root, agentArea: g.table.agentArea, agentAreas: g.agentAreas() }, null, 1) + '\n');
  } else {
    process.stdout.write('usage: node vault-guard.cjs check "<path>" [--actor agent|owner] [--vault DIR] | table\n');
    process.exit(2);
  }
}
