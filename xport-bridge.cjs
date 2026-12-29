// xport-bridge: LimeSauce's side of the Xport Studio room in Create > Music.
// Bridge, not bundle: this only talks to Xport's own engine over HTTP on 127.0.0.1:7741
// (the contract in xport-studio-v2 engine-client.ts) and opens xportstudio.com links.
// No Xport engine code, models or license logic lives here.
//   status()        engine up?, version, licensed/tier/trial, checkout links (from /license/entitlement)
//   promo()         config/xport-promo.json, overridden by remoteUrl when it answers; live only when complete
//   link(card,url)  UTM-tagged xportstudio.com link (utm_content = card id)
//   track/dismiss   local-only conversion counters and 30-day dismissals (never sent anywhere)
'use strict';
const fs = require('fs');
const path = require('path');

const BASE = 'https://xportstudio.com';
const DISMISS_MS = 30 * 24 * 3600 * 1000;
const EVENTS = ['view', 'click', 'claim'];

function utmLink(card, url, extra) {
  let u;
  try { u = new URL(url || BASE); } catch { u = new URL(BASE); }
  if (!/^https:$/.test(u.protocol)) u = new URL(BASE);
  u.searchParams.set('utm_source', 'limesauce');
  u.searchParams.set('utm_medium', 'app');
  u.searchParams.set('utm_campaign', 'music_tab');
  u.searchParams.set('utm_content', String(card || 'music').replace(/[^\w-]/g, '').slice(0, 40) || 'music');
  for (const [k, v] of Object.entries(extra || {})) if (v != null && v !== '') u.searchParams.set(k, String(v));
  return u.toString();
}

/** A promo shows only when the owner has filled it in: enabled, a code, an amount off (dollars) or a percent 1..100, not expired. */
function livePromo(p, now = Date.now()) {
  if (!p || p.enabled !== true) return null;
  const code = typeof p.code === 'string' ? p.code.trim() : '';
  const percent = p.percent == null ? NaN : Number(p.percent);
  const amountOff = p.amountOff == null ? NaN : Number(p.amountOff);
  const pctOk = Number.isFinite(percent) && percent > 0 && percent <= 100;
  const amtOk = Number.isFinite(amountOff) && amountOff > 0 && amountOff < 10000;
  if (!code || (!pctOk && !amtOk)) return null;
  let expires = null;
  if (p.expires) { const t = Date.parse(p.expires); if (!Number.isFinite(t)) return null; if (t < now) return null; expires = new Date(t).toISOString(); }
  return { code, percent: pctOk ? Math.round(percent) : null, amountOff: amtOk ? Math.round(amountOff * 100) / 100 : null, expires, checkoutUrl: typeof p.checkoutUrl === 'string' && /^https:\/\//.test(p.checkoutUrl) ? p.checkoutUrl : null };
}

function createXportBridge({ configFile, stateFile, sessionFile = null, fetchImpl = globalThis.fetch, port = 7741, now = () => Date.now(), timeoutMs = 1500 } = {}) {
  // Xport locks its engine with a per-launch token. Newer Xport builds publish it
  // (with the port) in Settings/engine-session.json for local tools, the same file
  // Xport's own MCP server reads. Older builds do not: then the engine answers 401
  // and LimeSauce only opens the app. Never guess or bypass the token.
  const session = () => {
    if (!sessionFile) return null;
    try { const s = JSON.parse(fs.readFileSync(sessionFile, 'utf8')); return s && typeof s.token === 'string' && s.token ? s : null; } catch { return null; }
  };
  const base = () => { const s = session(); const p = s && Number.isInteger(s.port) && s.port > 0 ? s.port : port; return `http://127.0.0.1:${p}`; };
  const authHeaders = () => { const s = session(); return s ? { 'X-Xport-Token': s.token } : {}; };
  const engineErr = (status) => { const e = new Error(status === 401 ? 'Xport Studio is running but locked to its own window. Open it there, or update Xport Studio.' : 'HTTP ' + status); e.status = status; return e; };
  const get = async (url, ms = timeoutMs, headers = {}) => {
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms);
    try { const r = await fetchImpl(url, { headers, signal: ac.signal }); if (!r.ok) throw engineErr(r.status); return await r.json(); }
    finally { clearTimeout(t); }
  };
  const eget = (p, ms) => get(base() + p, ms, authHeaders());
  const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  const state = () => { const s = readJson(stateFile, {}); return { counts: s.counts || {}, dismissed: s.dismissed || {} }; };
  const save = (s) => { fs.mkdirSync(path.dirname(stateFile), { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(s, null, 2)); };
  let remoteCache = null;
  const post = async (p, body, ms = 600000) => {
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms);
    try {
      const r = await fetchImpl(base() + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() }, body: JSON.stringify(body || {}), signal: ac.signal });
      let j = null; try { j = await r.json(); } catch { /* empty body */ }
      if (r.status === 401) throw engineErr(401);
      if (!r.ok) throw new Error((j && (j.detail && (j.detail.message || j.detail) || j.error)) || 'Xport answered ' + r.status);
      return j;
    } finally { clearTimeout(t); }
  };
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  /** Poll a background Xport job (stems, noise) until it ends. */
  async function waitJob(kind, id, { isCancelled, onProgress, pollMs }) {
    for (;;) {
      if (isCancelled()) { try { await post('/' + kind + '/cancel/' + id, {}, 5000); } catch {} throw new Error('Cancelled.'); }
      const s = await eget('/' + kind + '/status/' + id, 10000);
      if (typeof s.progress === 'number') onProgress(s.progress);
      if (s.status === 'complete') return s;
      if (s.status === 'failed' || s.status === 'cancelled') throw new Error(s.error || 'Xport stopped the job (' + s.status + ').');
      await sleep(pollMs);
    }
  }

  return {
    /** Run one free Xport tool on a local file through Xport's own engine. Returns the files it wrote. */
    async runTool(tool, file, o = {}, { isCancelled = () => false, onProgress = () => {}, pollMs = 1000 } = {}) {
      const f = String(file || '');
      if (!f || !fs.existsSync(f)) throw new Error('Pick a file on this PC.');
      const fmt = ['mp3', 'wav', 'flac', 'm4a', 'ogg'].includes(o.format) ? o.format : 'mp3';
      if (tool === 'stems') {
        const stems = Array.isArray(o.stems) && o.stems.length ? o.stems.map(String) : ['vocals', 'drums', 'bass', 'other'];
        const j = await post('/stems/split', { file_path: f, stems }, 30000);
        const s = await waitJob('stems', j.job_id, { isCancelled, onProgress, pollMs });
        return { files: Object.entries(s.output_paths || {}).map(([name, p]) => ({ name, file: p })) };
      }
      if (tool === 'denoise') {
        const j = await post('/noise/process', { file_path: f }, 30000);
        const s = await waitJob('noise', j.job_id, { isCancelled, onProgress, pollMs });
        return { files: s.output_path ? [{ name: 'clean', file: s.output_path }] : [] };
      }
      if (tool === 'keybpm') {
        const a = await post('/analysis/analyze', { file_path: f }, 300000);
        return { files: [], analysis: { key: a.key || null, altKey: a.alt_key || null, bpm: a.bpm ?? null, halfBpm: a.bpm_alt_half ?? null, doubleBpm: a.bpm_alt_double ?? null, timeSignature: a.time_signature || null, durationSec: a.duration_sec ?? null } };
      }
      if (tool === 'convert') {
        const r = await post('/convert/process', { file_path: f, output_format: fmt, output_dir: o.outDir || undefined });
        return { files: [{ name: fmt, file: r.output_path }] };
      }
      if (tool === 'trim') {
        const start = Math.max(0, Number(o.start) || 0), end = Number(o.end);
        if (!(end > start)) throw new Error('The end must be after the start.');
        const r = await post('/trim/process', { file_path: f, start_sec: start, end_sec: end, output_format: fmt, fade_in_sec: 0, fade_out_sec: 0, output_dir: o.outDir || undefined });
        return { files: [{ name: 'trim', file: r.output_path }] };
      }
      throw new Error('Unknown Xport tool.');
    },
    async status() {
      let health;
      try { health = await eget('/health'); } catch (e) { return e && e.status === 401 ? { running: true, locked: true } : { running: false }; }
      const out = { running: true, locked: false, version: health && health.version || null, licensed: false, tier: null, trialActive: false, trialDaysRemaining: null, proCheckout: null, foundingCheckout: null };
      try {
        const e = await eget('/license/entitlement');
        Object.assign(out, { licensed: !!e.licensed, tier: e.tier || null, trialActive: !!e.trial_active, trialDaysRemaining: Number.isFinite(e.trial_days_remaining) ? e.trial_days_remaining : null, proCheckout: e.pro_checkout || null, foundingCheckout: e.founding_checkout || null });
      } catch { /* older engine without entitlements: treat as not licensed */ }
      return out;
    },
    async promo() {
      const local = readJson(configFile, {});
      let src = 'local'; let p = local;
      if (local.remoteUrl && /^https:\/\//.test(local.remoteUrl)) {
        if (!remoteCache || now() - remoteCache.at > 3600 * 1000) {
          try { remoteCache = { at: now(), data: await get(local.remoteUrl, 4000) }; } catch { remoteCache = { at: now(), data: null }; }
        }
        if (remoteCache.data && typeof remoteCache.data === 'object') { p = { ...local, ...remoteCache.data }; src = 'remote'; }
      }
      const prices = p.prices && typeof p.prices === 'object' ? p.prices : null;
      return { promo: livePromo(p, now()), prices, downloadUrl: typeof p.downloadUrl === 'string' ? p.downloadUrl : BASE, source: src };
    },
    link: utmLink,
    track(event, card) {
      if (!EVENTS.includes(event)) throw new Error('unknown event');
      const id = String(card || '').replace(/[^\w-]/g, '').slice(0, 40);
      if (!id) throw new Error('card id required');
      const s = state(); const c = s.counts[id] || (s.counts[id] = { view: 0, click: 0, claim: 0 });
      c[event] = (c[event] || 0) + 1; c.last = new Date(now()).toISOString();
      save(s); return c;
    },
    dismiss(card) {
      const id = String(card || '').replace(/[^\w-]/g, '').slice(0, 40);
      if (!id) throw new Error('card id required');
      const s = state(); s.dismissed[id] = now() + DISMISS_MS; save(s); return s.dismissed[id];
    },
    dismissed() {
      const s = state(); const t = now();
      return Object.keys(s.dismissed).filter(k => s.dismissed[k] > t);
    },
    counts() { return state().counts; },
  };
}

// The free tools on xportstudio.com/freetools open in a LimeSauce window. Only that site loads there.
const FREE_TOOL_RE = /^\/freetools(\/[a-z0-9-]{2,60})?\/?$/;
/** A freetools path ("stem-splitter" or "/freetools/stem-splitter") to its UTM-tagged URL, or null. */
function freeToolUrl(card, toolPath) {
  const p0 = String(toolPath || '').trim();
  const p = p0.startsWith('/') ? p0 : '/freetools/' + p0.replace(/^\/+/, '');
  const clean = p === '/freetools/' ? '/freetools' : p;
  if (!FREE_TOOL_RE.test(clean)) return null;
  return utmLink(card, BASE + clean);
}
/** Whether a URL may load inside the Xport tool window (xportstudio.com over https only). */
function xportHostOk(url) {
  try { const u = new URL(url); return u.protocol === 'https:' && (u.hostname === 'xportstudio.com' || u.hostname === 'www.xportstudio.com'); } catch { return false; }
}

module.exports = { createXportBridge, utmLink, livePromo, freeToolUrl, xportHostOk, DISMISS_MS };
