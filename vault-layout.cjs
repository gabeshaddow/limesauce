'use strict';
// Where things live in a person's notes vault, and which folders the agents may write in.
//
// Two kinds of vault:
//   mapped  the personal pack holds a folder map (personal/vault-map.json, see vault-map.cjs). The folder names are
//           read from that map, by what the folder is called without its number ("3 Projects" and "Projects" are both
//           the projects folder). Nothing about one person's vault is written down in the app.
//   simple  everyone else: everything the app or an agent writes goes in ONE folder of its own. That folder is noted
//           in personal/vault-layout.json when the person picks or makes a vault, per vault.
// Neither one: ownership() returns null, and vault-guard.cjs then refuses every agent write.
const fs = require('node:fs');
const path = require('node:path');

const SAVED = 'vault-layout';
const TESTS = 'Inbox/_mission-control-tests/';
const TOPS = {
  agents: /^agents$/i, projects: /^projects$/i, workflows: /^workflows\b/i, reference: /^reference$/i, history: /^history$/i, home: /^home$/i,
  personal: /^personal\b/i, business: /^business/i, people: /^people\b/i, tasks: /^tasks\b/i,
};
const bare = (d) => String(d || '').replace(/^\d+[ ._-]+/, '').trim();
const key = (p) => path.resolve(String(p || '')).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const pack = () => require('./personal-pack.cjs');
const safeDir = (d) => typeof d === 'string' && !!d.trim() && !/[\\/:*?"<>|]/.test(d) && !/^\.+$/.test(d.trim());

/** { projects: '<their folder>', ... } from the folder map, or null. A name that fits two folders is not guessed. */
function topsOf(map) {
  const dirs = (Array.isArray(map && map.folders) ? map.folders : []).map((f) => f && f.dir).filter(safeDir);
  const out = {};
  for (const [role, re] of Object.entries(TOPS)) { const hit = dirs.filter((d) => re.test(bare(d))); if (hit.length === 1) out[role] = hit[0]; }
  return out.agents ? out : null;
}

/** Every path the app uses inside the vault. A folder the map does not have falls back to a place in the agents' own folder. */
function namesFor(T, A) {
  const at = (role, rest) => (T && T[role] ? `${T[role]}/${rest}` : `${A}/${rest}`);
  const own = (role, plain) => (T && T[role]) || plain;
  const os = at('reference', 'Agent OS');
  const home = T && T.home; const history = T && T.history;
  return {
    agents: A, findings: `${A}/Findings`, daily: `${A}/Daily`, dailyRuns: `${A}/Daily/Runs`, daysBase: `${A}/Agent Days.base`, scripts: `${A}/Research/Script Library.md`,
    ideas: at('projects', 'Idea Engine'), autoResearch: at('projects', 'Auto Research'), plays: at('projects', 'Plays'), postLog: at('projects', 'Post Log'), studioIq: at('projects', 'Studio IQ'), brain: at('projects', 'Brain'),
    promptLog: at('workflows', 'Prompt Evolution Log.md'), agentOs: os, archive: `${os}/Conversation Archive`, snapshots: `${os}/Hermes Memory Snapshots`,
    briefs: at('history', 'Daily Briefs'), conversations: at('history', 'Conversations'), sourceRecords: at('history', 'Source Records'),
    journal: history ? `${history}/Journal` : 'Journal', priorities: home ? `${home}/Current Priorities.md` : 'Current Priorities.md',
    openLoops: T && T.tasks ? `${T.tasks}/Open Loops.md` : 'Open Loops.md',
    home: own('home', 'Home'), history: own('history', 'History'), projects: own('projects', 'Projects'), workflows: own('workflows', 'Workflows'), reference: own('reference', 'Reference'),
    personal: own('personal', 'About me'), business: own('business', 'Business'), people: own('people', 'People'), tasks: own('tasks', 'Tasks'),
  };
}

// What the app and its scheduled agents write, for a mapped vault. [name, is it one file, written by, why]
const MACHINE = [
  ['agents', 0, 'Findings notes (findings.cjs), release logs, mirrors of agent memory files, agent day notes (scripts/daily-note.cjs)', 'The agent area. New agent folders go here.'],
  ['ideas', 0, 'the idea engine schedule; Money pipeline Kill (one Idea Ledger line)', 'Machine-written idea notes and the append-only Idea Ledger.'],
  ['autoResearch', 0, 'autoresearch.cjs (Money > Auto research)', 'Research reports written by the research agent.'],
  ['plays', 0, 'pipeline-ipc.cjs (Money play steps the owner approved)', "Agent step outputs saved after the owner's Approve."],
  ['postLog', 0, 'post-ipc.cjs', 'Monthly log of what Post Studio scheduled or drafted.'],
  ['studioIq', 0, 'studio-iq-coach-weekly.cjs', 'Weekly Studio IQ Coach notes.'],
  ['brain', 0, 'Brain chat Save button', "Saved Brain chat answers (model text, saved by the owner's click)."],
  ['promptLog', 1, 'prompt-evolve.cjs', "Run log of prompt evolution. Only this one file; the rest of the folder is the owner's."],
  ['archive', 0, 'vault-memory.cjs (local LLM chat archive)', 'Archive of local model chats.'],
  ['snapshots', 0, 'Hermes memory snapshots', 'Copies of Hermes memory files.'],
  ['briefs', 0, 'scheduled digest agents', 'Daily briefs written by scheduled agents.'],
  ['conversations', 0, 'the chat export importer', 'Chat exports turned into notes.'],
];

function readSaved() { const s = pack().read(SAVED, null); return s && s.vaults && typeof s.vaults === 'object' ? s.vaults : {}; }
/** { kind: 'mapped'|'simple'|'none', names, tops } for a vault. A map that is there but cannot be read is 'none', never 'simple'. */
function layout(vaultRoot = null) {
  if (pack().present('vault-map')) {
    const T = topsOf(pack().read('vault-map', null));
    return T ? { kind: 'mapped', tops: T, names: namesFor(T, T.agents) } : { kind: 'none', tops: null, names: namesFor(null, 'LimeSauce') };
  }
  const saved = readSaved();
  const dir = vaultRoot ? saved[key(vaultRoot)] : null;
  return safeDir(dir) ? { kind: 'simple', tops: null, names: namesFor(null, dir) } : { kind: 'none', tops: null, names: namesFor(null, 'LimeSauce') };
}

/** The table vault-guard.cjs enforces for this vault, or null when there is no list to go by. */
function ownership(vaultRoot) {
  const L = layout(vaultRoot);
  if (L.kind === 'none') return null;
  const test = { path: TESTS, owner: 'agents', writers: 'tests', why: 'Test notes; the only place delete is allowed.' };
  if (L.kind === 'simple') return { agentArea: L.names.agents, agentFileNames: [], areas: [{ path: L.names.agents + '/', owner: 'agents', writers: 'LimeSauce', why: 'Everything LimeSauce and its agents write.' }, test] };
  const areas = MACHINE.map(([n, file, writers, why]) => ({ path: L.names[n] + (file ? '' : '/'), owner: 'agents', writers, why }));
  return { agentArea: L.names.agents, agentFileNames: ['AGENTS.md'], areas: [...areas, test] };
}

/** The names for the vault this app run uses (vault-config.cjs). Read once: another vault needs a restart anyway. */
let mine = null;
function names() { if (!mine) mine = layout(require('./vault-config.cjs').VAULT).names; return mine; }

/** '{projects}/Brain' -> their own path. An unknown word is left as it is. */
const fill = (s, N = names()) => String(s == null ? '' : s).replace(/\{([a-zA-Z]+)\}/g, (all, k) => (Object.prototype.hasOwnProperty.call(N, k) ? N[k] : all));

/**
 * Note the agents' own folder for a vault the person just picked or made. Never a folder they already have, so
 * nothing of theirs is ever inside it. A mapped vault keeps its map. Returns the folder name, or null when nothing was noted.
 */
function noteVault(vaultRoot, dataDir, { asked = true } = {}) {
  if (!vaultRoot || pack().present('vault-map')) return null;
  const saved = readSaved(); const k = key(vaultRoot);
  if (safeDir(saved[k])) return saved[k];
  let taken; try { taken = new Set(fs.readdirSync(vaultRoot).map((n) => n.toLowerCase())); } catch { return null; }
  // Rules for agents are here already: without being asked, a list made up by us must not stand in for them.
  if (!asked && taken.has('agents.md')) return null;
  let dir = 'LimeSauce'; for (let n = 2; taken.has(dir.toLowerCase()); n++) dir = `LimeSauce ${n}`;
  const d = path.join(dataDir || require('./paths.cjs').DATA_DIR, 'personal'); const f = path.join(d, SAVED + '.json');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(f + '.tmp', JSON.stringify({ vaults: { ...saved, [k]: dir } }, null, 1)); fs.renameSync(f + '.tmp', f);
  pack().forget(SAVED); mine = null;
  return dir;
}

/** One time, at the start: a vault picked in an older LimeSauce has no folder noted yet. */
function carryOver(dataDir) {
  try { const v = require('./folders-core.cjs').read(dataDir || require('./paths.cjs').DATA_DIR).vaultRoot; return v ? noteVault(v, dataDir, { asked: false }) : null; } catch { return null; }
}

/** The mapped vault among the vaults Obsidian knows on this PC: the one that has nearly all of the map's folders. Only for a PC with a map. */
function findMapped({ appdata = process.env.APPDATA, map = pack().read('vault-map', null) } = {}) {
  const dirs = (Array.isArray(map && map.folders) ? map.folders : []).map((f) => f && f.dir).filter(safeDir);
  if (dirs.length < 3 || !appdata) return null;
  let known = []; try { known = Object.values(JSON.parse(fs.readFileSync(path.join(appdata, 'obsidian', 'obsidian.json'), 'utf8')).vaults || {}).map((v) => v && v.path).filter(Boolean); } catch { return null; }
  const score = (p) => dirs.filter((d) => { try { return fs.statSync(path.join(p, d)).isDirectory(); } catch { return false; } }).length / dirs.length;
  const best = known.map((p) => [score(p), p]).sort((a, b) => b[0] - a[0])[0];
  return best && best[0] >= 0.8 ? best[1].replace(/\\/g, '/') : null;
}

module.exports = { layout, ownership, names, namesFor, fill, noteVault, carryOver, findMapped, topsOf };
