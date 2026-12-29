'use strict';
// Brain chat orchestration: mode config, one shared context pack, and the
// provider fan-out (local Qwen, Claude, ChatGPT, Gemini, or Qwen and Claude side by side for Compare). Each AI only gets the
// notes the owner lets it see (brain-hub.cjs), so two AIs can get two different packs. Every cloud call
// goes through the provider budget guard first. All IO is injected so the
// whole flow is unit-testable with stubs; main.js only wires real functions in.
const fs = require('node:fs');
const path = require('node:path');

const MODES_FILE = path.join(__dirname, 'config', 'brain-modes.json');
const { takeSaves, SAVE_RULE } = require('./brain-hub.cjs');
const PROVIDERS = ['qwen', 'claude', 'chatgpt', 'gemini'];
// Compare stays the local model next to Claude.
const COMPARE = ['qwen', 'claude'];

/** Read config/brain-modes.json fresh on every call so edits apply without a restart. */
function loadModes(file = MODES_FILE) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (err) { return { ok: false, error: 'Cannot read brain modes: ' + String(err.message || err), shared: '', modes: [] }; }
  const modes = (Array.isArray(raw.modes) ? raw.modes : [])
    .filter(m => m && typeof m.id === 'string' && /^[a-z][a-z0-9-]{1,30}$/.test(m.id) && typeof m.system === 'string' && m.system.trim())
    .map(m => ({ id: m.id, label: String(m.label || m.id), hint: String(m.hint || ''), hidden: m.hidden === true, system: m.system, context: m.context && typeof m.context === 'object' ? m.context : {} }));
  if (!modes.length) return { ok: false, error: 'No valid modes in ' + path.basename(file), shared: '', modes: [] };
  let shared = typeof raw.shared === 'string' ? raw.shared : '';
  // Button kinds for ACTION lines come from the capability registry (config/capabilities.json).
  if (shared.includes('{ACTION_KINDS}')) { let rule = ''; try { rule = require('./capabilities.cjs').actionRule(); } catch { rule = 'Kinds: page (value = clips).'; } shared = shared.replace('{ACTION_KINDS}', rule); }
  const who = ownerName();
  const fill = (t) => t.split('{OWNER}').join(who);
  // {business}, {people}, ...: the person's own folder names (vault-layout.cjs)
  const V = require('./vault-layout.cjs');
  return { ok: true, shared: fill(shared), modes: modes.map(m => ({ ...m, system: V.fill(fill(m.system)), context: { ...m.context, ...(Array.isArray(m.context.boostFolders) ? { boostFolders: m.context.boostFolders.map((f) => V.fill(f)) } : {}) } })) };
}

/** The name prompts use for the person this copy belongs to (Settings > Profile), else 'the user'. */
function ownerName() {
  try { return require('./owner-core.cjs').owner().name || 'the user'; } catch { return 'the user'; }
}

function systemPrompt(modesCfg, mode, pack, saves = false) {
  return [modesCfg.shared, mode.system, saves ? SAVE_RULE : '', 'CONTEXT PACK (' + pack.tokens + ' tokens, ' + pack.chunks.length + ' chunks):\n\n' + pack.text].filter(Boolean).join('\n\n');
}

function cleanConversation(messages) {
  return (Array.isArray(messages) ? messages : [])
    .filter(m => m && ['user', 'assistant'].includes(m.role) && typeof m.content === 'string' && m.content.trim())
    .slice(-10)
    .map(m => ({ role: m.role, content: m.content.slice(0, 8000) }));
}

/**
 * deps: {
 *   gatherContext({message, modeConfig, access}) -> pack
 *   access?(provider) -> brain-hub forChat() (what this AI may read and save); left out: everything, saves nothing
 *   remember?(provider, {title, text}) -> {ok, note}
 *   geminiReady?(), chatGemini?(messages, {system, maxTokens})
 *   guard(provider) -> {allowed, error}      (providerBudgetGuard bound to the budgets reader)
 *   claudeKeyPresent() -> boolean
 *   chatClaude(messages, {system, maxTokens}) -> {ok, content, error, providerModel}
 *   chatLocal(messages, {system, maxTokens}) -> {ok, content, error, providerModel}
 *   chatgptReady?() -> boolean               (the owner's ChatGPT sign-in in Hermes is there)
 *   chatChatgpt?(messages, {system}) -> {ok, content, error}
 *   isLocked() -> boolean, lockedReply() -> object
 *   modesFile?: path
 * }
 */
function createBrainChat(deps) {
  const { gatherContext, guard, claudeKeyPresent, chatClaude, chatLocal, chatgptReady, chatChatgpt, geminiReady, chatGemini, isLocked, lockedReply } = deps;
  const accessOf = (p) => (deps.access ? deps.access(p) : { ok: true, key: 'all' });

  async function askOne(provider, convo, system, maxTokens, hooks = {}) {
    const t0 = Date.now();
    if (provider === 'claude') {
      if (!claudeKeyPresent()) return { provider, ok: false, needsKey: true, error: 'No Anthropic key found. Add ANTHROPIC_API_KEY to use Claude. Nothing was sent.' };
      // Budget guard in front of every cloud call, before any upstream request.
      const admission = await guard('claude');
      if (!admission || !admission.allowed) return { provider, ok: false, blocked: true, error: (admission && admission.error) || 'Cloud chat refused by the budget guard. Nothing was sent.' };
      const r = await chatClaude(convo, { system, maxTokens });
      return { provider, ok: !!r.ok, content: r.content || '', error: r.ok ? undefined : r.error, needsKey: r.needsKey, providerModel: r.providerModel, ms: Date.now() - t0 };
    }
    if (provider === 'chatgpt') {
      if (!chatChatgpt || !chatgptReady || !chatgptReady()) return { provider, ok: false, needsKey: true, error: 'ChatGPT is not set up on this PC. Sign in to it in Hermes, or add your own OpenAI key in Notes, Connect AIs. Nothing was sent.' };
      const admission = await guard('chatgpt');
      if (!admission || !admission.allowed) return { provider, ok: false, blocked: true, error: (admission && admission.error) || 'Cloud chat refused by the budget guard. Nothing was sent.' };
      const r = await chatChatgpt(convo, { system, maxTokens });
      return { provider, ok: !!r.ok, content: r.content || '', error: r.ok ? undefined : r.error, providerModel: r.providerModel, ms: Date.now() - t0 };
    }
    if (provider === 'gemini') {
      if (!chatGemini || !geminiReady || !geminiReady()) return { provider, ok: false, needsKey: true, error: 'Gemini has no key yet. Add your own Google key in Notes, Connect AIs. Nothing was sent.' };
      const admission = await guard('gemini');
      if (!admission || !admission.allowed) return { provider, ok: false, blocked: true, error: (admission && admission.error) || 'Cloud chat refused by the budget guard. Nothing was sent.' };
      const r = await chatGemini(convo, { system, maxTokens });
      return { provider, ok: !!r.ok, content: r.content || '', error: r.ok ? undefined : r.error, needsKey: r.needsKey, providerModel: r.providerModel, ms: Date.now() - t0 };
    }
    const r = await chatLocal(convo, { system, maxTokens, onDelta: hooks.onDelta, signal: hooks.signal });
    return { provider: 'qwen', ok: !!r.ok, content: r.content || '', error: r.ok ? undefined : r.error, stopped: r.stopped || undefined, providerModel: r.providerModel, ms: Date.now() - t0, firstTokenMs: r.firstTokenMs };
  }

  /** hooks: {onDelta(piece, soFar), onStatus(status), signal} - streaming and Stop for the local model. */
  async function chat(payload = {}, hooks = {}) {
    if (isLocked()) return { ...lockedReply(), locked: true };
    const modesCfg = loadModes(deps.modesFile);
    if (!modesCfg.ok) return { ok: false, error: modesCfg.error };
    const mode = modesCfg.modes.find(m => m.id === payload.mode) || modesCfg.modes[0];
    const convo = cleanConversation(payload.messages);
    const lastUser = [...convo].reverse().find(m => m.role === 'user');
    if (!lastUser) return { ok: false, error: 'Type a message first.' };
    const providers = payload.provider === 'compare' ? COMPARE : [PROVIDERS.includes(payload.provider) ? payload.provider : 'qwen'];
    // One pack for every AI that may see the same notes.
    const may = Object.fromEntries(providers.map((p) => [p, accessOf(p)])), packs = new Map();
    for (const p of providers) if (may[p].ok && !packs.has(may[p].key)) packs.set(may[p].key, await gatherContext({ message: lastUser.content, modeConfig: mode, access: may[p] }));
    const pack = packs.size ? [...packs.values()][0] : null;
    if (hooks.onStatus && pack) hooks.onStatus({ state: 'context', tokens: pack.tokens, notes: (pack.sources || []).length });
    async function answer(p) {
      const a = may[p]; if (!a.ok) return { provider: p, ok: false, noAccess: true, error: a.error };
      const mine = packs.get(a.key);
      // Older answers can hold notes this AI may not see, so an AI with only some folders gets its own answers back and no others.
      const seen = a.limited ? cleanConversation((payload.messages || []).filter((m, i, l) => i === l.length - 1 || (m && m.by === p))) : convo;
      const r = await askOne(p, seen, systemPrompt(modesCfg, mode, mine, !!a.save), maxTokens, p === 'qwen' ? hooks : {});
      if (a.used && !r.needsKey && !r.blocked) a.used(mine.sources);
      if (!r.ok || r.stopped || !a.save || !deps.remember) return r;
      const t = takeSaves(r.content), saved = [];
      for (const s of t.saves) { const k = await deps.remember(p, s).catch(() => null); if (k && k.ok && !k.already) saved.push({ title: s.title, note: k.note }); }
      return { ...r, content: t.text || (saved.length ? 'Saved to the shared memory.' : r.content), ...(saved.length ? { saved } : {}) };
    }
    const maxTokens = Math.min(Math.max(Number(payload.maxTokens) || 2000, 64), 4096);
    const answers = await Promise.all(providers.map(p => answer(p).catch(err => ({ provider: p, ok: false, error: String((err && err.message) || err) }))));
    return {
      ok: answers.some(a => a.ok),
      mode: mode.id,
      answers,
      context: pack ? { tokens: pack.tokens, budget: pack.budget, sources: pack.sources, chunks: pack.chunks.map(c => ({ id: c.id, label: c.label, path: c.path, paths: c.paths, tokens: c.tokens, trimmed: c.trimmed })), dropped: pack.dropped } : undefined,
      error: answers.every(a => !a.ok) ? answers.map(a => a.provider + ': ' + a.error).join(' | ') : undefined,
    };
  }

  function modes() {
    const m = loadModes(deps.modesFile);
    return { ok: m.ok, error: m.error, modes: m.modes.filter(x => !x.hidden).map(x => ({ id: x.id, label: x.label, hint: x.hint })) };
  }

  return { chat, modes };
}

module.exports = { createBrainChat, loadModes, systemPrompt, cleanConversation, MODES_FILE };
