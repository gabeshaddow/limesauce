'use strict';
// Studio IQ: growth history, live view counts and YouTube search interest. All free and logged out.
// - growth(): daily subscriber and view growth for any channel from our own snapshots (channel_snapshots
//   for the public subscriber count, per-video snapshots for views gained). Public net change only; the
//   gained/lost split stays with YouTube Analytics (the owner's own OAuth).
// - live(): lists the latest uploads from RSS, re-reads the newest 5 with yt-dlp (exact counts; RSS lags),
//   stores the snapshots and gives views per hour since the reading 10+ minutes older. Polled, not pushed.
// - interest(): Google Trends "YouTube Search" interest over time (relative 0 to 100, weekly, 5 years)
//   plus related and rising searches. Public page, no login, one request every 2 seconds, cached 3 days.
const { isExactViews } = require('./studio-iq-query.cjs');

const HOUR = 3600000, DAY = 24 * HOUR;
const LIVE_GAP_MS = 10 * 60000;
const TRENDS = 'https://trends.google.com/trends';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';
const SCHEMA = `CREATE TABLE IF NOT EXISTS keyword_interest (keyword TEXT PRIMARY KEY, at INTEGER, data TEXT);`;
const iso = (t) => (t ? new Date(t).toISOString() : null);
const day = (t) => new Date(t).toISOString().slice(0, 10);
const r1 = (x) => Math.round(x * 10) / 10;

/** Last channel snapshot of each UTC day, the net change from the day before, and the measured rate. */
function growth(db, channelId, { now = Date.now() } = {}) {
  const snaps = db.prepare('SELECT at, subscribers, videos_seen videos, views_seen views FROM channel_snapshots WHERE channel_id=? ORDER BY at').all(String(channelId));
  const byDay = new Map();
  for (const s of snaps) byDay.set(day(s.at), s);
  const days = [...byDay.entries()].map(([d, s]) => ({ day: d, at: s.at, subscribers: s.subscribers, videos: s.videos }));
  for (let i = 1; i < days.length; i++) if (days[i].subscribers != null && days[i - 1].subscribers != null) days[i].subsChange = days[i].subscribers - days[i - 1].subscribers;

  // Views gained per day: per video, the last exact reading of each day minus the one of the previous reading day.
  const rows = db.prepare(`SELECT s.video_id id, s.at, s.views FROM snapshots s JOIN videos v ON v.id=s.video_id WHERE v.channel_id=? AND s.at>=? ORDER BY s.video_id, s.at`).all(String(channelId), now - 60 * DAY);
  const perVideo = new Map();
  for (const r of rows) { if (!isExactViews(r.views)) continue; const m = perVideo.get(r.id) || new Map(); m.set(day(r.at), r); perVideo.set(r.id, m); }
  const gained = new Map();
  for (const m of perVideo.values()) {
    const ds = [...m.keys()].sort();
    for (let i = 1; i < ds.length; i++) { const a = m.get(ds[i - 1]), b = m.get(ds[i]); if (b.views >= a.views && b.at - a.at >= 20 * 60000) { const g = gained.get(ds[i]) || { views: 0, videos: 0, hours: 0 }; g.views += b.views - a.views; g.videos++; g.hours += (b.at - a.at) / HOUR; gained.set(ds[i], g); } }
  }
  for (const d of days) { const g = gained.get(d.day); if (g) { d.viewsGained = g.views; d.videosMeasured = g.videos; } }

  const first = snaps.find((s) => s.subscribers != null), last = [...snaps].reverse().find((s) => s.subscribers != null);
  const spanH = first && last ? (last.at - first.at) / HOUR : 0;
  const subsPerDay = spanH >= 20 ? r1((last.subscribers - first.subscribers) / spanH * 24) : null;
  const gv = [...gained.values()];
  const viewsPerDay = gv.length ? Math.round(gv.reduce((a, g) => a + g.views / Math.max(1, g.hours / g.videos) * 24, 0) / gv.length) : null;
  return {
    channelId, days, readings: snaps.length,
    since: iso(first && first.at), lastAt: iso(last && last.at), spanHours: Math.round(spanH),
    subs: first && last ? { from: first.subscribers, to: last.subscribers, change: last.subscribers - first.subscribers } : null,
    subsPerDay, viewsPerDay,
    note: spanH < 20 ? 'Growth needs two readings at least 20 hours apart; the nightly crawl adds one a day.' : 'Net public change from our own readings. YouTube rounds public subscriber counts above 1,000 (3 significant figures), so small changes on bigger channels show up in steps. Gained and lost separately needs YouTube Analytics (your own OAuth).',
    formula: 'subs per day = (last public count - first) / hours between them x 24; views per day = views gained by the same videos between daily readings (exact counts only), scaled to 24 hours',
    source: 'Studio IQ snapshots (yt-dlp channel tab and RSS)', at: iso(now),
  };
}

/** Live views: RSS lists the latest uploads; the newest `exact` of them are re-read with yt-dlp (exact
 *  view_count; RSS counts lag by hours). Views per hour against the reading 10+ minutes older from the same
 *  kind of source, so a stale RSS number never mixes with a fresh yt-dlp one. */
async function live({ db, data, index, channelId, now = () => Date.now(), exact = 5 }) {
  const r = await data.rss(channelId, { ttl: 0, fresh: true });
  if (!r || !r.ok) throw new Error((r && r.error) || 'The RSS feed did not answer.');
  const t = now();
  index.ingestVideos(r.data.map((v) => ({ ...v, channelId })), { source: 'YouTube RSS live', channelId, at: t });
  if (index.markRss) index.markRss(channelId, t);
  const rows = r.data.map((v) => ({ ...v, src: 'rss' }));
  const fresh = rows.filter((v) => !v.published || Date.parse(v.published) <= t).slice(0, exact);
  for (const v of fresh) {
    try { const m = await data.video(v.id, { ttl: 0, fresh: true }); if (m && m.ok && Number.isFinite(m.data.views)) { index.saveVideoMeta({ ...m.data }); v.views = m.data.views; v.src = 'yt-dlp'; } else if (m && /premieres?\b|upcoming|live event will begin/i.test(String(m.error || ''))) v.premiere = true; } catch { /* keep the RSS number */ }
  }
  const prevQ = db.prepare(`SELECT at, views, source FROM snapshots WHERE video_id=? AND at<=? AND views IS NOT NULL ORDER BY at DESC LIMIT 12`);
  const videos = rows.map((v) => {
    const sameKind = (p) => (v.src === 'rss' ? /RSS/.test(p.source || '') : !/RSS/.test(p.source || ''));
    const prev = prevQ.all(v.id, t - LIVE_GAP_MS).find((p) => sameKind(p) && isExactViews(p.views));
    const vph = prev && Number.isFinite(v.views) && v.views >= prev.views ? r1((v.views - prev.views) / ((t - prev.at) / HOUR)) : null;
    const pub = v.published ? Date.parse(v.published) : null;
    const ageH = pub ? (t - pub) / HOUR : null;
    return { id: v.id, title: v.title, published: v.published, upcoming: !!(v.premiere || (pub && pub > t)), views: v.views, countFrom: v.src === 'rss' ? 'RSS (can lag hours)' : 'yt-dlp (exact, now)', vph, since: prev ? iso(prev.at) : null, minutes: prev ? Math.round((t - prev.at) / 60000) : null, lifetimeVph: ageH && ageH > 0 && Number.isFinite(v.views) ? r1(v.views / ageH) : null };
  });
  return { channelId, at: iso(t), videos, exactRead: fresh.filter((v) => v.src === 'yt-dlp').length, nextCheckMinutes: 10, note: 'Live = polled, not pushed: the newest uploads are re-read with yt-dlp (exact counts), older ones come from the public RSS feed, which can lag by hours. Views per hour needs a reading 10+ minutes older.', source: 'yt-dlp video metadata + YouTube RSS' };
}

function stripXssi(t) { const s = String(t || ''); const i = s.indexOf('{'); return JSON.parse(s.slice(i)); }

/** Google Trends YouTube Search interest. fetchImpl and sleep injectable for tests. */
function createInterest({ db, fetchImpl = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now(), ttlMs = 3 * DAY } = {}) {
  db.exec(SCHEMA);
  let cookie = '', last = 0;
  async function get(url) {
    const wait = last + 2000 - now(); if (wait > 0) await sleep(wait);
    last = now();
    const r = await fetchImpl(url, { headers: { 'user-agent': UA, ...(cookie ? { cookie } : {}) } });
    const sc = r.headers && r.headers.getSetCookie ? r.headers.getSetCookie() : [];
    if (sc.length) cookie = sc.map((c) => c.split(';')[0]).join('; ');
    return { status: r.status, text: await r.text() };
  }
  async function fetchFresh(keyword, time) {
    if (!cookie) await get(`${TRENDS}/explore?gprop=youtube&q=${encodeURIComponent(keyword)}`); // sets the NID cookie (answers 429, that is normal)
    const req = { comparisonItem: [{ keyword, geo: '', time }], category: 0, property: 'youtube' };
    let ex = await get(`${TRENDS}/api/explore?hl=en-US&tz=0&req=${encodeURIComponent(JSON.stringify(req))}`);
    if (ex.status === 429) { cookie = ''; await get(`${TRENDS}/explore?gprop=youtube&q=${encodeURIComponent(keyword)}`); await sleep(4000); ex = await get(`${TRENDS}/api/explore?hl=en-US&tz=0&req=${encodeURIComponent(JSON.stringify(req))}`); }
    if (ex.status !== 200) throw new Error('Google Trends answered ' + ex.status + ' (busy). Try again in a few minutes.');
    const widgets = stripXssi(ex.text).widgets || [];
    const ts = widgets.find((w) => w.id === 'TIMESERIES');
    const rq = widgets.find((w) => w.id === 'RELATED_QUERIES');
    if (!ts) throw new Error('Google Trends returned no time series.');
    const line = await get(`${TRENDS}/api/widgetdata/multiline?hl=en-US&tz=0&req=${encodeURIComponent(JSON.stringify(ts.request))}&token=${encodeURIComponent(ts.token)}`);
    if (line.status !== 200) throw new Error('Google Trends answered ' + line.status + ' for the time series.');
    const points = ((stripXssi(line.text).default || {}).timelineData || []).map((p) => ({ week: new Date(Number(p.time) * 1000).toISOString().slice(0, 10), value: Number((p.value || [])[0]) || 0, partial: !!p.isPartial }));
    let top = [], rising = [];
    if (rq) {
      try {
        const rel = await get(`${TRENDS}/api/widgetdata/relatedsearches?hl=en-US&tz=0&req=${encodeURIComponent(JSON.stringify(rq.request))}&token=${encodeURIComponent(rq.token)}`);
        const lists = ((stripXssi(rel.text).default || {}).rankedList || []);
        const map = (l) => ((l && l.rankedKeyword) || []).slice(0, 15).map((k) => ({ query: k.query, value: k.formattedValue || String(k.value) }));
        top = map(lists[0]); rising = map(lists[1]);
      } catch { /* related lists are optional */ }
    }
    return { points, top, rising };
  }
  /** Summary numbers from the weekly series: last 3 months vs the 3 before and vs a year earlier. */
  function summarize(points) {
    const full = points.filter((p) => !p.partial);
    const avg = (a) => (a.length ? r1(a.reduce((s, p) => s + p.value, 0) / a.length) : null);
    const last13 = full.slice(-13), prev13 = full.slice(-26, -13), yearAgo = full.length >= 65 ? full.slice(-65, -52) : [];
    const a = avg(last13), b = avg(prev13), y = avg(yearAgo);
    const peak = full.reduce((m, p) => (p.value > (m ? m.value : -1) ? p : m), null);
    const byMonth = new Map(); for (const p of full) { const m = p.week.slice(5, 7); const e = byMonth.get(m) || []; e.push(p.value); byMonth.set(m, e); }
    const season = [...byMonth.entries()].map(([m, v]) => ({ month: m, avg: r1(v.reduce((s, x) => s + x, 0) / v.length) })).sort((x, z) => z.avg - x.avg);
    return { last3Months: a, previous3Months: b, sameTimeLastYear: y, changeVsPrevious: a != null && b ? Math.round((a - b) / b * 100) : null, changeVsLastYear: a != null && y ? Math.round((a - y) / y * 100) : null, peak, bestMonths: season.slice(0, 3).map((s) => s.month), direction: a != null && b ? (a > b * 1.15 ? 'rising' : a < b * 0.85 ? 'falling' : 'steady') : null };
  }
  async function interest(keyword, { refresh = false, time = 'today 5-y' } = {}) {
    const k = String(keyword || '').toLowerCase().trim().slice(0, 100);
    if (!k) throw new Error('Type a keyword first.');
    const row = db.prepare('SELECT at, data FROM keyword_interest WHERE keyword=?').get(k);
    if (row && !refresh && now() - row.at < ttlMs) return { ...JSON.parse(row.data), cached: true };
    const f = await fetchFresh(k, time);
    const out = { keyword: k, time, points: f.points, summary: summarize(f.points), top: f.top, rising: f.rising, scale: 'Relative interest, 100 = the busiest week for this keyword in the period. Not a search count.', source: 'Google Trends, YouTube Search (public, logged out)', at: iso(now()) };
    db.prepare('INSERT OR REPLACE INTO keyword_interest VALUES (?,?,?)').run(k, now(), JSON.stringify(out));
    return out;
  }
  return { interest, summarize };
}

module.exports = { growth, live, createInterest, stripXssi, SCHEMA, LIVE_GAP_MS };
