'use strict';
// IPC + main-process jobs for the YouTube Suite (Faceless and Fireplace share it).
// Jobs live in main, survive tab switches, push 'cc:yt:changed', and stop only on
// Cancel. Latest results are saved to <dataDir>/yt-suite.json so the panels open
// on real cached data with its source and time. Every handler is security-gated.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { createYtData } = require('./yt-data.cjs');
const score = require('./yt-score.cjs');
const pack = require('./yt-pack.cjs');
const { createYtWatch, SEED_COMPETITORS, SEED_NICHES, OWN_CHANNEL } = require('./yt-watch.cjs');

function readJson(p, fb) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fb; } }
function writeJson(p, d) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(d, null, 2)); }

/** Keyword research: suggest expansion, then score the seed and the top suggestions. */
async function keywordResearch(data, seed, { scoreTop = 3, mode = 'quick', now = Date.now(), onProgress = () => {}, cancelled = () => false } = {}) {
  const opts = mode === 'full' ? {} : { letters: false };
  onProgress({ step: 'Expanding search suggestions' });
  const exp = await data.expand(seed, opts);
  if (cancelled()) throw new Error('Cancelled.');
  const kws = exp.data.keywords;
  const toScore = [seed, ...kws.map(k => k.keyword).filter(k => k.toLowerCase() !== seed.toLowerCase())].slice(0, scoreTop + 1);
  const scored = [];
  for (const [i, kw] of toScore.entries()) {
    if (cancelled()) throw new Error('Cancelled.');
    onProgress({ step: `Scoring "${kw}" (${i + 1} of ${toScore.length})` });
    const s = await data.search(kw, 20);
    if (!s.ok) { scored.push({ keyword: kw, error: s.error }); continue; }
    const subsByChannel = {};
    for (const id of [...new Set(s.data.map(r => r.channelId).filter(Boolean))]) {
      if (cancelled()) throw new Error('Cancelled.');
      const c = await data.channelSubs(id);
      if (c.ok && Number.isFinite(c.data.subscribers)) subsByChannel[id] = c.data.subscribers;
    }
    const datesById = {};
    for (const r of s.data.slice(0, 5)) { const v = await data.video(r.id); if (v.ok && v.data.uploadDate) datesById[r.id] = v.data.uploadDate; }
    const ks = score.keywordScore(kw, s.data, { subsByChannel, datesById, now });
    scored.push({ ...ks, top: s.data.slice(0, 20).map(r => ({ id: r.id, title: r.title, views: r.views, channel: r.channel, subscribers: subsByChannel[r.channelId] ?? null, uploadDate: datesById[r.id] || null, duration: r.duration })), source: s.source + ' + yt-dlp channel pages', fetchedAt: s.fetchedAt });
  }
  return { seed, mode, suggestions: kws.slice(0, 60), suggestQueries: exp.data.queries, suggestErrors: exp.data.errors, suggestSource: exp.source, suggestAt: exp.fetchedAt, scored, at: new Date(now).toISOString() };
}

/** Niche outliers: search the niche, compare each result with its own channel's median. */
async function nicheOutliers(data, niche, { now = Date.now(), maxChannels = 12, onProgress = () => {}, cancelled = () => false } = {}) {
  const s = await data.search(niche, 20);
  if (!s.ok) throw new Error(s.error);
  const rows = [];
  const channels = [...new Set(s.data.map(r => r.channelId).filter(Boolean))].slice(0, maxChannels);
  for (const [i, id] of channels.entries()) {
    if (cancelled()) throw new Error('Cancelled.');
    onProgress({ step: `Channel ${i + 1} of ${channels.length}` });
    const tab = await data.channel(id, 30);
    if (!tab.ok) continue;
    const o = score.outliers(tab.data.videos, { now });
    for (const r of s.data.filter(x => x.channelId === id)) {
      const m = o.median ? r.views / o.median : null;
      rows.push({ ...r, channelMedian: o.median, subscribers: tab.data.subscribers, multiple: m == null ? null : Math.round(m * 10) / 10, tier: m == null ? 0 : score.outlierTier(m) });
    }
  }
  rows.sort((a, b) => (b.multiple || 0) - (a.multiple || 0));
  return { niche, rows, source: 'yt-dlp ytsearch20 + channel uploads', at: new Date(now).toISOString() };
}

function run(exe, args, timeoutMs = 600000) {
  return new Promise((resolve) => execFile(exe, args, { windowsHide: true, maxBuffer: 32 * 1024 * 1024, timeout: timeoutMs }, (err, out, errOut) => resolve({ ok: !err, out: String(out || ''), err: String(errOut || ''), error: err ? String(err.message) : '' })));
}

async function probeFile(ffprobe, file) {
  const r = await run(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], 60000);
  if (!r.ok) return { ok: false, error: r.err.trim() || r.error };
  const j = JSON.parse(r.out);
  const v = (j.streams || []).find(s => s.codec_type === 'video');
  const [num, den] = String(v && v.r_frame_rate || '0/1').split('/').map(Number);
  return { ok: true, duration: Number(j.format && j.format.duration) || 0, width: v ? v.width : 0, height: v ? v.height : 0, fps: den ? Math.round(num / den * 100) / 100 : 0, codec: v ? v.codec_name : null, pixFmt: v ? v.pix_fmt : null, bitrate: Number(j.format && j.format.bit_rate) || null, hasAudio: (j.streams || []).some(s => s.codec_type === 'audio') };
}

/** Integrated loudness and true peak via ffmpeg ebur128 (first `seconds` of the file). */
async function loudness(ffmpeg, file, seconds = 600) {
  const r = await run(ffmpeg, ['-hide_banner', '-nostats', '-t', String(seconds), '-i', file, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-'], 900000);
  const tail = r.err.slice(r.err.lastIndexOf('Summary:'));
  const I = /I:\s*(-?[\d.]+)\s*LUFS/.exec(tail), P = /Peak:\s*(-?[\d.]+)\s*dBFS/.exec(tail);
  if (!I) return { ok: false, error: 'No loudness summary from ffmpeg.' };
  return { ok: true, lufs: Number(I[1]), truePeak: P ? Number(P[1]) : null, window: seconds };
}

function registerYtIpc({ ipcMain, getWin, isLocked, lockedReply, dataDir, ytdlp, ffmpegDir, serverJson, hermesEnv }) {
  const cacheDir = path.join(dataDir, 'yt-cache');
  const statePath = path.join(dataDir, 'yt-suite.json');
  const data = createYtData({ ytdlp, cacheDir });
  const watch = createYtWatch({ data, cacheDir, ffmpeg: path.join(ffmpegDir, 'ffmpeg.exe') });
  const chat = pack.createLocalLlm({ serverJson });
  const ffprobe = path.join(ffmpegDir, 'ffprobe.exe'), ffmpeg = path.join(ffmpegDir, 'ffmpeg.exe');

  const state = () => readJson(statePath, { keywords: {}, niches: {}, competitors: null, audit: null, titles: null, competitorList: SEED_COMPETITORS });
  const saveState = (fn) => { const s = state(); fn(s); writeJson(statePath, s); };
  const jobs = new Map();
  const push = () => { try { const w = getWin(); if (w && !w.isDestroyed()) require('./event-stream.cjs').emit('cc:yt:changed', listJobs()); } catch {} };
  const listJobs = () => [...jobs.values()].map(({ cancelFlag, ...j }) => j).slice(-20);

  function startJob(kind, label, fn) {
    for (const j of jobs.values()) if (j.kind === kind && j.label === label && j.status === 'running') return { ok: true, id: j.id, already: true };
    const id = kind + '-' + Date.now().toString(36);
    const job = { id, kind, label, status: 'running', step: 'Starting', startedAt: new Date().toISOString(), cancelFlag: false };
    jobs.set(id, job); push();
    const ctx = { onProgress: (p) => { job.step = p.step || job.step; push(); }, cancelled: () => job.cancelFlag };
    Promise.resolve().then(() => fn(ctx)).then((result) => {
      if (job.cancelFlag) { job.status = 'cancelled'; job.step = 'Cancelled'; }
      else { job.status = 'done'; job.step = 'Done'; job.result = result; }
    }).catch((err) => { job.status = job.cancelFlag ? 'cancelled' : 'error'; job.error = String(err && err.message || err); }).finally(() => { job.endedAt = new Date().toISOString(); push(); });
    return { ok: true, id };
  }

  const gate = (fn) => async (e, ...a) => {
    if (isLocked()) return lockedReply();
    try { return await fn(...a); } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
  };

  ipcMain.handle('cc:yt:state', gate(() => ({ ok: true, state: state(), jobs: listJobs(), season: score.seasonCalendar(), seedNiches: SEED_NICHES, own: OWN_CHANNEL, formulas: { keyword: score.KEYWORD_FORMULA, title: score.TITLE_FORMULA }, rpm: score.earningsEstimate(0), limiter: data.limiterStats() })));
  ipcMain.handle('cc:yt:jobs', gate(() => ({ ok: true, jobs: listJobs() })));
  ipcMain.handle('cc:yt:cancel', gate((id) => { const j = jobs.get(String(id)); if (!j || j.status !== 'running') return { ok: false, error: 'No running job with that id.' }; j.cancelFlag = true; j.step = 'Cancelling'; push(); return { ok: true }; }));

  ipcMain.handle('cc:yt:keywords', gate((seed, o = {}) => {
    const s = String(seed || '').trim().slice(0, 80);
    if (!s) return { ok: false, error: 'Type a keyword first.' };
    return startJob('keywords', s, async (ctx) => {
      const r = await keywordResearch(data, s, { scoreTop: Math.min(5, Math.max(0, Number(o.scoreTop ?? 2))), mode: o.mode === 'full' ? 'full' : 'quick', ...ctx });
      saveState(st => { st.keywords = st.keywords || {}; st.keywords[s.toLowerCase()] = r; });
      return r;
    });
  }));
  ipcMain.handle('cc:yt:niche', gate((niche) => {
    const n = String(niche || '').trim().slice(0, 80);
    if (!n) return { ok: false, error: 'Type a niche first.' };
    return startJob('niche', n, async (ctx) => { const r = await nicheOutliers(data, n, ctx); saveState(st => { st.niches = st.niches || {}; st.niches[n.toLowerCase()] = r; }); return r; });
  }));
  ipcMain.handle('cc:yt:competitors', gate((o = {}) => startJob('competitors', 'competitors', async (ctx) => {
    ctx.onProgress({ step: 'Reading competitor uploads' });
    const list = state().competitorList || SEED_COMPETITORS;
    const r = await watch.competitors({ list, fresh: !!o.fresh });
    const out = { ...r, at: new Date().toISOString() };
    saveState(st => { st.competitors = out; });
    return out;
  })));
  ipcMain.handle('cc:yt:setCompetitors', gate((list) => {
    const clean = (Array.isArray(list) ? list : []).map(c => ({ id: String(c.id || '').trim(), name: String(c.name || '').trim().slice(0, 60), handle: String(c.handle || '').trim() })).filter(c => /^UC[\w-]{22}$/.test(c.id)).slice(0, 25);
    if (!clean.length) return { ok: false, error: 'Each competitor needs a channel id starting with UC.' };
    saveState(st => { st.competitorList = clean; });
    return { ok: true, list: clean };
  }));
  ipcMain.handle('cc:yt:audit', gate((o = {}) => startJob('audit', 'own channel', async (ctx) => {
    const r = await watch.ownAudit({ fresh: !!o.fresh, onProgress: (p) => ctx.onProgress({ step: `Reading upload ${p.done + 1} of ${p.total}` }) });
    if (!r.ok) throw new Error(r.error);
    const out = { ...r, at: new Date().toISOString() };
    saveState(st => { st.audit = out; });
    return out;
  })));
  ipcMain.handle('cc:yt:titles', gate((o = {}) => startJob('titles', String(o.brief || '').slice(0, 40) || 'titles', async (ctx) => {
    ctx.onProgress({ step: 'Writing titles with the local chat model' });
    const st = state();
    const recent = (o.recent && o.recent.length ? o.recent : ((st.audit && st.audit.rows) || []).map(r => r.title)).slice(0, 10);
    const rules = o.kind === 'faceless' ? null : require('./prompt-library.cjs').approvedText(dataDir, 'yt-title-rules');
    const r = await pack.generateTitles(chat, { kind: o.kind === 'faceless' ? 'faceless' : 'fireplace', brief: String(o.brief || ''), keywords: (o.keywords || []).map(String), recent, verified4k: !!o.verified4k, n: 5, rulesText: rules && rules.text, rulesVersion: rules && rules.v });
    saveState(s2 => { s2.titles = { ...r, brief: o.brief, kind: o.kind }; });
    return r;
  })));
  ipcMain.handle('cc:yt:scoreTitle', gate((title, o = {}) => ({ ok: true, ...score.titleScore(String(title || ''), { keywords: o.keywords || [], recent: o.recent || ((state().audit && state().audit.rows) || []).map(r => r.title), verified4k: !!o.verified4k }) })));
  ipcMain.handle('cc:yt:chapters', gate((tracks, totalSec) => ({ ok: true, ...pack.chaptersFromTracks(Array.isArray(tracks) ? tracks : [], Number(totalSec) || 0) })));
  ipcMain.handle('cc:yt:prepublish', gate((o = {}) => startJob('prepublish', path.basename(String(o.file || '')), async (ctx) => {
    const file = String(o.file || '');
    if (!fs.existsSync(file)) throw new Error('Video file not found.');
    ctx.onProgress({ step: 'Reading the file with ffprobe' });
    const probe = await probeFile(ffprobe, file);
    if (!probe.ok) throw new Error(probe.error);
    ctx.onProgress({ step: 'Measuring loudness (first 10 minutes)' });
    const loud = probe.hasAudio ? await loudness(ffmpeg, file, 600) : null;
    const chapters = Array.isArray(o.tracks) && o.tracks.length ? pack.chaptersFromTracks(o.tracks, probe.duration) : (o.chaptersText ? { chapters: String(o.chaptersText).split(/\r?\n/).map(l => /^(\d+:)?\d+:\d{2}\s+(.+)$/.exec(l.trim())).filter(Boolean).map(m => ({ start: m[0].split(/\s+/)[0].split(':').map(Number).reduce((a, n) => a * 60 + n, 0), label: m[2] })) } : null);
    const audit = pack.prepublishAudit({ probe, title: String(o.title || ''), description: String(o.description || ''), tags: o.tags || [], thumbnailText: String(o.thumbnailText || ''), chapters, tier4k: !!o.tier4k, loudness: loud && loud.ok ? loud : null, seam: o.seam || null, variety: o.variety || null });
    return { file, probe, loudness: loud, ...audit, source: 'ffprobe + ffmpeg ebur128', at: new Date().toISOString() };
  })));

  return { data, watch, jobs, keywordResearch: (s, o) => keywordResearch(data, s, o) };
}

module.exports = { registerYtIpc, keywordResearch, nicheOutliers, probeFile, loudness };
