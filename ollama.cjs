'use strict';
// The local chat models run by Ollama (a free, open source program, run outside the app on 127.0.0.1:11434).
// Lists what is installed, what is in the graphics card's memory, and takes an idle model out of it.
// Never downloads, deletes or changes a model (downloads the owner asks for are in ollama-pull.cjs).
const childProcess = require('node:child_process');
const BASE = process.env.CC_OLLAMA_URL || 'http://127.0.0.1:11434';

let inflight = 0; // answers this app is waiting for right now
const track = async (fn) => { inflight++; try { return await fn(); } finally { inflight--; } };

/** How hard the graphics card is working, 0 to 100, or null when it cannot be read. */
const gpuUse = () => new Promise((resolve) => childProcess.execFile('nvidia-smi', ['--query-gpu=utilization.gpu', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 10000 }, (e, so) => { const n = Number(String(so || '').trim().split(/\r?\n/)[0]); resolve(e || !Number.isFinite(n) ? null : n); }));

// A render that is about to start, or runs, holds the graphics card. A chat model that is not in memory waits for it.
let claims = 0;
const claim = () => { let on = true; claims++; return () => { if (on) { on = false; claims--; } }; };

/** What makes two installed names the same model: everything in the model file except how long its memory is. */
/** The size its maker gives it ("35B" of "35B-A3B"). Ollama's own count is too high for some models that only use a part at a time. */
const sizeName = (info) => (/^\d+(\.\d+)?[BM](?![a-z])/i.exec(String((info && info['general.size_label']) || '')) || [''])[0];
function recipe(modelfile) {
  const lines = String(modelfile || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const isCtx = (l) => /^PARAMETER\s+num_ctx\s/i.test(l), c = lines.find(isCtx);
  return { same: lines.some((l) => /^FROM\s/i.test(l)) ? lines.filter((l) => !isCtx(l)).sort().join('\n') : '', ctx: c ? Number(c.split(/\s+/)[2]) || 0 : 0 };
}

function createOllama({ base = BASE, fetchImpl = globalThis.fetch, now = () => Date.now(), use = gpuUse, waiting = () => inflight } = {}) {
  const caps = new Map(); let tagsAt = -Infinity, tags = null;
  async function json(p, body, ms = 4000) {
    const r = await fetchImpl(base + p, { ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(ms) });
    if (!r.ok) throw new Error('Ollama answered ' + r.status);
    return r.json();
  }
  /** Installed models that can chat: [{ name, bytes, params, tools, vision }], or null when Ollama is not running. */
  async function models({ fresh = false } = {}) {
    if (!fresh && now() - tagsAt < 5000) return tags;
    try {
      const list = (await json('/api/tags')).models || [];
      const rows = await Promise.all(list.map(async (m) => {
        const key = m.name + '|' + (m.digest || m.modified_at || '');
        if (!caps.has(key)) { try { const s = await json('/api/show', { model: m.name }); caps.set(key, { can: s.capabilities || [], size: sizeName(s.model_info), ...recipe(s.modelfile) }); } catch { return null; } }
        const { can: c, same, ctx, size } = caps.get(key);
        return c.includes('completion') ? { name: m.name, digest: m.digest || '', bytes: m.size || 0, params: size || (m.details && m.details.parameter_size) || '', tools: c.includes('tools'), vision: c.includes('vision'), same, ctx } : null;
      }));
      tags = rows.filter(Boolean);
    } catch { tags = null; }
    tagsAt = now();
    return tags;
  }
  /** Models in memory right now: [{ name, vramMb }]. */
  async function loaded() { return ((await json('/api/ps')).models || []).map((m) => ({ name: m.name, vramMb: Math.round((m.size_vram || 0) / 1048576), ctx: m.context_length || 0 })); }
  /**
   * The model in memory that can answer for this one: itself, or the same model installed under another name with at
   * least as long a memory. Asking for this one instead would throw that out and load the same 20 GB again. -> name | null
   */
  async function inMemoryFor(name) {
    const up = await loaded().catch(() => []);
    if (up.some((x) => x.name === name)) return name;
    const list = (await models()) || [], me = list.find((x) => x.name === name);
    if (!me || !me.same) return null;
    const twin = list.find((x) => x.same === me.same && up.some((u) => u.name === x.name && (x.ctx === me.ctx || (u.ctx || x.ctx) >= (me.ctx || 32768))));
    return twin ? twin.name : null;
  }

  // The part llm-guard.cjs needs. Ollama does not say whether a model is answering someone (Hermes uses it too), so
  // the app's own open answers count, and so does a working graphics card. Unreadable counts as busy.
  let residentMb = 0;
  const backend = {
    async status() { const l = await loaded(); residentMb = l.reduce((a, m) => a + m.vramMb, 0); return residentMb > 0 ? 'loaded' : 'unloaded'; },
    async busy() {
      if (waiting() > 0) return { busy: true, detail: 'the chat model is answering' };
      const u = await use();
      return u == null ? { busy: true, detail: 'graphics card use unreadable' } : u > 25 ? { busy: true, detail: `graphics card at ${u}%` } : { busy: false, detail: 'idle' };
    },
    async unload() { let ok = true; for (const m of await loaded()) { try { await json('/api/generate', { model: m.name, keep_alive: 0 }, 30000); } catch { ok = false; } } return { ok, status: ok ? 200 : 0 }; },
    residentMb: () => residentMb,
  };
  /** Keep a model in memory for a while after an answer, so the next question does not wait for it to load again. */
  const keep = (name, minutes = 10) => json('/api/generate', { model: name, keep_alive: minutes + 'm' }, 10000).then(() => true, () => false);
  return { base, models, loaded, inMemoryFor, backend, keep };
}
module.exports = { createOllama, claim, claimed: () => claims > 0, answering: () => inflight > 0, track, gpuUse, BASE };
