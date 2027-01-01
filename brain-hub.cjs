'use strict';
// The shared brain: which AI may see the owner's notes, and the one folder where AIs keep what they learned.
//
// Rules, kept here for every way in (the chats in LimeSauce and other apps through brain-mcp.cjs):
//  - an AI is off, may read, or may read and save. Online AIs and other apps start off. The model on this PC may read.
//  - "folders" narrows what it sees to some top folders. The shared memory is seen by every AI that is on, except that
//    a memory from an AI that had read other folders is held back from an AI that may not see those folders. The owner
//    can share it with everyone (share). Where a memory comes from is kept in brain-memory.json, not in the note.
//  - saving makes a NEW note in the shared memory folder. No AI can change or delete a note, the owner's or another AI's.
//  - every search, read and save is written in the history. A save can be undone while nobody changed that note.
//  - other apps show a key of their own. Only its hash is kept here.
const fs = require('node:fs');
const safeJson = require('./safe-json.cjs');
const path = require('node:path');
const crypto = require('node:crypto');
const { rankNotes, noteName } = require('./brain-context.cjs');

const LEVELS = ['off', 'read', 'write'];
const CHATS = [
  { id: 'local', name: 'Models on this PC', online: false, start: 'read' },
  { id: 'chatgpt', name: 'ChatGPT', online: true, start: 'off' },
  { id: 'claude', name: 'Claude', online: true, start: 'off' },
  { id: 'gemini', name: 'Gemini', online: true, start: 'off' },
];
const APPS = [
  { id: 'claude-code', name: 'Claude Code' },
  { id: 'claude-app', name: 'Claude desktop app' },
  { id: 'chatgpt-app', name: 'ChatGPT desktop app and Codex' },
  { id: 'gemini-cli', name: 'Gemini CLI' },
];
const TOP = '(top level)';
const KEEP_LOG = 400, KEEP_SAVES = 600, MAX_TEXT = 8000, MAX_READ = 40000, SAVES_PER_HOUR = 40;
const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const topOf = (rel) => (rel.includes('/') ? rel.split('/')[0] : TOP);
const isMap = (rel) => /(^|\/)AGENTS\.md$/i.test(rel);
// Other AI programs follow notes with these names as orders, so no memory gets one.
const ORDERS = /^(agents|claude|gemini|copilot-instructions|codex|cursor|skill|memory|readme|index)(\.(override|local))?(\.md)?$/i;
const ARCHIVE = /(^|\/)Conversation Archive\//i;
const REMEMBER = /^[ \t>*-]*REMEMBER:[ \t]*([^|\n]{2,120})\|[ \t]*(.+)$/gim;

/** 'REMEMBER: title | text' lines a chat model ends its answer with -> { text, saves }. */
function takeSaves(content) {
  const saves = [];
  const text = String(content || '').replace(REMEMBER, (_a, title, body) => { saves.push({ title: title.trim(), text: body.trim() }); return ''; }).trim();
  return { text, saves: saves.slice(0, 3) };
}

function createBrainHub({ vault, memoryDir, dataDir, isLocked = () => false, redact = (s) => s, now = () => Date.now(), onChange = () => {} }) {
  const file = path.join(dataDir, 'brain-access.json'), logFile = path.join(dataDir, 'brain-log.json'), fromFile = path.join(dataDir, 'brain-memory.json');
  const read = (f, fb) => safeJson.readJson(f, fb);
  const write = (f, v) => { safeJson.writeJson(f, v, { mode: 0o600 }); };
  // A list that is there but cannot be read turns everything off: nobody gets back an access the owner took away.
  function loadAis() {
    let raw; try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { return e.code === 'ENOENT' ? { ais: {} } : { ais: {}, broken: true }; }
    try { const j = JSON.parse(raw); if (j && j.ais && typeof j.ais === 'object') return { ais: j.ais }; } catch { /* below */ }
    return { ais: {}, broken: true };
  }
  const saveAis = (ais) => { write(file, { ais }); onChange(); };
  const memPrefix = memoryDir.replace(/\/+$/, '') + '/';
  const inMemory = (rel) => rel.toLowerCase().startsWith(memPrefix.toLowerCase());
  const known = (id) => CHATS.find((c) => c.id === id) || APPS.find((a) => a.id === id) || null;

  function info(id, state = loadAis()) {
    const own = Object.hasOwn(state.ais, id) ? state.ais[id] : null, base = known(id);
    if (!base && !own) return null;
    const access = state.broken ? 'off' : LEVELS.includes(own && own.access) ? own.access : (base && base.start) || 'off';
    return { id, name: (base && base.name) || String(own.name || 'Another app'), access, folders: own && Array.isArray(own.folders) ? own.folders : null, seenAt: (own && own.seenAt) || null, connected: !!(own && own.key), custom: !base };
  }
  /** The folders a memory can hold something from. null: nobody knows, so it is held back from an AI with only some folders. */
  function memoryFrom(d, from) {
    const k = d.rel.toLowerCase();
    if (Object.hasOwn(from, k) && Array.isArray(from[k])) return from[k];
    return (d.frontmatter || {}).saved_by ? null : []; // no saved_by: the owner wrote it here for everyone
  }
  const heldBack = (ai, d, from) => { if (!ai.folders) return false; const l = memoryFrom(d, from); return !l || l.some((f) => !ai.folders.includes(f)); };
  function sees(ai) {
    const from = ai.folders ? read(fromFile, {}) : {};
    return (d) => ai.access !== 'off' && (inMemory(d.rel) ? !heldBack(ai, d, from) : !ai.folders || (ai.folders.includes(topOf(d.rel)) && !ARCHIVE.test(d.rel)));
  }
  /** The folders this AI has read from. One that read notes before this was kept has read nobody knows what. */
  const readBy = (own, id) => (Array.isArray(own.read) ? own.read : read(logFile, []).some((r) => r.ai === id && r.op !== 'save') ? ['(unknown)'] : []);
  /** What an AI has read stays with it: anything it saves later can hold some of it. */
  function hasRead(ai, docs) {
    const from = read(fromFile, {}), state = loadAis(); if (state.broken) return;
    const own = state.ais[ai.id] || {}, had = readBy(own, ai.id), all = new Set(had);
    for (const d of docs) { if (!inMemory(d.rel)) all.add(topOf(d.rel)); else for (const f of memoryFrom(d, from) || ['(unknown)']) all.add(f); }
    if (all.size !== had.length || !Array.isArray(own.read)) saveAis({ ...state.ais, [ai.id]: { ...own, read: [...all] } });
  }

  // Saves are kept longer than the rest: a busy AI must not push one out of reach of Undo.
  function trim(l) {
    let saves = 0, rest = 0;
    return l.slice().reverse().filter((r) => (r.op === 'save' ? ++saves <= KEEP_SAVES : ++rest <= KEEP_LOG)).reverse();
  }
  function log(ai, op, more = {}) {
    const l = read(logFile, []); const list = Array.isArray(l) ? l : [];
    const row = { id: 'l' + crypto.randomBytes(5).toString('hex'), at: now(), ai: ai.id, name: ai.name, op, ...more };
    try { write(logFile, trim([...list, row])); } catch (e) { console.warn('brain history:', e.message); if (op === 'save') row.lost = true; }
    onChange();
    return row;
  }
  const lockedMsg = { ok: false, locked: true, error: 'The notes are locked. Unlock Notes in LimeSauce first.' };
  function gate(id, need = 'read') {
    if (isLocked()) return lockedMsg;
    const ai = info(id);
    if (!ai) return { ok: false, noAccess: true, error: 'This AI is not connected to the notes.' };
    if (ai.access === 'off') return { ok: false, noAccess: true, ai, error: `${ai.name} may not see your notes. Turn it on in Notes, Connect AIs.` };
    if (need === 'write' && ai.access !== 'write') return { ok: false, noAccess: true, ai, error: `${ai.name} may read your notes but not save to the shared memory. You can change that in Notes, Connect AIs.` };
    return { ok: true, ai };
  }
  /** The notes index with only what this AI may see. Built fresh on each call, so a change counts right away. */
  const vaultFor = (id) => ({ getIndex: async () => { const g = gate(id); if (!g.ok) return { docs: [] }; const idx = await vault.getIndex(); return { ...idx, docs: idx.docs.filter(sees(g.ai)) }; } });

  const shortDoc = (d) => ({ note: d.rel, title: d.title, shared_memory: inMemory(d.rel) });
  async function search(id, { words = '', limit = 8 } = {}) {
    const g = gate(id); if (!g.ok) return g;
    const q = String(words).trim().slice(0, 300); if (!q) return { ok: false, error: 'Say what to look for.' };
    const docs = (await vaultFor(id).getIndex()).docs.filter((d) => !isMap(d.rel)), top = Math.min(20, Math.max(1, Number(limit) || 8));
    let hits = rankNotes(docs, q, { topN: top }).map((r) => r.doc);
    // Words the ranking does not know (short ones, other alphabets) are looked up as they are.
    if (!hits.length) { const n = q.toLowerCase(); hits = docs.filter((d) => (d.lower || String(d.content).toLowerCase()).includes(n) || d.rel.toLowerCase().includes(n)).slice(0, top); }
    const first = q.toLowerCase().split(/\s+/);
    const out = hits.map((d) => { const low = d.lower || String(d.content).toLowerCase(); const at = Math.max(0, ...first.map((w) => (w.length > 2 ? low.indexOf(w) : -1))); return { ...shortDoc(d), text: redact(String(d.content).slice(Math.max(0, at - 120), at + 480)).trim() }; });
    hasRead(g.ai, hits);
    log(g.ai, 'search', { what: redact(q).slice(0, 120), count: out.length });
    return { ok: true, results: out };
  }
  async function readNote(id, { note = '' } = {}) {
    const g = gate(id); if (!g.ok) return g;
    const want = String(note).replace(/\\/g, '/').toLowerCase();
    // Looked up in the list it may see, so a made-up path leads nowhere.
    const d = (await vaultFor(id).getIndex()).docs.find((x) => x.rel.toLowerCase() === want);
    if (!d) return { ok: false, error: 'There is no such note, or this AI may not see it. Search first and use the note name from the results.' };
    hasRead(g.ai, [d]);
    log(g.ai, 'read', { what: d.rel, count: 1 });
    const text = redact(d.content);
    return { ok: true, ...shortDoc(d), text: text.slice(0, MAX_READ), ...(text.length > MAX_READ ? { cut: true } : {}) };
  }
  const lastSeen = new Map(); // the memories as they were last looked up
  async function memories(ai = null) {
    const may = ai ? sees(ai) : () => true;
    const l = (await vault.getIndex()).docs.filter((d) => inMemory(d.rel));
    lastSeen.clear(); for (const d of l) lastSeen.set(d.rel, d);
    return l.filter(may).sort((a, b) => b.mtime - a.mtime);
  }
  const bodyOf = (d) => String(d.content).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').replace(/^\s*# .*\r?\n+/, '').trim();
  async function recent(id, { limit = 15 } = {}) {
    const g = gate(id); if (!g.ok) return g;
    const l = (await memories(g.ai)).slice(0, Math.min(40, Math.max(1, Number(limit) || 15)));
    hasRead(g.ai, l);
    log(g.ai, 'read', { what: 'The shared memory', count: l.length });
    return { ok: true, memories: l.map((d) => ({ note: d.rel, title: d.title, saved_by: String((d.frontmatter || {}).saved_by || ''), text: redact(bodyOf(d)).slice(0, 1200) })) };
  }

  let line = Promise.resolve();
  const inLine = (fn) => { const j = line.then(fn); line = j.catch(() => {}); return j; };
  const remember = (id, a = {}) => inLine(() => rememberNow(id, a || {}));
  async function rememberNow(id, { title = '', text = '' }) {
    const g = gate(id, 'write'); if (!g.ok) return g;
    const body = redact(String(text).trim()); let name = redact(String(title)).replace(/[<>:"/\\|?*\x00-\x1f#^[\]]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '').trim().slice(0, 90).trim();
    if (ORDERS.test(name)) name = 'About ' + name.replace(/\.md$/i, '');
    if (!name || !body) return { ok: false, error: 'A memory needs a title and some text.' };
    if (body.length > MAX_TEXT) return { ok: false, error: `That is too long. Keep a memory under ${MAX_TEXT} characters.` };
    const rows = read(logFile, []), hour = (Array.isArray(rows) ? rows : []).filter((r) => r.op === 'save' && !r.archive && r.ai === id && now() - r.at < 3600e3).length;
    if (hour >= SAVES_PER_HOUR) return { ok: false, error: 'This AI saved a lot in the last hour, so it has to wait a little.' };
    const same = (await memories()).find((d) => bodyOf(d) === body);
    if (same) return heldBack(g.ai, same, read(fromFile, {})) ? { ok: true, already: true } : { ok: true, note: same.rel, already: true };
    // Written before the note: a note without it is held back, never shown by mistake.
    const mine = loadAis().ais[id] || {}, source = readBy(mine, id);
    let r = null;
    for (let n = 1; n <= 30; n++) {
      r = await vault.request('POST', '/api/memory/create', { folder: memoryDir, title: n > 1 ? `${name} ${n}` : name, content: body, tags: ['ai-memory'], extra: { saved_by: g.ai.name.replace(/[\r\n:#]/g, ' ') } });
      if (r.ok || !/already exists/i.test(r.error || '')) break;
    }
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || 'It could not be saved.' };
    try { write(fromFile, { ...read(fromFile, {}), [r.rel.toLowerCase()]: source }); } catch (e) { console.warn('brain memory:', e.message); }
    const row = log(g.ai, 'save', { what: r.title, rel: r.rel, hash: hash((await vault.read(r.rel)).content) });
    return { ok: true, note: r.rel, id: row.id };
  }

  /** Owner only. The note goes to the backups folder, and only when it is still exactly what the AI wrote. */
  const undo = (rowId) => inLine(async () => {
    if (isLocked()) return lockedMsg;
    const list = read(logFile, []), row = (Array.isArray(list) ? list : []).find((r) => r.id === rowId && r.op === 'save');
    if (!row || row.undone) return { ok: false, error: 'There is nothing to undo here.' };
    if (!row.rel || !inMemory(row.rel)) return { ok: false, error: 'That note is not in the shared memory.' };
    const g = vault.guard.check(row.rel, { actor: 'agent', op: 'remove' }); if (!g.ok) return { ok: false, error: g.error };
    let note = null; try { note = await vault.read(row.rel); } catch (e) { if (e.code !== 'ENOENT') return { ok: false, error: e.message }; }
    if (note && hash(note.content) !== row.hash) return { ok: false, error: 'This note was changed after it was saved, so it was left alone. You can delete it in Obsidian.' };
    if (note) {
      const dir = path.join(vault.root, '.command-center-backups'); fs.mkdirSync(dir, { recursive: true });
      if (fs.lstatSync(dir).isSymbolicLink()) return { ok: false, error: 'The backups folder is a link, so nothing was removed.' };
      const full = path.join(vault.root, ...row.rel.split('/'));
      fs.copyFileSync(full, path.join(dir, `${now()}-${crypto.randomUUID()}.md.bak`)); fs.unlinkSync(full); vault.invalidate();
    }
    // Read again: an AI can have read or saved something since.
    const fresh = read(logFile, []); write(logFile, (Array.isArray(fresh) ? fresh : list).map((r) => (r.id === rowId ? { ...r, undone: now() } : r))); onChange();
    return { ok: true };
  });

  /** Owner only: this memory may be seen by every AI that is on. */
  async function share(rel) {
    if (isLocked()) return lockedMsg;
    const d = (await memories()).find((x) => x.rel === String(rel)); if (!d) return { ok: false, error: 'That memory is not there any more.' };
    write(fromFile, { ...read(fromFile, {}), [d.rel.toLowerCase()]: [] }); onChange();
    return { ok: true };
  }

  function setAccess(id, { access, folders } = {}) {
    const state = loadAis();
    if (!info(id, state)) return { ok: false, error: 'That AI is not on the list.' };
    if (access !== undefined && !LEVELS.includes(access)) return { ok: false, error: 'Pick Off, Read, or Read and save.' };
    if (folders !== undefined && folders !== null && !(Array.isArray(folders) && folders.length <= 200 && folders.every((f) => typeof f === 'string' && f.length < 200))) return { ok: false, error: 'Those folders could not be read.' };
    const cur = { ...(state.ais[id] || {}) };
    if (access !== undefined) cur.access = access;
    if (folders !== undefined) cur.folders = folders;
    // After a list that could not be read, only what the owner sets now is on.
    const off = state.broken ? Object.fromEntries(CHATS.map((c) => [c.id, { access: 'off', read: ['(unknown)'] }])) : {};
    saveAis({ ...off, ...state.ais, [id]: { ...(off[id] || {}), ...cur } });
    return { ok: true, ai: info(id) };
  }

  /** A new key for an app. The key is given back once; only its hash stays. The app may read until the owner says otherwise. */
  function issueKey(id, name = '') {
    const state = loadAis(); let ai = id;
    if (!ai) {
      const label = String(name).replace(/[\x00-\x1f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
      if (!label) return { ok: false, error: 'Give the app a name.' };
      if (Object.keys(state.ais).length >= 40) return { ok: false, error: 'That is a lot of apps. Remove one first.' };
      ai = 'app-' + crypto.randomBytes(4).toString('hex'); state.ais[ai] = { name: label };
    } else if (!APPS.some((a) => a.id === ai) && !(info(ai, state) || {}).custom) return { ok: false, error: 'That app is not on the list.' };
    const key = crypto.randomBytes(24).toString('base64url'), old = state.ais[ai] || {};
    saveAis({ ...state.ais, [ai]: { ...old, access: LEVELS.includes(old.access) && old.access !== 'off' ? old.access : 'read', key: hash(key) } });
    return { ok: true, id: ai, key, was: id ? state.ais[id] || null : null };
  }
  /** Puts an app back the way it was, when its settings could not be written. */
  function putBack(id, was) { const { [id]: _now, ...rest } = loadAis().ais; saveAis(was ? { ...rest, [id]: was } : rest); }
  function dropApp(id) {
    const state = loadAis(), ai = info(id, state);
    if (!ai || CHATS.some((c) => c.id === id)) return { ok: false, error: 'That app is not on the list.' };
    const { [id]: _gone, ...rest } = state.ais; saveAis(rest);
    return { ok: true };
  }

  /** The way in for other apps: { key, op, args }. */
  const OUT = { search, read: readNote, recent, remember, status: async (id) => { const g = gate(id); return g.ok ? { ok: true, may: g.ai.access === 'write' ? 'read and save' : 'read', folders: g.ai.folders || 'all' } : g; } };
  async function outside({ key = '', op = '', args = {} } = {}) {
    const state = loadAis(), h = Buffer.from(hash(key));
    const id = String(key).length > 20 ? Object.keys(state.ais).find((k) => { const mine = Buffer.from(String(state.ais[k].key || '')); return mine.length === h.length && crypto.timingSafeEqual(mine, h); }) : null;
    if (!id) return { ok: false, error: 'LimeSauce does not know this app. Connect it again in Notes, Connect AIs.' };
    if (!Object.hasOwn(OUT, op)) return { ok: false, error: 'Unknown call.' };
    if (now() - (state.ais[id].seenAt || 0) > 60e3) saveAis({ ...state.ais, [id]: { ...state.ais[id], seenAt: now() } });
    return OUT[op](id, args && typeof args === 'object' ? args : {});
  }

  /** The shared memory for one question: what fits it first, then the newest. */
  async function recall(id, q) {
    const g = gate(id); if (!g.ok) return { text: '', sources: [] };
    let all; try { all = await memories(g.ai); } catch { return { text: '', sources: [] }; } // no notes folder yet: the chat still answers
    const pick = [...new Set([...rankNotes(all, q, { topN: 4 }).map((r) => r.doc), ...all.slice(0, 4)])];
    return { text: pick.map((d) => `SOURCE: ${d.rel}\n${redact(bodyOf(d)).slice(0, 500)}`).join('\n\n'), sources: pick.map((d) => d.rel) };
  }

  /** A source named by a chat. A memory needs its note to know where it came from; without it nobody knows. */
  const byRel = (rel) => lastSeen.get(rel) || ({ rel, frontmatter: { saved_by: '?' } });
  /** For a chat inside LimeSauce: what it may read, and whether its REMEMBER lines are kept. */
  function forChat(id) {
    const g = gate(id); if (!g.ok) return g;
    const mine = vaultFor(id);
    return { ok: true, vault: mine, own: { getIndex: async () => { const i = await mine.getIndex(); return { ...i, docs: i.docs.filter((d) => !inMemory(d.rel)) }; } }, recall: (q) => recall(id, q),
      memoryDir: memPrefix, save: g.ai.access === 'write', wrote: (rel) => log(g.ai, 'save', { what: noteName(rel), rel, archive: true }), limited: !!g.ai.folders, key: JSON.stringify(g.ai.folders),
      used: (sources) => { const l = (sources || []).filter((s) => /\.md$/i.test(s)); if (l.length) hasRead(g.ai, l.map((rel) => byRel(rel))); if (l.length) log(g.ai, 'read', { what: l.slice(0, 3).map(noteName).join(', ') + (l.length > 3 ? ` and ${l.length - 3} more` : ''), count: l.length }); } };
  }

  /** The page: the newest lines, and the newest saves even when many lines came after them. */
  const shown = (l) => { const keep = new Set([...l.slice(-80), ...l.filter((r) => r.op === 'save' && !r.undone && !r.archive).slice(-60)]); return l.filter((r) => keep.has(r)); };
  async function state() {
    const s = loadAis(); let docs = [], error = '';
    try { docs = (await vault.getIndex()).docs; } catch { error = 'No notes folder was found.'; }
    const counts = {}; for (const d of docs) if (!inMemory(d.rel) && !isMap(d.rel)) counts[topOf(d.rel)] = (counts[topOf(d.rel)] || 0) + 1;
    const l = read(logFile, []), from = read(fromFile, {});
    const limited = [...CHATS.map((c) => c.id), ...APPS.map((a) => a.id), ...Object.keys(s.ais).filter((k) => !known(k))].map((k) => info(k, s)).filter((a) => a.access !== 'off' && a.folders);
    return { ok: true, error, broken: !!s.broken, writable: vault.guard.check(memPrefix + 'x.md', { actor: 'agent', op: 'create' }).ok, memoryDir: memPrefix.slice(0, -1),
      chats: CHATS.map((c) => ({ ...info(c.id, s), online: c.online })), apps: [...APPS.map((a) => info(a.id, s)), ...Object.keys(s.ais).filter((k) => !known(k)).map((k) => info(k, s))],
      folders: Object.entries(counts).map(([name, notes]) => ({ name, notes })).sort((a, b) => a.name.localeCompare(b.name)),
      memories: docs.filter((d) => inMemory(d.rel)).sort((a, b) => b.mtime - a.mtime).slice(0, 60).map((d) => ({ rel: d.rel, title: d.title, by: String((d.frontmatter || {}).saved_by || ''), at: d.mtime * 1000, text: bodyOf(d).slice(0, 280), hiddenFrom: limited.filter((a) => heldBack(a, d, from)).map((a) => a.name) })),
      log: shown(Array.isArray(l) ? l : []).reverse().map(({ hash: _h, ...r }) => r) };
  }
  return { gate, forChat, vaultFor, search, read: readNote, recent, remember, undo, share, setAccess, issueKey, putBack, dropApp, outside, state, info, memoryDir: memPrefix };
}

/**
 * The page's one channel. Everything but the list of keys and the connect buttons is the hub itself.
 * keys: { set(who, key), drop(who) }, ready(): { chatgpt, claude, gemini, local } true when that AI can answer.
 */
function registerBrainHub({ ipcMain, hub, connector, ready, keys, isLocked, lockedReply }) {
  const one = async (fn) => { try { return await fn(); } catch (e) { return { ok: false, error: String((e && e.message) || e).slice(0, 400) }; } };
  async function connect(id) {
    const k = hub.issueKey(id); if (!k.ok) return k;
    try { await connector.add(id, k.key); } catch (e) { hub.putBack(id, k.was); throw e; }
    return { ok: true };
  }
  const OPS = {
    state: async () => {
      const s = await hub.state(), on = await ready(), own = keys.has();
      return { ...s, chats: s.chats.map((c) => ({ ...c, ready: !!on[c.id], ownKey: !!own[c.id] })), apps: s.apps.map((a) => (a.custom ? { ...a, found: true } : { ...a, found: connector.found(a.id), connected: a.connected && connector.has(a.id) })) };
    },
    access: (a) => hub.setAccess(String(a.id), { access: a.access, folders: a.folders }),
    undo: (a) => hub.undo(String(a.id)),
    share: (a) => hub.share(String(a.rel)),
    connect: (a) => connect(String(a.id)),
    // Its key stops working first, so it is out even when its settings file cannot be changed.
    disconnect: async (a) => { const r = hub.dropApp(String(a.id)); if (!r.ok) return r; try { await connector.remove(String(a.id)); } catch (e) { return { ok: true, note: 'It has no access any more. Its settings still list LimeSauce: ' + e.message }; } return r; },
    'add-app': (a) => { const k = hub.issueKey(a.id ? String(a.id) : '', String(a.name || '')); return k.ok ? { ok: true, id: k.id, text: connector.words(k.key) } : k; },
    'set-key': (a) => keys.set(String(a.id), a.key),
    'drop-key': (a) => keys.drop(String(a.id)),
  };
  ipcMain.handle('cc:brainhub', (_e, op, a) => { if (isLocked()) return lockedReply(); return Object.hasOwn(OPS, op) ? one(() => OPS[op](a && typeof a === 'object' ? a : {})) : { ok: false, error: 'Unknown action.' }; });
}

const SAVE_RULE = 'You share one memory with the owner\'s other AIs. If this conversation gave you a lasting fact or decision they should know too, end your answer with a line like this, at most three, and only for things the owner said or decided:\nREMEMBER: short title | one or two plain sentences\nMost answers need none. Never put passwords or keys in it.';

module.exports = { createBrainHub, registerBrainHub, takeSaves, SAVE_RULE, CHATS, APPS, TOP };
