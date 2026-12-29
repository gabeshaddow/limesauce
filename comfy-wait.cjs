'use strict';
// One ComfyUI wait with a heartbeat instead of a fixed deadline (Phase 0 hardening, issue b).
//
// The old wait counted a fixed 15 minutes from submit, so time spent waiting in ComfyUI's queue
// (behind other runs and model swaps) used up the deadline and finished runs were called failed.
// This wait never gives up while the run is queued: it reports 'Waiting in line: N ahead'. While
// the run executes, every progress event, node change or queue move is a heartbeat; only when no
// heartbeat arrives for stallMs is the run called stalled. Errors carry the real cause: ComfyUI's
// error text and node, the node it stalled on, and VRAM free at that moment.
//
// repairRecords() re-checks failed and timed-out generation records against /history and the
// output folder, so runs that finished after the app stopped waiting flip back to success.
const fs = require('node:fs');
const path = require('node:path');

const BASE = require('./comfy-address.cjs').BASE;
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(fetchImpl, url, ms = 5000) {
  try {
    const r = await fetchImpl(url, { signal: AbortSignal.timeout(ms) });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

/** 'VRAM: 1.2 of 31.8 GB free' from /system_stats, or '' when ComfyUI does not answer. */
async function vramLine(fetchImpl, base = BASE) {
  const s = await getJson(fetchImpl, base + '/system_stats', 3000);
  const d = s && Array.isArray(s.devices) && s.devices[0];
  if (!d || !Number(d.vram_total)) return '';
  const gb = (n) => (Number(n) / 1073741824).toFixed(1);
  return `VRAM: ${gb(d.vram_free)} of ${gb(d.vram_total)} GB free`;
}

/** Where a prompt sits in /queue: { state: 'running'|'queued'|'absent', ahead }. */
function queuePlace(q, promptId) {
  const running = (q && q.queue_running) || [];
  const pending = ((q && q.queue_pending) || []).slice().sort((a, b) => Number(a[0]) - Number(b[0]));
  if (running.some((e) => e && e[1] === promptId)) return { state: 'running', ahead: 0 };
  const i = pending.findIndex((e) => e && e[1] === promptId);
  if (i >= 0) return { state: 'queued', ahead: i + running.length };
  return { state: 'absent', ahead: null };
}

/** The execution_error message of a history entry, or null. */
function historyFailure(entry) {
  const msgs = (entry && entry.status && entry.status.messages) || [];
  const f = (msgs.find((m) => m && m[0] === 'execution_error') || [])[1];
  if (f) return f;
  const i = msgs.find((m) => m && m[0] === 'execution_interrupted');
  return i ? { exception_message: 'The run was interrupted in ComfyUI.', node_type: i[1] && i[1].node_type, node_id: i[1] && i[1].node_id } : null;
}

function waitError(kind, message, detail) {
  const e = new Error(message);
  e.detail = { kind, ...detail };
  return e;
}

const mins = (ms) => {
  const m = ms / 60000;
  return m >= 1 ? `${Math.round(m)} minute${Math.round(m) === 1 ? '' : 's'}` : `${Math.round(ms / 1000)} seconds`;
};

/**
 * Wait for a ComfyUI prompt to finish. Resolves with the /history entry on success.
 * o: { base, fetchImpl, stallMs, pollMs, shouldStop, onState, progress, workflow, now, sleep, lostPolls }
 *   progress(): optional live state from the progress WebSocket ({ promptId, phase, node, step, max }).
 *   onState(state): called when the visible state changes ({ phase, ahead, node, nodeType, step, max, lastBeatAt, stallMs }).
 */
// Bug #18: ComfyUI keeps only its last 3 logs, so the context of a failure was gone a few restarts later.
// At failure time copy the tail of ComfyUI's current log onto the error (and so onto the failed record).
// Bounded: at most LOG_TAIL_BYTES of text, whole lines only. ComfyUI's own flags and logs are untouched.
const LOG_DIR = require('./paths.cjs').COMFY_ROOT + '/user';
const LOG_TAIL_BYTES = 8000;
const LOG_TAIL_LINES = 80;
function readLogTail({ dir = LOG_DIR, maxBytes = LOG_TAIL_BYTES, maxLines = LOG_TAIL_LINES, now = () => Date.now() } = {}) {
  try {
    const files = [`comfyui_${require('./comfy-address.cjs').PORT}.log`, 'comfyui.log'].map((n) => path.join(dir, n)).filter((f) => fs.existsSync(f))
      .map((f) => ({ f, m: fs.statSync(f).mtimeMs, size: fs.statSync(f).size })).sort((a, b) => b.m - a.m);
    if (!files.length) return null;
    const { f, size } = files[0];
    const len = Math.min(size, maxBytes + 2048);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(f, 'r');
    try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
    let lines = buf.toString('utf8').split(/\r?\n/);
    if (len < size) lines = lines.slice(1); // first line may be cut
    lines = lines.filter((l, i, a) => l.trim() || i < a.length - 1).slice(-maxLines);
    let text = lines.join('\n').trimEnd();
    while (Buffer.byteLength(text) > maxBytes && text.includes('\n')) text = text.slice(text.indexOf('\n') + 1);
    if (Buffer.byteLength(text) > maxBytes) text = text.slice(-maxBytes);
    return { file: f.replace(/\\/g, '/'), at: new Date(now()).toISOString(), bytes: Buffer.byteLength(text), lines: text ? text.split('\n').length : 0, text };
  } catch { return null; }
}

async function waitForPrompt(promptId, o = {}) {
  try { return await waitForPromptInner(promptId, o); } catch (e) {
    if (e && e.detail && e.detail.kind !== 'cancelled' && o.logTail !== false) {
      const t = (typeof o.logTail === 'function' ? o.logTail : readLogTail)();
      if (t) e.detail.logTail = t;
    }
    throw e;
  }
}

async function waitForPromptInner(promptId, o = {}) {
  const {
    base = BASE, fetchImpl = (...a) => fetch(...a), stallMs = 10 * 60000, pollMs = 1500, shouldStop = null,
    onState = null, progress = null, workflow = null, now = () => Date.now(), sleep = sleepMs, lostPolls = 4,
  } = o;
  const id = String(promptId);
  const st = { phase: 'queued', ahead: null, node: null, nodeType: null, step: null, max: null, lastBeatAt: now(), stallMs };
  let lastSig = '', absent = 0, unreachableSince = null, published = '';
  const nodeType = (n) => (n != null && workflow && workflow[n] && workflow[n].class_type) || null;
  const publish = () => {
    const sig = JSON.stringify([st.phase, st.ahead, st.node, st.step, st.max]);
    if (sig !== published) { published = sig; if (onState) { try { onState({ ...st }); } catch { /* ignore */ } } }
  };
  const fromHistory = async () => {
    const h = await getJson(fetchImpl, `${base}/history/${encodeURIComponent(id)}`);
    const entry = h && h[id];
    if (!entry || !entry.status) return null;
    if (entry.status.status_str === 'success' || entry.status.completed === true && entry.status.status_str !== 'error') return { entry };
    if (entry.status.status_str === 'error') {
      const f = historyFailure(entry) || {};
      const vram = await vramLine(fetchImpl, base);
      const where = f.node_type ? ` (${f.node_type}${f.node_id != null ? `, node ${f.node_id}` : ''})` : '';
      const text = String(f.exception_message || f.message || 'ComfyUI could not finish this run.').trim().slice(0, 900);
      throw waitError('error', `Generation error: ${text}${where}${vram ? `. ${vram}` : ''}`, { node: f.node_id ?? null, nodeType: f.node_type || null, exception: f.exception_type || null, vram });
    }
    return null;
  };
  for (;;) {
    if (shouldStop && shouldStop()) throw waitError('cancelled', 'Cancelled.', {});
    const done = await fromHistory();
    if (done) return done.entry;
    const q = await getJson(fetchImpl, base + '/queue');
    const t = now();
    if (!q) {
      // ComfyUI stops answering HTTP during some heavy renders; that is not progress, but not a stall
      // of this run either until it lasts as long as the stall window.
      unreachableSince = unreachableSince || t;
      if (t - unreachableSince > stallMs) throw waitError('unreachable', `ComfyUI has not answered for ${mins(t - unreachableSince)}. It may be busy with a heavy run or have stopped. Nothing was cancelled.`, {});
    } else {
      unreachableSince = null;
      const place = queuePlace(q, id);
      if (place.state === 'queued') {
        absent = 0;
        if (st.phase !== 'queued' || st.ahead !== place.ahead) st.lastBeatAt = t;
        st.phase = 'queued'; st.ahead = place.ahead;
        st.lastBeatAt = t; // queue wait never counts toward a stall
      } else if (place.state === 'running') {
        absent = 0;
        if (st.phase !== 'running') { st.phase = 'running'; st.ahead = 0; st.lastBeatAt = t; }
      } else {
        // Not queued, not running, not in history: it may have finished between the two calls.
        absent++;
        if (absent >= lostPolls) {
          const late = await fromHistory();
          if (late) return late.entry;
          throw waitError('lost', 'ComfyUI no longer has this run in its queue or its history. It may have restarted while the run was waiting. Nothing was cancelled.', {});
        }
      }
    }
    const p = progress ? (() => { try { return progress(); } catch { return null; } })() : null;
    if (p && p.promptId === id) {
      const sig = `${p.phase}|${p.node}|${p.step}|${p.max}`;
      if (sig !== lastSig) {
        lastSig = sig; st.lastBeatAt = t;
        if (st.phase === 'queued') st.phase = 'running';
        if (p.node != null) { st.node = p.node; st.nodeType = nodeType(p.node); }
        st.step = p.step ?? null; st.max = p.max ?? null;
      }
    }
    publish();
    if (st.phase === 'running' && t - st.lastBeatAt > stallMs) {
      const late = await fromHistory();
      if (late) return late.entry;
      const vram = await vramLine(fetchImpl, base);
      const on = st.nodeType ? ` on ${st.nodeType}${st.node != null ? ` (node ${st.node})` : ''}` : '';
      const step = st.step != null && st.max ? `, step ${st.step} of ${st.max}` : '';
      throw waitError('stalled', `Stalled: no progress for ${mins(t - st.lastBeatAt)} while running${on}${step}.${vram ? ` ${vram}.` : ''} ComfyUI still has the run and nothing was cancelled; if it finishes later, Jobs and History will show it.`, { node: st.node, nodeType: st.nodeType, step: st.step, max: st.max, vram });
    }
    await sleep(pollMs);
  }
}

// ---------- repair of records that finished after the app stopped waiting ----------

/** Text chunks of a PNG (tEXt), e.g. ComfyUI's 'prompt' graph. */
function pngText(file) {
  const out = {};
  let buf;
  try { buf = fs.readFileSync(file); } catch { return out; }
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) return out;
  let i = 8;
  while (i + 8 <= buf.length) {
    const len = buf.readUInt32BE(i), type = buf.toString('latin1', i + 4, i + 8);
    if (type === 'tEXt') {
      const body = buf.subarray(i + 8, i + 8 + len), z = body.indexOf(0);
      if (z > 0) out[body.toString('latin1', 0, z)] = body.toString('utf8', z + 1);
    }
    if (type === 'IEND' || type === 'IDAT' && Object.keys(out).length && out.prompt) break;
    i += 12 + len;
  }
  return out;
}

/** Seeds and prompt texts inside a ComfyUI API graph. */
function graphFacts(graph) {
  const seeds = new Set(), texts = [];
  for (const n of Object.values(graph || {})) {
    const inp = (n && n.inputs) || {};
    for (const k of ['seed', 'noise_seed']) if (Number.isFinite(Number(inp[k])) && typeof inp[k] !== 'object') seeds.add(Number(inp[k]));
    if (typeof inp.text === 'string') texts.push(inp.text);
  }
  return { seeds, texts };
}

const RECHECKABLE = /timed out|Stalled|no longer has this run|has not answered|did not finish in time/i;
/** ComfyUI's SaveVideo lists its clip under images, so the file name says what it is. */
const mediaType = (name) => (/\.(mp4|webm|mov|mkv)$/i.test(name || '') ? 'video' : 'image');
const mediaFromEntry = (entry) => {
  const media = [];
  for (const o of Object.values((entry && entry.outputs) || {})) {
    for (const img of o.images || []) if (img.type === 'output') media.push({ type: mediaType(img.filename), filename: img.filename, subfolder: img.subfolder || '' });
    for (const v of [...(o.videos || []), ...(o.gifs || [])]) if (v.type === 'output' && /\.(mp4|webm|mov|gif)$/i.test(v.filename || '')) media.push({ type: 'video', filename: v.filename, subfolder: v.subfolder || '' });
  }
  return media;
};

/**
 * Re-check failed records. For each error record (not cancelled) with a ComfyUI prompt id:
 * 1. /history/<id> says success -> take its outputs.
 * 2. For timeouts and stalls whose history is gone (ComfyUI restarted): find an image in the output
 *    folder written after the record, whose embedded graph has the record's seed and prompt text.
 * Returns { list, repaired: [{ id, files, from }] }. Never touches success or cancelled records.
 */
async function repairRecords(list, { fetchImpl = (...a) => fetch(...a), base = BASE, outputDir, now = () => Date.now(), maxChecks = 60 } = {}) {
  const repaired = [];
  const used = new Set();
  for (const r of list) for (const m of (r && r.status === 'success' && r.media) || []) if (m && m.filename) used.add(String(m.subfolder || '') + '/' + m.filename);
  let files = null;
  const outputs = () => {
    if (files) return files;
    files = [];
    try {
      for (const n of fs.readdirSync(outputDir)) if (/^Studio_.*\.png$/i.test(n)) { const f = path.join(outputDir, n); files.push({ name: n, file: f, mtime: fs.statSync(f).mtimeMs }); }
    } catch { /* no output folder */ }
    return files;
  };
  let checks = 0;
  for (const r of list) {
    if (!r || r.status !== 'error' || !r.id || /^Cancelled/.test(r.error || '')) continue;
    if (checks++ >= maxChecks) break;
    let media = [];
    const h = await getJson(fetchImpl, `${base}/history/${encodeURIComponent(r.id)}`);
    const entry = h && h[r.id];
    if (entry && entry.status && entry.status.status_str === 'success') media = mediaFromEntry(entry);
    if (!media.length && RECHECKABLE.test(r.error || '') && outputDir) {
      const seed = r.settings && Number.isFinite(Number(r.settings.seed)) ? Number(r.settings.seed) : null;
      const head = String(r.prompt || '').trim().slice(0, 120);
      if (head) {
        const facts = (f) => { let g = null; try { g = JSON.parse(pngText(f.file).prompt || 'null'); } catch { g = null; } return g ? graphFacts(g) : null; };
        const after = outputs().filter((f) => f.mtime >= r.ts && !used.has('/' + f.name) && !used.has('/' + f.name.replace(/\.png$/i, '.mp4'))).sort((a, b) => a.mtime - b.mtime);
        let hit = null;
        if (seed != null) hit = after.find((f) => { const x = facts(f); return x && x.seeds.has(seed) && x.texts.some((t) => t.includes(head)); });
        else {
          // Older records saved no seed: accept only a single image with the same prompt written within 4 h.
          const near = after.filter((f) => f.mtime <= r.ts + 4 * 3600000).filter((f) => { const x = facts(f); return x && x.texts.some((t) => t.includes(head)); });
          if (near.length === 1) hit = near[0];
        }
        if (hit) {
          // A video graph (VHS_VideoCombine, SaveVideo) writes a preview PNG next to the video: point at the video.
          const g = (() => { try { return JSON.parse(pngText(hit.file).prompt || 'null'); } catch { return null; } })();
          const isVideo = g && Object.values(g).some((n) => n && /VideoCombine|SaveVideo|SaveWEBM|CreateVideo/.test(n.class_type || ''));
          const stem = hit.name.replace(/\.png$/i, '');
          const vid = isVideo ? ['.mp4', '.webm', '.mov'].map((x) => stem + x).find((n) => fs.existsSync(path.join(outputDir, n))) : null;
          if (vid) media = [{ type: 'video', filename: vid, subfolder: '' }];
          else if (!isVideo) media = [{ type: 'image', filename: hit.name, subfolder: '' }];
        }
      }
    }
    if (!media.length) continue;
    for (const m of media) used.add(String(m.subfolder || '') + '/' + m.filename);
    const from = r.error;
    r.status = 'success'; r.media = media; r.repaired = { at: now(), from, by: entry && entry.status ? 'history' : 'output file' };
    delete r.error;
    repaired.push({ id: r.id, files: media.map((m) => m.filename), from });
  }
  return { list, repaired };
}

module.exports = { waitForPrompt, readLogTail, LOG_TAIL_BYTES, repairRecords, queuePlace, historyFailure, vramLine, pngText, graphFacts, mediaFromEntry, mediaType, RECHECKABLE };
