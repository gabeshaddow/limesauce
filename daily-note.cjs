// The agent day note (DIRECTIVE-UPGRADES-16 item 9). The owner's daily notes are his (their Journal folder, written only
// by his own typing on Home; the Obsidian daily-notes folder is his too), so agents never write into them. Each day
// gets a companion note in the agent area instead: Daily/YYYY-MM-DD.md, written through vault-guard.cjs.
//   front matter  daily numbers from daily-numbers.cjs and the Needs me count (plain scripts, never a model)
//   ## Numbers    the same numbers as a small table, money moves listed, sources named
//   ## What the agents did   one line per jobs-core job and Hermes cron (grouped per cron and
//                 day), each with a link and a hidden key (%%k:...%%) so re-runs replace a line instead of adding one
// Agent Days.base charts the numbers by day; Home shows the last 7 days (readDays).
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { dayKey, dayBounds, inDay } = require('./daily-numbers.cjs');

const { daily: DIR, dailyRuns: RUNS_DIR, daysBase: BASE_REL, journal: JOURNAL_DIR } = require('./vault-layout.cjs').names();
const noteRel = (day) => `${DIR}/${day}.md`;
// Front-matter numbers in a fixed order (the Base and Home read these names).
const NUMBER_KEYS = ['yt_views', 'yt_videos_measured', 'yt_subscribers', 'yt_top_video', 'yt_top_video_url', 'yt_top_video_views', 'posts_out', 'songs_made', 'renders_made', 'clips_made', 'money_moves', 'needs_me', 'agent_runs'];
const z = (n) => String(n).padStart(2, '0');
const hm = (ms) => { const d = new Date(ms); return `${z(d.getHours())}:${z(d.getMinutes())}`; };
const one = (s, n = 90) => String(s || '').replace(/[\r\n]+/g, ' ').replace(/\u2014|\u2013/g, ',').replace(/\s+/g, ' ').trim().slice(0, n);
const fileUrl = (p) => 'file:///' + String(p).replace(/\\/g, '/').replace(/^\/+/, '').split('/').map((s, i) => (i === 0 && /^[A-Za-z]:$/.test(s) ? s : encodeURIComponent(s))).join('/');
const n0 = (v) => (v == null ? '' : Number(v).toLocaleString('en-US'));

// ---------- front matter ----------
function yamlValue(v) { if (v == null || v === '') return ''; if (typeof v === 'number') return String(v); return JSON.stringify(String(v)); }
function parseFrontMatter(md) {
  const m = String(md || '').replace(/\r/g, '').match(/^---\n([\s\S]*?)\n---\n?/);
  const out = {}; if (!m) return { fm: out, body: String(md || '') };
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([A-Za-z0-9_]+):\s?(.*)$/); if (!kv) continue;
    const raw = kv[2].trim();
    if (raw === '') out[kv[1]] = null;
    else if (/^-?\d+(\.\d+)?$/.test(raw)) out[kv[1]] = Number(raw);
    else if (/^".*"$/.test(raw)) { try { out[kv[1]] = JSON.parse(raw); } catch { out[kv[1]] = raw.slice(1, -1); } }
    else out[kv[1]] = raw;
  }
  return { fm: out, body: String(md).replace(/\r/g, '').slice(m[0].length) };
}

// ---------- activity lines ----------
const KEY_RE = /\s*%%k:([^%]+)%%\s*$/;
/** One line: "- HH:MM [Source] text. [link](...)" plus the hidden key. */
function line({ at, source, text, link, key }) {
  return `- ${hm(at)} [${source}] ${one(text, 160)}${link ? ' ' + link : ''} %%k:${key}%%`;
}
function parseLines(body) {
  const sec = (String(body || '').split(/\n## /).find((s) => /^What the agents did/.test(s)) || '');
  return sec.split('\n').filter((l) => /^- \d\d:\d\d /.test(l)).map((l) => ({ text: l, key: (l.match(KEY_RE) || [])[1] || null, time: l.slice(2, 7) }));
}
/** Union by key (new wins), keyless old lines kept, sorted by time then text. */
function mergeLines(oldLines, newLines) {
  const byKey = new Map(); const loose = [];
  for (const l of oldLines) if (l.key) byKey.set(l.key, l); else loose.push(l);
  for (const t of newLines) { const key = (t.match(KEY_RE) || [])[1]; byKey.set(key, { text: t, key, time: t.slice(2, 7) }); }
  return [...byKey.values(), ...loose].sort((a, b) => a.time.localeCompare(b.time) || a.text.localeCompare(b.text)).map((l) => l.text);
}

const WF_NOTE = { clips: 'Clips', faceless: 'Faceless', fireplace: 'Fireplace', post: 'Post', 'recipe:release-song': 'Music', 'recipe:fireplace-video': 'Fireplace', 'recipe:long-to-shorts': 'Clips', 'recipe:faceless-breakout': 'Faceless' };
/** Link for a jobs-core job: its output file or folder when known, else its workflow's findings note. */
function jobLink(j, extra = {}) {
  const r = j.result || {};
  const file = r.file || r.output || r.outDir || r.folder || (r.review && r.review.items && r.review.items[0] && r.review.items[0].file) || extra[j.id] || null;
  if (file) return `[output](<${fileUrl(file)}>)`;
  const wf = WF_NOTE[j.kind] || WF_NOTE[String(j.kind || '').split(':')[0]];
  return wf ? `[[${require('./vault-layout.cjs').names().findings}/${wf} Findings|${wf} findings]]` : '';
}
const JOB_WORD = { done: 'finished', error: 'failed', interrupted: 'stopped', cancelled: 'cancelled', paused: 'paused' };
function jobLines(jobs, day, extra = {}) {
  return (jobs || []).filter((j) => JOB_WORD[j.status] && inDay(j.updatedAt, day)).map((j) => line({
    at: Date.parse(j.updatedAt), source: String(j.kind || '').startsWith('recipe:') ? 'Recipe' : 'Job',
    text: `${one(j.title, 90)}: ${JOB_WORD[j.status]}${j.status === 'error' && j.error ? ' (' + one(j.error, 60) + ')' : ''}${j.result && j.result.clips ? `, ${j.result.clips} clips` : ''}.`,
    link: jobLink(j, extra), key: `job:${j.id}:${j.status}`,
  }));
}
/** Hermes cron runs of the day, one line per cron (runs, ok and failed counts), linked to its last output file. */
function cronLines(execs, jobsById, day, outputDir) {
  const groups = new Map();
  for (const e of execs || []) {
    const at = Date.parse(e.started_at || e.claimed_at);
    if (!inDay(at, day) || !/^(completed|failed)$/.test(e.status)) continue;
    const g = groups.get(e.job_id) || { first: at, last: at, ok: 0, failed: 0 };
    g.first = Math.min(g.first, at); g.last = Math.max(g.last, at); e.status === 'completed' ? g.ok++ : g.failed++;
    groups.set(e.job_id, g);
  }
  const out = [];
  for (const [id, g] of groups) {
    const name = (jobsById[id] && jobsById[id].name) || id;
    let link = '';
    try {
      const dir = path.join(outputDir, id);
      const f = fs.readdirSync(dir).filter((n) => n.startsWith(day + '_') && n.endsWith('.md')).sort().pop();
      if (f) link = `[output](<${fileUrl(path.join(dir, f))}>)`;
    } catch { /* no output folder */ }
    const n = g.ok + g.failed;
    out.push(line({ at: g.first, source: 'Hermes cron', text: `${name} ran ${n} ${n === 1 ? 'time' : 'times'}${g.failed ? `, ${g.failed} failed` : ', all ok'}${n > 1 ? ` (last ${hm(g.last)})` : ''}.`, link, key: `cron:${id}:${day}` }));
  }
  return out;
}

// ---------- the note ----------
function render(day, fm, lines, { moneyLines = [] } = {}) {
  const head = ['---', `title: ${JSON.stringify('Agent day ' + day)}`, 'type: "agent-daily"', `date: ${day}`, 'tags: ["agent-daily"]'];
  for (const k of NUMBER_KEYS) head.push(`${k}: ${yamlValue(fm[k])}`);
  head.push(`numbers_by: ${JSON.stringify(fm.numbers_by || 'scripts/daily-note.cjs (plain counts, no AI)')}`, `numbers_at: ${yamlValue(fm.numbers_at)}`, '---', '');
  const top = fm.yt_top_video ? `${fm.yt_top_video_url ? `[${one(fm.yt_top_video, 80).replace(/[[\]]/g, '')}](${fm.yt_top_video_url})` : one(fm.yt_top_video, 80)}${fm.yt_top_video_views != null ? ` (+${n0(fm.yt_top_video_views)})` : ''}` : '';
  const rows = [
    [`YouTube views gained (${require('./owner-core.cjs').ownChannel().handle || 'own channel'}${fm.yt_videos_measured ? `, ${fm.yt_videos_measured} videos with exact counts` : ''})`, n0(fm.yt_views)],
    ['Subscribers', n0(fm.yt_subscribers)], ['Top video', top], ['Posts out', n0(fm.posts_out)], ['Songs made', n0(fm.songs_made)],
    ['Renders made', n0(fm.renders_made)], ['Clips made', n0(fm.clips_made)], ['Money moves', n0(fm.money_moves)], ['Waiting for you', n0(fm.needs_me)],
  ];
  const body = [
    `# Agent day ${day}`, '',
    `Written by LimeSauce and the Hermes cron mc-daily-note. Your own notes for this day stay in your journal ([[${JOURNAL_DIR}/${day}]]); agents never edit them. Every day in one chart: [[${BASE_REL}|Agent Days]].`, '',
    '## Numbers', '', '| Number | Value |', '|---|---|', ...rows.map(([a, b]) => `| ${a} | ${b} |`), '',
    ...(moneyLines.length ? ['Money moves:', ...moneyLines.map((l) => `- ${one(l, 140)}`), ''] : []),
    'Sources: Studio IQ index (studio-iq.db, exact view counts only), post-log.json, studio-generations.json (Music history and renders), clips-jobs.json, pipeline.json; Waiting for you counts open offers, stopped jobs, recipes to review, agent approvals, Post drafts, play steps and failed schedules. Empty means no dated data for that day.', '',
    '## What the agents did', '',
    ...(lines.length ? lines : ['Nothing ran yet.']), '',
  ];
  return head.join('\n') + '\n' + body.join('\n');
}

function createDailyNote({ vaultRoot, guard = null, now = () => Date.now() }) {
  const g = guard || require('./vault-guard.cjs').createVaultGuard({ vaultRoot });
  const abs = (rel) => path.join(vaultRoot, rel);
  function read(day) { try { return fs.readFileSync(abs(noteRel(day)), 'utf8'); } catch { return null; } }
  /**
   * Write one day. `numbers` (optional) replaces those properties; undefined keeps the old value. `lines` merge by key.
   * Returns { file, lines, fm }.
   */
  function writeDay(day, { numbers = null, lines = [], moneyLines = null, runNotes = [] } = {}) {
    const old = read(day); const { fm: oldFm, body } = parseFrontMatter(old || '');
    const merged = mergeLines(parseLines(body), lines);
    const fm = { ...oldFm };
    if (numbers) { for (const k of NUMBER_KEYS) if (numbers[k] !== undefined) fm[k] = numbers[k]; const t = new Date(now()); fm.numbers_at = `${dayKey(t)} ${hm(t)}`; }
    fm.agent_runs = merged.length;
    const oldMoney = (String(body).split('\n## ').find((s) => /^Numbers/.test(s)) || '').split('Money moves:\n')[1];
    const money = moneyLines || (oldMoney ? oldMoney.split('\n').filter((l) => /^- /.test(l)).map((l) => l.slice(2)) : []);
    for (const n of runNotes) { if (!fs.existsSync(abs(n.rel))) g.writeFileSync(abs(n.rel), n.md, { actor: 'agent' }); }
    const md = render(day, fm, merged, { moneyLines: money });
    if (md !== old) g.writeFileSync(abs(noteRel(day)), md, { actor: 'agent' });
    return { file: noteRel(day), lines: merged.length, fm, changed: md !== old };
  }
  return { writeDay, read, noteRel };
}

/** Numbers of the last `count` days (oldest first) from the notes' front matter; days with no note have nulls. */
function readDays({ vaultRoot, count = 7, now = Date.now() } = {}) {
  const out = [];
  for (let i = count - 1; i >= 0; i--) {
    const day = dayKey(new Date(new Date(now).setHours(12, 0, 0, 0) - i * 86400000));
    let fm = {}; try { fm = parseFrontMatter(fs.readFileSync(path.join(vaultRoot, noteRel(day)), 'utf8')).fm; } catch { fm = {}; }
    const row = { date: day, exists: Object.keys(fm).length > 0 };
    for (const k of NUMBER_KEYS) row[k] = fm[k] ?? null;
    row.numbers_at = fm.numbers_at || null;
    out.push(row);
  }
  return out;
}

/** The Base that charts every day (bars are text blocks: Bases has tables and cards, no chart view). */
const BASE_YAML = `filters:
  and:
    - file.inFolder("${DIR}")
    - 'type == "agent-daily"'
formulas:
  views_bar: 'if(yt_views, "\u2588".repeat(min(40, (yt_views / 50).ceil())), "")'
  made: 'number(songs_made) + number(renders_made) + number(clips_made)'
  made_bar: 'if(formula.made > 0, "\u2588".repeat(min(40, formula.made)), "")'
  needs_bar: 'if(needs_me, "\u2588".repeat(min(40, (needs_me / 5).ceil())), "")'
properties:
  yt_views:
    displayName: "Views gained"
  formula.views_bar:
    displayName: "Views (1 block = 50)"
  yt_subscribers:
    displayName: "Subscribers"
  yt_top_video:
    displayName: "Top video"
  posts_out:
    displayName: "Posts out"
  songs_made:
    displayName: "Songs"
  renders_made:
    displayName: "Renders"
  clips_made:
    displayName: "Clips"
  formula.made:
    displayName: "Made"
  formula.made_bar:
    displayName: "Made (1 block = 1)"
  money_moves:
    displayName: "Money moves"
  needs_me:
    displayName: "Waiting for you"
  formula.needs_bar:
    displayName: "Waiting for you (1 block = 5)"
  agent_runs:
    displayName: "Agent lines"
views:
  - type: table
    name: "By day"
    sort:
      - property: date
        direction: DESC
    order:
      - file.name
      - yt_views
      - formula.views_bar
      - yt_subscribers
      - yt_top_video
      - posts_out
      - songs_made
      - renders_made
      - clips_made
      - formula.made_bar
      - money_moves
      - needs_me
      - formula.needs_bar
      - agent_runs
    summaries:
      yt_views: Sum
      posts_out: Sum
      songs_made: Sum
      renders_made: Sum
      clips_made: Sum
      money_moves: Sum
  - type: table
    name: "Last 7 days"
    limit: 7
    sort:
      - property: date
        direction: DESC
    order:
      - file.name
      - yt_views
      - formula.views_bar
      - yt_subscribers
      - formula.made_bar
      - money_moves
      - needs_me
    summaries:
      yt_views: Sum
`;

/**
 * In the app: keep today's note filling itself. When a jobs-core job finishes or stops (and every 30 minutes for
 * agent runs and Hermes crons) run scripts/daily-note.cjs in a child Node (node-runtime.cjs). Debounced, one run at a time, never throws into the job engine.
 */
function watch({ core = null, nodeExe = null, script = path.join(__dirname, 'scripts', 'daily-note.cjs'), everyMs = 30 * 60000, debounceMs = 60000, spawnImpl = require('node:child_process').spawn, setTimeoutImpl = setTimeout, setIntervalImpl = setInterval } = {}) {
  const nodeRt = nodeExe ? { bin: nodeExe, env: {} } : require('./node-runtime.cjs').nodeRuntime({ sqlite: true });
  const node = nodeRt.bin;
  if (!node) return { stop: () => {}, runs: () => 0 };
  let timer = null; let busy = false; let again = false; let runs = 0;
  const run = () => {
    timer = null; if (busy) { again = true; return; }
    busy = true; runs += 1;
    try {
      const p = spawnImpl(node, [script], { cwd: path.dirname(path.dirname(script)), windowsHide: true, stdio: 'ignore', env: { ...process.env, ...nodeRt.env, NODE_NO_WARNINGS: '1' } });
      const done = () => { busy = false; if (again) { again = false; schedule(); } };
      p.on('exit', done); p.on('error', done);
    } catch { busy = false; }
  };
  const schedule = () => { if (!timer) timer = setTimeoutImpl(run, debounceMs); };
  const seen = new Map(); let first = true;
  const onJobs = () => {
    let list = []; try { list = core.list({ limit: 200 }); } catch { return; }
    let fresh = false;
    for (const j of list) { const s = JOB_WORD[j.status] ? j.status : null; if (s && seen.get(j.id) !== s) { if (!first) fresh = true; seen.set(j.id, s); } }
    first = false; if (fresh) schedule();
  };
  const unsub = core && core.onChange ? (onJobs(), core.onChange(onJobs)) : null;
  const iv = setIntervalImpl(schedule, everyMs);
  return { stop: () => { try { unsub && unsub(); } catch { /* ignore */ } clearInterval(iv); if (timer) clearTimeout(timer); }, runs: () => runs };
}

module.exports = { createDailyNote, readDays, watch, parseFrontMatter, parseLines, mergeLines, line, jobLines, cronLines, render, fileUrl, noteRel, DIR, RUNS_DIR, BASE_REL, BASE_YAML, NUMBER_KEYS, dayBounds };
