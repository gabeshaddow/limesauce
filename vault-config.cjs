'use strict';
// Single source of truth for the Obsidian vault location used by Mission Control.
// Resolution order: OBSIDIAN_VAULT_PATH env -> the vault picked in Knowledge (folders.json) -> hermes .env -> the mapped vault Obsidian knows -> the usual places.
const fs = require('fs');
const path = require('path');

const P = require('./paths.cjs');
const HERMES_ENV = P.HERMES_ENV;
// Where a vault usually is (paths.cjs), looked at last.
const CANDIDATES = P.VAULT_CANDIDATES.slice();

function fromHermesEnv() {
  try {
    const txt = fs.readFileSync(HERMES_ENV, 'utf8');
    const m = txt.match(/^OBSIDIAN_VAULT_PATH=(.+)$/m);
    return m ? m[1].trim().replace(/^"|"$/g, '') : null;
  } catch { return null; }
}

function fromSaved() {
  try { return require('./folders-core.cjs').read(P.DATA_DIR).vaultRoot || null; } catch { return null; }
}

function exists(p) { try { return !!p && fs.statSync(p).isDirectory(); } catch { return false; } }

function resolveVault() {
  const tried = [];
  for (const p of [process.env.OBSIDIAN_VAULT_PATH, fromSaved(), fromHermesEnv(), require('./vault-layout.cjs').findMapped({ appdata: P.APPDATA }), ...CANDIDATES]) {
    if (!p) continue;
    const norm = p.replace(/\\/g, '/');
    tried.push(norm);
    if (exists(norm)) return { vault: norm, tried };
  }
  return { vault: CANDIDATES[0], tried };
}

const { vault: VAULT, tried: TRIED } = resolveVault();
const VAULT_NAME = path.basename(VAULT);                 // Obsidian vault name for obsidian:// URIs
const NAMES = require('./vault-layout.cjs').layout(VAULT).names;
const AGENT_OS_DIR = path.join(VAULT, NAMES.agentOs);
const CONVERSATION_ARCHIVE_DIR = path.join(VAULT, NAMES.archive);
const SHARED_PROFILE = path.join(AGENT_OS_DIR, ((() => { try { return require('./owner-core.cjs').owner().name; } catch { return ''; } })() || 'Owner') + ' - Shared Agent Profile.md');
const INBOX_DIR = path.join(VAULT, 'Inbox');

/** Where Obsidian itself is installed on this PC, or null. */
function obsidianApp(env = process.env) {
  const local = env.LOCALAPPDATA || path.join(require('os').homedir(), 'AppData', 'Local');
  for (const p of [path.join(local, 'Programs', 'Obsidian', 'Obsidian.exe'), path.join(env.ProgramFiles || 'C:/Program Files', 'Obsidian', 'Obsidian.exe')]) {
    try { if (fs.existsSync(p)) return p.split(path.sep).join('/'); } catch { /* keep looking */ }
  }
  return null;
}

/** Knowledge first run: is there a vault, and is Obsidian here. Names and paths only. */
function status() {
  // A folder picked since the start is used after a restart.
  const saved = process.env.OBSIDIAN_VAULT_PATH ? '' : String(fromSaved() || '');
  const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  return { ok: true, vault: VAULT, found: exists(VAULT), restart: !!saved && exists(saved) && !same(saved, VAULT), tried: TRIED, obsidian: obsidianApp() };
}

module.exports = { VAULT, VAULT_NAME, TRIED, AGENT_OS_DIR, CONVERSATION_ARCHIVE_DIR, SHARED_PROFILE, INBOX_DIR, exists, status, obsidianApp };
