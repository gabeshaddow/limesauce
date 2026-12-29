'use strict';
// Postiz Public API client for Post Studio (self-hosted Postiz at http://localhost:4007).
// Safety model:
//   - The API key is read by NAME (POSTIZ_API_KEY) from the Hermes .env in the main process on every
//     call. It is never returned, logged or sent to the renderer.
//   - type "now" is never sent. Drafts ("draft") can be created by anyone (crons included).
//   - Scheduled posts ("schedule") need a one-time approval token issued by the Approve click
//     (createApprovals().issue) for exactly those version ids. No token, no request.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_BASE = 'http://localhost:4007/api/public/v1';

function readEnvKey(envFile, name = 'POSTIZ_API_KEY') {
  try {
    const txt = fs.readFileSync(envFile, 'utf8');
    for (const line of txt.split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (m && m[1] === name) { const v = m[2].replace(/^['"]|['"]$/g, '').trim(); return v || null; }
    }
  } catch { /* no env */ }
  return null;
}

/** One-time approval tokens, held in main-process memory only. */
function createApprovals({ ttlMs = 15 * 60000, now = () => Date.now() } = {}) {
  const live = new Map();
  function issue(ids, meta = {}) {
    const token = crypto.randomBytes(18).toString('hex');
    live.set(token, { ids: [...new Set(ids)].sort(), at: now(), meta });
    return token;
  }
  /** Valid once, only for the same ids, only within ttl. */
  function consume(token, ids) {
    const rec = token && live.get(token);
    if (!rec) return { ok: false, error: 'Not approved. Press Approve selected in Schedule post first.' };
    live.delete(token);
    if (now() - rec.at > ttlMs) return { ok: false, error: 'That approval expired. Press Approve selected again.' };
    const want = [...new Set(ids)].sort();
    if (JSON.stringify(want) !== JSON.stringify(rec.ids)) return { ok: false, error: 'The approval does not match the selected versions.' };
    return { ok: true, meta: rec.meta };
  }
  return { issue, consume, size: () => live.size };
}

/** Postiz settings object per platform (see docs.postiz.com/public-api/providers/*). */
function settingsFor(v, { audited = {}, thumbnail = null } = {}) {
  const ai = !!(v.aiDisclosure && v.aiDisclosure.needed);
  switch (v.postiz) {
    case 'youtube': return { __type: 'youtube', title: String(v.title || v.hook || 'Untitled').slice(0, 100).padEnd(2, '.'), type: v.visibility || 'public', selfDeclaredMadeForKids: 'no', tags: (v.tags || []).slice(0, 15).map(t => ({ value: t, label: t })), ...(thumbnail ? { thumbnail } : {}) };
    case 'tiktok': return { __type: 'tiktok', title: String(v.title || v.hook || '').slice(0, 90), privacy_level: audited.tiktok ? 'PUBLIC_TO_EVERYONE' : 'SELF_ONLY', duet: false, stitch: false, comment: true, autoAddMusic: 'no', brand_content_toggle: false, brand_organic_toggle: false, video_made_with_ai: ai, content_posting_method: 'DIRECT_POST' };
    case 'instagram': return { __type: 'instagram', post_type: 'post', collaborators: [] };
    case 'x': return { __type: 'x', who_can_reply_post: 'everyone', made_with_ai: ai };
    case 'pinterest': return { __type: 'pinterest', title: String(v.title || v.hook || '').slice(0, 100), board: v.board || null, link: v.link || '' };
    default: return { __type: v.postiz };
  }
}

/** One Postiz post entry for a rendered version. media = [{id, path}] from upload(). */
function buildEntry(v, integrationId, media, opts = {}) {
  if (!integrationId) throw new Error(`No Postiz channel connected for ${v.account} on ${v.platformLabel}.`);
  if (v.postiz === 'pinterest' && !v.board) throw new Error(`Needs you: pick a Pinterest board for ${v.account}.`);
  return { integration: { id: integrationId }, value: [{ content: String(v.caption || ''), image: media || [] }], settings: settingsFor(v, opts) };
}

function createPostizClient({ baseUrl = DEFAULT_BASE, envFile, savedKey = () => '', fetchImpl = globalThis.fetch, approvals = createApprovals(), timeoutMs = 60000, audited = {}, now = () => Date.now() } = {}) {
  // A key pasted in LimeSauce wins over the one in the Hermes .env.
  const key = () => savedKey() || readEnvKey(envFile);
  async function req(method, p, { body, form, waitMs = timeoutMs } = {}) {
    const k = key();
    if (!k) return { ok: false, needsKey: true, error: 'Needs you: make your Postiz account and its API key, then paste the key in Settings, Setup, Open setup, Extras.' };
    const headers = { Authorization: k };
    let payload;
    if (form) payload = form; else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    let r;
    try { r = await fetchImpl(baseUrl + p, { method, headers, body: payload, signal: AbortSignal.timeout(waitMs) }); }
    catch (e) { return { ok: false, error: 'Postiz is not answering at ' + baseUrl.replace(/\/api.*$/, '') + ' (' + String(e.message || e) + ')' }; }
    const text = await r.text();
    let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!r.ok) return { ok: false, status: r.status, error: r.status === 401 ? 'Postiz refused the API key (401).' : r.status === 413 ? 'Postiz refused this file because it is too big for it (413). Make it smaller, or raise the upload limit in Postiz.' : `Postiz answered ${r.status}: ${String(typeof data === 'string' ? data : JSON.stringify(data)).slice(0, 300)}` };
    return { ok: true, status: r.status, data };
  }

  const hasKey = () => !!key();
  const integrations = () => req('GET', '/integrations');

  async function upload(file) {
    const type = /\.mp4$/i.test(file) ? 'video/mp4' : /\.png$/i.test(file) ? 'image/png' : 'image/jpeg';
    // Opened, not read in one piece: reading a file in one piece stops at 2 GB.
    let blob;
    try { blob = await fs.openAsBlob(file, { type }); } catch { return { ok: false, error: 'The file ' + path.basename(file) + ' could not be read. Make it again or pick another one.' }; }
    const form = new FormData();
    form.append('file', blob, path.basename(file));
    // A big file gets longer: one more second for every MB.
    const r = await req('POST', '/upload', { form, waitMs: timeoutMs + Math.ceil(blob.size / 1e6) * 1000 });
    if (!r.ok) return r;
    return { ok: true, media: { id: r.data && r.data.id, path: r.data && r.data.path } };
  }

  async function send(type, entries, date) {
    if (type !== 'draft' && type !== 'schedule') throw new Error('Schedule post never sends type ' + type + '.');
    return req('POST', '/posts', { body: { type, date: new Date(date || Date.now()).toISOString(), shortLink: false, tags: [], posts: entries } });
  }

  /** Drafts: allowed without approval. items = [{ version, integrationId, media, thumbnail }]. One request per version (each has its own date). */
  async function createDrafts(items) {
    const out = [];
    for (const it of items) {
      let entry;
      try { entry = buildEntry(it.version, it.integrationId, it.media, { audited, thumbnail: it.thumbnail }); } catch (e) { out.push({ id: it.version.id, ok: false, error: e.message }); continue; }
      const r = await send('draft', [entry], it.version.schedule && it.version.schedule.at);
      out.push({ id: it.version.id, ok: r.ok, error: r.error || null, postiz: r.ok ? r.data : null, needsKey: r.needsKey });
      if (r.needsKey) break;
    }
    return out;
  }

  /** Scheduled posts: only with a one-time approval token for exactly these version ids. */
  async function schedule(items, approvalToken) {
    const ids = items.map(i => i.version.id);
    const ok = approvals.consume(approvalToken, ids);
    if (!ok.ok) return ids.map(id => ({ id, ok: false, error: ok.error, refused: true }));
    const out = [];
    for (const it of items) {
      let entry;
      try { entry = buildEntry(it.version, it.integrationId, it.media, { audited, thumbnail: it.thumbnail }); } catch (e) { out.push({ id: it.version.id, ok: false, error: e.message }); continue; }
      const at = it.version.schedule && it.version.schedule.at;
      if (!at || Date.parse(at) < now() + 5 * 60000) { out.push({ id: it.version.id, ok: false, error: 'Pick a time at least 5 minutes from now.' }); continue; }
      const r = await send('schedule', [entry], at);
      out.push({ id: it.version.id, ok: r.ok, error: r.error || null, postiz: r.ok ? r.data : null });
    }
    return out;
  }

  const listPosts = (startDate, endDate) => req('GET', `/posts?startDate=${encodeURIComponent(new Date(startDate).toISOString())}&endDate=${encodeURIComponent(new Date(endDate).toISOString())}`);
  const deletePost = (id) => req('DELETE', '/posts/' + encodeURIComponent(id));

  /** What crons and agents get: drafts only. There is no schedule or publish function on it. */
  const forCron = () => Object.freeze({ createDrafts, integrations, hasKey });

  return { hasKey, integrations, upload, createDrafts, schedule, listPosts, deletePost, forCron, approvals, baseUrl };
}

/** Postiz ids out of a create-post response ([{postId, integration}] or {postId}). */
function postIds(data) {
  const arr = Array.isArray(data) ? data : data ? [data] : [];
  return arr.map(x => x && (x.postId || x.id)).filter(Boolean);
}

module.exports = { createPostizClient, createApprovals, settingsFor, buildEntry, readEnvKey, postIds, DEFAULT_BASE };
