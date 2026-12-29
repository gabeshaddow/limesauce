// Weekly results check (script-only Hermes cron, no LLM). Reads the owner's own videos from the Studio IQ index,
// attaches the readings to the projects that published them, compares what performed and queues suggested
// changes in Needs me (never applied here). Prints a short report ONLY when something is new, so the cron
// stays silent otherwise.
//   node scripts/feedback-weekly.cjs [--data DIR] [--dry] [--always]
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createProjects } = require('../projects-core.cjs');
const { createFeedback, compare, reading, measureProjects, attachAssetResults } = require('../feedback-core.cjs');
const { createEvents } = require('../events-core.cjs');

const argv = process.argv.slice(2);
const DATA = argv.includes('--data') ? argv[argv.indexOf('--data') + 1] : path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'CommandCenter');
const DRY = argv.includes('--dry');
const ALWAYS = argv.includes('--always');
const OWN = require('../owner-core.cjs').ownChannel().id;
const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };

function ownVideos(dbFile) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbFile, { readOnly: true });
  const rows = db.prepare(`SELECT v.id, v.title, v.is_short AS isShort, v.duration, v.published_at AS publishedAt,
    (SELECT views FROM snapshots s WHERE s.video_id = v.id ORDER BY at DESC LIMIT 1) AS views,
    (SELECT likes FROM snapshots s WHERE s.video_id = v.id ORDER BY at DESC LIMIT 1) AS likes,
    (SELECT comments FROM snapshots s WHERE s.video_id = v.id ORDER BY at DESC LIMIT 1) AS comments
    FROM videos v WHERE v.channel_id = ?`).all(OWN);
  db.close();
  return rows;
}

function main() {
  const dbFile = path.join(DATA, 'studio-iq.db');
  if (!fs.existsSync(dbFile)) { console.log('Results check: no Studio IQ index yet.'); return 1; }
  const now = Date.now();
  const videos = ownVideos(dbFile);
  const rows = videos.map((v) => reading(v, now));
  const byId = new Map(videos.map((v) => [v.id, v]));
  const projects = createProjects({ dataDir: DATA, now: () => now });
  // Findings notes (upgrade 1): each measured project and each changed results line append to the Findings folder of the agent area.
  const findings = DRY ? null : require('../findings.cjs').createFindings({ now: () => now });
  const measured = DRY ? { readings: 0, projects: [] } : measureProjects({ projects, cardOf: (id) => byId.get(id) || null, now, findings });

  // Context for the suggestions: The owner's account style and the fireplace recipe's current default length.
  const acct = (readJson(path.join(DATA, 'post-accounts.json'), { accounts: [] }).accounts || []).find((a) => a.id === require('../owner-core.cjs').owner().mainAccount);
  const styleId = (acct && acct.viralStyle) || 'podcast-clip';
  let style = null; let styleName = styleId;
  try { const s = require('../viral-styles.cjs').createStyles({ configDir: path.join(__dirname, '..', 'config', 'viral-styles'), dataDir: DATA }).get(styleId); if (s) { style = s.effectiveTargets; styleName = s.name; } } catch { /* no style data */ }
  const defaults = readJson(path.join(DATA, 'recipe-defaults.json'), {});
  const recipeLength = require('../recipes.cjs').RECIPES.some((r) => r.id === 'fireplace-video') ? Number((defaults['fireplace-video:last'] || {}).length) || 3600 : null; // null: no suggestion for a recipe that is gone
  const { lines, candidates, signature } = compare(rows, { styleId, styleName, style, recipeLength });

  let assetsTouched = 0;
  if (!DRY) {
    try {
      const { createAssets } = require('../assets-core.cjs');
      const { assetSources } = require('../workhorse-ipc.cjs');
      const assets = createAssets({ dataDir: DATA, sources: assetSources({ dataDir: DATA, P: (() => { try { return require('../paths.cjs'); } catch { return {}; } })() }) });
      assetsTouched = attachAssetResults({ assets, postJobs: readJson(path.join(DATA, 'post-jobs.json'), { jobs: [] }).jobs || [] });
    } catch { /* asset library unavailable: projects still get their results */ }
  }
  const fb = createFeedback({ dataDir: DATA, bus: DRY ? null : createEvents({ dataDir: DATA }), now: () => now, findings });
  const { fresh, changed } = DRY ? { fresh: candidates, changed: true } : fb.record({ lines, candidates, readings: measured.readings, signature });
  const report = { ok: true, videos: rows.length, readings: measured.readings, projects: measured.projects, assetsTouched, lines, candidates: candidates.map((c) => ({ kind: c.kind, title: c.title })), newCandidates: fresh.map((c) => c.title) };
  fs.writeFileSync(path.join(os.tmpdir(), 'feedback-weekly-last.json'), JSON.stringify(report, null, 1));
  if (fresh.length || changed || ALWAYS) {
    const out = ['**Results check**', ...lines.map((l) => '- ' + l)];
    if (fresh.length) out.push('', `New in Waiting for you (${fresh.length}, nothing applied):`, ...fresh.map((c) => '- ' + c.title));
    console.log(out.join('\n'));
  }
  return 0;
}

if (require.main === module) process.exit(main());
