'use strict';
// Studio IQ daily step (called by yt-daily.cjs, script only, no LLM): a light
// refresh of the index, then alerts for new breakouts and rising keywords, and
// the no-LLM Daily Ideas for both niche groups. Returns lines to post; only items
// never posted before are returned (the alerts table remembers every key).
const { openDb, createIndex, defaultDbPath } = require('./studio-iq-db.cjs');
const { createQueries } = require('./studio-iq-query.cjs');
const { createCrawler, OWN_CHANNEL } = require('./studio-iq-crawl.cjs');
const ideasLib = require('./studio-iq-ideas.cjs');

/** New notable items: breakouts in the seed niches (top VPH percentile or 3x while under 14 days old) and keywords whose score rose 5+ points. */
function collectAlerts(q, index, { maxBreakouts = 5, now = Date.now() } = {}) {
  const items = [];
  const br = q.outliers({ type: 'long', breakoutsOnly: true, sort: 'vph', limit: 200 }).rows.filter(r => r.role !== 'own' && r.niche && r.relevant);
  for (const r of br) {
    const key = 'breakout:' + r.id;
    const text = `Breakout in ${r.niche || 'your niches'}: "${r.title}" (${r.channel}) ${r.views.toLocaleString('en-US')} views${r.vph != null ? `, ${Math.round(r.vph)} views an hour` : ''}${r.multiple ? `, ${r.multiple}x its channel median` : ''}, ${r.ageDays < 1 ? 'under a day' : Math.round(r.ageDays) + (Math.round(r.ageDays) === 1 ? ' day' : ' days')} old`;
    if (index.addAlert(key, 'breakout', text, 'https://youtu.be/' + r.id)) items.push({ key, text, url: 'https://youtu.be/' + r.id, kind: 'breakout' });
    if (items.length >= maxBreakouts) break;
  }
  for (const k of q.trends({}).risingKeywords) {
    if (k.scoreTo - k.scoreFrom < 5) continue;
    const key = `kw:${k.keyword}:${k.scoreTo}`;
    const text = `Rising keyword "${k.keyword}": score ${k.scoreFrom} to ${k.scoreTo} since ${String(k.since).slice(0, 10)}`;
    if (index.addAlert(key, 'keyword', text, null)) items.push({ key, text, url: '', kind: 'keyword' });
  }
  const own = q.channelSummary(OWN_CHANNEL.id);
  if (own) for (const v of own.trendingNow.slice(0, 3)) {
    if (!v.vph || v.vph < 5) continue;
    const key = `own:${v.id}:${Math.floor((v.views || 0) / 500)}`;
    const text = `Your video "${v.title}" is getting ${Math.round(v.vph)} views an hour (${v.views} views)`;
    if (index.addAlert(key, 'own', text, 'https://youtu.be/' + v.id)) items.push({ key, text, url: 'https://youtu.be/' + v.id, kind: 'own' });
  }
  return items;
}

function saveTemplateIdeas(db, q, now = Date.now()) {
  const day = new Date(now).toISOString().slice(0, 10);
  const made = {};
  for (const group of ['fireplace', 'faceless']) {
    if (db.prepare('SELECT COUNT(*) n FROM ideas WHERE day=? AND niche=?').get(day, group).n) { made[group] = 'kept'; continue; }
    const src = q.ideaSources({ group });
    if (!src.sources.length) { made[group] = 0; continue; }
    const ideas = ideasLib.templateIdeas(src, group);
    const ins = db.prepare('INSERT INTO ideas (day, niche, title, data, at) VALUES (?,?,?,?,?)');
    for (const i of ideas) ins.run(day, group, i.title, JSON.stringify({ ...i, method: 'template from index outliers (no LLM, 7:30am job)' }), now);
    made[group] = ideas.length;
  }
  return made;
}

async function runDaily({ data, log = () => {}, budgetMs = 12 * 60000, dbPath = defaultDbPath(), baselineOnly = false, dry = false } = {}) {
  const db = openDb(dbPath);
  db.exec('PRAGMA busy_timeout=60000'); // a morning job nobody waits on: let the app finish writing
  try {
    const index = createIndex(db);
    const q = createQueries(db);
    const crawler = createCrawler({ data, index, log, budgetMs });
    const stats = await crawler.light();
    await crawler.dense();
    crawler.rescore();
    const firstRun = !db.prepare('SELECT 1 FROM alerts LIMIT 1').get();
    // A dry run shows what would post without remembering it.
    while (!q.summary.step(1000)) { /* the slow part, before the write lock is taken */ }
    q.warmBaseStats();
    db.exec('BEGIN IMMEDIATE'); // it reads before it writes, and a plain BEGIN fails at once if anyone wrote in between
    let items, ideas;
    try { items = collectAlerts(q, index); ideas = saveTemplateIdeas(db, q); db.exec(dry ? 'ROLLBACK' : 'COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
    const size = q.indexStats();
    // The very first run records a baseline silently, like yt-daily does.
    return { items: firstRun || baselineOnly ? [] : items, recorded: items.length, baseline: firstRun, ideas, stats, index: { channels: size.channels, videos: size.videos, snapshots: size.snapshots, withVph: size.withVph } };
  } finally { db.close(); }
}

module.exports = { collectAlerts, saveTemplateIdeas, runDaily };
