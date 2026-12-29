'use strict';
// Home Brain chat history: the last 50 finished turns in %APPDATA%/CommandCenter/brain-chat-history.json, so the
// conversation survives closing the app. Only finished turns are kept (a turn still streaming is dropped), the
// live stream fields are stripped, and long answers are capped so the file stays small. IPC is one gated channel
// (cc:brain:history, ops load/save/clear) registered by registerBrainHistoryIpc (one call in main.js).
const fs = require('node:fs');
const path = require('node:path');

const FILE = 'brain-chat-history.json';
const MAX_TURNS = 50;
const MAX_TEXT = 20000;
const KEEP_STATUS = new Set(['done', 'error']);

const str = (v, n = MAX_TEXT) => (typeof v === 'string' ? v.slice(0, n) : '');

function cleanAnswer(a) {
  if (!a || typeof a !== 'object') return null;
  const out = { provider: ['claude', 'chatgpt', 'gemini'].includes(a.provider) ? a.provider : 'qwen', ok: !!a.ok, content: str(a.content) };
  if (a.error) out.error = str(a.error, 2000);
  if (a.providerModel) out.providerModel = str(a.providerModel, 200);
  for (const k of ['stopped', 'needsKey', 'blocked', 'noAccess']) if (a[k]) out[k] = true;
  if (Array.isArray(a.saved)) out.saved = a.saved.slice(0, 3).map((x) => ({ title: str(x && x.title, 120), note: str(x && x.note, 400) }));
  for (const k of ['ms', 'firstTokenMs']) if (Number.isFinite(a[k])) out[k] = a[k];
  return out;
}

// The context pack summary the turn shows (sources and chunk labels); the chunk text itself is never stored.
function cleanContext(c) {
  if (!c || typeof c !== 'object') return undefined;
  const chunk = (x) => ({ id: str(x && x.id, 80), label: str(x && x.label, 200), path: x && typeof x.path === 'string' ? str(x.path, 400) : null, paths: Array.isArray(x && x.paths) ? x.paths.slice(0, 20).map((p) => str(p, 400)) : [], tokens: Number.isFinite(x && x.tokens) ? x.tokens : 0, ...(x && x.trimmed ? { trimmed: true } : {}) });
  return {
    tokens: Number.isFinite(c.tokens) ? c.tokens : 0, budget: Number.isFinite(c.budget) ? c.budget : 0,
    sources: Array.isArray(c.sources) ? c.sources.slice(0, 40).map((x) => str(x, 400)) : [],
    chunks: Array.isArray(c.chunks) ? c.chunks.slice(0, 40).map(chunk) : [],
    dropped: Array.isArray(c.dropped) ? c.dropped.slice(0, 40).map((x) => ({ id: str(x && x.id, 80), path: x && typeof x.path === 'string' ? str(x.path, 400) : null, tokens: Number.isFinite(x && x.tokens) ? x.tokens : 0 })) : [],
  };
}

/** Keep the last `max` finished turns, drop streaming state. Pure. */
function cleanTurns(turns, max = MAX_TURNS) {
  if (!Array.isArray(turns)) return [];
  return turns
    .filter((t) => t && typeof t === 'object' && KEEP_STATUS.has(t.status) && typeof t.question === 'string' && t.question.trim())
    .slice(-max)
    .map((t) => {
      const o = { question: str(t.question, 4000), mode: str(t.mode, 40) || 'ask', modeLabel: str(t.modeLabel, 80), provider: str(t.provider, 40) || 'qwen', status: t.status, answers: (Array.isArray(t.answers) ? t.answers : []).map(cleanAnswer).filter(Boolean).slice(0, 3) };
      if (t.error) o.error = str(t.error, 2000);
      const ctx = cleanContext(t.context); if (ctx) o.context = ctx;
      if (Number.isFinite(t.at)) o.at = t.at;
      return o;
    });
}

function createBrainHistory({ dataDir, max = MAX_TURNS }) {
  const file = path.join(dataDir, FILE);
  function load() {
    try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return cleanTurns(j && j.turns, max); } catch { return []; }
  }
  function save(turns) {
    const kept = cleanTurns(turns, max);
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, savedAt: new Date().toISOString(), turns: kept }, null, 1));
    fs.renameSync(tmp, file);
    return kept.length;
  }
  function clear() { try { fs.rmSync(file, { force: true }); } catch { /* already gone */ } return true; }
  return { file, load, save, clear };
}

function registerBrainHistoryIpc({ ipcMain, isLocked, lockedReply, dataDir }) {
  const h = createBrainHistory({ dataDir });
  ipcMain.handle('cc:brain:history', async (_e, op, turns) => {
    if (isLocked()) return lockedReply();
    try {
      if (op === 'load') return { ok: true, turns: h.load() };
      if (op === 'save') return { ok: true, saved: h.save(turns) };
      if (op === 'clear') return { ok: h.clear() };
      return { ok: false, error: 'Unknown history op.' };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  return h;
}

module.exports = { createBrainHistory, registerBrainHistoryIpc, cleanTurns, FILE, MAX_TURNS };
