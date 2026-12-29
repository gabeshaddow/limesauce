'use strict';
// Studio IQ collectors: fill the index from free public sources only (yt-dlp,
// YouTube search suggestions, channel RSS feeds). One request per second at
// most (yt-data's limiter), back off on 429, never logged-in pages. Plans:
//   nightly: own channel + competitors (long tabs), niche keywords (suggest +
//            top 20), snowball the channels that rank (capped), RSS for all.
//   light:   RSS for every channel + own/competitor tabs + tracked keyword
//            searches (rank tracking). Cheap daytime refresh.
//   dense:   RSS only for channels with an upload in the last 48 h, so new
//            videos get frequent snapshots (that is how breakouts are found).
// Pure planning helpers are exported for tests; runCrawl drives a yt-data
// instance and a Studio IQ index.
const { keywordScore, median } = require('./yt-score.cjs');
const { DAY, HOUR } = require('./studio-iq-db.cjs');

// The owner's channel comes from owner.json (Settings > Profile). id '' = not set: nothing of "mine" is crawled.
const OWN_CHANNEL = require('./owner-core.cjs').ownChannel();
// Channels to watch and niches to research come from the personal pack (personal/youtube-research.json:
// { competitors: [{ id, name, handle }], niches: [{ id, group }] }). A fresh install has none: competitors
// added in Studio IQ are read from the index instead, and there are no seed niches.
const research = require('./personal-pack.cjs').read('youtube-research', {}) || {};
const COMPETITORS = (Array.isArray(research.competitors) ? research.competitors : []).filter((c) => c && c.id).map((c) => ({ id: String(c.id), name: String(c.name || c.id) }));
const NICHES = (Array.isArray(research.niches) ? research.niches : []).filter((n) => n && n.id).map((n) => ({ id: String(n.id), group: String(n.group || '') }));
// Topics a person typed on the first read (studio-iq-topics.json in the data folder), so a fresh install has some too.
const topicsFile = (dir) => require('node:path').join(dir, 'studio-iq-topics.json');
const cleanTopics = (list) => [...new Set((Array.isArray(list) ? list : []).map((t) => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 60)).filter(Boolean))].slice(0, 3);
function readTopics(dir) { try { return cleanTopics(JSON.parse(require('node:fs').readFileSync(topicsFile(dir), 'utf8')).topics); } catch { return []; } }
/** Save the topics and use them in this process at once. */
function saveTopics(dir, list) {
  const topics = cleanTopics(list);
  require('node:fs').mkdirSync(dir, { recursive: true });
  require('node:fs').writeFileSync(topicsFile(dir), JSON.stringify({ topics }, null, 1));
  addTopics(topics);
  return topics;
}
function addTopics(topics) { for (const id of topics) if (!NICHES.some((n) => n.id === id)) NICHES.push({ id, group: id }); }
addTopics(readTopics(require('./paths.cjs').DATA_DIR));
/** The topic a person's own channel and the channels they watch count under when nothing says otherwise: theirs, never a made-up one. */
const myTopic = (list = NICHES) => (list.find((n) => n.id === 'fireplace jazz') || list[0] || {}).id || null;
const QUESTION_PREFIXES = ['how', 'what', 'why', 'best'];

/** Suggest queries for a niche in the nightly plan: seed, question words, a few seasonal and letter probes. */
function nicheSuggestQueries(seed, { letters = 'abcdefghijklmnopqrstuvwxyz', maxLetters = 8 } = {}) {
  const s = String(seed).toLowerCase().trim();
  const out = [s, ...QUESTION_PREFIXES.map(w => w + ' ' + s), s + ' for', s + ' 2026', s + ' 10 hours'];
  for (const c of letters.slice(0, maxLetters)) out.push(s + ' ' + c);
  return [...new Set(out)];
}

/** Which discovered channels to crawl next: unseen first, then the oldest crawl, capped. */
function pickSnowball(channels, { cap = 200, maxPerRun = 40, staleMs = 3 * DAY, now = Date.now() } = {}) {
  const tracked = channels.filter(c => c.role === 'own' || c.role === 'competitor');
  const disc = channels.filter(c => c.role !== 'own' && c.role !== 'competitor');
  const room = Math.max(0, cap - tracked.length);
  const pool = disc.slice().sort((a, b) => (b.hits || 0) - (a.hits || 0)).slice(0, room);
  return pool.filter(c => !c.last_crawled || now - c.last_crawled > staleMs).sort((a, b) => (a.last_crawled || 0) - (b.last_crawled || 0)).slice(0, maxPerRun);
}

/** Channels whose RSS should be polled in the dense plan: an upload seen in the last 48 h. */
function denseTargets(rows, { now = Date.now(), windowMs = 48 * HOUR } = {}) {
  return rows.filter(r => r.newest && now - r.newest <= windowMs).map(r => r.id);
}

/** suggest depth 0..100: how many completions YouTube offers for the exact phrase (10 = full list). */
function suggestDepth(count) { return Math.max(0, Math.min(100, Math.round((Number(count) || 0) * 10))); }

const STUDIO_KEYWORD_FORMULA = [
  'Studio IQ keyword score = 0.5 x Demand + 0.4 x (100 - Competition) + 0.1 x Opportunity, 0 to 100.',
  'Demand = 0.85 x (top-20 demand: median and total views of the top 20, share of the top 5 uploaded in the last 12 months) + 0.15 x suggest depth (YouTube completions for the exact phrase x 10).',
  'Competition = median subscribers of the ranking channels (log scale), share of top-20 titles containing every keyword word, share of the top 5 older than 2 years.',
  'Opportunity = share of the top 20 from channels under 50,000 subscribers that still beat the median views.',
  'Est. monthly searches = 10% of the monthly views of the top 10 (views / months since upload, 24 months when the date is unknown). A rough estimate, not YouTube data.',
].join('\n');

/** Score one keyword from a top-20 search plus what the index knows about each channel and video. */
function scoreKeyword(keyword, rows, { subsByChannel = {}, datesById = {}, suggestCount = null, now = Date.now(), profile, ...evidence } = {}) {
  if (profile === 'opportunity-v1') return keywordScore(keyword, rows, { profile, subsByChannel, datesById, suggestCount, now, ...evidence });
  const base = keywordScore(keyword, rows, { subsByChannel, datesById, now });
  const depth = suggestDepth(suggestCount);
  const demand = Math.round((0.85 * base.demand + 0.15 * depth) * 10) / 10;
  const score = Math.round(Math.max(0, Math.min(100, 0.5 * demand + 0.4 * (100 - base.competition) + 0.1 * base.opportunity)));
  const monthly = rows.slice(0, 10).map(r => {
    const t = datesById[r.id];
    const months = t ? Math.max(1, (now - t) / (30 * DAY)) : 24;
    return Number.isFinite(r.views) ? r.views / months : 0;
  });
  const volume = Math.round(0.1 * monthly.reduce((a, b) => a + b, 0));
  return { ...base, score, demand, suggestDepth: depth, searchVolumeEst: volume, formula: STUDIO_KEYWORD_FORMULA };
}

function createCrawler({ data, index, log = () => {}, now = () => Date.now(), budgetMs = 30 * 60000, maxChannels = 200 }) {
  const db = index.db;
  const t0 = now();
  const left = () => budgetMs - (now() - t0);
  const stats = { requests: 0, snapshots: 0, channels: 0, keywords: 0, errors: 0, skipped: 0 };
  const timed = async (kind, target, fn) => {
    if (left() <= 0) { stats.skipped++; return null; }
    const s = now();
    try { const r = await fn(); stats.requests++; return r; } catch (e) { stats.errors++; index.log(kind, target, false, 0, e.message, now() - s); log(`! ${kind} ${target}: ${e.message}`); return null; }
  };

  async function crawlChannel(c, { n = 60, role = 'discovered', niche = null, shorts = false, ttl = 0 } = {}) {
    return timed('channel', c.id, async () => {
      const s = now();
      const r = await data.channel(c.id, n, { ttl, fresh: ttl === 0 });
      if (!r.ok) throw new Error(r.error);
      const d = r.data;
      index.upsertChannel({ id: c.id, name: d.channel || c.name, handle: d.handle, subscribers: d.subscribers, role, niche, source: 'yt-dlp channel tab' });
      const rows = d.videos.map(v => ({ ...v, channelId: c.id, uploadDate: v.uploadDate || v.timestamp }));
      const k = index.ingestVideos(rows, { source: 'yt-dlp channel tab', niche, channelId: c.id });
      let ks = 0;
      if (shorts) {
        const sr = await data.channel(c.id, Math.min(n, 60), { ttl, fresh: ttl === 0, tab: 'shorts' });
        stats.requests++;
        if (sr.ok) ks = index.ingestVideos(sr.data.videos.map(v => ({ ...v, channelId: c.id, uploadDate: v.uploadDate || v.timestamp })), { source: 'yt-dlp shorts tab', niche, channelId: c.id, isShortTab: true });
      }
      index.channelSnapshot(c.id, { subscribers: d.subscribers, videosSeen: rows.length, viewsSeen: rows.reduce((a, v) => a + (v.views || 0), 0) });
      stats.snapshots += k + ks; stats.channels++;
      index.log('channel', c.id, true, k + ks, null, now() - s);
      log(`channel ${d.channel || c.id}: ${k + ks} snapshots, ${d.subscribers ?? '?'} subs`);
      return d;
    });
  }

  async function rss(channelId) {
    return timed('rss', channelId, async () => {
      const s = now();
      const r = await data.rss(channelId, { ttl: 0, fresh: true });
      if (!r.ok) throw new Error(r.error);
      const k = index.ingestVideos(r.data.map(v => ({ ...v, channelId })), { source: 'YouTube RSS', channelId });
      index.markRss(channelId);
      stats.snapshots += k;
      index.log('rss', channelId, true, k, null, now() - s);
      return r.data;
    });
  }

  function knownSubs(ids) {
    const out = {};
    for (const id of ids) { const row = db.prepare('SELECT subscribers FROM channels WHERE id=?').get(id); if (row && Number.isFinite(row.subscribers)) out[id] = row.subscribers; }
    return out;
  }
  function knownDates(ids) {
    const out = {};
    for (const id of ids) { const row = db.prepare('SELECT published_at FROM videos WHERE id=?').get(id); if (row && row.published_at) out[id] = row.published_at; }
    return out;
  }

  /** Search a keyword (top `n`), store the SERP and snapshots, score it with what the index knows. */
  async function keyword(kw, { niche = null, tracked = 0, n = 20, suggestCount = null, snowball = true } = {}) {
    return timed('search', kw, async () => {
      const s = now();
      const r = await data.search(kw, n, { ttl: 0, fresh: true });
      if (!r.ok) throw new Error(r.error);
      const rows = r.data;
      for (const v of rows) if (v.channelId) index.upsertChannel({ id: v.channelId, name: v.channel, handle: v.handle, role: 'discovered', niche, source: 'search: ' + kw });
      stats.snapshots += index.ingestVideos(rows, { source: 'yt-dlp ytsearch', niche });
      index.saveSerp(kw, rows, now(), n);
      let sc = suggestCount;
      if (sc == null) { const sg = await data.suggest(kw, { ttl: 0, fresh: true }); stats.requests++; sc = sg.ok ? sg.data.length : 0; if (sg.ok) index.saveSuggestions(kw, kw, sg.data); }
      const ks = scoreKeyword(kw, rows.slice(0, 20), { subsByChannel: knownSubs(rows.map(x => x.channelId)), datesById: knownDates(rows.map(x => x.id)), suggestCount: sc, now: now() });
      index.saveKeyword({ ...ks, top: rows.slice(0, 20).map(x => x.id) }, { niche, tracked });
      stats.keywords++;
      index.log('search', kw, true, rows.length, null, now() - s);
      log(`keyword "${kw}": score ${ks.score}, ${rows.length} results`);
      return { rows, score: ks };
    });
  }

  async function suggestNiche(seed, { maxLetters = 8 } = {}) {
    const found = new Map();
    for (const q of nicheSuggestQueries(seed, { maxLetters })) {
      const r = await timed('suggest', q, async () => { const x = await data.suggest(q); if (!x.ok) throw new Error(x.error); return x.data; });
      if (!r) continue;
      index.saveSuggestions(seed, q, r);
      r.forEach((k, i) => { const p = found.get(k) || { keyword: k, hits: 0, best: 99 }; p.hits++; p.best = Math.min(p.best, i); found.set(k, p); });
    }
    return [...found.values()].sort((a, b) => b.hits - a.hits || a.best - b.best);
  }

  /** Pack competitors plus any added in Studio IQ (channels with role 'competitor'), once each. */
  function watched() {
    let rows = []; try { rows = db.prepare(`SELECT id, name FROM channels WHERE role = 'competitor'`).all(); } catch { rows = []; }
    const seen = new Set(); const out = [];
    for (const c of [...COMPETITORS, ...rows]) if (c && c.id && !seen.has(c.id)) { seen.add(c.id); out.push({ id: c.id, name: c.name || c.id }); }
    return out;
  }
  async function nightly({ niches = NICHES, competitors = watched(), own = OWN_CHANNEL, keywordsPerNiche = 3, snowballPerRun = 150 } = {}) {
    log('plan nightly: own channel');
    if (own && own.id) await crawlChannel(own, { n: 200, role: 'own', shorts: true });
    for (const c of competitors) { index.upsertChannel({ ...c, role: 'competitor' }); await crawlChannel(c, { n: 150, role: 'competitor', shorts: true }); await rss(c.id); }
    for (const nch of niches) {
      if (left() <= 0) break;
      log(`niche ${nch.id}: suggestions`);
      const sugg = await suggestNiche(nch.id);
      const seedCount = sugg.filter(x => x.hits >= 1).length;
      await keyword(nch.id, { niche: nch.id, tracked: 1, suggestCount: Math.min(10, seedCount) });
      const extra = sugg.map(x => x.keyword).filter(k => k !== nch.id && k.split(' ').length <= 6).slice(0, keywordsPerNiche);
      for (const k of extra) await keyword(k, { niche: nch.id, tracked: 0 });
    }
    // Snowball: channels that rank in the top 20 for tracked keywords, capped.
    const cands = db.prepare(`SELECT c.id, c.name, c.role, c.niche, c.last_crawled, COUNT(s.video_id) AS hits FROM channels c JOIN serp s ON s.channel_id = c.id GROUP BY c.id`).all();
    const pick = pickSnowball(cands, { cap: maxChannels, maxPerRun: snowballPerRun, now: now() });
    log(`snowball: ${pick.length} channels to crawl`);
    for (const c of pick) { if (left() <= 0) break; await crawlChannel(c, { n: 60, role: 'discovered', niche: c.niche }); }
    await light({ tabs: false, keywords: false });
    rescore();
    return stats;
  }

  async function light({ tabs = true, keywords = true, own = OWN_CHANNEL, competitors = watched() } = {}) {
    if (tabs) { if (own && own.id) await crawlChannel(own, { n: 200, role: 'own', shorts: true }); for (const c of competitors) await crawlChannel(c, { n: 150, role: 'competitor' }); }
    if (keywords) {
      const targets = db.prepare(`SELECT keyword FROM rank_targets UNION SELECT keyword FROM keywords WHERE tracked=1`).all().map(r => r.keyword);
      for (const k of targets) { if (left() <= 0) break; const isRank = db.prepare('SELECT 1 FROM rank_targets WHERE keyword=?').get(k); await keyword(k, { tracked: 1, n: isRank ? 50 : 20, suggestCount: null }); }
    }
    const ids = db.prepare(`SELECT id FROM channels WHERE platform='youtube' ORDER BY CASE role WHEN 'own' THEN 0 WHEN 'competitor' THEN 1 ELSE 2 END, COALESCE(last_rss,0) ASC`).all().map(r => r.id);
    for (const id of ids) { if (left() <= 0) break; await rss(id); }
    return stats;
  }

  async function dense() {
    const rows = db.prepare(`SELECT channel_id AS id, MAX(published_at) AS newest FROM videos WHERE published_exact=1 GROUP BY channel_id`).all();
    const ids = denseTargets(rows, { now: now() });
    log(`dense: ${ids.length} channels with an upload in the last 48 h`);
    for (const id of ids) { if (left() <= 0) break; await rss(id); }
    return stats;
  }

  /** Full metadata (tags, description, chapters, exact date, likes, comments) for chosen videos. */
  async function enrich(ids) {
    for (const id of ids) {
      if (left() <= 0) break;
      await timed('video', id, async () => { const r = await data.video(id, { ttl: 0, fresh: true }); if (!r.ok) throw new Error(r.error); index.saveVideoMeta(r.data); stats.snapshots++; return r.data; });
    }
    return stats;
  }

  /** Re-score stored keywords from their latest top 20 with what the index learned since (no network). */
  function rescore() {
    const kws = db.prepare(`SELECT keyword, niche, tracked FROM keywords`).all();
    let n = 0;
    for (const k of kws) {
      const last = db.prepare(`SELECT MAX(at) at FROM serp WHERE keyword=?`).get(k.keyword);
      if (!last || !last.at) continue;
      const rows = db.prepare(`SELECT s.video_id id, s.channel_id channelId, s.views, v.title FROM serp s LEFT JOIN videos v ON v.id=s.video_id WHERE s.keyword=? AND s.at=? AND s.pos<=20 ORDER BY s.pos`).all(k.keyword, last.at);
      const sc = db.prepare(`SELECT COUNT(DISTINCT keyword) n FROM suggestions WHERE query=?`).get(k.keyword).n;
      const ks = scoreKeyword(k.keyword, rows, { subsByChannel: knownSubs(rows.map(x => x.channelId)), datesById: knownDates(rows.map(x => x.id)), suggestCount: Math.min(10, sc), now: now() });
      index.saveKeyword({ ...ks, top: rows.map(x => x.id) }, { niche: k.niche, tracked: k.tracked, at: last.at });
      n++;
    }
    log(`rescored ${n} keywords from the index`);
    return n;
  }

  return { nightly, light, dense, enrich, rescore, keyword, crawlChannel, rss, suggestNiche, stats, left };
}

/** What a finished read has to say when it read nothing at all, or '' when it did. */
function emptyRead(plan, stats) {
  if (!['nightly', 'light'].includes(plan) || !stats || stats.requests > 0) return '';
  return stats.errors > 0 ? 'YouTube did not answer. Check your internet, then try again in a minute.' : 'Nothing to read yet. Add a channel or a topic.';
}

module.exports = { createCrawler, emptyRead, cleanTopics, readTopics, saveTopics, nicheSuggestQueries, pickSnowball, denseTargets, suggestDepth, scoreKeyword, STUDIO_KEYWORD_FORMULA, OWN_CHANNEL, COMPETITORS, NICHES, myTopic, median };
