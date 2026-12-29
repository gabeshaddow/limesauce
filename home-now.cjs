// Home: goals and journal from the Obsidian vault (DIRECTIVE-NEXT-EVOLUTION, adopted part 5).
// Goals = the "## Now" table of Current Priorities.md (the owner's own note, read only).
// Journal = one note per day in the journal folder, YYYY-MM-DD.md; the owner adds lines from Home with one Enter.
// Both are shown on Home and go into the Home chat's context pack (brain-context.cjs 'journal').
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const { priorities: PRIORITIES_REL, journal: JOURNAL_DIR } = require('./vault-layout.cjs').names();
const day = (d) => { const z = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`; };
const hm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const plain = (s) => String(s || '').replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2').replace(/\[\[([^\]]+)\]\]/g, '$1').replace(/\*\*/g, '').trim();

/** Rows of the "## Now" table: [{ name, last, state }]. */
function parseGoals(md) {
  const text = String(md || '').replace(/\r/g, '');
  const sec = text.split(/\n## /).find((s) => /^Now\b/.test(s)) || '';
  const rows = sec.split('\n').filter((l) => /^\|/.test(l) && !/^\|\s*-/.test(l)).map((l) => l.split('|').slice(1, -1).map((c) => plain(c)));
  const updated = (text.match(/^Updated ([^.]+)\./m) || [])[1] || null;
  return { updated, goals: rows.slice(1).filter((r) => r[0]).map((r) => ({ name: r[0], last: r[1] || '', state: r[2] || '' })) };
}
/** Journal lines "- HH:MM text" of one day. */
function parseJournal(md) {
  return String(md || '').replace(/\r/g, '').split('\n').map((l) => l.match(/^- (\d\d:\d\d) (.+)$/)).filter(Boolean).map((m) => ({ time: m[1], text: m[2] }));
}
function cleanLine(t) { return String(t || '').replace(/[\r\n]+/g, ' ').replace(/\u2014|\u2013/g, ',').replace(/\s+/g, ' ').trim().slice(0, 500); }

function createHome({ vaultRoot, now = () => new Date() }) {
  const jfile = (d) => path.join(vaultRoot, JOURNAL_DIR, day(d) + '.md');
  function goals() {
    try { return { ok: true, file: PRIORITIES_REL, ...parseGoals(fs.readFileSync(path.join(vaultRoot, PRIORITIES_REL), 'utf8')) }; } catch { return { ok: false, error: 'Current Priorities.md was not found in the vault.', goals: [] }; }
  }
  function journal() {
    const d = now(); const f = jfile(d);
    let entries = []; try { entries = parseJournal(fs.readFileSync(f, 'utf8')); } catch { entries = []; }
    // Yesterday's last lines carry over as context when today is still empty.
    let yesterday = [];
    if (!entries.length) { const y = new Date(d.getTime() - 86400000); try { yesterday = parseJournal(fs.readFileSync(jfile(y), 'utf8')).slice(-3); } catch { yesterday = []; } }
    return { ok: true, date: day(d), file: `${JOURNAL_DIR}/${day(d)}.md`, entries, yesterday };
  }
  function add(text) {
    const line = cleanLine(text); if (!line) return { ok: false, error: 'Write something first.' };
    const d = now(); const f = jfile(d);
    // The owner's own typing in the Home journal box: actor 'owner' (vault-guard.cjs, upgrade 8).
    require('./vault-guard.cjs').createVaultGuard({ vaultRoot }).appendFileSync(f, `- ${hm(d)} ${line}\n`, { actor: 'owner', header: `---\ntitle: "Journal ${day(d)}"\ntype: "journal"\ntags: ["journal"]\n---\n\n# Journal ${day(d)}\n\n` });
    return { ok: true, ...journal() };
  }
  return { goals, journal, add };
}

/**
 * Upgrades 9 and 12 on Home: `days` = the last n agent day notes' numbers (Daily front matter, written by
 * scripts/daily-note.cjs), `rank` = Needs me ranked by impact (needs-rank.cjs). With board cards from the renderer
 * it ranks those; with none it gathers the waiting items itself (offers, jobs, reviews, approvals, plays, schedules).
 */
function createHomeExtras({ vaultRoot, dataDir, core = null, hermesHome = null, fetchImpl = globalThis.fetch, now = () => Date.now() }) {
  const R = require('./needs-rank.cjs'); const D = require('./daily-note.cjs');
  const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };
  const jobs = () => { try { return core ? core.list({ limit: 200 }) : []; } catch { return []; } };
  async function approvals() { try { const r = await fetchImpl('http://127.0.0.1:8800/api/approvals', { signal: AbortSignal.timeout(3000) }); const j = await r.json(); return j.pending || j.items || j.approvals || []; } catch { return []; } }
  function days(n = 7) {
    const count = Math.max(1, Math.min(31, Number(n) || 7));
    const list = D.readDays({ vaultRoot, count, now: now() });
    const today = list[list.length - 1];
    return { ok: true, days: list, today: today.date, note: D.noteRel(today.date), base: D.BASE_REL, trend: R.viewsTrend(D.readDays({ vaultRoot, count: 14, now: now() })) };
  }
  async function rank(cards) {
    const ctx = R.buildContext({ vaultRoot, dataDir, now: now() });
    let items;
    if (Array.isArray(cards)) items = R.fromBoardItems(cards, { offers: readJson(path.join(dataDir, 'offers.json'), { offers: [] }).offers || [], jobs: jobs() });
    else items = R.collectWaiting({ dataDir, jobs: jobs(), approvals: await approvals(), crons: hermesHome ? (readJson(path.join(hermesHome, 'cron', 'jobs.json'), { jobs: [] }).jobs || []) : [] });
    const ranked = R.rank(items, ctx).map(({ id, rank: rk, score, reason, parts, title, kind, offerType, offerId, at, goal, minutes }) => ({ id, rank: rk, score, reason, parts, title, kind, offerType: offerType || null, offerId: offerId || null, at: at || null, goal, minutes }));
    return { ok: true, ranked, top: ranked[0] || null, count: ranked.length };
  }
  return { days, rank };
}

function registerHomeIpc({ ipcMain, isLocked, lockedReply, vaultRoot, onWrite = () => {}, dataDir = null, core = null, hermesHome = null }) {
  const home = createHome({ vaultRoot });
  const extras = dataDir ? createHomeExtras({ vaultRoot, dataDir, core, hermesHome }) : null;
  const gate = (fn) => async (_e, ...a) => { if (isLocked()) return lockedReply(); try { return await fn(...a); } catch (err) { return { ok: false, error: String((err && err.message) || err) } } };
  // The two cards read one fixed notes layout (Current Priorities, a journal note per day), so only a PC whose
  // personal pack maps that vault gets them. Everyone else sees no empty cards.
  const own = () => !!require('./personal-pack.cjs').read('vault-map', null);
  const OPS = { goals: () => (own() ? home.goals() : { ok: true, off: true, goals: [] }), journal: () => (own() ? home.journal() : { ok: true, off: true, entries: [], yesterday: [] }), add: (t) => { const r = home.add(t); if (r.ok) { try { onWrite(); } catch { /* index refresh is best effort */ } } return r; },
    days: (n) => (extras ? extras.days(n) : { ok: false, error: 'Daily numbers are not set up.' }),
    rank: (cards) => (extras ? extras.rank(cards) : { ok: false, error: 'Ranking is not set up.' }),
    ideas: () => require('./idea-feed.cjs').latestIdeas(vaultRoot, { limit: 8 }) };
  ipcMain.handle('cc:home', gate((op, ...a) => (OPS[String(op || '')] ? OPS[String(op)](...a) : { ok: false, error: 'unknown op' })));
  return home;
}

module.exports = { createHome, createHomeExtras, registerHomeIpc, parseGoals, parseJournal, PRIORITIES_REL, JOURNAL_DIR };
