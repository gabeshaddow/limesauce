'use strict';
// Free YouTube data for the YouTube Suite: yt-dlp (search, channel tabs, video
// metadata), YouTube search suggestions and the channel RSS feed. Everything is
// cached under <dataDir>/yt-cache and rate limited to one request per second,
// with exponential back off on HTTP 429 / "Too Many Requests".
// Network and process spawning are injected so the parsers are unit-testable.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');

const SUGGEST_URL = 'https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q=';
const RSS_URL = 'https://www.youtube.com/feeds/videos.xml?channel_id=';
const DAY = 86400000;
const TTL = { suggest: 1 * DAY, search: 1 * DAY, channel: 7 * DAY, tab: 0.5 * DAY, video: 3 * DAY, rss: 0.25 * DAY };

const QUESTION_WORDS = ['how', 'what', 'why', 'best', 'for'];
const SEASON_WORDS = ['winter', 'christmas', 'autumn', 'fall', 'october', 'november', 'december', 'january', 'spring', 'rain', 'snow'];

/** The query list a suggest expansion runs: the seed, seed + a..z, question words, seasonal words. */
function expansionQueries(seed, { letters = true, questions = true, seasonal = true } = {}) {
  const s = String(seed || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!s) return [];
  const out = [s];
  if (letters) for (const c of 'abcdefghijklmnopqrstuvwxyz') out.push(s + ' ' + c);
  if (questions) for (const w of QUESTION_WORDS) out.push(w === 'for' ? s + ' for' : w + ' ' + s);
  if (seasonal) for (const w of SEASON_WORDS) if (!s.includes(w)) out.push(s + ' ' + w);
  return [...new Set(out)];
}

/** Firefox-client suggest JSON: ["q", ["a","b",...], ...] -> ["a","b"]. */
function parseSuggest(body) {
  let d = body;
  if (typeof body === 'string') { try { d = JSON.parse(body); } catch { return []; } }
  if (!Array.isArray(d) || !Array.isArray(d[1])) return [];
  return d[1].map(x => String(Array.isArray(x) ? x[0] : x).trim()).filter(Boolean);
}

/** yt-dlp -J flat search/tab JSON -> plain video rows. */
function parseFlatEntries(json) {
  const d = typeof json === 'string' ? JSON.parse(json) : json;
  const entries = Array.isArray(d && d.entries) ? d.entries : [];
  return entries.filter(e => e && e.id && (!e._type || e._type === 'url')).map(e => ({
    id: String(e.id),
    title: String(e.title || ''),
    views: Number.isFinite(e.view_count) ? e.view_count : null,
    duration: Number.isFinite(e.duration) ? e.duration : null,
    channel: String(e.channel || e.uploader || ''),
    channelId: String(e.channel_id || ''),
    handle: String(e.uploader_id || ''),
    verified: !!e.channel_is_verified,
    uploadDate: e.upload_date || null,
    timestamp: Number.isFinite(e.timestamp) ? e.timestamp : null,
    liveStatus: e.live_status || null,
  }));
}

/** yt-dlp -J channel tab -> { channel, channelId, handle, subscribers, videos[] }. */
function parseChannelTab(json) {
  const d = typeof json === 'string' ? JSON.parse(json) : json;
  return {
    channel: String(d.channel || d.uploader || '').trim(),
    channelId: String(d.channel_id || ''),
    handle: String(d.uploader_id || ''),
    subscribers: Number.isFinite(d.channel_follower_count) ? d.channel_follower_count : null,
    videos: parseFlatEntries(d),
  };
}

/** yt-dlp -J single video -> the fields the audit and score need. */
function parseVideoMeta(json) {
  const d = typeof json === 'string' ? JSON.parse(json) : json;
  const fmts = Array.isArray(d.formats) ? d.formats.filter(f => f && f.vcodec && f.vcodec !== 'none' && f.height) : [];
  let best = null;
  for (const f of fmts) if (!best || (f.height * (f.width || 0)) > (best.height * (best.width || 0))) best = f;
  const fpsList = fmts.map(f => f.fps).filter(Number.isFinite);
  return {
    id: String(d.id || ''),
    title: String(d.title || ''),
    channel: String(d.channel || d.uploader || ''),
    channelId: String(d.channel_id || ''),
    subscribers: Number.isFinite(d.channel_follower_count) ? d.channel_follower_count : null,
    views: Number.isFinite(d.view_count) ? d.view_count : null,
    likes: Number.isFinite(d.like_count) ? d.like_count : null,
    comments: Number.isFinite(d.comment_count) ? d.comment_count : null,
    duration: Number.isFinite(d.duration) ? d.duration : null,
    uploadDate: d.upload_date || null,
    width: best ? best.width || null : (d.width || null),
    height: best ? best.height : (d.height || null),
    fps: fpsList.length ? Math.max(...fpsList) : (Number.isFinite(d.fps) ? d.fps : null),
    tags: Array.isArray(d.tags) ? d.tags.map(String) : [],
    chapters: Array.isArray(d.chapters) ? d.chapters.map(c => ({ start: c.start_time, title: String(c.title || '') })) : [],
    description: String(d.description || ''),
    thumbnail: d.thumbnail || null,
    categories: Array.isArray(d.categories) ? d.categories : [],
  };
}

function decodeXml(s) {
  return String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

/** YouTube channel Atom feed -> latest uploads with publish time and views. */
function parseRss(xml) {
  const out = [];
  const s = String(xml || '');
  const re = /<entry>([\s\S]*?)<\/entry>/g;
  let m;
  while ((m = re.exec(s))) {
    const e = m[1];
    const pick = (r) => { const x = r.exec(e); return x ? decodeXml(x[1]) : ''; };
    const views = pick(/<media:statistics[^>]*views="(\d+)"/);
    out.push({
      id: pick(/<yt:videoId>([^<]+)<\/yt:videoId>/),
      channelId: pick(/<yt:channelId>([^<]+)<\/yt:channelId>/),
      title: pick(/<title>([\s\S]*?)<\/title>/),
      published: pick(/<published>([^<]+)<\/published>/),
      views: views ? Number(views) : null,
    });
  }
  return out.filter(x => x.id);
}

function isRateLimited(text) { return /\b429\b|too many requests|rate.?limit/i.test(String(text || '')); }

/** Retry-After header (seconds or an HTTP date) -> milliseconds to wait, or null when absent/invalid. */
function retryAfterMs(value, nowMs = Date.now()) {
  if (value == null || value === '') return null;
  const s = String(value).trim();
  if (/^\d+$/.test(s)) return Number(s) * 1000;
  const t = Date.parse(s);
  return Number.isFinite(t) ? Math.max(0, t - nowMs) : null;
}

/** Serialised calls with a minimum gap; rate-limited calls retry with exponential back off, never shorter
 * than the server's Retry-After (capped at maxWaitMs so a hostile header cannot stall the queue). */
function createLimiter({ minIntervalMs = 1000, maxRetries = 3, baseBackoffMs = 4000, maxWaitMs = 10 * 60000, sleep = (ms) => new Promise(r => setTimeout(r, ms)), now = () => Date.now() } = {}) {
  let chain = Promise.resolve();
  let last = 0;
  const stats = { calls: 0, retries: 0, backoffMs: 0 };
  function run(fn) {
    const job = chain.then(async () => {
      for (let attempt = 0; ; attempt++) {
        const wait = last + minIntervalMs - now();
        if (wait > 0) await sleep(wait);
        last = now();
        stats.calls++;
        try { return await fn(); } catch (err) {
          if (attempt < maxRetries && (err && (err.rateLimited || isRateLimited(err.message)))) {
            const ms = Math.min(maxWaitMs, Math.max(baseBackoffMs * 2 ** attempt, Number.isFinite(err.retryAfterMs) ? err.retryAfterMs : 0));
            stats.retries++; stats.backoffMs += ms;
            await sleep(ms);
            continue;
          }
          throw err;
        }
      }
    });
    chain = job.catch(() => {});
    return job;
  }
  return { run, stats };
}

function createCache(dir, now = () => Date.now()) {
  const file = (key) => path.join(dir, crypto.createHash('sha1').update(key).digest('hex').slice(0, 20) + '.json');
  return {
    get(key, ttlMs) {
      try {
        const rec = JSON.parse(fs.readFileSync(file(key), 'utf8'));
        if (rec.key !== key) return null;
        if (ttlMs != null && now() - rec.at > ttlMs) return null;
        return rec;
      } catch { return null; }
    },
    put(key, data) {
      fs.mkdirSync(dir, { recursive: true });
      const rec = { key, at: now(), data };
      fs.writeFileSync(file(key), JSON.stringify(rec));
      return rec;
    },
  };
}

function defaultRunExe(exe, args, { timeoutMs = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(exe, args, { windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs }, (err, stdout, stderr) => {
      if (err) {
        const e = new Error(String(stderr || err.message).trim().split(/\r?\n/).slice(-3).join(' ') || err.message);
        e.rateLimited = isRateLimited(stderr);
        return reject(e);
      }
      resolve(String(stdout));
    });
  });
}

async function defaultFetchText(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 MissionControl' }, signal: AbortSignal.timeout(15000) });
  const body = await r.text();
  if (r.status === 429) { const e = new Error('HTTP 429 Too Many Requests'); e.rateLimited = true; e.retryAfterMs = retryAfterMs(r.headers && r.headers.get ? r.headers.get('retry-after') : null); throw e; }
  if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
  return body;
}

/**
 * createYtData({ ytdlp, cacheDir, runExe, fetchText, limiter, now })
 * Every public call returns { ok, data, source, fetchedAt, cached } or { ok:false, error }.
 */
function createYtData({ ytdlp, cacheDir, runExe = defaultRunExe, fetchText = defaultFetchText, limiter, now = () => Date.now() } = {}) {
  const lim = limiter || createLimiter({ now });
  const cache = createCache(cacheDir, now);

  async function cached(key, ttl, source, produce, { fresh = false } = {}) {
    const hit = fresh ? null : cache.get(key, ttl);
    if (hit) return { ok: true, data: hit.data, source, fetchedAt: new Date(hit.at).toISOString(), cached: true };
    try {
      const data = await lim.run(produce);
      const rec = cache.put(key, data);
      return { ok: true, data, source, fetchedAt: new Date(rec.at).toISOString(), cached: false };
    } catch (err) {
      const stale = cache.get(key, null);
      if (stale) return { ok: true, data: stale.data, source, fetchedAt: new Date(stale.at).toISOString(), cached: true, stale: true, warning: String(err.message || err) };
      const limited = !!(err && (err.rateLimited || isRateLimited(err.message)));
      // Source-specific quota message; nothing cached for this query, so no stale fallback exists.
      if (limited) return { ok: false, rateLimited: true, retryAfterMs: Number.isFinite(err.retryAfterMs) ? err.retryAfterMs : null, error: `${source} is rate limiting requests (HTTP 429) and nothing is cached for this query yet. Try again ${Number.isFinite(err.retryAfterMs) ? 'in about ' + Math.ceil(err.retryAfterMs / 60000) + ' min' : 'later'}.`, source };
      return { ok: false, error: String(err.message || err), source };
    }
  }

  const ytJson = async (args) => runExe(ytdlp, ['-J', '--no-warnings', ...args]);

  return {
    limiterStats: () => ({ ...lim.stats }),
    suggest: (q, o) => cached('suggest:' + q, (o && o.ttl != null) ? o.ttl : TTL.suggest, 'YouTube search suggestions', async () => parseSuggest(await fetchText(SUGGEST_URL + encodeURIComponent(q))), o),
    async expand(seed, opts = {}) {
      const queries = expansionQueries(seed, opts).slice(0, opts.maxQueries || 50);
      const seen = new Map();
      let fetchedAt = null; let errors = 0;
      for (const q of queries) {
        const r = await this.suggest(q, opts);
        if (!r.ok) { errors++; continue; }
        if (!fetchedAt || r.fetchedAt > fetchedAt) fetchedAt = r.fetchedAt;
        r.data.forEach((k, i) => { const key = k.toLowerCase(); const prev = seen.get(key); const rank = i + (q === queries[0] ? 0 : 1); if (!prev) seen.set(key, { keyword: k, hits: 1, bestRank: rank, from: q }); else { prev.hits++; prev.bestRank = Math.min(prev.bestRank, rank); } });
      }
      const keywords = [...seen.values()].sort((a, b) => b.hits - a.hits || a.bestRank - b.bestRank);
      return { ok: keywords.length > 0 || errors === 0, data: { seed, queries: queries.length, errors, keywords }, source: 'YouTube search suggestions', fetchedAt };
    },
    search: (q, n = 20, o) => cached('search:' + n + ':' + q, (o && o.ttl != null) ? o.ttl : TTL.search, 'yt-dlp ytsearch' + n, async () => parseFlatEntries(await ytJson(['--flat-playlist', '--playlist-end', String(n), 'ytsearch' + n + ':' + q])), o),
    channel: (idOrHandle, n = 30, o) => {
      const s = String(idOrHandle || '').trim();
      const tab = (o && o.tab === 'shorts') ? '/shorts' : '/videos';
      const url = /^UC[\w-]{22}$/.test(s) ? 'https://www.youtube.com/channel/' + s + tab : /^@/.test(s) ? 'https://www.youtube.com/' + s + tab : s;
      // approximate_date: yt-dlp turns "3 weeks ago" into an approximate upload timestamp in flat lists.
      return cached('tab:' + n + ':' + url, (o && o.ttl) || TTL.tab, 'yt-dlp channel uploads', async () => parseChannelTab(await ytJson(['--flat-playlist', '--extractor-args', 'youtubetab:approximate_date', '--playlist-end', String(n), url])), o);
    },
    channelSubs: async (channelId, o) => {
      const r = await cached('subs:' + channelId, TTL.channel, 'yt-dlp channel page', async () => { const t = parseChannelTab(await ytJson(['--flat-playlist', '--playlist-end', '1', 'https://www.youtube.com/channel/' + channelId + '/videos'])); return { channel: t.channel, subscribers: t.subscribers, handle: t.handle }; }, o);
      return r;
    },
    video: (id, o) => cached('video:' + id, (o && o.ttl != null) ? o.ttl : TTL.video, 'yt-dlp video metadata', async () => parseVideoMeta(await ytJson(['--skip-download', 'https://www.youtube.com/watch?v=' + id])), o),
    rss: (channelId, o) => cached('rss:' + channelId, (o && o.ttl != null) ? o.ttl : TTL.rss, 'YouTube RSS feed', async () => parseRss(await fetchText(RSS_URL + encodeURIComponent(channelId))), o),
  };
}

module.exports = { createYtData, createLimiter, retryAfterMs, createCache, expansionQueries, parseSuggest, parseFlatEntries, parseChannelTab, parseVideoMeta, parseRss, isRateLimited, TTL, QUESTION_WORDS, SEASON_WORDS };
