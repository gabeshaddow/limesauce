'use strict';
// Gemini and ChatGPT on the owner's own API key. The key goes only to the maker of the model, in a header, never in a link.
// The list of models comes from the maker too, so a new one shows up by itself.
const G = 'https://generativelanguage.googleapis.com/v1beta', O = 'https://api.openai.com/v1';
const FIRST = { gemini: ['gemini-3.8-flash', 'gemini-3.5-flash-lite'], openai: ['gpt-6-sol', 'gpt-6-luna'] };
const NOT_CHAT = /embed|image|audio|tts|live|robotics|veo|imagen|computer|realtime|transcribe|search|codex|instruct|preview|\d{4}-\d\d-\d\d|-\d{3,4}$/i;

const turns = (messages) => { const l = (messages || []).filter((m) => m && ['user', 'assistant'].includes(m.role) && typeof m.content === 'string' && m.content).slice(-24); while (l.length && l[0].role !== 'user') l.shift(); return l; };
const byNewest = (a, b) => b.localeCompare(a, 'en', { numeric: true });

function createCloudChat({ keyOf, fetchImpl = globalThis.fetch, now = () => Date.now() }) {
  const cache = {};
  const wait = (signal, ms) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms));
  const head = (who, key) => ({ 'content-type': 'application/json', ...(who === 'gemini' ? { 'x-goog-api-key': key } : { authorization: 'Bearer ' + key }) });
  async function ask(who, url, body, signal, ms = 300000) {
    const key = keyOf(who); if (!key) return { ok: false, needsKey: true, error: 'No key is saved. Nothing was sent.' };
    try {
      const r = await fetchImpl(url, { method: body ? 'POST' : 'GET', headers: head(who, key), ...(body ? { body: JSON.stringify(body) } : {}), redirect: 'error', signal: wait(signal, ms) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return { ok: false, status: r.status, error: String((j.error && j.error.message) || 'It answered with error ' + r.status).split(key).join('(key)').slice(0, 300) };
      return { ok: true, j };
    } catch (e) { return signal && signal.aborted ? { ok: false, stopped: true, error: 'Stopped.' } : { ok: false, error: 'No answer: ' + String(e.message || e).slice(0, 200) }; }
  }
  async function gemini(messages, { system = '', model = FIRST.gemini[0], maxTokens = 8192, signal } = {}) {
    // Thinking counts as output here, so a small limit would leave no room for the answer.
    const r = await ask('gemini', `${G}/models/${encodeURIComponent(model)}:generateContent`, { ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}), contents: turns(messages).map((m) => ({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.content }] })), generationConfig: { maxOutputTokens: Math.max(8192, maxTokens) } }, signal);
    if (!r.ok) return r;
    const c = (r.j.candidates || [])[0], text = ((c && c.content && c.content.parts) || []).filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('').trim();
    if (text) return { ok: true, content: text, providerModel: model };
    const why = (r.j.promptFeedback && r.j.promptFeedback.blockReason) || (c && c.finishReason) || '';
    return { ok: false, error: why === 'MAX_TOKENS' ? 'Gemini ran out of room before it answered. Ask something shorter.' : /SAFETY|BLOCK|PROHIBITED|RECITATION/.test(why) ? 'Gemini declined to answer that.' : 'Gemini sent back nothing.' };
  }
  async function openai(messages, { system = '', model = FIRST.openai[0], maxTokens = 8192, signal } = {}) {
    const r = await ask('openai', `${O}/chat/completions`, { model, messages: [...(system ? [{ role: 'developer', content: system }] : []), ...turns(messages).map(({ role, content }) => ({ role, content }))], max_completion_tokens: Math.max(8192, maxTokens) }, signal);
    if (!r.ok) return r;
    const c = (r.j.choices || [])[0], text = String((c && c.message && c.message.content) || '').trim();
    if (text) return { ok: true, content: text, providerModel: r.j.model || model };
    return { ok: false, error: c && c.message && c.message.refusal ? 'ChatGPT declined to answer that.' : c && c.finish_reason === 'length' ? 'ChatGPT ran out of room before it answered. Ask something shorter.' : 'ChatGPT sent back nothing.' };
  }
  /** Asks the maker for its models, at most once an hour. Also how a new key is tried: this costs nothing. */
  async function refresh(who, { force = false } = {}) {
    if (!keyOf(who)) { delete cache[who]; return { ok: false, needsKey: true, error: 'No key is saved.' }; }
    if (!force && cache[who] && now() - cache[who].at < 3600e3) return { ok: true };
    const r = await ask(who, who === 'gemini' ? `${G}/models?pageSize=1000` : `${O}/models`, null, null, 8000);
    if (!r.ok) return r;
    const ids = who === 'gemini' ? (r.j.models || []).filter((m) => (m.supportedGenerationMethods || []).includes('generateContent')).map((m) => String(m.name).replace(/^models\//, '')).filter((m) => /^gemini-\d/.test(m)) : (r.j.data || []).map((m) => String(m.id)).filter((m) => /^gpt-\d/.test(m));
    const list = [...new Set(ids)].filter((m) => /^[\w.-]+$/.test(m) && !NOT_CHAT.test(m)).sort(byNewest).slice(0, 8);
    cache[who] = { at: now(), list }; return { ok: true };
  }
  return { gemini, openai, refresh, models: (who) => (cache[who] && cache[who].list.length ? cache[who].list : FIRST[who]) };
}
module.exports = { createCloudChat, FIRST };
