'use strict';
// The one choice of chat model (the picker beside Search). Every chat and every tool that writes words follows
// it. A model on this PC, ChatGPT on the owner's sign-in, or Claude on the owner's key. Tools that only ever
// run on this PC (captions, titles, ideas) use the last local model that was picked. Picture, video and music
// models are not chosen here.
const fs = require('node:fs');
const path = require('node:path');
const { bestToGet, bestHere, rankOf } = require('./model-rank.cjs');

const DEFAULT_LOCAL = 'hf.co/dealignai/Qwen4-35B-A3B-UNCENSORED-GGUF:Q4_K_M';
const CLAUDE = [{ model: 'claude-opus-5-6', label: 'Claude Opus 5.6' }, { model: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6' }, { model: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' }];
const CHATGPT = ['gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-luna'];
const ID = /^(local|chatgpt|claude|gemini):([\w./:@-]{1,160})$/;
const parse = (id) => { const m = ID.exec(String(id || '')); return m ? { kind: m[1], model: m[2] } : null; };

/** A model file's name in words a person can read. */
function localLabel(name) {
  const base = String(name).split('/').pop();
  const [n, tag] = base.split(':');
  const clean = n.replace(/-GGUF$/i, '').replace(/[-_]?UNCENSORED/i, '').replace(/[-_]+/g, ' ').trim();
  const nice = (/^gemma(\d)/i.test(clean) ? clean.replace(/^gemma/i, 'Gemma ') : clean).replace(/^gpt oss/i, 'GPT OSS').replace(/(^| )([a-z])/g, (_m, a, b) => a + b.toUpperCase());
  return nice + (tag && tag !== 'latest' && !/^i?q\d|\.gguf$/i.test(tag) ? ' ' + tag.toUpperCase() : '');
}
const geminiLabel = (m) => m.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
const gptLabel = (m) => 'GPT ' + m.replace(/^gpt-/, '').split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');

function createChatModels({ file, hermesHome = '', ollama = require('./ollama.cjs').createOllama(), ollamaInstalled = () => false, codexReady = () => false, claudeKey = () => false, claudeSignIn = () => false, openaiKey = () => false, geminiKey = () => false, cloud = { models: (w) => (w === 'gemini' ? ['gemini-3.8-flash'] : CHATGPT), refresh: async () => ({ ok: true }) }, pc = async () => null }) {
  let state = null; const subs = new Set();
  function read() {
    if (state) return state;
    let j = {}; try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first run */ }
    const ok = (k, d) => { const p = parse(k + ':' + (j[k] || '')); return p ? p.model : d; };
    state = { chosen: !!parse(j.active), active: parse(j.active) ? j.active : null, local: ok('local', DEFAULT_LOCAL), chatgpt: ok('chatgpt', CHATGPT[0]), gemini: ok('gemini', 'gemini-3.8-flash'), claude: CLAUDE.some((c) => c.model === j.claude) ? j.claude : CLAUDE[0].model };
    if (!state.active) state.active = 'local:' + state.local;
    return state;
  }
  /** The models this ChatGPT account can use (Hermes keeps that list), else a short safe list. */
  function gptModels() {
    if (!codexReady() && openaiKey()) return cloud.models('openai');
    let live = []; try { live = JSON.parse(fs.readFileSync(path.join(hermesHome, 'provider_models_cache.json'), 'utf8'))['openai-codex'].models || []; } catch { /* no list yet */ }
    live = live.filter((m) => typeof m === 'string' && /^gpt-[\w.-]+$/.test(m) && !/-\d+k$/.test(m));
    return live.length ? live : CHATGPT;
  }
  /**
   * The model that would answer right now, looked up fresh: get() plus ready. With nothing picked yet, or a picked local
   * model that was deleted, it is the best one on this PC, then any one on it. Never an online one: that is the person's own pick.
   * missing: 'none' = no local model here (or Ollama is not running), so the top bar offers Set up chat and names nothing.
   */
  async function now() {
    const s = read(), p = parse(s.active);
    if (p.kind === 'chatgpt') return codexReady() || openaiKey() ? { ...get(), ready: true } : none('signin');
    if (p.kind === 'gemini') return geminiKey() ? { ...get(), ready: true } : none('signin');
    if (p.kind === 'claude') return claudeKey() || claudeSignIn() ? { ...get(), ready: true } : none('signin');
    const here = await Promise.resolve(ollama.models()).catch(() => null);
    if (!here || !here.length) return none(here ? 'none' : 'off');
    if (!s.chosen || !here.some((m) => m.name === p.model)) {
      const me = await Promise.resolve(pc()).catch(() => null);
      const name = here.some((m) => m.name === s.local) ? s.local : (me && bestHere(here, me)) || here[0].name;
      state = { ...s, active: 'local:' + name, local: name };
    }
    return { ...get(), ready: true };
  }
  const none = (missing) => ({ ...get(), label: '', ready: false, missing });
  const get = () => { const s = read(), p = parse(s.active); return { id: s.active, ...p, label: p.kind === 'local' ? localLabel(p.model) : p.kind === 'claude' ? (CLAUDE.find((c) => c.model === p.model) || { label: p.model }).label : p.kind === 'gemini' ? geminiLabel(p.model) : gptLabel(p.model), online: p.kind !== 'local' }; };
  async function set(id) {
    const p = parse(id);
    if (!p) return { ok: false, error: 'Pick a model from the list.' };
    if (p.kind === 'gemini' && geminiKey()) await cloud.refresh('gemini');
    if (p.kind === 'chatgpt' && !codexReady() && openaiKey()) await cloud.refresh('openai');
    const known = p.kind === 'gemini' ? cloud.models('gemini') : p.kind === 'claude' ? CLAUDE.map((c) => c.model) : p.kind === 'chatgpt' ? gptModels() : ((await ollama.models({ fresh: true })) || []).map((m) => m.name);
    if (!known.includes(p.model)) return { ok: false, error: p.kind === 'local' ? 'That model is not on this PC any more.' : 'That model is not on the list.' };
    state = { ...read(), chosen: true, active: id, [p.kind]: p.model };
    const { chosen, ...keep } = state;
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(keep, null, 1)); } catch (e) { return { ok: false, error: 'The choice could not be saved: ' + e.message }; }
    const cur = get(); for (const f of subs) { try { f(cur); } catch { /* a page is gone */ } }
    return { ok: true, current: cur };
  }
  async function list() {
    const [local, inUse, me] = await Promise.all([ollama.models({ fresh: true }), ollama.loaded().catch(() => []), Promise.resolve(pc()).catch(() => null)]);
    // The best model for this computer, and the best one already here (model-rank.cjs).
    const get1 = me && bestToGet(me), here = me && local ? bestHere(local, me) : null;
    const top = !!here && !!get1 && rankOf(here) <= rankOf(get1.name);
    const viaGptKey = !codexReady() && !!openaiKey(), signedIn = !!codexReady() || viaGptKey, gem = !!geminiKey();
    await Promise.all([gem && cloud.refresh('gemini'), viaGptKey && cloud.refresh('openai')]);
    const key = !!claudeKey(), viaHermes = !key && !!claudeSignIn();
    return {
      ok: true, current: await now(),
      groups: [
        { id: 'local', label: 'On this PC', note: local ? 'Free and private. Nothing leaves this PC.' : 'Ollama is not running, so no local model can answer.', ready: !!local, installed: !!local || !!ollamaInstalled(), best: get1 && !top ? { name: get1.name, label: localLabel(get1.name) } : null,
          models: (local || []).map((m) => ({ id: 'local:' + m.name, label: localLabel(m.name), best: m.name === here ? (top ? 'Best for this PC' : 'Best you have') : '', detail: [m.params && m.params + ' model', (m.bytes / 1e9).toFixed(0) + ' GB'].filter(Boolean).join(', '), state: inUse.some((x) => x.name === m.name) ? 'loaded' : 'ready', tools: m.tools })) },
        { id: 'chatgpt', label: 'ChatGPT', note: viaGptKey ? 'Your own key, paid per message. Your messages, what the chat reads and your Figgsfield settings go online.' : signedIn ? 'Your sign-in. Your messages, what the chat reads and your Figgsfield settings go online.' : hermesHome && fs.existsSync(hermesHome) ? 'Needs a sign-in in Hermes, or your own OpenAI key, paid per message.' : 'Needs your own OpenAI key, paid per message. You can leave it out.', ready: signedIn, paid: viaGptKey,
          models: gptModels().slice(0, 8).map((m) => ({ id: 'chatgpt:' + m, label: gptLabel(m), detail: '', state: signedIn ? 'ready' : 'off', tools: false })) },
        { id: 'claude', label: 'Claude', note: key ? 'Your own key, paid per message. Your messages, what the chat reads and your Figgsfield settings go online.' : viaHermes ? 'Your sign-in. Your messages, what the chat reads and your Figgsfield settings go online.' : 'Needs an Anthropic key, paid per message.', ready: key || viaHermes, paid: key,
          models: CLAUDE.map((c) => ({ id: 'claude:' + c.model, label: c.label, detail: '', state: key || viaHermes ? 'ready' : 'off', tools: key })) },
        { id: 'gemini', label: 'Gemini', note: gem ? 'Your own key. Google may charge per message. Your messages, what the chat reads and your Figgsfield settings go online.' : 'Needs your own Google key. Google may charge per message.', ready: gem, paid: gem,
          models: cloud.models('gemini').map((m) => ({ id: 'gemini:' + m, label: geminiLabel(m), detail: '', state: gem ? 'ready' : 'off', tools: false })) },
      ],
    };
  }
  return { get, now, set, list, onChange: (f) => { subs.add(f); return () => subs.delete(f); }, cloudModel: (kind) => read()[kind], localModel: () => read().local };
}
module.exports = { createChatModels, parse, localLabel, gptLabel, DEFAULT_LOCAL, CLAUDE, CHATGPT };
