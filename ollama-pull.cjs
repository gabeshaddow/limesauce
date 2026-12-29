'use strict';
// Downloads a chat model into Ollama when the owner clicks Download in the chat model menu. Ollama does the
// download itself and keeps the finished parts, so a stopped download carries on later from where it was.
// One at a time. Never starts by itself, never deletes a model, never switches the chat to the new one.
const fs = require('node:fs'), http = require('node:http'), https = require('node:https'), os = require('node:os'), path = require('node:path');
const childProcess = require('node:child_process'), crypto = require('node:crypto');
const { BASE } = require('./ollama.cjs');
const { fitOf, bestToGet, rankOf } = require('./model-rank.cjs');

const GB = 1e9;
// Sizes as the library listed them on 2026-12-22. The real size is read again before a download starts.
const PICKS = [
  { name: 'qwen3.8:27b', note: 'Alibaba. Work, research, coding', gb: 18 },
  { name: 'muse-glimmer-1.5:30b', note: 'Meta. Good at coding', gb: 19 },
  { name: 'nemotron-3.5-lightning:30b', note: 'NVIDIA. Good at many steps', gb: 25 },
  { name: 'gpt-oss:20b', note: 'OpenAI, runs on this PC', gb: 14 },
  { name: 'gemma4:12b', note: 'Google. Light on memory', gb: 8 },
  { name: 'bonsai-2:9b', note: 'Very small', gb: 3.2 },
];

/** What the owner typed or pasted -> the name Ollama uses, or { error }. */
function readName(raw) {
  let s = String(raw || '').trim().replace(/^ollama\s+(run|pull)\s+/i, '').trim();
  if (!s) return { error: 'Type a model name or paste its link.' };
  if (/^https?:\/\//i.test(s) || /^(www\.)?(ollama\.com|huggingface\.co|hf\.co)\//i.test(s)) {
    let u; try { u = new URL(/^https?:/i.test(s) ? s : 'https://' + s); } catch { return { error: 'That link could not be read.' }; }
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    let parts; try { parts = decodeURIComponent(u.pathname).split('/').filter(Boolean); } catch { return { error: 'That link could not be read.' }; }
    if (host === 'ollama.com') s = parts[0] === 'library' ? parts[1] || '' : parts.slice(0, 2).join('/');
    else if (host === 'huggingface.co' || host === 'hf.co') {
      if (parts.length < 2) return { error: 'Paste the link of one model, not a list.' };
      const file = /^(blob|resolve)$/.test(parts[2] || '') ? parts[parts.length - 1] : '';
      s = 'hf.co/' + parts[0] + '/' + parts[1] + (file && /\.gguf$/i.test(file) ? ':' + file : '');
    } else return { error: 'Only links from ollama.com and huggingface.co work here.' };
  }
  const m = /^((?:hf\.co\/)?[\w.-]+(?:\/[\w.-]+)?)(?::([\w.-]+))?$/.exec(s);
  if (!m || s.includes('..') || s.length > 160 || (/^hf\.co\//.test(s) && m[1].split('/').length !== 3)) return { error: 'That does not look like a model name.' };
  if (/(^|-)cloud$/i.test(m[2] || '')) return { error: 'That one runs online, not on this PC.' };
  return { name: m[1] + ':' + (m[2] || 'latest') };
}

/** Where the library keeps the description of a model: its files and their sizes. */
function manifestUrl(name) {
  const [repo, tag] = name.split(':');
  if (repo.startsWith('hf.co/')) return `https://hf.co/v2/${repo.slice(6)}/manifests/${tag}`;
  return `https://registry.ollama.ai/v2/${repo.includes('/') ? repo : 'library/' + repo}/manifests/${tag}`;
}

let cardSeen = null; // a card does not change while the app runs
/** The memory of the biggest graphics card, or null when there is none that can be read. */
const cardBytes = async () => (cardSeen ??= await readCard());
const readCard = () => new Promise((done) => childProcess.execFile('nvidia-smi', ['--query-gpu=memory.total', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 8000 }, (e, so) => { const n = Math.max(0, ...String(so || '').trim().split(/\r?\n/).map(Number).filter(Number.isFinite)); done(e || !n ? null : n * 1048576); }));
const modelsDir = () => process.env.OLLAMA_MODELS || path.join(os.homedir(), '.ollama', 'models');
function freeBytes(dir) { for (let d = dir; ; d = path.dirname(d)) { try { const s = fs.statfsSync(d); return Number(s.bavail) * Number(s.bsize); } catch { if (path.dirname(d) === d) return null; } } }

/** Bytes of these files that Ollama already has, finished or half done (half done files are full length but mostly empty, so what they really take up counts). */
function bytesHere(layers, dir = path.join(modelsDir(), 'blobs')) {
  let n = 0;
  for (const l of layers) {
    const f = path.join(dir, String(l.digest || '').replace(':', '-'));
    try { fs.statSync(f); n += Number(l.size) || 0; continue; } catch { /* not finished */ }
    try { n += Math.min(Number(l.size) || 0, (fs.statSync(f + '-partial').blocks || 0) * 512); } catch { /* not started */ }
  }
  return n;
}

const older = (a, b) => { const n = (v) => String(v).replace(/^v/, '').split('-')[0].split('.').map(Number), x = n(a), y = n(b); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0); return false; };
/** Ollama fetches its own updates, and they go in when it restarts. */
const needsNewer = (need, has) => `This model needs ${need ? 'Ollama ' + need : 'a newer Ollama'}${has ? ', and you have ' + has : ''}. Right-click the Ollama icon near the clock and pick Restart to update, or get it from their site. Then try again.`;

function plainError(msg) {
  // Addresses and file hashes hold random digits that look like error codes.
  const t = String(msg || '').replace(/https?:\/\/[^\s"]+/g, '').replace(/[0-9a-f]{16,}/gi, '');
  if (/newer version|requires a newer|requires ollama|\b412\b/i.test(t)) return needsNewer((/version v?([\d.]+\d) or newer/i.exec(t) || [])[1], (/current version is v?([\d.]+\d)/i.exec(t) || [])[1]);
  if (/no space|not enough space|disk full/i.test(t)) return 'The drive is full.';
  if (/does not exist|not found|\b404\b|file does not/i.test(t)) return 'No model with that name was found.';
  if (/\b401\b|\b403\b|unauthorized|gated|denied/i.test(t)) return 'That model is private or needs you to accept its terms on its own page first.';
  if (/ECONN|fetch failed|terminated|socket|aborted|max retries|no such host|dial tcp|timeout|connection|\bEOF\b/i.test(t)) return 'The download was cut off. Check that Ollama and the internet are on, then press Download again. It carries on from where it was.';
  return 'The download stopped: ' + t.slice(0, 160);
}

/** Ask Ollama to download. Plain http, because fetch gives up after five quiet minutes and checking a big file on a slow drive can take longer. */
const askPull = (base, body, signal) => new Promise((done, bad) => {
  const u = new URL(base + '/api/pull');
  const q = (u.protocol === 'https:' ? https : http).request(u, { method: 'POST', headers: { 'content-type': 'application/json' }, signal }, done);
  q.on('error', bad); q.end(JSON.stringify(body));
});

function createPuller({ base = BASE, fetchImpl = globalThis.fetch, installed = async () => [], onChange = () => {}, card = cardBytes, ram = os.totalmem(), free = () => freeBytes(modelsDir()), here = bytesHere, now = () => Date.now(), label = (n) => n, version = async () => { try { return (await (await fetch(base + '/api/version', { signal: AbortSignal.timeout(4000) })).json()).version || null; } catch { return null; } }, wait = 1500 } = {}) {
  let job = null, ctl = null, sent = 0; // job: { name, label, status: starting|downloading|checking|done|stopped|error, done, total, error, over, update } (over: trying again will not help, update: Ollama itself is too old)
  const snap = () => (job ? { ...job } : null);
  const tell = (force) => { const t = now(); if (force || t - sent > 400) { sent = t; onChange(snap()); } };
  const active = () => !!job && ['starting', 'downloading', 'checking'].includes(job.status);
  // The same model can be here under another tag (latest and q4_K_M): Ollama's digest is the hash of its description.
  const has = async (name, digest) => ((await installed()) || []).some((m) => m.name === name || (!!digest && m.digest === digest));

  /** The real size of a model, before anything is downloaded. */
  async function inspect(raw) {
    const n = readName(raw); if (n.error) return { ok: false, error: n.error };
    let r;
    try { r = await fetchImpl(manifestUrl(n.name), { headers: { accept: 'application/vnd.docker.distribution.manifest.v2+json' }, signal: AbortSignal.timeout(15000) }); }
    catch { return { ok: false, error: 'The model library did not answer. Check the internet connection.' }; }
    if (!r.ok) {
      if (r.status === 400 && n.name.startsWith('hf.co/')) return { ok: false, error: 'That page has no GGUF file, the kind Ollama can run. Look for a GGUF version of it.' };
      return { ok: false, error: r.status >= 500 || r.status === 429 ? 'The model library is busy. Try again in a minute.' : plainError(r.status) };
    }
    let j, digest = ''; try { const t = await r.text(); digest = crypto.createHash('sha256').update(t).digest('hex'); j = JSON.parse(t); } catch { return { ok: false, error: 'The model library sent an answer that could not be read.' }; }
    const layers = Array.isArray(j.layers) ? j.layers : [];
    const bytes = layers.reduce((a, l) => a + (Number(l.size) || 0), 0);
    if (!layers.some((l) => /image\.(model|tensor)/.test(l.mediaType || '')) || !bytes) return { ok: false, error: 'That one runs online or has no files to download.' };
    // The library also says which Ollama a model needs and what it can do. Not every model has this, so no answer is fine.
    let info = {};
    if (j.config?.digest && !n.name.startsWith('hf.co/')) { try { const c = await fetchImpl(manifestUrl(n.name).replace(/manifests\/[^/]+$/, 'blobs/' + j.config.digest), { signal: AbortSignal.timeout(8000) }); if (c.ok) info = JSON.parse(await c.text()) || {}; } catch { /* not there */ } }
    if (Array.isArray(info.capabilities) && info.capabilities.length && !info.capabilities.includes('completion')) return { ok: false, error: 'That model cannot chat, so it is no use here.' };
    const has1 = info.requires ? await version() : null;
    const update = has1 && older(has1, info.requires) ? needsNewer(info.requires, has1) : '';
    return { ok: true, name: n.name, label: label(n.name), bytes, layers, digest, update, fit: fitOf(bytes, await card(), ram), have: await has(n.name, digest) };
  }
  async function look(raw) { const { layers, digest, update, ...r } = await inspect(raw); return r; }

  async function picks() {
    const have = (await installed()) || [], c = await card();
    const best = bestToGet({ card: c, ram });
    const order = [...PICKS].sort((a, b) => (b.name === best?.name) - (a.name === best?.name)); // the best one first
    return { ok: true, picks: order.map((p) => ({ best: p.name === best?.name ? best.why : '', name: p.name, label: label(p.name), note: p.note, bytes: p.gb * GB, fit: fitOf(p.gb * GB, c, ram), have: have.some((m) => m.name === p.name || (rankOf(p.name) !== Infinity && rankOf(m.name) === rankOf(p.name))) })), job: snap(), free: free() };
  }

  async function run(job, signal) {
    const r = await askPull(base, { model: job.name, stream: true }, signal);
    const parts = new Map(), dec = new TextDecoder(); let buf = '', good = false;
    const line = (l) => {
      if (!l.trim()) return;
      const before = job.status; let m; try { m = JSON.parse(l); } catch { throw new Error('Ollama answered ' + r.statusCode); }
      if (m.error) throw new Error(m.error);
      if (m.status === 'success') { good = true; return; }
      if (m.digest && m.total) {
        parts.set(m.digest, { t: m.total, c: m.completed || 0 });
        const v = [...parts.values()];
        job.done = v.reduce((a, x) => a + x.c, 0); job.total = Math.max(job.total, v.reduce((a, x) => a + x.t, 0)); job.status = 'downloading';
      } else if (/^verifying|^writing/.test(m.status || '')) job.status = 'checking';
      tell(job.status !== before);
    };
    for await (const chunk of r) { buf += dec.decode(chunk, { stream: true }); let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); line(l); } }
    line(buf);
    if (!good) throw new Error(r.statusCode >= 400 ? 'Ollama answered ' + r.statusCode : 'terminated');
  }

  async function start(raw) {
    if (active()) return { ok: false, error: job.label + ' is still downloading. One at a time.' };
    const n = readName(raw); if (n.error) return { ok: false, error: n.error };
    const prev = job, same = prev && prev.name === n.name;
    const mine = job = { name: n.name, label: label(n.name), status: 'starting', done: same ? prev.done : 0, total: same ? prev.total : 0, error: '' };
    const c = ctl = new AbortController(); tell(true);
    // A refused start puts back what was there, so a stopped download never disappears.
    const fail = (error) => {
      if (c.signal.aborted) return { ok: true, job: snap() };
      if (job === mine) { job = same ? { ...prev, status: 'error', error } : prev; tell(true); }
      return { ok: false, error };
    };
    if ((await installed()) === null) return fail('Ollama is not running. Open Ollama, then try again.');
    const l = await inspect(n.name); if (!l.ok) return fail(l.error);
    if (l.update) { fail(l.update); if (!c.signal.aborted) { job = { ...(same ? prev : mine), status: 'error', error: l.update, update: true }; tell(true); } return { ok: true, job: snap() }; }
    if (l.have) return fail('That model is already on this PC.');
    const room = free(), need = l.bytes - Math.max(here(l.layers), same ? prev.done : 0);
    if (room !== null && need + 5 * GB > room) return fail(`This needs ${Math.ceil(need / GB)}${need < l.bytes ? ' more' : ''} GB and the drive has ${Math.floor(room / GB)} GB free.`);
    if (c.signal.aborted) return { ok: true, job: snap() };
    mine.total = l.bytes; tell(true);
    run(mine, c.signal).then(async () => {
      // Only a model that can chat is listed. Asked twice, because Ollama can be slow right after a big download.
      let list = await installed();
      const there = () => list === null || list.some((m) => m.name === n.name || m.digest === l.digest);
      if (!there()) { await new Promise((r) => setTimeout(r, wait)); list = await installed(); }
      mine.done = mine.total;
      if (there()) mine.status = 'done'; else { mine.status = 'error'; mine.over = true; mine.error = 'It downloaded, but this model cannot chat, so it is not in your list.'; }
    }, (e) => {
      if (c.signal.aborted) mine.status = 'stopped'; else { mine.status = 'error'; mine.error = plainError([e && e.message, e && e.cause && e.cause.code].filter(Boolean).join(' ')); mine.update = /^This model needs/.test(mine.error); }
    }).then(() => { if (job === mine) tell(true); });
    return { ok: true, job: snap() };
  }
  function stop() { if (active()) { job.status = 'stopped'; ctl.abort(); tell(true); } return { ok: true, job: snap() }; }
  /** The owner has seen it: a finished, stopped or failed download leaves the menu. */
  function clear() { if (job && !active()) { job = null; tell(true); } return { ok: true, job: snap() }; }
  return { look, picks, start, stop, clear, job: snap };
}
module.exports = { cardBytes, createPuller, bytesHere, readName, manifestUrl, fitOf, plainError, PICKS };
