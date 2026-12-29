'use strict';
// Studio IQ queries: every screen's numbers computed from our own index.
// Pure functions over a node:sqlite handle; every result carries `source`
// and `at` (the newest data it used) so the UI can show where a number came from.
const { median, outlierTier, titleScore, words, contentWords, earningsEstimate } = require('./yt-score.cjs');
const { HOUR, DAY } = require('./studio-iq-db.cjs');
const { createSummary } = require('./studio-iq-summary.cjs');
const { STUDIO_KEYWORD_FORMULA, OWN_CHANNEL, NICHES, myTopic } = require('./studio-iq-crawl.cjs');

const r1 = (n) => Math.round(n * 10) / 10;
const iso = (t) => (t ? new Date(t).toISOString() : null);
const FORMULAS = {
  keyword: STUDIO_KEYWORD_FORMULA,
  vph: 'VPH (views per hour) = (views at our latest exact snapshot - views at the previous exact snapshot) / hours between them, at least 20 minutes apart. Only our own snapshots; rounded counts from list pages (1.2K, 1.1M) are never used for VPH. Lifetime VPH = views / hours since upload (upload time from the RSS feed when known, otherwise yt-dlp\'s approximate date).',
  outlier: 'Outlier multiple = this video\'s views / the median views of its channel\'s long videos in our index (Shorts compared with the channel\'s Shorts). Tiers at 3x, 5x, 10x and 20x.',
  vphPercentile: 'VPH percentile = share of videos in the same niche with a lower VPH, from our latest snapshots.',
  breakout: 'Breakout = uploaded in the last 14 days, at or above its channel median, and either VPH in the top 10% of its niche or already 3x its channel median. With a niche filter, only titles that share a word with the niche count.',
  seo: 'SEO score = title (25: target keyword in the first 60 characters, 40 to 70 characters) + description (20: 200+ characters, keyword in the first 150) + tags (15: 5 to 15 tags, 300 to 480 characters, keyword tag) + chapters (15: 3 or more real chapters) + thumbnail text (10: 1 to 3 words, read by Windows OCR) + keyword coverage (10: share of the keyword words in title, description and tags) + length fit (5: within the niche\'s typical length range).',
  idea: 'Predicted views = a baseline (Fireplace: your channel median of long videos; other niches: the median of channels under 10K subscribers in those niches) x the source videos\' outlier multiple, with the low end between 1x and 3x and the high end between 1.5x and 10x (a copy rarely repeats a 100x outlier), capped at the niche median. An estimate from our index, not a promise.',
  bestTime: 'Best time = the weekday and hour (your local time) when the niche\'s top 25% videos by lifetime VPH were published, from exact RSS publish times.',
};

// Words that often get limited or no ads under YouTube's advertiser-friendly guidelines (violence, drugs,
// adult themes, profanity, tragedy, sensitive events). A plain word list, shown as a warning, not a verdict.
const CONTROVERSIAL = ['kill', 'killed', 'killing', 'murder', 'shooting', 'shot dead', 'gun', 'guns', 'drug', 'drugs', 'cocaine', 'heroin', 'weed', 'overdose', 'suicide', 'self harm', 'sex', 'sexy', 'nude', 'porn', 'terror', 'terrorist', 'bomb', 'war', 'massacre', 'abuse', 'rape', 'dead body', 'gore', 'blood', 'fuck', 'shit', 'bitch', 'nazi', 'covid', 'pandemic', 'crash', 'death'];
function controversial(text) {
  const t = ' ' + String(text || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ') + ' ';
  return CONTROVERSIAL.filter(w => t.includes(' ' + w + ' '));
}

/** Share of a sorted list below v (binary search: this runs once per video over lists of tens of thousands). */
function pct(sorted, v) { if (!sorted.length || v == null) return null; let lo = 0, hi = sorted.length; while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] < v) lo = m + 1; else hi = m; } return Math.round(lo / sorted.length * 100); }
function quantile(a, q) { const s = a.filter(Number.isFinite).slice().sort((x, y) => x - y); if (!s.length) return null; const i = (s.length - 1) * q; const f = Math.floor(i); return s[f] + (s[Math.min(s.length - 1, f + 1)] - s[f]) * (i - f); }

// A snapshot is exact unless it looks rounded (1.2K, 34K, 1.1M style counts end in 00 or 000).
function isExactViews(n) { return Number.isFinite(n) && (n < 1000 || (n < 10000 ? n % 100 !== 0 : n % 1000 !== 0)); }

function createQueries(db, { now = () => Date.now(), own = OWN_CHANNEL } = {}) {
  const all = (sql, ...p) => db.prepare(sql).all(...p);
  const get = (sql, ...p) => db.prepare(sql).get(...p);

  // Per-video newest numbers, kept current from the snapshots (studio-iq-summary.cjs).
  const summary = createSummary(db);
  // Whole-index results are kept while a refresh keeps adding rows: a result that was quick to make is redone on
  // any change, a slow one at most every five minutes, so a running refresh never makes a page wait again and again.
  const KEEP_MS = 5 * 60000, QUICK_MS = 250;
  function keep(make) {
    let m = { key: null, value: null, at: 0, ms: 0 };
    return (key, group, ...args) => {
      const t = Date.now();
      if (m.key === key || (m.key !== null && m.group === group && m.ms > QUICK_MS && t - m.at < KEEP_MS)) return m.value;
      const value = make(...args);
      m = { key, group, value, at: t, ms: Date.now() - t };
      return value;
    };
  }
  const version = () => { const b = summary.step() ? null : summary.building(); return { building: b, key: b ? 'b' + b.done : summary.top() }; };

  const statsOf = keep(() => {
    const s = get(`SELECT (SELECT COUNT(*) FROM channels) channels, (SELECT COUNT(*) FROM channels WHERE role='discovered') discovered,
      (SELECT COUNT(*) FROM videos) videos, (SELECT COUNT(*) FROM keywords) keywords,
      (SELECT COUNT(*) FROM keywords WHERE score IS NOT NULL) keywordsScored, (SELECT COUNT(*) FROM suggestions) suggestions,
      (SELECT COUNT(*) FROM serp) serpRows, (SELECT COUNT(*) FROM ideas) ideas`);
    const v = get(`SELECT COALESCE(SUM(snaps), 0) snapshots, COUNT(*) snapped, MIN(first_at) oldest, MAX(at) newest, COUNT(prev_at) withVph FROM video_stats`);
    const lastRuns = all(`SELECT kind, COUNT(*) n, SUM(ok) ok, MAX(at) at FROM crawl_log WHERE at > ? GROUP BY kind`, now() - DAY);
    return { ...s, ...v, oldest: iso(v.oldest), newest: iso(v.newest), lastDay: lastRuns, source: 'Studio IQ index (studio-iq.db)', at: iso(v.newest) };
  });
  function indexStats() {
    const v = version();
    const c = get(`SELECT (SELECT MAX(id) FROM crawl_log) || ':' || (SELECT COUNT(*) FROM ideas) || ':' || (SELECT MAX(rowid) FROM videos) key`).key;
    return { ...statsOf(v.key + ':' + c, 'stats'), building: v.building };
  }

  /** Build (or reuse) the whole-index aggregates without asking for a screen. Called right after a
   * crawl lands, so the owner's next click reads from memory instead of paying the rebuild. */
  function warmBaseStats() { try { baseStats(); } catch { /* stale or empty index; next real call rebuilds */ } }

  const topicSql = () => { const t = myTopic(); return t ? "'" + String(t).replace(/'/g, "''") + "'" : 'NULL'; };
  /** Every video with latest views, the previous snapshot, VPH and channel data. */
  function videoRows(where = '1=1', ...params) {
    // While the first build runs, a small question (one video, one channel) brings its own videos in first.
    if (!summary.step() && where !== '1=1') summary.ensure(all(`SELECT v.id FROM videos v WHERE (${where}) AND NOT EXISTS (SELECT 1 FROM video_stats x WHERE x.video_id=v.id) LIMIT 1500`, ...params).map(r => r.id));
    return all(`SELECT v.id, v.title, v.duration, v.published_at, v.published_exact, v.is_short, v.lang, v.channel_id, v.tags, v.chapters, v.meta_at, v.width, v.height, v.fps, v.first_seen, v.platform,
        COALESCE(v.niche, c.niche, CASE WHEN c.role IN ('competitor','own') THEN ${topicSql()} END) AS niche,
        c.name AS channel, c.subscribers, c.role,
        l.views, l.at AS snap_at, l.likes, l.comments, l.exact_views AS lv, l.exact_at AS lat, l.prev_views AS pv, l.prev_at AS pat, l.snaps
      FROM videos v JOIN video_stats l ON l.video_id = v.id LEFT JOIN channels c ON c.id = v.channel_id
      WHERE ${where}`, ...params).map(r => {
      // VPH only from exact counts: flat yt-dlp lists often carry rounded counts ("1.1M views"), which would fake huge deltas.
      const { lv, lat, pv, pat } = r;
      const hrs = pat && lat ? (lat - pat) / HOUR : null;
      const vph = hrs && hrs > 0 ? Math.max(0, (lv - pv) / hrs) : null;
      const ageH = r.published_at ? Math.max(1, (now() - r.published_at) / HOUR) : null;
      return { ...r, vph: vph == null ? null : r1(vph), vphHours: hrs == null ? null : r1(hrs), lifetimeVph: ageH ? r1(r.views / ageH) : null, ageDays: ageH ? r1(ageH / 24) : null };
    });
  }

  // Channel medians and per-niche VPH lists over the whole index, recomputed only when new snapshots land.
  const baseOf = keep(() => {
    const allRows = videoRows();
    const byCh = new Map();
    for (const r of allRows) { const kk = r.channel_id + (r.is_short ? ':s' : ':l'); if (!byCh.has(kk)) byCh.set(kk, []); byCh.get(kk).push(r.views); }
    // A channel median needs at least 5 of its videos in the index, otherwise the multiple is unknown.
    const med = new Map([...byCh].map(([kk, v]) => [kk, v.length >= 5 ? median(v) : null]));
    const vphByNiche = new Map();
    for (const r of allRows) { if (r.vph == null) continue; const kk = r.niche || '?'; if (!vphByNiche.has(kk)) vphByNiche.set(kk, []); vphByNiche.get(kk).push(r.vph); }
    for (const v of vphByNiche.values()) v.sort((x, y) => x - y);
    return { med, vphByNiche, allRows };
  });
  const baseStats = () => baseOf(version().key, 'base');

  function withMultiples(rows) {
    const { med, vphByNiche } = baseStats();
    return rows.map(r => {
      const m = med.get(r.channel_id + (r.is_short ? ':s' : ':l'));
      const multiple = m ? r1(r.views / m) : null;
      const vphPct = r.vph == null ? null : pct(vphByNiche.get(r.niche || '?') || [], r.vph);
      // In-niche: the title shares a word with the niche phrase (snowballed channels can be off topic).
      const nw = r.niche ? contentWords(r.niche) : [];
      const tw = new Set(contentWords(r.title));
      const relevant = !nw.length || nw.some(w => tw.has(w) || tw.has(w + 's') || tw.has(w.replace(/s$/, '')));
      const breakout = r.ageDays != null && r.ageDays <= 14 && (multiple == null || multiple >= 1) && ((vphPct != null && vphPct >= 90 && r.vph > 0) || (multiple != null && multiple >= 3));
      return { ...r, channelMedian: m, multiple, tier: multiple == null ? 0 : outlierTier(multiple), vphPct, breakout, relevant };
    });
  }

  /** Outliers and breakouts with vidIQ-style filters. */
  function outliers({ niche = '', strict = true, type = 'all', minDur = 0, maxDur = 0, maxAgeDays = 0, lang = '', minMultiple = 0, sort = 'multiple', breakoutsOnly = false, limit = 100, role = '' } = {}) {
    let rows = withMultiples(baseStats().allRows);
    if (niche) rows = rows.filter(r => r.niche === niche && (!strict || r.relevant));
    if (role) rows = rows.filter(r => r.role === role);
    if (type === 'shorts') rows = rows.filter(r => r.is_short); else if (type === 'long') rows = rows.filter(r => !r.is_short);
    if (minDur) rows = rows.filter(r => (r.duration || 0) >= minDur);
    if (maxDur) rows = rows.filter(r => r.duration != null && r.duration <= maxDur);
    if (maxAgeDays) rows = rows.filter(r => r.ageDays != null && r.ageDays <= maxAgeDays);
    if (lang) rows = rows.filter(r => r.lang === lang);
    if (minMultiple) rows = rows.filter(r => (r.multiple || 0) >= minMultiple);
    if (breakoutsOnly) rows = rows.filter(r => r.breakout);
    const key = { multiple: r => r.multiple || 0, vph: r => r.vph ?? -1, lifetimeVph: r => r.lifetimeVph ?? -1, views: r => r.views || 0, newest: r => r.published_at || 0 }[sort] || (r => r.multiple || 0);
    rows.sort((a, b) => key(b) - key(a));
    const at = rows.reduce((m, r) => Math.max(m, r.snap_at || 0), 0);
    const niches = all(`SELECT DISTINCT COALESCE(v.niche, c.niche) n FROM videos v LEFT JOIN channels c ON c.id=v.channel_id WHERE COALESCE(v.niche, c.niche) IS NOT NULL`).map(x => x.n);
    const langs = all(`SELECT lang, COUNT(*) n FROM videos WHERE lang IS NOT NULL GROUP BY lang ORDER BY n DESC`).map(x => x.lang);
    return { total: rows.length, rows: rows.slice(0, limit).map(slim), niches, langs, formulas: { outlier: FORMULAS.outlier, vph: FORMULAS.vph, vphPercentile: FORMULAS.vphPercentile, breakout: FORMULAS.breakout }, source: 'Studio IQ index: yt-dlp channel tabs, searches and RSS snapshots', at: iso(at) };
  }

  function slim(r) {
    return { id: r.id, title: r.title, channel: r.channel, channelId: r.channel_id, subscribers: r.subscribers, views: r.views, duration: r.duration, isShort: !!r.is_short, lang: r.lang, niche: r.niche, publishedAt: iso(r.published_at), publishedExact: !!r.published_exact, ageDays: r.ageDays, vph: r.vph, vphHours: r.vphHours, lifetimeVph: r.lifetimeVph, vphPct: r.vphPct, multiple: r.multiple, tier: r.tier, channelMedian: r.channelMedian, breakout: !!r.breakout, snaps: r.snaps, snapAt: iso(r.snap_at), platform: r.platform || 'youtube', relevant: r.relevant !== false };
  }

  /** Keyword Inspector from the index (the server runs a live search first when it is missing or stale). */
  function keyword(kw) {
    const k = String(kw || '').toLowerCase().trim();
    const row = get(`SELECT * FROM keywords WHERE keyword=?`, k);
    if (!row || !row.data) return { keyword: k, found: false };
    const data = JSON.parse(row.data);
    const lastSerp = get(`SELECT MAX(at) at FROM serp WHERE keyword=?`, k);
    const top = lastSerp && lastSerp.at ? withMultiples(videoRows(`v.id IN (SELECT video_id FROM serp WHERE keyword=? AND at=?)`, k, lastSerp.at)) : [];
    const pos = new Map(all(`SELECT video_id, pos FROM serp WHERE keyword=? AND at=?`, k, lastSerp ? lastSerp.at : 0).map(x => [x.video_id, x.pos]));
    top.sort((a, b) => (pos.get(a.id) || 99) - (pos.get(b.id) || 99));
    const kwWords = contentWords(k);
    const sugg = all(`SELECT keyword, MIN(rank) best, COUNT(*) hits, MAX(at) at FROM suggestions WHERE seed=? OR query=? OR keyword LIKE ? GROUP BY keyword ORDER BY hits DESC, best ASC LIMIT 200`, k, k, '%' + k + '%').filter(s => s.keyword !== k);
    const isQ = (s) => /^(how|what|why|when|where|who|which|is|can|does|do|are|should)\b/.test(s) || /\?$/.test(s);
    const matching = sugg.filter(s => { const w = new Set(words(s.keyword)); return kwWords.every(x => w.has(x)) && !isQ(s.keyword); });
    const related = sugg.filter(s => !matching.includes(s) && !isQ(s.keyword));
    const relatedScores = new Map(all(`SELECT keyword, score FROM keywords WHERE score IS NOT NULL`).map(x => [x.keyword, x.score]));
    const deco = (s) => ({ keyword: s.keyword, hits: s.hits, score: relatedScores.get(s.keyword) ?? null });
    const history = all(`SELECT at, score, demand, competition, median_views medianViews, suggest_depth suggestDepth FROM keyword_history WHERE keyword=? ORDER BY at`, k).map(h => ({ ...h, at: iso(h.at) }));
    const serpTrend = all(`SELECT at, SUM(views) views, COUNT(*) n FROM serp WHERE keyword=? AND pos<=20 GROUP BY at ORDER BY at`, k).map(x => ({ at: iso(x.at), views: x.views, n: x.n }));
    // Upload-age trend: how many of the top 20 were uploaded in each of the last 12 months (fresh demand).
    const months = Array.from({ length: 12 }, (_, i) => { const d = new Date(now()); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - (11 - i)); return { month: d.toISOString().slice(0, 7), uploads: 0, views: 0 }; });
    for (const t of top) { if (!t.published_at) continue; const m = new Date(t.published_at).toISOString().slice(0, 7); const b = months.find(x => x.month === m); if (b) { b.uploads++; b.views += t.views || 0; } }
    return {
      keyword: k, found: true, controversial: controversial(k), tracked: !!row.tracked, niche: row.niche, score: data.score, demand: data.demand, competition: data.competition, opportunity: data.opportunity,
      searchVolumeEst: data.searchVolumeEst, suggestDepth: data.suggestDepth, inputs: data.inputs, formula: FORMULAS.keyword,
      top: top.map(t => ({ pos: pos.get(t.id) || null, ...slim(t) })).slice(0, 20),
      related: related.slice(0, 30).map(deco), matching: matching.slice(0, 30).map(deco), questions: sugg.filter(s => isQ(s.keyword)).slice(0, 30).map(deco),
      history, serpTrend, uploadsByMonth: months,
      source: 'YouTube search suggestions + yt-dlp ytsearch top 20 + Studio IQ channel data', at: iso(row.at),
    };
  }

  function keywordList() {
    return all(`SELECT keyword, niche, tracked, score, at FROM keywords WHERE score IS NOT NULL ORDER BY tracked DESC, score DESC`).map(k => ({ ...k, at: iso(k.at) }));
  }

  /** Rising keywords (score or median views up between our runs, or new in suggestions this week) and rising videos. */
  function trends({ niche = '' } = {}) {
    const hist = all(`SELECT keyword, at, score, median_views FROM keyword_history ORDER BY keyword, at`);
    const by = new Map(); for (const h of hist) { if (!by.has(h.keyword)) by.set(h.keyword, []); by.get(h.keyword).push(h); }
    const kwNiche = new Map(all(`SELECT keyword, niche FROM keywords`).map(x => [x.keyword, x.niche]));
    const rising = [];
    for (const [k, h] of by) {
      if (niche && kwNiche.get(k) !== niche) continue;
      if (h.length < 2) continue;
      // Compare across at least 20 hours, so a same-day rescore (more channel sizes learned) is not read as a trend.
      const b = h[h.length - 1];
      const a = [...h].reverse().find(x => b.at - x.at >= 20 * HOUR);
      if (!a) continue;
      const dv = a.median_views ? (b.median_views - a.median_views) / a.median_views : null;
      rising.push({ keyword: k, niche: kwNiche.get(k), scoreFrom: a.score, scoreTo: b.score, medianViewsChange: dv == null ? null : r1(dv * 100), since: iso(a.at), at: iso(b.at) });
    }
    rising.sort((x, y) => (y.scoreTo - y.scoreFrom) - (x.scoreTo - x.scoreFrom) || (y.medianViewsChange || 0) - (x.medianViewsChange || 0));
    const weekAgo = now() - 7 * DAY;
    const newSugg = all(`SELECT seed, keyword, MIN(at) first FROM suggestions GROUP BY seed, keyword HAVING MIN(at) > ? ORDER BY first DESC LIMIT 60`, weekAgo).filter(s => !niche || s.seed === niche).map(s => ({ ...s, first: iso(s.first) }));
    const oldestSugg = get(`SELECT MIN(at) t FROM suggestions`).t;
    const vids = outliers({ niche, maxAgeDays: 30, sort: 'vph', limit: 30 }).rows.filter(r => r.vph != null);
    return { risingKeywords: rising.slice(0, 30), newSuggestions: oldestSugg && oldestSugg < weekAgo ? newSugg : [], suggestionsBaseline: iso(oldestSugg), risingVideos: vids, note: oldestSugg && oldestSugg < weekAgo ? '' : 'New search words show here after a week of readings. ' + (oldestSugg ? 'The first reading was on ' + new Date(oldestSugg).toISOString().slice(0, 10) + '.' : 'Nothing was read yet.'), source: 'Studio IQ keyword history, suggestions and snapshots', at: iso(now()) };
  }

  function channelSummary(id) {
    const c = get(`SELECT * FROM channels WHERE id=?`, id);
    if (!c) return null;
    const vids = withMultiples(videoRows(`v.channel_id=?`, id));
    const longs = vids.filter(v => !v.is_short);
    // Cadence from exact RSS publish times when we have 4+, otherwise yt-dlp's approximate dates (day granularity).
    const exactDates = vids.filter(v => v.published_exact && !v.is_short).map(v => v.published_at).filter(Boolean).sort((a, b) => b - a);
    const dates = exactDates.length >= 4 ? exactDates : vids.filter(v => !v.is_short).map(v => v.published_at).filter(Boolean).sort((a, b) => b - a);
    const gaps = dates.slice(0, 21).slice(1).map((d, i) => (dates[i] - d) / DAY);
    const snaps = all(`SELECT at, subscribers, videos_seen videos, views_seen views FROM channel_snapshots WHERE channel_id=? ORDER BY at`, id).map(s => ({ ...s, at: iso(s.at) }));
    const vphNow = vids.reduce((a, v) => a + (v.vph || 0), 0);
    const withVph = vids.filter(v => v.vph != null).length;
    const recent = vids.filter(v => v.ageDays != null && v.ageDays <= 30);
    const totalViews = vids.reduce((a, v) => a + (v.views || 0), 0);
    const first = snaps[0], last = snaps[snaps.length - 1];
    return {
      id, name: c.name, handle: c.handle, role: c.role, niche: c.niche, subscribers: c.subscribers,
      videos: vids.length, longs: longs.length, shorts: vids.length - longs.length, totalViews, medianViews: median(longs.map(v => v.views)),
      vphNow: withVph ? r1(vphNow) : null, vphVideos: withVph,
      uploadsLast30: recent.length, cadenceDays: gaps.length ? r1(median(gaps)) : null, consistency: gaps.length >= 3 ? r1(100 - Math.min(100, (quantile(gaps, 0.75) - quantile(gaps, 0.25)) / Math.max(1, median(gaps)) * 50)) : null,
      subsGrowth: first && last && first !== last && first.subscribers != null && last.subscribers != null ? { from: first.subscribers, to: last.subscribers, since: first.at } : null,
      viewsGrowth: first && last && first !== last ? { from: first.views, to: last.views, since: first.at } : null,
      history: snaps,
      newUploads: vids.filter(v => v.ageDays != null && v.ageDays <= 14).sort((a, b) => b.published_at - a.published_at).slice(0, 10).map(slim),
      best: vids.slice().sort((a, b) => (b.multiple || 0) - (a.multiple || 0)).slice(0, 10).map(slim),
      mostViewed: vids.slice().sort((a, b) => (b.views || 0) - (a.views || 0)).slice(0, 10).map(slim),
      trendingNow: vids.filter(v => v.vph != null).sort((a, b) => b.vph - a.vph).slice(0, 10).map(slim),
      medianLengthSec: median(longs.map(v => v.duration)),
      lastCrawled: iso(c.last_crawled), source: 'Studio IQ index: yt-dlp channel tab + RSS snapshots', at: iso(c.last_crawled),
    };
  }

  function competitors() {
    const ids = all(`SELECT id FROM channels WHERE role='competitor' ORDER BY subscribers DESC`).map(r => r.id);
    return { channels: ids.map(channelSummary).filter(Boolean), own: channelSummary(own.id), source: 'Studio IQ index', at: iso(now()) };
  }

  // The dated videos of the whole index, read once per hour and per change: My channels asks for two best times in a row.
  let dated = { key: '', rows: [] };
  function datedRows() {
    const key = version().key + ':' + Math.floor(now() / HOUR);
    if (dated.key !== key) dated = { key, rows: withMultiples(videoRows(`v.published_exact=1`)) };
    return dated.rows;
  }
  /** Best weekday and hour to publish: top-quartile lifetime VPH videos with exact RSS publish times. */
  function bestTime({ niche = '', strict = true, tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } = {}) {
    let rows = datedRows();
    if (niche) rows = rows.filter(r => r.niche === niche && (!strict || r.relevant));
    const q = quantile(rows.map(r => r.lifetimeVph), 0.75);
    const top = rows.filter(r => r.lifetimeVph != null && r.lifetimeVph >= q);
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: 'numeric', hour12: false });
    const grid = {}; const hours = {}; const days = {};
    for (const r of top) {
      const parts = Object.fromEntries(fmt.formatToParts(new Date(r.published_at)).map(p => [p.type, p.value]));
      const h = Number(parts.hour) % 24; const d = parts.weekday;
      grid[d + ' ' + h] = (grid[d + ' ' + h] || 0) + 1; hours[h] = (hours[h] || 0) + 1; days[d] = (days[d] || 0) + 1;
    }
    const bestHours = Object.entries(hours).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([h, n]) => ({ hour: Number(h), videos: n }));
    const bestDays = Object.entries(days).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([d, n]) => ({ day: d, videos: n }));
    const ownRows = rows.filter(r => r.channel_id === own.id);
    return { niche: niche || 'all niches', sample: rows.length, topQuartile: top.length, bestHours, bestDays, grid, ownPublished: ownRows.length, tz, formula: FORMULAS.bestTime, source: 'YouTube RSS exact publish times + Studio IQ snapshots', at: iso(now()) };
  }

  /** Video SEO score per video (needs yt-dlp metadata: tags, description, chapters). */
  function seoScore(v, { keyword = '', thumbText = null, nicheLen = null } = {}) {
    const title = String(v.title || ''); const desc = String(v.description || ''); const tags = Array.isArray(v.tags) ? v.tags : (() => { try { return JSON.parse(v.tags || '[]'); } catch { return []; } })();
    const kw = String(keyword || '').toLowerCase().trim();
    const kwWords = contentWords(kw);
    const checks = [];
    const add = (id, pts, max, ok, detail, fix) => checks.push({ id, pts, max, ok, detail, fix });
    const tl = title.length; const tLow = title.toLowerCase();
    const kwInTitle = kw && tLow.slice(0, 60).includes(kw);
    add('title', (kwInTitle ? 15 : kwWords.length && kwWords.every(w => tLow.includes(w)) ? 8 : 0) + (tl >= 40 && tl <= 70 ? 10 : tl >= 30 && tl <= 90 ? 5 : 0), 25, kwInTitle && tl >= 40 && tl <= 70, `${tl} characters${kw ? kwInTitle ? ', keyword in the first 60' : ', keyword not in the first 60 characters' : ''}`, kwInTitle ? '' : kw ? `Put "${kw}" near the start of the title.` : 'Pick a target keyword.');
    const dl = desc.length; const kwInDesc = kw && desc.toLowerCase().slice(0, 150).includes(kw);
    add('description', (dl >= 200 ? 10 : dl >= 100 ? 5 : 0) + (kwInDesc ? 10 : 0), 20, dl >= 200 && (!kw || kwInDesc), `${dl} characters${kw ? kwInDesc ? ', keyword in the first 150' : ', keyword missing from the first 150 characters' : ''}`, dl < 200 ? 'Write at least 200 characters: what it is, the mood, the tracks.' : (kw && !kwInDesc) ? `Use "${kw}" in the first sentence.` : '');
    const tagChars = tags.join(',').length; const kwTag = kw && tags.some(t => t.toLowerCase() === kw);
    add('tags', (tags.length >= 5 && tags.length <= 15 ? 5 : tags.length > 0 ? 2 : 0) + (tagChars >= 300 && tagChars <= 500 ? 5 : tagChars >= 150 ? 2 : 0) + (kwTag ? 5 : 0), 15, tags.length >= 5 && (!kw || kwTag), `${tags.length} tags, ${tagChars} characters${kw ? kwTag ? ', keyword tag present' : ', no exact keyword tag' : ''}`, !tags.length ? 'Add 5 to 15 tags; Tools > Tag generator suggests them from the index.' : (kw && !kwTag) ? `Add the tag "${kw}".` : '');
    const ch = Number(v.chapters) || 0;
    add('chapters', ch >= 3 ? 15 : 0, 15, ch >= 3, ch ? `${ch} real chapters` : 'No chapters', ch >= 3 ? '' : 'Add 3 or more chapters starting at 0:00 (Tools > Chapters).');
    const tw = thumbText ? thumbText.replace(/\s*\/\s*/g, ' ').split(/\s+/).filter(Boolean).length : null;
    add('thumbnail', tw == null ? 5 : tw >= 1 && tw <= 3 ? 10 : tw <= 5 ? 5 : 0, 10, tw != null && tw >= 1 && tw <= 3, tw == null ? 'Thumbnail text not read yet' : `${tw} words on the thumbnail`, tw != null && tw > 3 ? 'Cut the thumbnail text to 1 to 3 words.' : '');
    const all3 = (title + ' ' + desc + ' ' + tags.join(' ')).toLowerCase();
    const cov = kwWords.length ? kwWords.filter(w => all3.includes(w)).length / kwWords.length : 0;
    add('coverage', Math.round(cov * 10), 10, cov >= 1, kw ? `${Math.round(cov * 100)}% of the keyword words used` : 'No target keyword', cov < 1 && kw ? 'Use every word of the keyword in the title, description or tags.' : '');
    const len = Number(v.duration) || 0;
    const fit = nicheLen && len ? len >= nicheLen[0] && len <= nicheLen[1] : null;
    add('length', fit == null ? 3 : fit ? 5 : 0, 5, fit !== false, len ? `${Math.round(len / 60)} min${nicheLen ? `, niche typical ${Math.round(nicheLen[0] / 60)} to ${Math.round(nicheLen[1] / 60)} min` : ''}` : 'Length unknown', fit === false ? 'Match the niche\'s typical length range.' : '');
    // Honesty (no points, a warning like the channel audit): a 4K/UHD claim on a video that is not 3840x2160.
    const claims4k = /\b(4k|uhd|ultra\s*hd|2160p)\b/i.test(title + ' ' + tags.join(' ') + ' ' + (thumbText || ''));
    if (claims4k && v.height) add('honest-4k', 0, 0, v.height >= 2160, `Says 4K; the video is ${v.width || '?'}x${v.height}`, v.height >= 2160 ? '' : 'Remove 4K from the title, tags and thumbnail, or upload a real 3840x2160 export.');
    const score = checks.reduce((a, c) => a + c.pts, 0);
    return { score, checks, keyword: kw, controversial: controversial(title + ' ' + desc + ' ' + tags.join(' ')), formula: FORMULAS.seo };
  }

  /** The keyword a video most likely targets: the scored keyword with the most words in its title. */
  function guessKeyword(title) {
    const t = new Set(words(title));
    // Prefer research keywords; rank-tracker phrases copied from a title would match themselves.
    const kws = all(`SELECT keyword, score FROM keywords WHERE score IS NOT NULL AND (niche IS NOT NULL OR keyword NOT IN (SELECT keyword FROM rank_targets))`);
    let best = null, bestN = 0;
    for (const k of kws) { const w = contentWords(k.keyword); const n = w.filter(x => t.has(x)).length; if (n && n === w.length && (n > bestN || (n === bestN && k.score > (best ? best.score : 0)))) { best = k; bestN = n; } }
    return best ? best.keyword : '';
  }

  function nicheLengthRange(niche) {
    const lens = videoRows(`v.is_short=0`).filter(r => r.niche === niche && r.duration).map(r => r.duration);
    if (lens.length < 10) return null;
    return [Math.round(quantile(lens, 0.25)), Math.round(quantile(lens, 0.75))];
  }

  function videoSeo({ channelId = own.id, thumbTexts = {}, limit = 60 } = {}) {
    const vids = all(`SELECT v.*, (SELECT views FROM snapshots WHERE video_id=v.id ORDER BY at DESC LIMIT 1) views FROM videos v WHERE v.channel_id=? AND v.is_short=0 ORDER BY v.published_at DESC LIMIT ?`, channelId, limit);
    const lenCache = {};
    const rows = vids.map(v => {
      const kw = guessKeyword(v.title);
      const nicheKey = v.niche || myTopic();
      if (!(nicheKey in lenCache)) lenCache[nicheKey] = nicheLengthRange(nicheKey);
      const s = v.meta_at ? seoScore(v, { keyword: kw, thumbText: thumbTexts[v.id] || null, nicheLen: lenCache[nicheKey] }) : null;
      return { id: v.id, title: v.title, views: v.views, publishedAt: iso(v.published_at), duration: v.duration, width: v.width, height: v.height, fps: v.fps, hasMeta: !!v.meta_at, keyword: kw, seo: s, metaAt: iso(v.meta_at) };
    });
    return { rows, formula: FORMULAS.seo, source: 'yt-dlp video metadata (title, description, tags, chapters) + Studio IQ keywords', at: iso(Math.max(0, ...vids.map(v => v.meta_at || 0))) };
  }

  /** Rank tracker: our videos' positions for chosen keywords, every time we searched. */
  function ranks({ channelId = own.id } = {}) {
    const targets = all(`SELECT keyword, added_at FROM rank_targets ORDER BY added_at`);
    return {
      keywords: targets.map(t => {
        const runs = all(`SELECT at, MAX(pos) depth FROM serp WHERE keyword=? GROUP BY at ORDER BY at`, t.keyword);
        const hits = all(`SELECT s.at, s.pos, s.video_id, v.title FROM serp s JOIN videos v ON v.id=s.video_id WHERE s.keyword=? AND v.channel_id=? ORDER BY s.at, s.pos`, t.keyword, channelId);
        // The Overview and the nightly update search only 20 deep. When that misses a video a deeper search can find, it is not a drop.
        const deep = runs.some(r => r.depth > 20);
        const kept = runs.filter(r => !deep || r.depth > 20 || hits.some(x => x.at === r.at));
        const history = kept.map(({ at }) => { const h = hits.filter(x => x.at === at); return { at: iso(at), best: h.length ? h[0].pos : null, videos: h.map(x => ({ id: x.video_id, title: x.title, pos: x.pos })) }; });
        const last = history[history.length - 1];
        const prev = history[history.length - 2];
        return { keyword: t.keyword, addedAt: iso(t.added_at), searchedDepth: kept.length ? kept[kept.length - 1].depth : null, runs: kept.length, current: last ? last.best : null, previous: prev ? prev.best : null, history, lastAt: last ? last.at : null };
      }),
      source: 'yt-dlp ytsearch (top 50, logged out, US results) stored per run', at: iso(now()),
    };
  }

  function earnings({ channelId = own.id, niche = 'ambience' } = {}) {
    const c = channelSummary(channelId);
    if (!c) return null;
    const hist = all(`SELECT at, views_seen FROM channel_snapshots WHERE channel_id=? ORDER BY at`, channelId);
    let perDay = null;
    if (hist.length >= 2) { const a = hist[0], b = hist[hist.length - 1]; const d = (b.at - a.at) / DAY; if (d >= 0.5) perDay = Math.max(0, (b.views_seen - a.views_seen) / d); }
    if (perDay == null && c.vphNow != null) perDay = c.vphNow * 24;
    const month = perDay == null ? null : earningsEstimate(Math.round(perDay * 30), niche);
    return { channel: c.name, totalViews: c.totalViews, lifetime: earningsEstimate(c.totalViews, niche), viewsPerDay: perDay == null ? null : Math.round(perDay), month, label: 'Estimate only: RPM range by niche from the vault research, applied to public view counts. Real revenue needs YouTube Analytics.', source: 'Studio IQ snapshots', at: c.lastCrawled };
  }

  function ideasFor(day) { return all(`SELECT * FROM ideas WHERE day=? ORDER BY id`, day).map(r => ({ ...JSON.parse(r.data), id: r.id, day: r.day, niche: r.niche, title: r.title, at: iso(r.at) })); }
  function ideaDays() { return all(`SELECT day, COUNT(*) n FROM ideas GROUP BY day ORDER BY day DESC LIMIT 14`); }

  /** Material for Daily Ideas: niche outliers and breakouts, competitor best, own best, with multiples. */
  function ideaSources({ group = 'fireplace', perNiche = 6 } = {}) {
    const niches = NICHES.filter(n => n.group === group).map(n => n.id);
    const ownSum = channelSummary(own.id);
    const src = [];
    for (const n of niches) {
      const o = outliers({ niche: n, type: 'long', minMultiple: 2, sort: 'multiple', limit: perNiche, maxAgeDays: 365 }).rows;
      src.push(...o.map(r => ({ ...r, why: `${r.multiple}x its channel median in ${n}` })));
    }
    if (group === 'fireplace') {
      for (const c of competitors().channels) src.push(...c.best.slice(0, 2).filter(r => (r.multiple || 0) >= 2).map(r => ({ ...r, why: `${r.multiple}x for competitor ${c.name}` })));
      if (ownSum) src.push(...ownSum.best.slice(0, 2).map(r => ({ ...r, why: `your best (${r.multiple}x your median)` })));
    }
    const seen = new Set();
    const uniq = src.filter(r => !seen.has(r.id) && seen.add(r.id));
    const mult = uniq.map(r => r.multiple).filter(Number.isFinite);
    const nicheRows = outliers({ type: 'long', limit: 100000 }).rows.filter(r => niches.includes(r.niche));
    const nicheMed = median(nicheRows.map(r => r.views));
    // Fireplace ideas are for the owner's channel; the other niches have no channel yet, so their baseline is a small channel (under 10K subs) in those niches.
    const smallMed = median(nicheRows.filter(r => Number.isFinite(r.subscribers) && r.subscribers < 10000).map(r => r.views));
    const ownMed = group === 'fireplace' ? (ownSum ? ownSum.medianViews : null) : smallMed;
    const baseline = group === 'fireplace' ? 'your channel median (long videos)' : 'the median of channels under 10K subscribers in these niches';
    const lo = ownMed && mult.length ? Math.round(Math.min(ownMed * Math.min(3, Math.max(1, quantile(mult, 0.25))), nicheMed || Infinity)) : null;
    const hi = ownMed && mult.length ? Math.round(Math.min(ownMed * Math.min(10, Math.max(1.5, quantile(mult, 0.75))), nicheMed || Infinity)) : null;
    return { group, niches, sources: uniq.slice(0, 24), ownMedian: ownMed, baseline, nicheMedian: nicheMed, predicted: lo != null ? [Math.min(lo, hi), Math.max(lo, hi)] : null, formula: FORMULAS.idea };
  }

  function alerts({ limit = 50 } = {}) { return all(`SELECT * FROM alerts ORDER BY at DESC LIMIT ?`, limit).map(a => ({ ...a, at: iso(a.at) })); }

  /** What the browser extension shows next to a video. */
  function videoCard(id) {
    const rows = withMultiples(videoRows(`v.id=?`, id));
    if (!rows.length) return { id, inIndex: false };
    const r = rows[0];
    const kw = guessKeyword(r.title);
    const full = get(`SELECT * FROM videos WHERE id=?`, id);
    const seo = full && full.meta_at ? seoScore(full, { keyword: kw }) : null;
    const k = kw ? get(`SELECT score FROM keywords WHERE keyword=?`, kw) : null;
    let tags = []; try { tags = JSON.parse(full.tags || '[]'); } catch {}
    return { inIndex: true, ...slim(r), keyword: kw || null, keywordScore: k ? k.score : null, seoScore: seo ? seo.score : null, tags, titleScore: titleScore(r.title, { keywords: kw ? [kw] : [] }).score };
  }

  /** CSV of the current Outliers view (Excel and Sheets read it). */
  function outliersCsv(args = {}) {
    const r = outliers({ ...args, limit: 5000 });
    const cols = ['id', 'title', 'channel', 'subscribers', 'views', 'multiple', 'vph', 'vphPct', 'lifetimeVph', 'ageDays', 'duration', 'isShort', 'niche', 'lang', 'publishedAt', 'snapAt'];
    const esc = (v) => { const t = v == null ? '' : String(v); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    return { csv: [cols.join(','), ...r.rows.map(x => cols.map(c => esc(x[c])).join(','))].join('\n'), rows: r.rows.length };
  }

  /**
   * Ranked YouTube opportunities from the local cache only (no crawl here). One row per researched keyword
   * with a stored SERP: the opportunity-v1 profile over that exact SERP snapshot (views as they were in the
   * search results at that time, not the latest views), top five competitors, freshness and scored titles.
   * Filters drop only KNOWN mismatches (format, age, niche); unknown values stay and lower confidence.
   */
  // Cached per input and index state: a render never recomputes (and never crawls) unless new data landed.
  const oppOf = keep((args) => computeOpportunities(args));
  function opportunities(args = {}) {
    const st = get(`SELECT (SELECT COUNT(*) FROM serp) s, (SELECT MAX(at) FROM serp) sa, (SELECT COUNT(*) FROM keywords) k, (SELECT MAX(at) FROM keywords) ka, (SELECT COUNT(*) FROM channel_snapshots) c, (SELECT COUNT(*) FROM suggestions) g, (SELECT MAX(rowid) FROM snapshots) n`);
    return oppOf(JSON.stringify([args, st, Math.floor(now() / HOUR)]), JSON.stringify(args), args);
  }
  function computeOpportunities({ niche = '', type = 'any', maxAgeDays = 0, limit = 50, staleAfterDays = 3 } = {}) {
    const { keywordScore } = require('./yt-score.cjs');
    const { opportunityTitles, titleProfileFor } = require('./yt-pack.cjs');
    const n = String(niche || '').toLowerCase().trim();
    const fmt = ['short', 'shorts'].includes(type) ? 'short' : type === 'long' ? 'long' : 'any';
    const maxAge = Number(maxAgeDays) > 0 ? Number(maxAgeDays) : 0;
    const kws = all(`SELECT keyword, niche FROM keywords WHERE data IS NOT NULL${n ? ' AND (niche=? OR keyword=?)' : ''}`, ...(n ? [n, n] : []));
    const { med } = baseStats();
    const rows = [];
    let withoutSerp = 0;
    for (const k of kws) {
      const serpAt = get(`SELECT MAX(at) at FROM serp WHERE keyword=?`, k.keyword)?.at;
      if (!serpAt) { withoutSerp++; continue; }
      const serp = all(`SELECT s.pos, s.video_id id, s.views, COALESCE(s.channel_id, v.channel_id) channel_id, v.title, v.duration, v.is_short, v.published_at, v.published_exact,
          c.name channel, c.subscribers, (SELECT MAX(cs.at) FROM channel_snapshots cs WHERE cs.channel_id=COALESCE(s.channel_id, v.channel_id) AND cs.subscribers IS NOT NULL AND cs.at <= ?) subs_at
        FROM serp s LEFT JOIN videos v ON v.id=s.video_id LEFT JOIN channels c ON c.id=COALESCE(s.channel_id, v.channel_id)
        WHERE s.keyword=? AND s.at=? ORDER BY s.pos`, serpAt, k.keyword, serpAt);
      const known = (r) => {
        if (fmt === 'short' && !r.is_short && Number.isFinite(r.duration)) return false;
        if (fmt === 'long' && r.is_short) return false;
        if (maxAge && r.published_at && (now() - r.published_at) / DAY > maxAge) return false;
        return true;
      };
      const kept = serp.filter(known);
      const subsByChannel = {}, datesById = {};
      for (const r of kept) { if (Number.isFinite(r.subscribers)) subsByChannel[r.channel_id] = r.subscribers; if (r.published_at) datesById[r.id] = r.published_at; }
      const sc = get(`SELECT COUNT(DISTINCT keyword) n FROM suggestions WHERE query=?`, k.keyword).n;
      const o = keywordScore(k.keyword, kept.map(r => ({ id: r.id, title: r.title, channelId: r.channel_id, views: r.views })), { profile: 'opportunity-v1', subsByChannel, datesById, now: now(), observedAt: serpAt, suggestCount: sc > 0 ? sc : null });
      const at = iso(serpAt);
      const top = kept.slice(0, 5).map(r => {
        const m = med.get(r.channel_id + (r.is_short ? ':s' : ':l'));
        return { pos: r.pos, id: r.id, title: r.title, channel: r.channel, channelId: r.channel_id, thumbnail: `https://i.ytimg.com/vi/${r.id}/mqdefault.jpg`,
          views: r.views, viewsAt: at, viewsExact: r.views == null ? null : isExactViews(r.views), subscribers: Number.isFinite(r.subscribers) ? r.subscribers : null, subscribersAt: iso(r.subs_at),
          publishedAt: iso(r.published_at), publishedExact: !!r.published_exact, ageDays: r.published_at ? r1((now() - r.published_at) / DAY) : null, duration: r.duration, isShort: !!r.is_short,
          channelMedianMultiple: m && r.views != null ? r1(r.views / m) : null, source: 'yt-dlp ytsearch top 20 (logged out) stored by Studio IQ' };
      });
      const ev = o.evidence;
      const pctTxt = (x) => x == null ? null : Math.round(x * 100) + '%';
      const why = [];
      if (ev.sized) why.push(`${ev.smallChannelWinners} of ${ev.sized} relevant ranking channels with a known size are under 10,000 subscribers and have more views than subscribers.`);
      else why.push('No ranking channel size is known yet, so small-channel wins are not measured.');
      if (ev.medianViewsPerSubscriber != null) why.push(`Median views per subscriber among relevant results: ${Math.round(ev.medianViewsPerSubscriber * 100) / 100}.`);
      if (ev.oldRelevantShare != null) why.push(`${pctTxt(ev.oldRelevantShare)} of relevant dated results are over 2 years old (stale results can be displaced).`);
      else why.push('Upload dates unknown; result staleness is not measured.');
      const fv = (f) => f.value == null ? null : r1(f.value);
      rows.push({
        keyword: k.keyword, niche: k.niche || null, at, ageHours: r1((now() - serpAt) / HOUR), stale: now() - serpAt > staleAfterDays * DAY,
        sample: { serp: serp.length, afterFilters: kept.length },
        opportunity: o, display: o.display,
        highlights: { demand: fv(o.factors.demand), supplyGap: fv(o.factors.supplyGap), winnability: fv(o.factors.winnability), measuredVolume: null },
        why, top, titleProfile: titleProfileFor(k.niche || n), titles: opportunityTitles({ keyword: k.keyword, niche: k.niche || n }),
      });
    }
    // Each title carries the typed brief for 'Create this video'; the renderer only adds the chosen projectId.
    const { videoBrief } = require('./yt-pack.cjs');
    for (const r of rows) r.titles = r.titles.map(t => ({ ...t, brief: videoBrief({ opportunity: r, title: t, format: fmt, at: iso(now()) }) }));
    rows.sort((a, b) => (b.opportunity.score ?? -1) - (a.opportunity.score ?? -1) || b.opportunity.coverage - a.opportunity.coverage || a.keyword.localeCompare(b.keyword));
    const newest = rows.reduce((m, r) => Math.max(m, Date.parse(r.at) || 0), 0);
    const state = !rows.length ? 'empty' : rows.every(r => r.stale) ? 'stale' : 'ready';
    return {
      rows: rows.slice(0, Math.max(1, Math.min(200, Number(limit) || 50))), total: rows.length, withoutSerp, state,
      filters: { niche: n || null, type: fmt, maxAgeDays: maxAge || null }, version: 'opportunity-v1',
      refresh: { call: 'inspect', args: { keyword: n || (rows[0] && rows[0].keyword) || '', refresh: true }, label: 'Search again now', budget: 'About 15 public requests at one a second (yt-dlp search, suggestions, up to 8 channel pages); cached results are reused and kept if the search is rate limited.' },
      limits: [
        'Local Studio IQ index only: yt-dlp logged-out US search results, YouTube suggestions and channel pages. No vidIQ, no paid data.',
        'Measured search volume is unavailable; demand uses views per day and autocomplete as labelled proxies.',
        'Each score uses a bounded top-20 sample, not the total competition. Public counts may be rounded.',
        'The weighting is an uncalibrated heuristic (opportunity-v1), not a probability of winning.',
        'Public search can be rate limited (HTTP 429). Refresh retries with back off and keeps the cached results when it fails.',
      ],
      source: 'Studio IQ index: stored ytsearch results, channels and suggestions', at: iso(newest || null),
    };
  }

  return { summary, opportunities, outliersCsv, indexStats, videoRows, withMultiples, outliers, keyword, keywordList, trends, channelSummary, competitors, bestTime, seoScore, videoSeo, guessKeyword, ranks, earnings, ideasFor, ideaDays, ideaSources, alerts, videoCard, nicheLengthRange, warmBaseStats };
}

module.exports = { createQueries, FORMULAS, quantile, pct, controversial, CONTROVERSIAL, isExactViews };
