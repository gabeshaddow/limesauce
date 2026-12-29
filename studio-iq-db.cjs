'use strict';
// Studio IQ index: our own growing database of channels, videos and view
// snapshots, so views per hour (VPH), growth curves, breakouts and trends come
// from our own history. node:sqlite (Node 22.5+), one file at
// %APPDATA%/CommandCenter/studio-iq.db, WAL mode so the crawler and the
// server can share it. Electron 31's Node has no node:sqlite, so the app reaches
// this through studio-iq-server.cjs (system Node) on 127.0.0.1.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const HOUR = 3600000;
const DAY = 24 * HOUR;

function defaultDbPath() {
  const base = process.env.CC_DATA_DIR || path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'CommandCenter');
  return path.join(base, 'studio-iq.db');
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS channels (
  id TEXT PRIMARY KEY, name TEXT, handle TEXT, subscribers INTEGER,
  role TEXT DEFAULT 'discovered', niche TEXT, source TEXT,
  first_seen INTEGER, last_crawled INTEGER, last_rss INTEGER, platform TEXT DEFAULT 'youtube'
);
CREATE TABLE IF NOT EXISTS channel_snapshots (
  channel_id TEXT, at INTEGER, subscribers INTEGER, videos_seen INTEGER, views_seen INTEGER,
  PRIMARY KEY (channel_id, at)
);
CREATE TABLE IF NOT EXISTS videos (
  id TEXT PRIMARY KEY, channel_id TEXT, title TEXT, duration INTEGER, published_at INTEGER,
  published_exact INTEGER DEFAULT 0, is_short INTEGER DEFAULT 0, niche TEXT, lang TEXT,
  tags TEXT, description TEXT, chapters INTEGER, width INTEGER, height INTEGER, fps REAL,
  meta_at INTEGER, first_seen INTEGER, last_snap INTEGER, platform TEXT DEFAULT 'youtube'
);
CREATE INDEX IF NOT EXISTS videos_channel ON videos(channel_id);
CREATE INDEX IF NOT EXISTS videos_niche ON videos(niche);
CREATE TABLE IF NOT EXISTS snapshots (
  video_id TEXT, at INTEGER, views INTEGER, likes INTEGER, comments INTEGER, source TEXT,
  PRIMARY KEY (video_id, at)
);
CREATE TABLE IF NOT EXISTS keywords (
  keyword TEXT PRIMARY KEY, niche TEXT, tracked INTEGER DEFAULT 0, score INTEGER, data TEXT, at INTEGER
);
CREATE TABLE IF NOT EXISTS keyword_history (
  keyword TEXT, at INTEGER, score INTEGER, demand REAL, competition REAL, median_views INTEGER, suggest_depth INTEGER,
  PRIMARY KEY (keyword, at)
);
CREATE TABLE IF NOT EXISTS suggestions (
  seed TEXT, query TEXT, keyword TEXT, rank INTEGER, at INTEGER,
  PRIMARY KEY (seed, query, keyword)
);
CREATE TABLE IF NOT EXISTS serp (
  keyword TEXT, at INTEGER, pos INTEGER, video_id TEXT, channel_id TEXT, views INTEGER,
  PRIMARY KEY (keyword, at, pos)
);
CREATE INDEX IF NOT EXISTS serp_video ON serp(video_id);
CREATE TABLE IF NOT EXISTS rank_targets (keyword TEXT PRIMARY KEY, added_at INTEGER);
CREATE TABLE IF NOT EXISTS ideas (
  id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT, niche TEXT, title TEXT, data TEXT, at INTEGER
);
CREATE TABLE IF NOT EXISTS alerts (
  key TEXT PRIMARY KEY, kind TEXT, text TEXT, url TEXT, at INTEGER, posted INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS crawl_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, kind TEXT, target TEXT, ok INTEGER, items INTEGER, error TEXT, ms INTEGER
);
`;

function openDb(file = defaultDbPath(), { DatabaseSync } = {}) {
  const Db = DatabaseSync || require('node:sqlite').DatabaseSync;
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Db(file);
  if (file !== ':memory:') { db.exec('PRAGMA busy_timeout=8000'); db.exec('PRAGMA journal_mode=WAL'); } // wait first, so opening waits too
  db.exec(SCHEMA);
  return db;
}

/** Rough language guess from the title's script (labelled "from title" in the UI). */
function guessLang(title) {
  const t = String(title || '');
  const letters = t.replace(/[\s\d\p{P}\p{S}]/gu, '');
  if (!letters) return null;
  const count = (re) => (letters.match(re) || []).length / letters.length;
  if (count(/[\u3040-\u30ff]/g) > 0.2) return 'ja';
  if (count(/[\uac00-\ud7af]/g) > 0.2) return 'ko';
  if (count(/[\u4e00-\u9fff]/g) > 0.3) return 'zh';
  if (count(/[\u0400-\u04ff]/g) > 0.3) return 'ru';
  if (count(/[\u0600-\u06ff]/g) > 0.3) return 'ar';
  if (count(/[\u0900-\u097f]/g) > 0.3) return 'hi';
  if (count(/[\u0e00-\u0e7f]/g) > 0.3) return 'th';
  if (/[ñ¿¡]|\b(música|para|relajante|dormir|chimenea)\b/i.test(t)) return 'es';
  if (/[ãõç]|\b(música|relaxante|lareira)\b/i.test(t)) return 'pt';
  if (/[äöüß]|\b(kamin|entspannung|musik)\b/i.test(t)) return 'de';
  if (/\b(cheminée|détente|musique)\b/i.test(t)) return 'fr';
  return 'en';
}

function dateMs(d) {
  if (d == null || d === '') return null;
  if (typeof d === 'number') return d < 1e12 ? d * 1000 : d;
  const s = String(d);
  if (/^\d{8}$/.test(s)) return Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8));
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

function createIndex(db, { now = () => Date.now() } = {}) {
  const q = (sql) => db.prepare(sql);
  const st = {
    upChannel: q(`INSERT INTO channels (id, name, handle, subscribers, role, niche, source, first_seen, platform) VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=COALESCE(NULLIF(excluded.name,''), channels.name), handle=COALESCE(NULLIF(excluded.handle,''), channels.handle),
      subscribers=COALESCE(excluded.subscribers, channels.subscribers),
      role=CASE WHEN channels.role IN ('own','competitor') THEN channels.role ELSE excluded.role END,
      niche=COALESCE(channels.niche, excluded.niche)`),
    upVideo: q(`INSERT INTO videos (id, channel_id, title, duration, published_at, published_exact, is_short, niche, lang, first_seen, platform) VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET channel_id=COALESCE(NULLIF(excluded.channel_id,''), videos.channel_id), title=COALESCE(NULLIF(excluded.title,''), videos.title),
      duration=COALESCE(excluded.duration, videos.duration),
      published_at=CASE WHEN videos.published_exact=1 THEN videos.published_at WHEN excluded.published_at IS NOT NULL THEN excluded.published_at ELSE videos.published_at END,
      published_exact=MAX(videos.published_exact, excluded.published_exact), is_short=MAX(videos.is_short, excluded.is_short),
      niche=COALESCE(videos.niche, excluded.niche), lang=COALESCE(videos.lang, excluded.lang)`),
    snap: q(`INSERT OR REPLACE INTO snapshots (video_id, at, views, likes, comments, source) VALUES (?,?,?,?,?,?)`),
    lastSnap: q(`SELECT at, views FROM snapshots WHERE video_id=? ORDER BY at DESC LIMIT 1`),
    touchVideo: q(`UPDATE videos SET last_snap=? WHERE id=?`),
    meta: q(`UPDATE videos SET tags=?, description=?, chapters=?, width=?, height=?, fps=?, meta_at=?, published_at=COALESCE(?, published_at), published_exact=CASE WHEN ? IS NOT NULL THEN 1 ELSE published_exact END WHERE id=?`),
    chSnap: q(`INSERT OR REPLACE INTO channel_snapshots (channel_id, at, subscribers, videos_seen, views_seen) VALUES (?,?,?,?,?)`),
    crawled: q(`UPDATE channels SET last_crawled=? WHERE id=?`),
    rssDone: q(`UPDATE channels SET last_rss=? WHERE id=?`),
    log: q(`INSERT INTO crawl_log (at, kind, target, ok, items, error, ms) VALUES (?,?,?,?,?,?,?)`),
    sugg: q(`INSERT OR REPLACE INTO suggestions (seed, query, keyword, rank, at) VALUES (?,?,?,?,?)`),
    serp: q(`INSERT OR REPLACE INTO serp (keyword, at, pos, video_id, channel_id, views) VALUES (?,?,?,?,?,?)`),
    kw: q(`INSERT INTO keywords (keyword, niche, tracked, score, data, at) VALUES (?,?,?,?,?,?) ON CONFLICT(keyword) DO UPDATE SET niche=COALESCE(keywords.niche, excluded.niche), tracked=MAX(keywords.tracked, excluded.tracked), score=COALESCE(excluded.score, keywords.score), data=COALESCE(excluded.data, keywords.data), at=COALESCE(excluded.at, keywords.at)`),
    kwHist: q(`INSERT OR REPLACE INTO keyword_history (keyword, at, score, demand, competition, median_views, suggest_depth) VALUES (?,?,?,?,?,?,?)`),
    alert: q(`INSERT OR IGNORE INTO alerts (key, kind, text, url, at) VALUES (?,?,?,?,?)`),
  };

  function tx(fn) { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } }

  function upsertChannel(c) {
    if (!c || !c.id) return;
    st.upChannel.run(String(c.id), c.name || '', c.handle || '', Number.isFinite(c.subscribers) ? c.subscribers : null, c.role || 'discovered', c.niche || null, c.source || null, now(), c.platform || 'youtube');
  }

  /** Store video rows and a snapshot of each one's views at `at`. Returns count snapshotted. */
  function ingestVideos(rows, { source = 'yt-dlp', niche = null, at = now(), channelId = null, isShortTab = false, platform = 'youtube' } = {}) {
    let n = 0;
    tx(() => {
      for (const r of rows || []) {
        if (!r || !r.id) continue;
        const pub = dateMs(r.published || r.uploadDate || r.timestamp);
        const exact = r.published ? 1 : 0; // RSS publish times are exact; tab dates are approximate
        const short = isShortTab || (Number.isFinite(r.duration) && r.duration > 0 && r.duration <= 180 && /#shorts?\b/i.test(r.title || '')) || (Number.isFinite(r.duration) && r.duration > 0 && r.duration < 61) ? 1 : 0;
        st.upVideo.run(String(r.id), String(r.channelId || channelId || ''), String(r.title || ''), Number.isFinite(r.duration) ? Math.round(r.duration) : null, pub, exact, short, niche, guessLang(r.title), at, platform);
        if (Number.isFinite(r.views)) {
          st.snap.run(String(r.id), at, r.views, Number.isFinite(r.likes) ? r.likes : null, Number.isFinite(r.comments) ? r.comments : null, source);
          st.touchVideo.run(at, String(r.id));
          n++;
        }
      }
    });
    return n;
  }

  function saveVideoMeta(m, at = now()) {
    if (!m || !m.id) return;
    const realCh = (m.chapters || []).filter(c => !/untitled chapter|video duration/i.test(c.title || '')).length;
    st.upVideo.run(m.id, m.channelId || '', m.title || '', Number.isFinite(m.duration) ? m.duration : null, null, 0, 0, null, guessLang(m.title), at, 'youtube');
    const pub = dateMs(m.uploadDate);
    st.meta.run(JSON.stringify(m.tags || []), String(m.description || '').slice(0, 5000), realCh, m.width || null, m.height || null, m.fps || null, at, pub, pub, m.id);
    if (Number.isFinite(m.views)) { st.snap.run(m.id, at, m.views, m.likes ?? null, m.comments ?? null, 'yt-dlp video metadata'); st.touchVideo.run(at, m.id); }
  }

  function channelSnapshot(id, { subscribers = null, videosSeen = null, viewsSeen = null, at = now() } = {}) {
    st.chSnap.run(id, at, Number.isFinite(subscribers) ? subscribers : null, videosSeen, viewsSeen);
    st.crawled.run(at, id);
  }

  function saveSuggestions(seed, query, list, at = now()) { tx(() => (list || []).forEach((k, i) => st.sugg.run(seed, query, k, i, at))); }
  function saveSerp(keyword, rows, at = now(), limit = 20) { tx(() => (rows || []).slice(0, limit).forEach((r, i) => st.serp.run(keyword, at, i + 1, r.id, r.channelId || null, Number.isFinite(r.views) ? r.views : null))); }
  function saveKeyword(k, { niche = null, tracked = 0, at = now() } = {}) {
    st.kw.run(k.keyword, niche, tracked ? 1 : 0, k.score ?? null, k.score == null ? null : JSON.stringify(k), k.score == null ? null : at);
    if (k.score != null) st.kwHist.run(k.keyword, at, k.score, k.demand ?? null, k.competition ?? null, k.inputs && k.inputs.medianViews != null ? Math.round(k.inputs.medianViews) : null, k.suggestDepth ?? null);
  }
  // A diary line only: a busy database must not throw away the crawl it describes.
  function log(kind, target, ok, items = 0, error = null, ms = 0) { try { st.log.run(now(), kind, String(target || ''), ok ? 1 : 0, items, error ? String(error).slice(0, 300) : null, ms); } catch (e) { if (!/locked|busy/i.test(String(e && e.message))) throw e; } }
  function addAlert(key, kind, text, url) { return st.alert.run(key, kind, text, url || null, now()).changes > 0; }

  return { db, tx, upsertChannel, ingestVideos, saveVideoMeta, channelSnapshot, saveSuggestions, saveSerp, saveKeyword, log, addAlert, markRss: (id, at = now()) => st.rssDone.run(at, id) };
}

module.exports = { openDb, createIndex, defaultDbPath, guessLang, dateMs, SCHEMA, HOUR, DAY };
