'use strict';
// yt-daily: the daily YouTube refresh run by the Hermes cron (script only, no LLM,
// no paid services). Refreshes the own-channel audit, competitor uploads/RSS and the
// seed-niche outliers through the same modules the app uses, saves them to
// yt-suite.json, and prints ONLY notable changes (empty output = no Discord post):
//  - a new outlier at 5x or more in the niche or among competitors, reported once;
//  - an own video above its expected curve (views per day at least 2x the channel median).
// Then the Studio IQ step (studio-iq-daily.cjs): light index refresh, dense snapshots of
// new uploads, alerts for new breakouts and rising keywords, no-LLM Daily Ideas.
// Usage: node yt-daily.cjs [--dry-run] [--no-niches] [--no-studio-iq]
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createYtData } = require('./yt-data.cjs');
const { createYtWatch, SEED_COMPETITORS, SEED_NICHES, dailyDigest } = require('./yt-watch.cjs');
const { nicheOutliers } = require('./yt-ipc.cjs');

const dry = process.argv.includes('--dry-run');
const noNiches = process.argv.includes('--no-niches');
const dataDir = process.env.CC_DATA_DIR || path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'CommandCenter');
const statePath = path.join(dataDir, 'yt-suite.json');
const dailyPath = path.join(dataDir, 'yt-daily-state.json');
const cacheDir = path.join(dataDir, 'yt-cache');
const home = os.homedir();
const ytdlp = require('./paths.cjs').YTDLP;
const ffmpeg = path.join(require('./paths.cjs').FFMPEG_DIR, 'ffmpeg.exe');
const readJson = (p, fb) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fb; } };

(async () => {
  const t0 = Date.now();
  const data = createYtData({ ytdlp, cacheDir });
  const watch = createYtWatch({ data, cacheDir, ffmpeg });
  const suite = readJson(statePath, { keywords: {}, niches: {}, competitors: null, audit: null, titles: null, competitorList: SEED_COMPETITORS });
  const daily = readJson(dailyPath, { reported: [], runs: [] });
  const errors = [];

  const audit = await watch.ownAudit({ fresh: true });
  if (audit.ok) suite.audit = { ...audit, at: new Date().toISOString() }; else errors.push('own audit: ' + audit.error);
  const comp = await watch.competitors({ list: suite.competitorList || SEED_COMPETITORS, fresh: true });
  suite.competitors = { ...comp, at: new Date().toISOString() };
  const compOutliers = comp.channels.filter(c => c.ok).flatMap(c => (c.outliers || []).map(o => ({ ...o, channel: c.channel.name })));
  for (const c of comp.channels) if (!c.ok) errors.push(c.channel.name + ': ' + c.error);
  const nicheRows = [];
  if (!noNiches) {
    for (const n of SEED_NICHES) {
      try { const r = await nicheOutliers(data, n); suite.niches = suite.niches || {}; suite.niches[n] = r; nicheRows.push(...r.rows.filter(x => x.tier >= 5)); }
      catch (e) { errors.push('niche ' + n + ': ' + e.message); }
    }
  }
  let siq = null;
  if (!process.argv.includes('--no-studio-iq')) {
    try { siq = await require('./studio-iq-daily.cjs').runDaily({ data, dry, budgetMs: (Number(process.env.SIQ_DAILY_MINUTES) || 12) * 60000 }); }
    catch (e) { errors.push('studio iq: ' + (e && e.message || e)); }
  }
  const digest = dailyDigest({ state: daily, competitorOutliers: compOutliers, nicheOutliers: nicheRows, own: audit.ok ? audit.rows : [] });
  const items = [...digest.post, ...(siq ? siq.items.slice(0, 6) : [])];
  const summary = { at: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 1000), requests: data.limiterStats(), ownVideos: audit.ok ? audit.rows.length : 0, competitors: comp.channels.filter(c => c.ok).length, nicheOutliers5x: nicheRows.length, baselineRun: digest.seeded, newOutliers: digest.newOutliers, posted: items.length, held: digest.held, studioIq: siq ? { recorded: siq.recorded, baseline: siq.baseline, ideas: siq.ideas, index: siq.index, requests: siq.stats.requests } : null, errors };

  if (!dry) {
    fs.writeFileSync(statePath, JSON.stringify(suite, null, 2));
    const next = digest.state;
    next.runs = [...(daily.runs || []), summary].slice(-60);
    fs.writeFileSync(dailyPath, JSON.stringify(next, null, 2));
  }
  // First run seeds the baseline silently. Later runs: at most 5 new outliers by multiple, plus own-video changes.
  if (items.length) {
    console.log((dry ? '[dry run] ' : '') + 'YouTube daily: ' + items.length + ' new since the last run' + (digest.held ? ` (${digest.held} smaller new outliers saved in LimeSauce)` : ''));
    for (const i of items) console.log('- ' + i.text + ' ' + i.url);
  }
  if (dry) console.error('[dry run] ' + JSON.stringify(summary));
  else if (errors.length && !items.length) { /* stay quiet: errors are kept in yt-daily-state.json runs */ }
})().catch(e => { console.log('yt-daily failed: ' + (e && e.message || e)); process.exit(1); });
