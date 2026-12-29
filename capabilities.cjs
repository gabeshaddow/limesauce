// capabilities: one registry of what Mission Control can do (DIRECTIVE-NEXT-EVOLUTION Phase 2.3).
//
// - The list is data: config/capabilities.json (the renderer imports the same file for the Home chat
//   buttons and the command palette, so there is one source).
// - Each capability has typed inputs and one output type; invoke() checks inputs before anything runs.
// - Approval rules live HERE and nowhere else: a capability whose effects include publish, upload,
//   spend or message only runs with a one-time approval minted by the owner's click (approve()), bound to
//   the exact capability and arguments, valid once, for 10 minutes. Agents, recipes, the Home chat
//   and crons can never mint one (approve() refuses any caller except 'click').
// - When anyone but a click asks for a gated capability, onNeedsApproval turns the request into an item in
//   Needs me (the event bus) and the call answers 'waiting for the owner'. It never runs.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const FILE = path.join(__dirname, 'config', 'capabilities.json');
const GATED = ['publish', 'upload', 'spend', 'message'];
const EFFECTS = new Set(['local', 'gpu', 'llm', ...GATED]);
const TYPES = new Set(['text', 'url', 'file', 'video', 'audio', 'image', 'number', 'boolean', 'object', 'seconds', 'scene', 'artist', 'style', 'captions', 'accounts', 'drafts', 'recipe', 'page', 'asset']);
const CALLERS = new Set(['click', 'chat', 'palette', 'recipe', 'agent', 'cron', 'mcp']);
const TOKEN_MS = 10 * 60 * 1000;

function load(file = FILE) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const errors = validateList(raw);
  if (errors.length) throw new Error('capabilities.json: ' + errors.join('; '));
  return raw;
}

function validateList(raw) {
  const errors = [];
  const ids = new Set();
  const kinds = new Set();
  for (const c of (raw && raw.capabilities) || []) {
    if (!c.id || !/^[a-z]+\.[a-zA-Z]+$/.test(c.id)) errors.push(`bad id ${c.id}`);
    if (ids.has(c.id)) errors.push(`duplicate ${c.id}`); ids.add(c.id);
    if (!c.label || !c.says) errors.push(`${c.id} needs label and says`);
    for (const e of c.effects || []) if (!EFFECTS.has(e)) errors.push(`${c.id} unknown effect ${e}`);
    for (const i of c.inputs || []) for (const t of String(i.type).split('|')) if (!TYPES.has(t)) errors.push(`${c.id}.${i.name} unknown type ${t}`);
    if (c.page && raw.pages && !raw.pages[c.page]) errors.push(`${c.id} unknown page ${c.page}`);
    if (c.chat) { if (kinds.has(c.chat.kind)) errors.push(`chat kind ${c.chat.kind} twice`); kinds.add(c.chat.kind); }
    if (c.chat && gated(c)) errors.push(`${c.id} is gated and cannot be a chat button`);
    if (c.uses !== undefined && !(c.uses && ['skills', 'repos'].every((k) => Array.isArray(c.uses[k]) && c.uses[k].every((x) => typeof x === 'string' && x)))) errors.push(`${c.id}.uses needs skills and repos lists`);
  }
  if (!ids.size) errors.push('no capabilities');
  return errors;
}

const gated = (cap) => (cap.effects || []).some((e) => GATED.includes(e));

function checkValue(type, v) {
  const types = String(type).split('|');
  return types.some((t) => {
    if (t === 'number' || t === 'seconds') return typeof v === 'number' && Number.isFinite(v);
    if (t === 'boolean') return typeof v === 'boolean';
    if (t === 'object') return v && typeof v === 'object' && !Array.isArray(v);
    if (t === 'accounts' || t === 'drafts') return Array.isArray(v) && v.every((x) => typeof x === 'string' || (x && typeof x === 'object'));
    if (t === 'url') return typeof v === 'string' && /^https?:\/\/\S+$/i.test(v);
    if (t === 'asset') return typeof v === 'string' && v.length > 0;
    if (['file', 'video', 'audio', 'image'].includes(t)) return typeof v === 'string' && v.length > 0 && !/^https?:/i.test(v);
    return typeof v === 'string' && v.trim().length > 0;
  });
}

/** Errors for args against a capability's inputs ([] = fine). Unknown argument names are refused too. */
function checkInputs(cap, args = {}) {
  const errs = [];
  const names = new Set((cap.inputs || []).map((i) => i.name));
  for (const k of Object.keys(args || {})) if (!names.has(k)) errs.push(`${k} is not an input of ${cap.label}`);
  for (const i of cap.inputs || []) {
    const v = args ? args[i.name] : undefined;
    if (v === undefined || v === null || v === '') { if (i.required) errs.push(`${i.name} is needed`); continue; }
    if (!checkValue(i.type, v)) errs.push(`${i.name} should be ${String(i.type).replace('|', ' or ')}`);
  }
  return errs;
}

// Every value counts, however deep: an approval for one text must never fit another text.
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const argsKey = (id, args) => crypto.createHash('sha256').update(id + '\n' + JSON.stringify(sorted(args || {}))).digest('hex');

function createRegistry({ data = null, file = FILE, now = () => Date.now(), audit = () => {}, onNeedsApproval = null } = {}) {
  const raw = data || load(file);
  const errors = validateList(raw);
  if (errors.length) throw new Error('capabilities: ' + errors.join('; '));
  const caps = new Map(raw.capabilities.map((c) => [c.id, c]));
  const handlers = new Map();
  const tokens = new Map(); // token -> {id, key, at}
  let needsFn = onNeedsApproval;

  const pub = (c) => ({ id: c.id, label: c.label, says: c.says, page: c.page || null, inputs: c.inputs || [], output: c.output, effects: c.effects || [], needsApproval: gated(c), runnable: handlers.has(c.id), bridge: c.bridge || null, chat: c.chat || null, palette: c.palette || null });

  function register(id, fn) {
    if (!caps.has(id)) throw new Error('Unknown capability ' + id);
    handlers.set(id, fn);
  }

  /** Only a click in the app may approve. Bound to the exact args, one use, 10 minutes. */
  function approve(id, args = {}, { caller = 'click' } = {}) {
    const cap = caps.get(id);
    if (!cap) return { ok: false, error: 'Unknown capability.' };
    if (caller !== 'click') { audit({ id, caller, refused: 'approve-not-click' }); return { ok: false, error: 'Only you can approve this, with a click in LimeSauce.' }; }
    if (!gated(cap)) return { ok: true, token: null, note: 'No approval needed.' };
    const errs = checkInputs(cap, args); if (errs.length) return { ok: false, error: errs.join('; ') };
    const token = crypto.randomBytes(18).toString('hex');
    tokens.set(token, { id, key: argsKey(id, args), at: now() });
    audit({ id, caller, approved: true });
    return { ok: true, token };
  }

  /** Can this call go ahead? Spends the token when it does. */
  function authorize(id, args = {}, { caller = 'click', token = null, who = null } = {}) {
    const cap = caps.get(id);
    if (!cap) return { ok: false, error: 'Unknown capability.' };
    if (!CALLERS.has(caller)) return { ok: false, error: 'Unknown caller.' };
    const errs = checkInputs(cap, args); if (errs.length) return { ok: false, error: errs.join('; ') };
    if (!gated(cap)) return { ok: true };
    const t = token && tokens.get(token);
    if (!t || t.id !== id || t.key !== argsKey(id, args) || now() - t.at > TOKEN_MS) {
      audit({ id, caller, refused: 'needs-approval' });
      const out = { ok: false, needsApproval: true, error: `${cap.label} needs your OK first. Nothing was ${verb(cap)}.` };
      // Anyone but a click (agent, MCP, chat, cron, recipe) leaves a request in Needs me instead.
      if (caller !== 'click' && needsFn) {
        try { const q = needsFn({ id, label: cap.label, page: cap.page || null, effects: cap.effects || [], args, caller, who, verb: verb(cap) }); if (q) { out.queued = true; out.offerId = q.id || null; out.error = `${cap.label} needs your OK. It is in Activity, Waiting for you; nothing was ${verb(cap)}.`; } } catch { /* the refusal stands either way */ }
      }
      return out;
    }
    tokens.delete(token);
    return { ok: true };
  }

  async function invoke(id, args = {}, opts = {}) {
    const a = authorize(id, args, opts);
    if (!a.ok) return a;
    const fn = handlers.get(id);
    if (!fn) return { ok: false, error: `${caps.get(id).label} runs from its page for now.`, page: caps.get(id).page || null };
    try { return await fn(args, { caller: opts.caller || 'click' }); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  }

  return {
    list: () => [...caps.values()].map(pub),
    get: (id) => (caps.has(id) ? pub(caps.get(id)) : null),
    pages: () => ({ ...(raw.pages || {}) }),
    register, approve, authorize, invoke, setOnNeedsApproval: (fn) => { needsFn = fn; }, checkInputs: (id, args) => (caps.has(id) ? checkInputs(caps.get(id), args) : ['Unknown capability.']),
    actionRule: () => actionRule(raw),
  };
}

function verb(cap) {
  const e = cap.effects || [];
  if (e.includes('spend')) return 'spent';
  if (e.includes('upload')) return 'uploaded';
  if (e.includes('message')) return 'sent';
  return 'posted';
}

/** The line in the Home chat system prompt that lists button kinds, built from the registry. */
function actionRule(raw = load()) {
  const kinds = raw.capabilities.filter((c) => c.chat).map((c) => c.chat.kind === 'page'
    ? `page (value = one of ${Object.keys(raw.pages || {}).join(', ')})`
    : `${c.chat.kind} (value = ${c.chat.value})`);
  return 'Kinds: ' + kinds.join(', ') + '.';
}

module.exports = { createRegistry, load, validateList, checkInputs, actionRule, gated, verb, GATED, FILE };
