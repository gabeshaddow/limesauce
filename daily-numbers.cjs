// Daily numbers for the agent day note (DIRECTIVE-UPGRADES-16 item 9). Plain counting from Mission Control's
// own files, never a model: YouTube views gained, subscribers and the top video of the day (Studio IQ index for
// the owner's channel), posts out (post-log.json), songs made (Music history: music-yue2 runs in studio-generations.json),
// renders made (the other studio-generations.json runs), clips made (clips-jobs.json), money moves (pipeline.json).
// Every number names its source. A number with no dated data for that day is null (shown as empty), never guessed.
// The Studio IQ part needs node:sqlite, so it runs in system Node (the script and the cron), not inside Electron.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const DAY_MS = 86400000;
const z = (n) => String(n).padStart(2, '0');
/** Local calendar day (the owner's clock, Los Angeles on this machine). */
const dayKey = (d) => { const x = new Date(d); return `${x.getFullYear()}-${z(x.getMonth() + 1)}-${z(x.getDate())}`; };
/** [start, end) of a local day in ms. */
function dayBounds(day) {
  const [y, m, d] = String(day).split('-').map(Number);
  const start = new Date(y, m - 1, d).getTime();
  return [start, new Date(y, m - 1, d + 1).getTime()];
}
const inDay = (t, day) => { const ms = typeof t === 'number' ? t : Date.parse(t); if (!Number.isFinite(ms)) return false; const [a, b] = dayBounds(day); return ms >= a && ms < b; };
const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };
const asList = (doc, key) => (Array.isArray(doc) ? doc : (doc && Array.isArray(doc[key])) ? doc[key] : doc && doc[key] ? Object.values(doc[key]) : []);

// Same rule as studio-iq-query.cjs EXACT(): flat yt-dlp lists round big counts (1.1M, 377000), so only counts
// that cannot be rounded are compared, and only between two readings of the same source kind.
const isExact = (v) => v < 1000 || (v < 10000 && v % 100 !== 0) || (v >= 10000 && v % 1000 !== 0);

/**
 * YouTube numbers of one day from the Studio IQ index.
 * views = sum over own videos of (last exact reading by the end of the day) minus (last reading of the same
 * source by the end of the day before); videos without both readings are left out (counted in yt_videos_measured).
 */
function ytNumbers(db, day, { handle = require('./owner-core.cjs').ownChannel().handle } = {}) {
  const out = { yt_views: null, yt_videos_measured: 0, yt_subscribers: null, yt_top_video: null, yt_top_video_id: null, yt_top_video_views: null };
  if (!db) return out;
  const ch = db.prepare("SELECT id, name FROM channels WHERE handle = ? OR role = 'own' ORDER BY (handle = ?) DESC LIMIT 1").get(handle || null, handle || null);
  if (!ch) return out;
  const [, end] = dayBounds(day); const prevEnd = end - DAY_MS;
  const sub = db.prepare('SELECT subscribers FROM channel_snapshots WHERE channel_id = ? AND at < ? AND subscribers IS NOT NULL ORDER BY at DESC LIMIT 1').get(ch.id, end);
  out.yt_subscribers = sub ? Number(sub.subscribers) : null;
  const vids = db.prepare('SELECT id, title FROM videos WHERE channel_id = ?').all(ch.id);
  const lastAt = db.prepare('SELECT views, source, at FROM snapshots WHERE video_id = ? AND at < ? AND views IS NOT NULL ORDER BY at DESC LIMIT 40');
  let total = 0; let measured = 0; let top = null;
  for (const v of vids) {
    const nowRows = lastAt.all(v.id, end).filter((r) => isExact(Number(r.views)));
    const cur = nowRows.find((r) => r.at >= prevEnd); // a reading taken during this day
    if (!cur) continue;
    const prev = lastAt.all(v.id, prevEnd).find((r) => r.source === cur.source && isExact(Number(r.views)));
    if (!prev) continue;
    const gain = Math.max(0, Number(cur.views) - Number(prev.views));
    measured += 1; total += gain;
    if (!top || gain > top.gain) top = { gain, id: v.id, title: v.title };
  }
  if (measured) {
    out.yt_views = total; out.yt_videos_measured = measured;
    if (top && top.gain > 0) { out.yt_top_video = top.title; out.yt_top_video_id = top.id; out.yt_top_video_views = top.gain; }
  }
  return out;
}

/** Posts that went out that day: approved schedules in post-log.json (drafts are not out). */
function postsOut(log, day) {
  return asList(log, 'posts').filter((p) => p && (p.state === 'scheduled' || /publish|sent|done/i.test(String(p.postizState || ''))) && inDay(p.at || p.sentAt, day)).length;
}
const genTime = (r) => Number(r && (r.ts || Date.parse(r.createdAt || r.at || '')));
const genOk = (r) => r && r.status === 'success' && Array.isArray(r.media) && r.media.length > 0;
/** Songs made: song runs that finished with audio, from either engine. */
function songsMade(gens, day) { return asList(gens, 'items').filter((r) => genOk(r) && /^music-(yue2|acestep)$/.test(r.modelId) && inDay(genTime(r), day)).length; }
/** Renders made: every other Creative Studio run that finished with media. */
function rendersMade(gens, day) { return asList(gens, 'items').filter((r) => genOk(r) && !/^music-/.test(r.modelId) && inDay(genTime(r), day)).length; }
/** Clips made: clips of Clips jobs that finished that day. */
function clipsMade(doc, day) {
  return asList(doc, 'jobs').filter((j) => j && j.status === 'completed' && inDay(j.finishedAt || j.updatedAt, day))
    .reduce((n, j) => n + (Array.isArray(j.clips) ? j.clips.length : Number(j.clips) || 0), 0);
}
/** Money moves: plays added, play steps started or finished, plays killed (pipeline.json), with one line each. */
function moneyMoves(pipe, day) {
  const lines = [];
  for (const p of asList(pipe, 'plays')) {
    const t = String(p.title || 'a play').slice(0, 80);
    if (inDay(p.createdAt, day)) lines.push(`New play: ${t}`);
    if (p.killedReason && inDay(p.updatedAt, day)) lines.push(`Play killed: ${t}`);
    for (const s of p.steps || []) {
      if (inDay(s.finishedAt, day)) lines.push(`Step ${s.status === 'done' ? 'done' : s.status || 'finished'}: ${String(s.title || '').slice(0, 60)} (${t})`);
      else if (inDay(s.startedAt, day)) lines.push(`Step started: ${String(s.title || '').slice(0, 60)} (${t})`);
    }
  }
  return { count: lines.length, lines };
}

/** Where the numbers come from on this machine. */
function defaultSources(env = process.env) {
  const P = require('./paths.cjs');
  const gensCands = [P.STUDIO_DIR && path.join(P.STUDIO_DIR, 'studio-generations.json')].filter(Boolean);
  return {
    dataDir: P.DATA_DIR,
    siqDb: env.CC_SIQ_DB || path.join(P.DATA_DIR, 'studio-iq.db'),
    generationsFile: gensCands.find((f) => fs.existsSync(f)) || gensCands[0] || null,
  };
}

/** Open the Studio IQ index read-only (system Node only). Returns null when it cannot. */
function openSiq(file) {
  try { if (!file || !fs.existsSync(file)) return null; const { DatabaseSync } = require('node:sqlite'); return new DatabaseSync(file, { readOnly: true }); } catch { return null; }
}

/** All numbers of one day. `cache` keeps parsed files across days (backfill). */
function collect(day, src = defaultSources(), cache = {}) {
  const load = (k, f, fb) => (k in cache ? cache[k] : (cache[k] = f ? readJson(f, fb) : fb));
  const gens = load('gens', src.generationsFile, []);
  const db = 'db' in cache ? cache.db : (cache.db = src.db || openSiq(src.siqDb));
  const money = moneyMoves(load('pipe', path.join(src.dataDir, 'pipeline.json'), { plays: [] }), day);
  return {
    ...ytNumbers(db, day),
    posts_out: postsOut(load('posts', path.join(src.dataDir, 'post-log.json'), { posts: [] }), day),
    songs_made: songsMade(gens, day),
    renders_made: rendersMade(gens, day),
    clips_made: clipsMade(load('clips', path.join(src.dataDir, 'clips-jobs.json'), { jobs: [] }), day),
    money_moves: money.count,
    moneyLines: money.lines,
  };
}

module.exports = { collect, ytNumbers, postsOut, songsMade, rendersMade, clipsMade, moneyMoves, defaultSources, openSiq, dayKey, dayBounds, inDay, isExact, DAY_MS };
