'use strict';
// Idea Engine sources beyond Studio IQ and the newest note (section 7):
// - Brain: the vault's Idea Ledger (Idea Ledger.md), read only. Ideas still open from
//   earlier notes come back as a source; every idea gets its history (first seen, times seen, dismissed or done).
// - Library: what the owner has made. Plain rules over real files: a long video with no Shorts cut from it, a song
//   with no lyric video, a strong clip that was never posted. Each one names the file it came from.
// - Performance: how the owner's own published videos with similar titles actually did (Studio IQ index, views vs
//   his channel median). This feeds ranking after the thumbs.
// Nothing here writes anywhere.
const fs = require('node:fs');
const path = require('node:path');
const { keyOf } = require('./idea-feedback.cjs');
const { contentWords } = require('./yt-score.cjs');
const { originLabel } = require('./assets-core.cjs');

const LEDGER = path.join(require('./vault-layout.cjs').names().ideas, 'Idea Ledger.md');
const clean = (s) => String(s || '').replace(/\[\[([^\]|]+)(\|[^\]]+)?\]\]/g, '$1').replace(/\*\*/g, '').replace(/^"|"$/g, '').replace(/\s+/g, ' ').trim();
const STATUS = { new: 'new', revisited: 'revisited', done: 'done', dismiss: 'dismissed', dismissed: 'dismissed' };

/** Idea Ledger lines "- YYYY-MM-DD HHmm | title | status | [[note]]" -> one entry per idea, newest status wins. */
function parseLedger(md) {
  const by = new Map();
  for (const line of String(md || '').replace(/\r\n/g, '\n').split('\n')) {
    const m = /^\s*-\s+(\d{4}-\d{2}-\d{2})(?:\s+(\d{4}))?\s*\|\s*(.+?)\s*\|\s*([a-z]+)\s*\|\s*(.*)$/i.exec(line);
    if (!m) continue;
    const title = clean(m[3]);
    const key = keyOf(title);
    if (!key) continue;
    const at = m[1] + (m[2] ? ' ' + m[2] : '');
    const status = STATUS[m[4].toLowerCase()] || m[4].toLowerCase();
    const note = clean(m[5]);
    const e = by.get(key);
    if (!e) by.set(key, { key, title, first: at, last: at, status, seen: 1, note });
    else { e.last = at; e.status = status; e.seen += 1; if (status === 'new' || status === 'revisited') e.note = note || e.note; }
  }
  return by;
}

function readLedger(vaultRoot) {
  if (!vaultRoot) return { ok: false, error: 'The vault is not set up.' };
  try { return { ok: true, ledger: parseLedger(fs.readFileSync(path.join(vaultRoot, LEDGER), 'utf8')) }; } catch { return { ok: false, error: 'No Idea Ledger in the vault yet.' }; }
}

/** Ideas still open in the ledger (new or revisited) from earlier notes (not the newest one). Newest first. */
function brainIdeas(ledger, { exclude = [], excludeNote = '', limit = 12 } = {}) {
  const skip = new Set(exclude.map(keyOf));
  return [...(ledger || new Map()).values()]
    .filter((e) => (e.status === 'new' || e.status === 'revisited') && !skip.has(e.key) && !(excludeNote && e.note === excludeNote))
    .sort((a, b) => b.last.localeCompare(a.last))
    .slice(0, limit)
    .map((e) => ({ title: e.title, first: e.first, last: e.last, seen: e.seen, status: e.status, note: e.note }));
}

/** History for one idea title, or null when the ledger has never seen it. */
function historyOf(ledger, title) {
  const e = ledger && ledger.get(keyOf(title));
  return e ? { first: e.first, last: e.last, seen: e.seen, status: e.status } : null;
}

const LONG_SEC = 600;
const durationOf = (a) => (a && a.probe && Number.isFinite(a.probe.duration) ? a.probe.duration : null);
const isLong = (a) => a.type === 'video' && (/^(long video|fireplace video)$/.test(a.kind) || (durationOf(a) || 0) >= LONG_SEC);
const short = (s, n = 70) => { const t = String(s || '').trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + '...' : t; };

// Ideas the owner wrote himself, in the Home journal or Brain chat. Only lines that say they are an idea count:
// "idea: ...", "video idea - ...", or "I should make / we should try / let's film ...". Nothing is guessed from
// other text, and no model reads them.
const IDEA_LINE = /^\s*(?:#idea\b|(?:video |song |short |music |channel )?ideas?\s*[:\-])\s*(.{6,})$/i;
const WANT_LINE = /\b(?:i should|i want to|we should|let'?s)\s+((?:make|do|try|film|record|post|write|start)\b.{6,})$/i;
function ideaFromLine(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  const m = IDEA_LINE.exec(t) || WANT_LINE.exec(t);
  if (!m) return null;
  const title = m[1].replace(/[.!?\s]+$/, '').trim();
  return title.length >= 6 ? title.charAt(0).toUpperCase() + title.slice(1, 160) : null;
}

/** entries: [{text, where, at}] from the journal and Brain chat. Newest first, one per idea. */
function noteIdeas(entries, { exclude = [], limit = 12 } = {}) {
  const seen = new Set(exclude.map(keyOf));
  const out = [];
  for (const e of [...(entries || [])].sort((a, b) => String(b.at).localeCompare(String(a.at)))) {
    const title = ideaFromLine(e.text);
    if (!title || seen.has(keyOf(title))) continue;
    seen.add(keyOf(title));
    out.push({ title, where: e.where, at: e.at, line: String(e.text).slice(0, 300) });
    if (out.length >= limit) break;
  }
  return out;
}

/** The last `days` journal notes (YYYY-MM-DD.md) and the saved Brain chat questions. */
function readNoteEntries({ vault, dataDir, now = Date.now(), days = 30 }) {
  const { parseJournal, JOURNAL_DIR } = require('./home-now.cjs');
  const entries = [];
  const pad = (n) => String(n).padStart(2, '0');
  for (let i = 0; i < days; i++) {
    const d = new Date(now - i * 86400000);
    const day = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    let md = ''; try { md = fs.readFileSync(path.join(vault, JOURNAL_DIR, day + '.md'), 'utf8'); } catch { continue; }
    for (const l of parseJournal(md)) entries.push({ text: l.text, where: 'journal', at: day + 'T' + l.time });
  }
  try {
    const h = JSON.parse(fs.readFileSync(path.join(dataDir, 'brain-chat-history.json'), 'utf8'));
    for (const t of h.turns || []) if (t && typeof t.question === 'string') entries.push({ text: t.question, where: 'chat', at: String(t.at || h.savedAt || '') });
  } catch { /* no Brain chat saved yet */ }
  return entries;
}

/** Rule-based ideas from the Library. Every idea points at a real file and a recipe that takes it. */
function libraryIdeas(assets, { now = Date.now(), maxAgeDays = 120, limit = 8 } = {}) {
  const list = Array.isArray(assets) ? assets : [];
  const childrenOf = new Map();
  for (const a of list) for (const p of a.parents || []) { if (!childrenOf.has(p)) childrenOf.set(p, []); childrenOf.get(p).push(a); }
  const fresh = (a) => !maxAgeDays || now - (a.mtime || 0) <= maxAgeDays * 86400000;
  const out = [];
  for (const a of list) {
    if (!fresh(a)) continue;
    const kids = childrenOf.get(a.id) || [];
    if (isLong(a) && !kids.some((k) => k.kind === 'clip' || k.kind === 'short')) {
      const d = durationOf(a);
      out.push({ id: 'lib:shorts:' + a.id, group: 'clips', title: `Cut Shorts from "${short(a.title)}"`, why: `${d ? Math.round(d / 60) + ' min' : 'Long'} video from ${originLabel(a.origin)}, no Shorts made from it yet.`, file: a.file, assetId: a.id, at: a.at, recipe: { id: 'long-to-shorts', input: { video: a.file } } });
    } else if (a.kind === 'song' && !kids.some((k) => k.type === 'video')) {
      out.push({ id: 'lib:release:' + a.id, group: 'music', title: `Release "${short(a.title, 60)}" with a lyric video`, why: `Song from ${originLabel(a.origin)}, no lyric video or clips made from it yet.`, file: a.file, assetId: a.id, at: a.at, recipe: { id: 'release-song', input: { song: a.file, title: short(a.title, 60) } } });
    } else if (a.kind === 'clip' && !(a.published || []).length && Number((a.scores || {}).viral) >= 80) {
      out.push({ id: 'lib:variants:' + a.id, group: 'clips', title: `Test versions of "${short(a.title)}"`, why: `Clip scored ${a.scores.viral} and was never posted.`, file: a.file, assetId: a.id, at: a.at, recipe: { id: 'variants', input: { video: a.file } } });
    }
  }
  // Newest first, but keep the kinds mixed so one big batch of clips does not fill the list.
  out.sort((x, y) => String(y.at).localeCompare(String(x.at)));
  const per = new Map(), picked = [];
  for (const i of out) { const n = per.get(i.group) || 0; if (n < Math.ceil(limit / 2)) { picked.push(i); per.set(i.group, n + 1); } if (picked.length >= limit) break; }
  return picked;
}

/** Words that appear in most of the channel's titles say nothing about one idea (fireplace, jazz...). */
function commonWords(rows, share = 0.6) {
  const n = rows.length; if (!n) return new Set();
  const df = new Map();
  for (const r of rows) for (const w of new Set(contentWords(r.title || ''))) df.set(w, (df.get(w) || 0) + 1);
  return new Set([...df].filter(([, c]) => c / n >= share).map(([w]) => w));
}
const median = (xs) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/**
 * How the owner's own videos like this idea did. `own` = Studio IQ rows for his channel ({id, title, views, multiple}).
 * A match shares at least two words that are not common to the whole channel. Returns null without a match.
 */
function makePerformance(own) {
  const rows = (Array.isArray(own) ? own : []).filter((r) => r && r.title && Number.isFinite(r.multiple));
  const common = commonWords(rows);
  const sig = rows.map((r) => ({ r, w: new Set(contentWords(r.title).filter((w) => !common.has(w) && w.length > 2)) }));
  return function performanceOf(title) {
    const w = contentWords(title || '').filter((x) => !common.has(x) && x.length > 2);
    if (w.length < 2) return null;
    const hits = sig.map(({ r, w: rw }) => ({ r, n: w.filter((x) => rw.has(x)).length })).filter((h) => h.n >= 2)
      .sort((a, b) => b.n - a.n || b.r.multiple - a.r.multiple).slice(0, 5).map((h) => h.r);
    if (!hits.length) return null;
    const m = median(hits.map((h) => h.multiple));
    return { matches: hits.length, median: Math.round(m * 10) / 10, best: { id: hits[0].id, title: hits[0].title, multiple: hits[0].multiple, views: hits[0].views ?? null } };
  };
}

module.exports = { ideaFromLine, noteIdeas, readNoteEntries, parseLedger, readLedger, brainIdeas, historyOf, libraryIdeas, makePerformance, commonWords, LEDGER };
