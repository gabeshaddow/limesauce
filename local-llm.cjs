'use strict';
// Local 27B (llama.cpp router on :18434) with streaming, Stop and a busy probe.
// Uses node:http instead of fetch on purpose: fetch drops a request after 300 s
// waiting for headers, which is exactly what happens while the GPU is busy.
// The key is read from the Hermes runtime file here and never leaves the main process.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const { track } = require('./ollama.cjs');

const SERVER_JSON = path.join(os.homedir(), 'AppData', 'Local', 'hermes', 'runtimes', 'llamacpp', 'server.json');

function readServer(file = SERVER_JSON) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { base: String(j.base_url || 'http://127.0.0.1:18434/v1').replace(/\/+$/, ''), key: j.api_key || '' };
  } catch { return { base: 'http://127.0.0.1:18434/v1', key: '' }; }
}

/** Parse SSE text into data payloads; returns [events, rest]. */
function parseSse(buffer) {
  const events = [];
  const parts = buffer.split(/\r?\n\r?\n/);
  const rest = parts.pop();
  for (const p of parts) {
    const data = p.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('');
    if (data) events.push(data);
  }
  return [events, rest];
}

function stripThink(s) { return String(s || '').replace(/<think>[\s\S]*?<\/think>\s*/g, '').replace(/^[\s\S]*?<\/think>\s*/, '').trim(); }

function createLocalLlm({ serverJson = SERVER_JSON, request = http.request, route = undefined, ollama = null } = {}) {
  let modelCache = { at: 0, id: null };
  // Backup routing (llm-route.cjs): the 27B when loaded and no render runs, else the CPU backup on :18435.
  // Tests that inject `request` get no routing unless they pass a route.
  if (route === undefined) route = request === http.request ? require('./llm-route.cjs').createLlmRoute({ serverJson }) : null;

  function call(method, url, body, { signal, onData, timeoutMs = 20 * 60000, key = readServer(serverJson).key } = {}) {
    return new Promise((resolve, reject) => {
      const u = new URL(url);
      const req = request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, agent: false, headers: { 'content-type': 'application/json', ...(key ? { authorization: 'Bearer ' + key } : {}) } }, (res) => {
        res.setEncoding('utf8');
        let all = '';
        res.on('data', (c) => { if (onData && res.statusCode < 400) onData(c); else all += c; });
        res.on('end', () => resolve({ status: res.statusCode, text: all }));
        res.on('error', reject);
      });
      const t = setTimeout(() => req.destroy(new Error('The local model did not finish within ' + Math.round(timeoutMs / 60000) + ' minutes.')), timeoutMs);
      req.on('close', () => clearTimeout(t));
      req.on('error', reject);
      if (signal) {
        if (signal.aborted) { req.destroy(Object.assign(new Error('Stopped.'), { stopped: true })); }
        else signal.addEventListener('abort', () => req.destroy(Object.assign(new Error('Stopped.'), { stopped: true })), { once: true });
      }
      if (body) req.write(JSON.stringify(body));
      req.end();
    });
  }

  async function modelId() {
    if (modelCache.id && Date.now() - modelCache.at < 60000) return modelCache.id;
    const { base } = readServer(serverJson);
    const r = await call('GET', base + '/models', null, { timeoutMs: 5000 });
    const id = (JSON.parse(r.text || '{}').data || [])[0];
    modelCache = { at: Date.now(), id: id ? id.id : 'local' };
    return modelCache.id;
  }

  /** The name of the model that would answer now: the picked Ollama one, else the old router's. Read only, loads nothing. */
  async function answeringModel() {
    if (route && !process.env.CC_LLM_ROUTE) {
      ollama = ollama || require('./ollama.cjs').createOllama();
      const list = await ollama.models().catch(() => null);
      if (list && list.length) {
        const { DEFAULT_LOCAL, localLabel } = require('./chat-models.cjs');
        const want = require('./llm-route.cjs').pickedModel() || DEFAULT_LOCAL;
        return localLabel((list.find(m => m.name === want) || list.find(m => m.tools) || list[0]).name);
      }
    }
    return modelId();
  }

  /** Requests the router is answering right now (null when it cannot be read). */
  async function busySlots() {
    try {
      const { base } = readServer(serverJson);
      const id = await modelId();
      // autoload=false: a status probe must never load the model back after a guarded unload (llm-guard.cjs).
      const r = await call('GET', base.replace(/\/v1$/, '') + '/slots?model=' + encodeURIComponent(id) + '&autoload=false', null, { timeoutMs: 4000 });
      const s = JSON.parse(r.text || '[]');
      return Array.isArray(s) ? s.filter(x => x.is_processing).length : null;
    } catch { return null; }
  }

  /**
   * chat(messages, {system, maxTokens, temperature, thinking, onDelta, signal, json})
   * -> {ok, content, stopped?, error?, providerModel, ms, firstTokenMs}
   */
  async function chat(messages, opts = {}) {
    const t0 = Date.now();
    let firstTokenMs = null;
    try {
      const rt = route ? await route.pick({ model: opts.model || null, signal: opts.signal || null, onWait: opts.onWait || null }) : null;
      const { base } = rt || readServer(serverJson);
      const model = rt ? rt.model : await modelId();
      const key = rt ? rt.key : undefined;
      const label = rt ? rt.label : model;
      // opts.tools: the caller keeps its own message list (tool requests and results included) and gets `calls` back.
      const convo = opts.tools ? messages : (messages || []).filter(m => m && ['user', 'assistant', 'system'].includes(m.role) && typeof m.content === 'string');
      const body = {
        model, stream: true,
        messages: [...(opts.system ? [{ role: 'system', content: opts.system }] : []), ...convo],
        temperature: opts.temperature == null ? 0.6 : opts.temperature,
        max_tokens: Math.min(Number(opts.maxTokens) || 1500, 4096),
        ...(opts.tools ? { tools: opts.tools } : {}),
        chat_template_kwargs: { enable_thinking: !!opts.thinking },
        ...((rt && !opts.thinking && rt.extra) || {}),
      };
      let buf = '', content = '', finish = null; const calls = [];
      const r = await track(() => call('POST', base + '/chat/completions', body, {
        signal: opts.signal, timeoutMs: opts.timeoutMs, ...(rt ? { key } : {}),
        onData: (chunk) => {
          const [events, rest] = parseSse(buf + chunk);
          buf = rest;
          for (const e of events) {
            if (e === '[DONE]') continue;
            let d; try { d = JSON.parse(e); } catch { continue; }
            const c = d.choices && d.choices[0];
            if (!c) continue;
            if (c.finish_reason) finish = c.finish_reason;
            for (const t of (c.delta && c.delta.tool_calls) || []) {
              const at = calls[t.index || 0] || (calls[t.index || 0] = { id: '', name: '', json: '' });
              if (t.id) at.id = t.id;
              if (t.function) { at.name += t.function.name || ''; at.json += t.function.arguments || ''; }
            }
            const piece = (c.delta && c.delta.content) || '';
            if (piece) {
              if (firstTokenMs == null) firstTokenMs = Date.now() - t0;
              content += piece;
              if (opts.onDelta) opts.onDelta(piece, content);
            }
          }
        },
      }));
      if (r.status >= 400) {
        let msg = 'HTTP ' + r.status;
        try { const d = JSON.parse(r.text); msg = (d.error && (d.error.message || JSON.stringify(d.error))) || msg; } catch {}
        return { ok: false, error: msg, providerModel: label, backup: !!(rt && rt.backup), ms: Date.now() - t0 };
      }
      const clean = stripThink(content);
      const asked = calls.filter(Boolean).map((t, i) => { let args = null; try { args = JSON.parse(t.json || '{}'); } catch { /* cut off: refused by the caller's check */ } return { id: t.id || 'call' + i, name: t.name, args }; });
      if (asked.length) return { ok: true, content: clean, calls: asked, providerModel: label, model: rt ? rt.model : null, ms: Date.now() - t0, firstTokenMs, finish };
      if (!clean) return { ok: false, error: 'The local model returned an empty answer' + (finish === 'length' ? ' (it ran out of tokens)' : '') + '.', providerModel: label, backup: !!(rt && rt.backup), ms: Date.now() - t0 };
      return { ok: true, content: clean, providerModel: label, model: rt ? rt.model : null, backup: !!(rt && rt.backup), routeReason: rt ? rt.reason : null, ms: Date.now() - t0, firstTokenMs, finish };
    } catch (err) {
      if (err && err.stopped) return { ok: false, stopped: true, error: 'Stopped.', ms: Date.now() - t0 };
      return { ok: false, error: String((err && err.message) || err), ms: Date.now() - t0 };
    }
  }

  return { chat, busySlots, modelId, answeringModel, route };
}

module.exports = { createLocalLlm, parseSse, stripThink, readServer, SERVER_JSON };
