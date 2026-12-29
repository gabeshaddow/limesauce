'use strict';
// Competitor and own-channel tracking for the YouTube Suite.
// Pure: auditVideos (per-upload flags), competitorSummary, newUploads,
// notableChanges (what the daily cron reports). Runtime: createYtWatch wires
// them to yt-data (yt-dlp, RSS) plus Windows' built-in OCR for thumbnail text.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { outliers, median, jaccard, dateMs } = require('./yt-score.cjs');
const { resolutionGate } = require('./yt-pack.cjs');

const DAY = 86400000;
// The owner's channel comes from owner.json (Settings > Profile).
const OWN_CHANNEL = require('./owner-core.cjs').ownChannel();
// Watched channels and niches: the personal pack's youtube-research.json, or none on a fresh install.
const research = require('./personal-pack.cjs').read('youtube-research', {}) || {};
const SEED_COMPETITORS = (Array.isArray(research.competitors) ? research.competitors : []).filter((c) => c && c.id);
// digestNiches (optional) picks which niches the daily digest checks; default all of them.
const SEED_NICHES = Array.isArray(research.digestNiches) ? research.digestNiches.map(String) : (Array.isArray(research.niches) ? research.niches : []).filter((n) => n && n.id).map((n) => String(n.id));

const AMBIENCE_RE = /\b(fireplace|jazz|ambience|ambient|lo-?fi|cozy|relax|sleep|rain|cabin|study)\b/i;
const CLAIM_4K_RE = /\b(4k|uhd|ultra\s*hd|2160p)\b/i;

/** Flags for every upload. videos: full metadata rows (yt-data parseVideoMeta) + optional thumbText. */
function auditVideos(videos, { now = Date.now() } = {}) {
  const list = (videos || []).slice().sort((a, b) => (dateMs(b.uploadDate) || 0) - (dateMs(a.uploadDate) || 0));
  const amb = list.filter(v => AMBIENCE_RE.test(v.title || ''));
  const other = list.filter(v => !AMBIENCE_RE.test(v.title || ''));
  const longs = amb.filter(v => !Number.isFinite(v.duration) || v.duration >= 61);
  const o = outliers(longs, { now });
  const byId = new Map(o.rows.map(r => [r.id, r]));
  const rows = amb.map((v, i) => {
    const flags = [];
    const rg = resolutionGate(v);
    const claimText = [v.title, (v.tags || []).join(' '), v.thumbText || ''].join(' ');
    if (v.height && v.height !== 1080 && v.height !== 2160) flags.push({ id: 'odd-resolution', text: `${v.width}x${v.height}, not 1920x1080 or 3840x2160` });
    if (CLAIM_4K_RE.test(claimText) && !rg.is4k) flags.push({ id: 'false-4k', text: `Says 4K (${CLAIM_4K_RE.test(v.thumbText || '') ? 'thumbnail' : 'title or tags'}) but the video is ${v.width}x${v.height}` });
    if (Number.isFinite(v.fps) && v.fps < 30) flags.push({ id: 'low-fps', text: `${v.fps} fps (benchmarks run at 30 or 60)` });
    const realChapters = (v.chapters || []).filter(c => !/untitled chapter|video duration/i.test(c.title));
    if (realChapters.length < 3) flags.push({ id: 'no-chapters', text: (v.chapters || []).length ? `Broken auto chapters: ${(v.chapters || []).map(c => c.title).slice(0, 2).join(', ')}` : 'No chapters' });
    const prev = amb[i + 1];
    const gap = prev && dateMs(v.uploadDate) && dateMs(prev.uploadDate) ? (dateMs(v.uploadDate) - dateMs(prev.uploadDate)) / DAY : null;
    if (gap != null && gap < 3) flags.push({ id: 'too-close', text: `Uploaded ${Math.round(gap)} day(s) after the previous release` });
    const near = amb.filter(x => x.id !== v.id).map(x => ({ x, sim: jaccard(v.title, x.title) }));
    const dupThumb = amb.slice(i + 1).filter(x => thumbRepeats(v.thumbText, x.thumbText));
    if (dupThumb.length) flags.push({ id: 'repeat-thumbnail', text: `Thumbnail text repeats ${dupThumb.length} earlier upload(s): "${String(v.thumbText).replace(/\s*\/\s*/g, ' ')}"` });
    const simTitle = near.filter(n => n.sim >= 0.5);
    if (simTitle.length) flags.push({ id: 'repeat-title', text: `Title pattern overlaps ${simTitle.length} other upload(s)` });
    const r = byId.get(v.id) || {};
    return { id: v.id, title: v.title, uploadDate: v.uploadDate, duration: v.duration, views: v.views, width: v.width, height: v.height, fps: v.fps, chapters: realChapters.length, thumbText: v.thumbText || null, multiple: r.multiple ?? null, viewsPerDay: r.viewsPerDay ?? null, flags };
  });
  const count = (id) => rows.filter(r => r.flags.some(f => f.id === id)).length;
  const summary = {
    ambienceVideos: rows.length, otherVideos: other.length, channelMedianViews: o.median, totalViews: rows.reduce((a, r) => a + (r.views || 0), 0),
    falseFourK: count('false-4k'), oddResolution: count('odd-resolution'), lowFps: count('low-fps'), noChapters: count('no-chapters'), tooClose: count('too-close'), repeatThumbnail: count('repeat-thumbnail'),
    mixedAudience: other.length > 0 ? `${other.length} non-ambience uploads (music videos, studio footage, Shorts) share the channel, so recommendations get mixed signals.` : null,
  };
  return { rows, summary };
}

/** Keep OCR words only: drop unreadable fragments (replacement characters, symbol soup). */
function cleanOcr(t) {
  return String(t || '').split(' / ').map(seg => seg.split(/\s+/).filter(w => w && !/�/.test(w) && /^[\p{L}\p{N}+'!?.&-]+$/u.test(w) && (/^[\p{Lu}\p{N}+'!?.&-]+$/u.test(w) || /^\p{Lu}?\p{Ll}+$/u.test(w))).join(' ')).filter(Boolean).join(' / ');
}

function normThumb(s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9+]+/g, ' ').trim(); }

/** Two thumbnails repeat when they open with the same two words or share half their words. */
function thumbRepeats(a, b) {
  const A = normThumb(a).split(' ').filter(Boolean), B = normThumb(b).split(' ').filter(Boolean);
  if (A.length < 2 || B.length < 2) return false;
  if (A[0] === B[0] && A[1] === B[1]) return true;
  const SA = new Set(A), SB = new Set(B);
  let inter = 0; for (const w of SA) if (SB.has(w)) inter++;
  return inter / (SA.size + SB.size - inter) >= 0.5;
}

/** Upload cadence, lengths and outliers for one competitor. */
function competitorSummary(channel, videos, { now = Date.now(), rss = [] } = {}) {
  const dates = new Map(rss.map(r => [r.id, r.published]));
  const rows = (videos || []).map(v => ({ ...v, uploadDate: v.uploadDate || dates.get(v.id) || null }));
  const o = outliers(rows, { now });
  const longs = rows.filter(v => !Number.isFinite(v.duration) || v.duration >= 61);
  const ds = rss.map(r => dateMs(r.published)).filter(Boolean).sort((a, b) => b - a);
  const gaps = ds.slice(1).map((d, i) => (ds[i] - d) / DAY);
  return {
    channel, median: o.median, videosCounted: o.count,
    medianLengthSec: median(longs.map(v => v.duration)),
    cadenceDays: gaps.length ? Math.round(median(gaps) * 10) / 10 : null,
    outliers: o.rows.filter(r => r.tier >= 3).slice(0, 10),
    top: o.rows.slice(0, 5),
  };
}

/** Video ids in `current` that were not in `previous`. */
function newUploads(previousIds, current) {
  const prev = new Set(previousIds || []);
  return (current || []).filter(v => v && v.id && !prev.has(v.id));
}

/**
 * What the daily cron posts: a new niche or competitor outlier at 5x or more that was
 * not reported before, and own videos above their expected curve (views per day at
 * least 2x the channel's median views per day).
 */
function notableChanges({ prevReported = [], competitorOutliers = [], nicheOutliers = [], own = [] }) {
  const seen = new Set(prevReported);
  const items = [];
  for (const r of [...competitorOutliers, ...nicheOutliers]) {
    if ((r.multiple || 0) >= 5 && !seen.has('o:' + r.id)) items.push({ key: 'o:' + r.id, text: `${r.channel || 'Channel'}: "${r.title}" at ${r.multiple}x its channel median (${(r.views || 0).toLocaleString('en-US')} views)`, url: 'https://youtu.be/' + r.id });
  }
  const vpd = own.map(r => r.viewsPerDay).filter(Number.isFinite);
  const med = median(vpd);
  for (const r of own) {
    if (med && Number.isFinite(r.viewsPerDay) && r.viewsPerDay >= 2 * med && r.viewsPerDay >= 10 && !seen.has('u:' + r.id + ':' + Math.floor((r.views || 0) / 500))) items.push({ key: 'u:' + r.id + ':' + Math.floor((r.views || 0) / 500), text: `Your video "${r.title}" is above its expected curve: ${r.viewsPerDay} views a day vs a channel median of ${Math.round(med)}`, url: 'https://youtu.be/' + r.id });
  }
  return items;
}

/**
 * What one daily run posts, given the saved daily state.
 * - First run (no baseline yet): every current item is recorded as seen and NOTHING is posted.
 * - Later runs: only outliers not seen in earlier runs, sorted by multiple, at most `maxOutliers`
 *   (default 5), plus own-video changes. Everything found is added to the seen list.
 */
function dailyDigest({ state = {}, competitorOutliers = [], nicheOutliers = [], own = [], maxOutliers = 5, now = Date.now() }) {
  const reported = Array.isArray(state.reported) ? state.reported : [];
  const all = notableChanges({ prevReported: reported, competitorOutliers, nicheOutliers, own });
  // The same video can show up as a niche and a competitor outlier: keep its best multiple once.
  const multipleOf = new Map();
  for (const r of [...competitorOutliers, ...nicheOutliers]) multipleOf.set(r.id, Math.max(multipleOf.get(r.id) || 0, r.multiple || 0));
  const outlierItems = all.filter(i => i.key.startsWith('o:')).sort((a, b) => (multipleOf.get(b.key.slice(2)) || 0) - (multipleOf.get(a.key.slice(2)) || 0));
  const ownItems = all.filter(i => i.key.startsWith('u:'));
  const seen = [...new Set([...reported, ...all.map(i => i.key)])].slice(-5000);
  const seeded = !state.baselineAt;
  const post = seeded ? [] : [...outlierItems.slice(0, maxOutliers), ...ownItems];
  return { post, seeded, newOutliers: outlierItems.length, held: seeded ? all.length : Math.max(0, outlierItems.length - maxOutliers), state: { ...state, reported: seen, baselineAt: state.baselineAt || new Date(now).toISOString() } };
}

function defaultOcr(file) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'thumb-ocr.ps1'), '-Path', file], { windowsHide: true, timeout: 30000 }, (err, out) => {
      try { const j = JSON.parse(String(out).trim().split(/\r?\n/).pop()); resolve(j.ok ? j.text : null); } catch { resolve(null); }
    });
  });
}

async function defaultDownload(url, file) {
  const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
}

/** Runtime: own-channel audit and competitor scan through yt-data. */
function createYtWatch({ data, cacheDir, ffmpeg = null, ocr = defaultOcr, download = defaultDownload, now = () => Date.now() }) {
  const thumbDir = path.join(cacheDir, 'thumbs');
  async function thumbText(id) {
    const cacheFile = path.join(thumbDir, id + '.txt');
    if (fs.existsSync(cacheFile)) return cleanOcr(fs.readFileSync(cacheFile, 'utf8')) || null;
    fs.mkdirSync(thumbDir, { recursive: true });
    const img = path.join(thumbDir, id + '.jpg');
    try {
      if (!fs.existsSync(img)) { try { await download(`https://i.ytimg.com/vi/${id}/maxresdefault.jpg`, img); } catch { await download(`https://i.ytimg.com/vi/${id}/hqdefault.jpg`, img); } }
      let t = await ocr(img);
      // Busy thumbnails can defeat whole-image OCR: retry on grey 2x left and right halves.
      if (ffmpeg && (t == null || t.replace(/[^A-Za-z0-9]/g, '').length < 4)) {
        const parts = [];
        for (const [name, vf] of [['l', 'crop=iw/2:ih:0:0,scale=iw*2:-1,format=gray'], ['r', 'crop=iw/2:ih:iw/2:0,scale=iw*2:-1,format=gray']]) {
          const png = path.join(thumbDir, id + '-' + name + '.png');
          await new Promise((res) => execFile(ffmpeg, ['-v', 'error', '-y', '-i', img, '-vf', vf, png], { windowsHide: true, timeout: 20000 }, () => res()));
          if (fs.existsSync(png)) { const x = await ocr(png); if (x) parts.push(x); try { fs.unlinkSync(png); } catch {} }
        }
        if (parts.length) t = [t, ...parts].filter(Boolean).join(' / ');
      }
      if (t != null) t = cleanOcr(t);
      if (t != null) fs.writeFileSync(cacheFile, t);
      return t;
    } catch { return null; }
  }

  async function ownAudit({ channelId = OWN_CHANNEL.id, max = 40, fresh = false, onProgress = () => {} } = {}) {
    if (!channelId) return { ok: false, error: 'Add your YouTube channel in Settings > Profile first.' };
    const tab = await data.channel(channelId, max, { fresh });
    if (!tab.ok) return { ok: false, error: tab.error };
    const amb = tab.data.videos.filter(v => AMBIENCE_RE.test(v.title));
    const metas = [];
    for (const [i, v] of amb.entries()) {
      onProgress({ step: 'video', done: i, total: amb.length, title: v.title });
      const m = await data.video(v.id, { fresh });
      if (!m.ok) continue;
      metas.push({ ...m.data, thumbText: await thumbText(v.id) });
    }
    const others = tab.data.videos.filter(v => !AMBIENCE_RE.test(v.title)).map(v => ({ ...v, tags: [] }));
    const audit = auditVideos([...metas, ...others], { now: now() });
    return { ok: true, channel: { id: channelId, name: tab.data.channel, subscribers: tab.data.subscribers }, ...audit, source: 'yt-dlp video metadata + Windows OCR of thumbnails', fetchedAt: tab.fetchedAt };
  }

  async function competitors({ list = SEED_COMPETITORS, max = 30, fresh = false, datesForOutliers = 3 } = {}) {
    const out = [];
    for (const c of list) {
      const tab = await data.channel(c.id, max, { fresh });
      if (!tab.ok) { out.push({ channel: c, ok: false, error: tab.error }); continue; }
      const rss = await data.rss(c.id, { fresh });
      const rssRows = rss.ok ? rss.data : [];
      const sum = competitorSummary({ ...c, subscribers: tab.data.subscribers }, tab.data.videos.map(v => ({ ...v, channel: c.name })), { now: now(), rss: rssRows });
      // Dates for the strongest outliers only (one metadata call each), so views per day is real.
      for (const r of sum.outliers.slice(0, datesForOutliers)) {
        if (r.uploadDate) continue;
        const m = await data.video(r.id);
        if (m.ok && m.data.uploadDate) { r.uploadDate = m.data.uploadDate; const t = dateMs(r.uploadDate); r.ageDays = Math.round((now() - t) / DAY); r.viewsPerDay = Math.round(r.views / Math.max(1, (now() - t) / DAY)); }
      }
      out.push({ ok: true, ...sum, rss: rss.ok ? { ok: true, count: rssRows.length } : { ok: false, error: rss.error }, source: 'yt-dlp channel uploads' + (rss.ok ? ' + YouTube RSS' : ''), fetchedAt: tab.fetchedAt });
    }
    return { ok: true, channels: out };
  }

  return { ownAudit, competitors, thumbText };
}

module.exports = { dailyDigest, cleanOcr, thumbRepeats, auditVideos, competitorSummary, newUploads, notableChanges, createYtWatch, normThumb, OWN_CHANNEL, SEED_COMPETITORS, SEED_NICHES, AMBIENCE_RE };
