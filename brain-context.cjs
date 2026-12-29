'use strict';
// Brain chat context builder. Turns a user message + mode into a compact,
// budgeted "context pack" of vault excerpts and app state. Every chunk keeps
// its vault path so answers can cite [[Note Name]].
//
// buildContextPack() is pure: it takes the vault index docs and app-state
// arrays as plain data. gatherContext() is the thin async wrapper that reads
// the shared Phase 2 index and the live sources.
const path = require('node:path');
const { redact: vaultRedact } = require('./vault-memory.cjs');
const { redactString } = require('./log.cjs');
const { parseNote, NOTE_RE } = require('./idea-notes.cjs');
const { parseMap, mapSummary } = require('./vault-map.cjs');

const DEFAULT_BUDGET = 6000; // target tokens for the whole pack
const HARD_CAP = 6000; // never exceed, whatever the options say
const N = require('./vault-layout.cjs').names(); // the person's own folder names
const SOURCE_RECORDS = N.sourceRecords + '/';
const ownerName = () => { try { return require('./owner-core.cjs').owner().name || 'the user'; } catch { return 'the user'; } };
const PROFILE_REL = N.agentOs + '/' + ((() => { try { return require('./owner-core.cjs').owner().name; } catch { return ''; } })() || 'Owner') + ' - Shared Agent Profile.md';
const CORE_NOTES = ['profile.md', 'career.md', 'writing-style.md'].map((f) => `${N.personal}/${f}`);
const PRIORITIES_REL = N.priorities;
const OPEN_LOOPS_REL = N.openLoops;
const IDEA_DIR = N.ideas + '/';
const STOP = new Set(['the', 'and', 'from', 'what', 'which', 'that', 'this', 'with', 'have', 'does', 'your', 'about', 'answer', 'briefly', 'notes', 'note', 'name', 'for', 'are', 'can', 'how', 'should', 'would', 'could', 'my', 'me', 'him', 'his', 'give', 'make', 'some', 'any', 'more', 'next', 'week', 'into', 'out', 'who', 'why', 'when', 'where', 'there', 'them', 'they', 'will', 'want', 'need', 'like', 'just', 'all', 'new', 'ideas', 'idea']);
const WORKED_RE = /what (worked|performed|did well|flopped)|why did .* (work|do well)|results?|views|performance|best (video|short|title)/i;
const ACTIVITY_RE = /fireplace|jazz|studio|video|render|loop|thumbnail|comfy|music|image|youtube|release|generat|automat|weekly|review|faster|friction/i;

const estimateTokens = (s) => Math.ceil(String(s || '').length / 4);
const redact = (s) => redactString(vaultRedact(String(s == null ? '' : s)));
const noteName = (rel) => path.posix.basename(String(rel || ''), '.md');

function stripFrontmatter(md) {
  const s = String(md || '').replace(/\r/g, '');
  if (!s.startsWith('---\n')) return s;
  const end = s.indexOf('\n---', 4);
  return end < 0 ? s : s.slice(s.indexOf('\n', end + 1) + 1);
}
// Shrink a note for the pack: no frontmatter, no Related footer, collapsed blank lines.
function compact(md) {
  let s = stripFrontmatter(md);
  const rel = s.search(/\n##\s+Related\b/i);
  if (rel > 0) s = s.slice(0, rel);
  return s.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
}
function clip(text, maxTokens) {
  const s = String(text || '');
  const maxChars = Math.max(0, Math.floor(maxTokens * 4));
  if (s.length <= maxChars) return s;
  const cut = s.slice(0, Math.max(0, maxChars - 16));
  const nl = cut.lastIndexOf('\n');
  return (nl > maxChars * 0.6 ? cut.slice(0, nl) : cut) + '\n[...trimmed]';
}

const MAP_REL = 'AGENTS.md';
const isMapFile = (rel) => /(^|\/)AGENTS\.md$/i.test(String(rel || ''));
function excluded(rel) {
  return isMapFile(rel) || rel.startsWith(SOURCE_RECORDS) || rel.includes('Conversation Archive') || rel.startsWith('Templates/') || rel.includes('/Templates/') || rel.startsWith('Inbox/_mission-control-tests/');
}

function terms(message) {
  return [...new Set((String(message || '').toLowerCase().match(/[a-z0-9$]{3,}/g) || []).filter(t => !STOP.has(t)))];
}

// Rank notes for the message. Title hits weigh most, then tags, then body.
function rankNotes(docs, message, { boostFolders = [], skip = new Set(), topN = 5 } = {}) {
  const ts = terms(message);
  const out = [];
  for (const d of docs || []) {
    if (!d || !d.rel || excluded(d.rel) || skip.has(d.rel)) continue;
    const title = (d.titleLower || String(d.title || noteName(d.rel)).toLowerCase());
    const lower = d.lower || String(d.content || '').toLowerCase();
    const tags = (d.tags || []).map(t => String(t).toLowerCase());
    let score = 0;
    for (const t of ts) score += (title.includes(t) ? 5 : 0) + (tags.some(tag => tag.includes(t)) ? 2 : 0) + (lower.includes(t) ? 1 : 0);
    if (!score) continue;
    if (boostFolders.some(f => d.rel.startsWith(f + '/'))) score += 3;
    out.push({ doc: d, score });
  }
  return out.sort((a, b) => b.score - a.score || (b.doc.mtime || 0) - (a.doc.mtime || 0)).slice(0, topN);
}

// Upgrade 16: read the vault map (AGENTS.md at the root) first and pick the folder(s) the message needs.
// Score = map topics found in the message (phrases weigh more) + note titles in that folder hit by the message.
function routeFolders(docs, message, { max = 2 } = {}) {
  const root = (docs || []).find((d) => d.rel === MAP_REL);
  if (!root) return null;
  const routes = parseMap(root.content);
  if (!routes.length) return null;
  const msg = ' ' + String(message || '').toLowerCase().replace(/[^a-z0-9$ ]+/g, ' ') + ' ';
  const ts = terms(message);
  const scored = routes.map((r) => {
    let score = 0;
    for (const t of r.topics) if (t && msg.includes(' ' + t + ' ')) score += t.includes(' ') ? 4 : 2;
    let titleHits = 0;
    for (const d of docs) {
      if (!d.rel.startsWith(r.dir + '/') || isMapFile(d.rel) || excluded(d.rel)) continue;
      const title = (d.titleLower || String(d.title || noteName(d.rel)).toLowerCase());
      if (ts.some((t) => title.includes(t))) titleHits++;
    }
    score += Math.min(3, titleHits);
    return { dir: r.dir, score };
  }).filter((r) => r.score > 0).sort((a, b) => b.score - a.score);
  if (!scored.length) return { map: root, folders: [] };
  const top = scored[0].score;
  return { map: root, folders: scored.filter((r, i) => i === 0 || r.score >= top / 2).slice(0, max).map((r) => r.dir), scores: scored.slice(0, 4) };
}

function openLoopItems(md, max = 10) {
  return compact(md).split('\n').filter(l => /^\s*-\s*\[ \]/.test(l)).slice(0, max).map(l => l.trim()).join('\n');
}

function pricingLines(docs) {
  const lines = [];
  for (const d of docs) {
    if (!d.rel.startsWith(N.business + '/') || isMapFile(d.rel)) continue;
    for (const l of compact(d.content).split('\n')) {
      if (/live pricing|\bpricing\b.*\$|\$\d/.test(l) && !/superseded|historical/i.test(l) && l.length < 600) lines.push(l.trim() + ' (' + noteName(d.rel) + ')');
    }
  }
  return [...new Set(lines)].slice(0, 6).join('\n');
}

function latestIdeaNote(docs) {
  const notes = (docs || []).filter(d => d.rel.startsWith(IDEA_DIR) && NOTE_RE.test(path.posix.basename(d.rel))).sort((a, b) => (a.rel < b.rel ? 1 : -1));
  return notes[0] || null;
}
function ideaSummary(doc) {
  const n = parseNote(doc.content, doc.rel);
  const lines = [`Idea Engine note dated ${n.date || 'unknown'}.`];
  for (const i of n.ideas) {
    lines.push(`${i.rank}. ${i.title}${i.carriedOver ? ' (carried over)' : ''}`);
    if (i.revenue) lines.push(`   Revenue: ${i.revenue}`);
    if (i.effort) lines.push(`   Effort: ${i.effort}`);
    if (i.firstStep) lines.push(`   First step: ${i.firstStep}`);
    if (i.confidence != null) lines.push(`   Confidence: ${i.confidence}/5`);
  }
  if (n.questions.length) lines.push('Questions for ' + ownerName() + ':', ...n.questions.slice(0, 5).map(q => '- ' + q));
  return lines.join('\n');
}

function failureLines(failures, max = 6) {
  return (failures || []).slice(0, max).map(f => `- ${f.at ? String(f.at).slice(0, 16).replace('T', ' ') : '?'} ${f.name || f.jobId}: failed${f.error ? ' (' + String(f.error).slice(0, 160) + ')' : ''}`).join('\n');
}
function activityLines(activity, max = 8) {
  return (activity || []).slice(0, max).map(a => `- ${a.at ? String(a.at).slice(0, 16).replace('T', ' ') : '?'} ${a.kind || 'activity'}: ${String(a.text || '').slice(0, 200)}`).join('\n');
}

/**
 * Assemble the pack. Inputs are plain data (no IO):
 *   docs: Phase 2 index docs [{rel,title,tags,content,lower,mtime}]
 *   failures: automations.recentFailures() records
 *   activity: [{at, kind, text}] Fireplace / Studio recent runs
 *   modeConfig: one entry of config/brain-modes.json (uses .context)
 * Returns { text, chunks:[{id,label,path,paths,tokens,text}], sources, tokens, budget, dropped }.
 */
function buildContextPack({ message = '', docs = [], failures = [], activity = [], studioIq = null, results = null, modeConfig = {}, budget = DEFAULT_BUDGET, now = Date.now(), useMap = true, memoryDir = '' } = {}) {
  const cfg = (modeConfig && modeConfig.context) || {};
  const include = new Set(cfg.include || ['priorities', 'openLoops']);
  const cap = Math.min(HARD_CAP, Math.max(500, Number(budget) || DEFAULT_BUDGET));
  const byRel = new Map(docs.map(d => [d.rel, d]));
  const used = new Set();
  const candidates = [];
  const add = (id, label, paths, text, maxTokens, required = false) => {
    const body = redact(String(text || '').trim());
    if (!body) return;
    const list = (Array.isArray(paths) ? paths : [paths]).filter(Boolean);
    list.forEach(p => used.add(p));
    candidates.push({ id, label, paths: list, path: list[0] || null, text: clip(body, maxTokens), required });
  };

  // 0. The vault map first (upgrade 16), then only the folders the message needs.
  const route = useMap ? routeFolders(docs, message) : null;
  const routed = route ? route.folders : null;
  const wants = (dir) => !routed || !routed.length || routed.includes(dir);
  if (route) {
    add('map', 'Vault map (read first)', MAP_REL, mapSummary(route.map.content), 450, true);
    for (const dir of routed) { const a = byRel.get(dir + '/AGENTS.md'); if (a) add('folder:' + dir, 'Folder map: ' + dir, a.rel, compact(a.content), 220); }
  }

  // 1. Who the owner is (always). With the map, business notes come only when the message needs them.
  const coreParts = [];
  const corePaths = [];
  for (const rel of [PROFILE_REL, ...CORE_NOTES]) {
    const d = byRel.get(rel);
    if (d) { coreParts.push(`SOURCE: ${rel}\n${clip(compact(d.content), rel.includes('career') ? 350 : 450)}`); corePaths.push(rel); }
  }
  // With the map, business notes are not squeezed into the core: when the question needs them they are
  // ranked as relevant notes from that folder (full 600-token excerpts), otherwise they stay out.
  for (const d of (route ? [] : docs).filter(x => x.rel.startsWith(N.business + '/') && !/Index\.md$/.test(x.rel) && !isMapFile(x.rel)).sort((a, b) => a.rel.localeCompare(b.rel))) {
    coreParts.push(`SOURCE: ${d.rel}\n${clip(compact(d.content), 220)}`);
    corePaths.push(d.rel);
  }
  const pricing = route && !routed.includes(N.business) ? '' : pricingLines(docs);
  if (pricing) coreParts.push('LIVE PRICING (from business notes):\n' + pricing);
  add('core', 'Who ' + ownerName() + ' is', corePaths, coreParts.join('\n\n'), 2600, true);

  // 1b. What the owner's AIs saved for each other (brain-hub.cjs): what fits the question first, then the newest.
  if (memoryDir) {
    const all = docs.filter((d) => d.rel.startsWith(memoryDir) && !isMapFile(d.rel)).sort((a, b) => b.mtime - a.mtime);
    const pick = [...new Set([...rankNotes(all, message, { topN: 5 }).map((r) => r.doc), ...all.slice(0, 6)])];
    if (pick.length) add('memory', 'Shared memory (saved by the AIs)', pick.map((d) => d.rel), pick.map((d) => `SOURCE: ${d.rel}\n${clip(compact(d.content), 150)}`).join('\n\n'), 900);
  }

  // 2. Priorities and open loops
  if (include.has('priorities') && byRel.get(PRIORITIES_REL)) add('priorities', 'Current Priorities', PRIORITIES_REL, compact(byRel.get(PRIORITIES_REL).content), 550);
  // 2a. The owner's journal (written from Home): the newest two days.
  if (include.has('journal')) {
    const days = docs.filter(d => d.rel.startsWith(N.journal + '/') && /\d{4}-\d\d-\d\d\.md$/.test(d.rel)).sort((a, b) => b.rel.localeCompare(a.rel)).slice(0, 2);
    if (days.length) add('journal', 'Journal (newest days)', days.map(d => d.rel), days.map(d => `SOURCE: ${d.rel}\n${clip(compact(d.content), 300)}`).join('\n\n'), 450);
  }
  if (include.has('openLoops') && byRel.get(OPEN_LOOPS_REL)) add('openLoops', 'Open Loops (top items)', OPEN_LOOPS_REL, openLoopItems(byRel.get(OPEN_LOOPS_REL).content), 450);

  // 2b. Studio IQ data (Coach mode): the local YouTube index, cited as [Studio IQ: Section].
  if (include.has('studioIq') && studioIq && studioIq.text) add('studioIq', 'Studio IQ data (local YouTube index)', studioIq.paths || ['Studio IQ'], studioIq.text, 2200, true);

  // 2c. What worked and why (feedback-core.cjs): the weekly results check and each project's readings, with links.
  if ((include.has('results') || WORKED_RE.test(message)) && results && results.text) add('results', 'What worked (results check and projects)', results.paths || ['Results check'], results.text, 700);

  // 3. Latest Idea Engine note
  if (include.has('ideas')) { const n = latestIdeaNote(docs); if (n) add('ideas', 'Latest Idea Engine note', n.rel, ideaSummary(n), 800); }

  // 3b. People and organizations directory (Collaborations)
  if (include.has('people')) {
    const people = docs.filter(d => d.rel.startsWith(N.people + '/') && !/Index\.md$/.test(d.rel)).sort((a, b) => a.rel.localeCompare(b.rel));
    if (people.length) add('people', 'People and organizations', people.map(d => d.rel), people.map(d => `SOURCE: ${d.rel}\n${clip(compact(d.content), 110)}`).join('\n\n'), 1500);
  }

  // 4. Automation failures and recent activity
  if (include.has('failures') && failures.length) add('failures', 'Recent automation failures', null, failureLines(failures), 300);
  const wantActivity = include.has('activity') || ACTIVITY_RE.test(message);
  if (wantActivity && activity.length) add('activity', 'Recent Fireplace and Studio activity', null, activityLines(activity), 300);

  // 5. Recently changed notes (weekly review)
  if (include.has('recent')) {
    const week = now - 7 * 86400000;
    const recent = docs.filter(d => !excluded(d.rel) && !used.has(d.rel) && (d.mtime || 0) * (d.mtime > 1e12 ? 1 : 1000) >= week).sort((a, b) => b.mtime - a.mtime).slice(0, 12);
    if (recent.length) add('recent', 'Notes changed in the last 7 days', null, recent.map(d => '- [[' + noteName(d.rel) + ']] (' + d.rel + ')').join('\n'), 300);
  }

  // 6. Notes relevant to this message
  const pool = routed && routed.length ? docs.filter((d) => routed.some((dir) => d.rel.startsWith(dir + '/'))) : docs;
  for (const { doc, score } of rankNotes(pool, message, { boostFolders: cfg.boostFolders || [], skip: used, topN: route ? Math.min(cfg.topN || 5, 4) : (cfg.topN || 5) })) {
    add('note:' + doc.rel, 'Relevant note (score ' + score + ')', doc.rel, compact(doc.content), 600);
  }

  // Fill the budget in priority order. The core is required; later chunks are
  // trimmed to fit, and dropped when less than 120 tokens remain.
  const header = (c) => `### ${c.label}${c.path ? '\nSOURCE: ' + c.path : ''}\n`;
  const chunks = [];
  const dropped = [];
  let total = 0;
  for (const c of candidates) {
    const left = cap - total;
    const need = estimateTokens(header(c) + c.text) + 1;
    if (need <= left) { chunks.push(c); total += need; continue; }
    const room = left - estimateTokens(header(c)) - 2;
    if (room >= 120 || c.required) { const t = clip(c.text, Math.max(0, room)); if (t) { chunks.push({ ...c, text: t, trimmed: true }); total += estimateTokens(header(c) + t) + 1; continue; } }
    dropped.push({ id: c.id, path: c.path, tokens: need });
  }
  let text = chunks.map(c => header(c) + c.text).join('\n\n');
  if (estimateTokens(text) > cap) text = text.slice(0, cap * 4);
  const out = chunks.map(c => ({ id: c.id, label: c.label, path: c.path, paths: c.paths, tokens: estimateTokens(header(c) + c.text), trimmed: !!c.trimmed, text: c.text }));
  const sources = [...new Set(out.flatMap(c => c.paths))];
  return { text, chunks: out, sources, tokens: estimateTokens(text), budget: cap, dropped, route: route ? { folders: routed, scores: route.scores || [] } : null };
}

/** Async wrapper: reads the Phase 2 index and the live sources. Errors in one source never block the rest. */
async function gatherContext({ message, modeConfig, vault, recentFailures, recentActivity, studioIq, results = null, budget, useMap = true, memoryDir = '' } = {}) {
  let docs = [];
  try { docs = (await vault.getIndex()).docs || []; } catch {}
  let failures = [];
  try { failures = recentFailures ? (await recentFailures()) || [] : []; } catch {}
  let activity = [];
  try { activity = recentActivity ? (await recentActivity()) || [] : []; } catch {}
  // Studio IQ is only read for modes that include it (it starts the local Studio IQ server when it is down).
  let siq = null;
  const inc = (modeConfig && modeConfig.context && modeConfig.context.include) || [];
  try { siq = studioIq && inc.includes('studioIq') ? await studioIq() : null; } catch {}
  let res = null;
  try { res = results && (inc.includes('results') || WORKED_RE.test(message || '')) ? await results() : null; } catch {}
  return buildContextPack({ message, docs, failures, activity, studioIq: siq, results: res, modeConfig, budget, useMap, memoryDir });
}

module.exports = { buildContextPack, gatherContext, rankNotes, routeFolders, MAP_REL, estimateTokens, redact, compact, clip, excluded, noteName, DEFAULT_BUDGET, HARD_CAP, SOURCE_RECORDS };
