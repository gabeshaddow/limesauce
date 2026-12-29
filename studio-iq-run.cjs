'use strict';
// Studio IQ crawl runner (system Node 22.5+, needs node:sqlite).
// Usage: node studio-iq-run.cjs <nightly|light|dense|enrich-own|rescore> [--minutes 30]
// One run at a time (lock file), progress to %APPDATA%/CommandCenter/studio-iq-crawl.log,
// a JSON summary on the last stdout line. Never posts anything.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { openDb, createIndex, defaultDbPath } = require('./studio-iq-db.cjs');
const { createYtData } = require('./yt-data.cjs');
const { createCrawler, OWN_CHANNEL, emptyRead } = require('./studio-iq-crawl.cjs');

const plan = process.argv[2] || 'light';
const mi = process.argv.indexOf('--minutes');
const minutes = mi > 0 ? Number(process.argv[mi + 1]) || 30 : (plan === 'nightly' ? 90 : plan === 'dense' ? 10 : 30);
const dataDir = process.env.CC_DATA_DIR || path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'CommandCenter');
const logFile = path.join(dataDir, 'studio-iq-crawl.log');
const lockFile = path.join(dataDir, 'studio-iq-crawl.lock');
const ytdlp = process.env.CC_YTDLP || require('./paths.cjs').YTDLP;

function log(line) { const l = new Date().toISOString() + ' [' + plan + '] ' + line; fs.appendFileSync(logFile, l + '\n'); if (process.env.SIQ_VERBOSE) console.error(l); }

(async () => {
  fs.mkdirSync(dataDir, { recursive: true });
  try {
    const lk = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    let alive = false; try { process.kill(lk.pid, 0); alive = true; } catch {}
    if (alive && Date.now() - lk.at < 6 * 3600000) { console.log(JSON.stringify({ ok: false, error: 'Another crawl is running (pid ' + lk.pid + ').' })); return; }
  } catch {}
  fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, plan, at: Date.now() }));
  const t0 = Date.now();
  try {
    const db = openDb(process.env.SIQ_DB || defaultDbPath());
    db.exec('PRAGMA busy_timeout=60000'); // nobody is waiting on this run, so it can wait for the app to finish writing
    const index = createIndex(db);
    const data = createYtData({ ytdlp, cacheDir: path.join(dataDir, 'yt-cache') });
    const crawler = createCrawler({ data, index, log, budgetMs: minutes * 60000 });
    log(`start, budget ${minutes} min`);
    let stats;
    if (plan === 'nightly') stats = await crawler.nightly();
    else if (plan === 'dense') stats = await crawler.dense();
    else if (plan === 'rescore') { crawler.rescore(); stats = crawler.stats; }
    else if (plan === 'enrich-own') {
      const ids = db.prepare(`SELECT id FROM videos WHERE channel_id=? AND (meta_at IS NULL OR meta_at < ?) ORDER BY published_at DESC`).all(OWN_CHANNEL.id, Date.now() - 86400000).map(r => r.id);
      stats = await crawler.enrich(ids);
    } else stats = await crawler.light();
    const size = db.prepare(`SELECT (SELECT COUNT(*) FROM channels) channels, (SELECT COUNT(*) FROM videos) videos, (SELECT COUNT(*) FROM snapshots) snapshots, (SELECT COUNT(*) FROM keywords) keywords, (SELECT MIN(at) FROM snapshots) oldest`).get();
    const nothing = emptyRead(plan, stats);
    const out = { ...(nothing ? { ok: false, error: nothing } : { ok: true }), plan, seconds: Math.round((Date.now() - t0) / 1000), stats, limiter: data.limiterStats(), index: size };
    log('done ' + JSON.stringify(out));
    console.log(JSON.stringify(out));
    db.close();
  } catch (e) {
    log('failed: ' + (e && e.stack || e));
    console.log(JSON.stringify({ ok: false, error: String(e && e.message || e) }));
    process.exitCode = 1;
  } finally { try { fs.unlinkSync(lockFile); } catch {} }
})();
