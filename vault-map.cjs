'use strict';
// Vault map for agents (upgrade 16): AGENTS.md at the vault root plus one
// AGENTS.md in every top folder. Each says what the folder is for, who owns
// it (the owner or agents), what agents may do there and how to use it. Written
// from what the folders actually hold (sampled 2026-10-25). Ownership comes
// from vault-layout.cjs, the same table vault-guard.cjs enforces.
//
// Brain chat (brain-context.cjs) and agent jobs read the root map first, then
// only the AGENTS.md and notes of the folder the task needs.
//
//   node vault-map.cjs write [--vault DIR]   (re-writes every AGENTS.md through the guard)
//   node vault-map.cjs print                 (prints the root map)
const path = require('node:path');
const fs = require('node:fs');

// The folder list describes one person's own vault, so it lives in their personal pack
// (personal/vault-map.json: { folders: [{ dir, purpose, use, topics }], subfolderNotes: { path: text } }).
// topics: words that send a question to that folder (lower case). Without a pack there is nothing to write.
const layout = require('./personal-pack.cjs').read('vault-map', {}) || {};
const FOLDERS = Array.isArray(layout.folders) ? layout.folders.filter((f) => f && f.dir) : [];
const SUBFOLDER_NOTES = layout.subfolderNotes && typeof layout.subfolderNotes === 'object' ? layout.subfolderNotes : {};
const who = () => { try { return require('./owner-core.cjs').owner().name || 'The owner'; } catch { return 'The owner'; } };

function areasUnder(table, dir) {
  const d = dir.toLowerCase() + '/';
  return table.areas.filter((a) => a.owner === 'agents' && a.path.toLowerCase().startsWith(d) && a.path.toLowerCase() !== d);
}
function ownerLine(table, f) {
  if (f.dir === table.agentArea) return 'Agents. Agents may create and append notes here.';
  const sub = areasUnder(table, f.dir);
  const base = who() + '. Agents may read every note here, never edit, summarize into, move or delete them.';
  return sub.length ? base + ' Agent-owned inside it: ' + sub.map((a) => '`' + a.path + '`').join(', ') + '.' : base;
}

function renderRoot(table) {
  const rows = FOLDERS.map((f) => `| ${f.dir} | ${f.dir === table.agentArea ? 'Agents' : areasUnder(table, f.dir).length ? who() + ' (agent subfolders)' : who()} | ${f.purpose.split(':')[0]} |`);
  const route = FOLDERS.map((f) => `- ${f.dir}: ${f.topics.join(', ')}`);
  return [
    '# Vault map for agents',
    '',
    'Read this first. Then open only the AGENTS.md and notes of the folder your task needs. Written by LimeSauce (`vault-map.cjs`); ownership is enforced by `vault-guard.cjs` with the table from `vault-layout.cjs`.',
    '',
    '## The rule',
    `- ${who()}'s notes stay theirs. Agents may read any note but never edit, summarize into, move or delete them.`,
    `- Agents write only in \`${table.agentArea}/\` and the agent-owned folders below. A write anywhere else is refused.`,
    '- Before writing a vault file from a script or agent: `node ' + path.join(__dirname, 'vault-guard.cjs').replace(/\\/g, '/') + ' check "<full path>"`. ok:false means do not write.',
    `- ${who()}'s own typing (Home journal box, Capture, the note editor) counts as theirs.`,
    '',
    '## Folders',
    '| Folder | Owner | What it holds |',
    '|---|---|---|',
    ...rows,
    '',
    '## Agent-owned areas (the only places agents write)',
    ...table.areas.filter((a) => a.owner === 'agents').map((a) => `- \`${a.path}\`: ${a.why}${a.writers ? ' Written by ' + a.writers + '.' : ''}`),
    '- `AGENTS.md` in any folder: this map (written by vault-map.cjs).',
    '',
    '## Where to look (topics per folder)',
    ...route,
    '',
  ].join('\n');
}

function renderFolder(table, f) {
  const sub = areasUnder(table, f.dir);
  return [
    `# ${f.dir}: map for agents`,
    '',
    `**What it is for:** ${f.purpose}`,
    '',
    `**Owner:** ${ownerLine(table, f)}`,
    '',
    `**How to use it:** ${f.use}`,
    ...(sub.length ? ['', '**Agent-owned subfolders:**', ...sub.map((a) => `- \`${a.path}\`: ${SUBFOLDER_NOTES[a.path] || a.why}`)] : []),
    '',
    'Vault rule: read [[AGENTS|the vault map]] at the root first. Writes outside agent areas are refused by vault-guard.cjs.',
    '',
  ].join('\n');
}

/** Write the root map and one AGENTS.md per top folder that exists, through the vault guard. */
function writeAll(vaultRoot) {
  if (!FOLDERS.length) throw new Error('No vault layout: add personal/vault-map.json to the data folder first.');
  const { createVaultGuard } = require('./vault-guard.cjs');
  const g = createVaultGuard({ vaultRoot });
  const t = g.table;
  const out = [];
  g.writeFileSync('AGENTS.md', renderRoot(t), { actor: 'agent' }); out.push('AGENTS.md');
  for (const f of FOLDERS) {
    if (f.dir !== t.agentArea && !fs.existsSync(path.join(vaultRoot, f.dir))) continue;
    g.writeFileSync(f.dir + '/AGENTS.md', renderFolder(t, f), { actor: 'agent' });
    out.push(f.dir + '/AGENTS.md');
  }
  return out;
}

/** Parse the root map's "Where to look" lines -> [{ dir, topics }]. Reads what is in the vault, not this file. */
function parseMap(md) {
  const s = String(md || '').replace(/\r/g, '');
  const i = s.indexOf('## Where to look');
  if (i < 0) return [];
  const out = [];
  for (const line of s.slice(i).split('\n').slice(1)) {
    if (/^## /.test(line)) break;
    const m = line.match(/^- ([^:]+):\s*(.*)$/);
    if (m) out.push({ dir: m[1].trim(), topics: m[2].split(',').map((x) => x.trim().toLowerCase()).filter(Boolean) });
  }
  return out;
}
/** The folder table rows only (compact map for prompts). */
function mapSummary(md) {
  const s = String(md || '').replace(/\r/g, '');
  const a = s.indexOf('## The rule'); const b = s.indexOf('## Agent-owned areas');
  return (a >= 0 && b > a ? s.slice(a, b) : s.slice(0, 1600)).trim();
}

module.exports = { FOLDERS, renderRoot, renderFolder, writeAll, parseMap, mapSummary };

if (require.main === module) {
  const args = process.argv.slice(2);
  const vi = args.indexOf('--vault');
  const vault = vi >= 0 ? args[vi + 1] : require('./vault-config.cjs').VAULT;
  if (args[0] === 'write') console.log(JSON.stringify({ vault, written: writeAll(vault) }, null, 1));
  else console.log(renderRoot(require('./vault-guard.cjs').loadTable()));
}
