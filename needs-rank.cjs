// Needs me ranked by impact (DIRECTIVE-UPGRADES-16 item 12). Every waiting item (offer, failed job, recipe to
// review, agent approval, Post drafts, failed schedule) gets a score from five plain parts and
// one short reason ("Moves: 90 campaign, about 3 min"). Deterministic: same inputs, same order. No model.
//
//   goal    0-40  the item's topic matches a row of the "## Now" table in Current Priorities.md
//                 (state Active / Working / In progress counts most, then Pending, Queued, Built)
//   money   0-25  a small fixed amount for offers that can earn (a song release, a fireplace release package,
//                 a Short)
//   growth  0-20  breakout size and views of an outlier, a viewer question, lessons in the workflow's findings
//                 note, plus a bump when the owner's daily views fell this week (the agent day notes)
//   age     0-10  things that block (failed jobs, approvals, reviews) gain points while they wait;
//                 offers lose points as they get stale
//   effort  0-10  minutes of the owner's time: 1-2 min = 10, 3 min = 8, 5 min = 6, 15 min = 3
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const DAY = 86400000;
// Topic words -> which Now row they move. Word lists are plain and fixed so every match can be explained.
const TOPICS = [
  { id: 'music', words: ['song', 'songs', 'release', 'lyric', 'single', 'album', '365'], goal: /365|music campaign/i, wf: 'Music' },
  { id: 'fireplace', words: ['fireplace', 'jazz', 'cozy', 'lofi'], goal: /fireplace|jazz/i, wf: 'Fireplace' },
  { id: 'clips', words: ['clip', 'clips', 'teaser', 'teasers', 'viral edit', 'openshorts'], goal: /clips|viral/i, wf: 'Clips' },
  { id: 'post', words: ['post', 'posts', 'drafts', 'caption', 'captions', 'postiz'], goal: /post studio/i, wf: 'Post' },
  { id: 'upload', words: ['upload', 'oauth', 'fortress', 'stage d'], goal: /fortress|upload/i, wf: null },
  { id: 'youtube', words: ['title', 'titles', 'thumbnail', 'packaging', 'channel audit', 'keyword'], goal: /youtube suite/i, wf: null },
  { id: 'studioiq', words: ['studio iq', 'crawl', 'outliers index'], goal: /studio iq/i, wf: null },
  { id: 'faceless', words: ['faceless'], goal: null, wf: 'Faceless' },
];
// Job kinds and recipes name their topic directly (a title like "Faceless: how songs were made" must not read as music).
const KIND_TOPIC = { clips: 'clips', faceless: 'faceless', hyperframes: null, fireplace: 'fireplace', post: 'post', studio: null, music: 'music',
  'recipe:release-song': 'music', 'recipe:fireplace-video': 'fireplace', 'recipe:long-to-shorts': 'clips', 'recipe:faceless-breakout': 'faceless' };
const OFFER_TOPIC = { 'song.created': 'music', 'fireplace.done': 'fireplace', 'comment.question': null, 'comment.lead': null, 'feedback.candidate': null, 'agent.request': null };
// Minutes of the owner's time for each kind of card (start a run = one click plus a later look at the result).
const EFFORT_MIN = { 'comment.question': 1, 'comment.lead': 1, 'feedback.candidate': 1, approval: 1, job: 2, 'song.created': 3, 'fireplace.done': 3, 'outlier.found': 3, 'agent.request': 2, recipe: 5, post: 5, play: 5, cron: 5 };
// Offers that can earn money (small, fixed, said in the reason).
const OFFER_MONEY = { 'song.created': [8, 'a release can earn'], 'fireplace.done': [8, 'the package finishes the release'], 'outlier.found': [4, 'a Short can earn'], 'feedback.candidate': [3, ''], 'comment.question': [2, ''], 'comment.lead': [12, 'a viewer asked for an offer'] };
const BLOCKERS = new Set(['job', 'approval', 'recipe', 'post', 'cron']);

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasWord = (text, w) => new RegExp(`(^|[^a-z0-9])${esc(w)}([^a-z0-9]|$)`, 'i').test(text);
const plain = (s) => String(s || '').replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2').replace(/\[\[([^\]]+)\]\]/g, '$1').replace(/\*\*/g, '').trim();

/** Short goal label for the reason: "Mission Control: Fireplace one-shot" -> "Fireplace one-shot", "90 Day Music Campaign" -> "90 campaign". */
function shortGoal(name) {
  return plain(name).replace(/^Mission Control:\s*/i, '').replace(/(\d+) Day Music Campaign/i, '$1 campaign').replace(/\s*\(NEXORA backend\)/i, '').slice(0, 40);
}
/** How much a Now row counts, from its State words. */
function goalWeight(state) {
  const s = String(state || '');
  if (/^(active|working)\b|in progress/i.test(s)) return 1;
  // waiting on the person: 'me', 'you', or a name ("Pending Sam: setup")
  if (/(waiting on|pending) (me|you|owner)\b/i.test(s) || /\b(?:[Ww]aiting on|[Pp]ending) [A-Z][a-z]+\b/.test(s)) return 0.7;
  if (/queued|not started/i.test(s)) return 0.6;
  if (/^built|^done/i.test(s)) return 0.4;
  return 0.5;
}

/** Topic of one item: explicit for jobs, recipes and offers; title words otherwise. */
function topicOf(item) {
  if (item.kind === 'job' || item.kind === 'recipe') {
    const k = String(item.jobKind || ''); if (k in KIND_TOPIC) return KIND_TOPIC[k];
    const base = k.split(':')[0]; if (base in KIND_TOPIC && base !== 'recipe') return KIND_TOPIC[base];
  }
  if (item.kind === 'offer') {
    if (item.offerType in OFFER_TOPIC) return OFFER_TOPIC[item.offerType];
    // A breakout is a fireplace topic when its niche or video title names fireplace, jazz, lofi or cozy; else a plain breakout.
    if (item.offerType === 'outlier.found') { const text = ((String(item.why || '').match(/Breakout in ([^:]+):/) || [])[1] || '') + ' ' + String(item.title || '').replace(/^Breakout:|^Faceless Short from/i, ''); const t = TOPICS.find((x) => x.id === 'fireplace' && x.words.some((w) => hasWord(text, w))); return t ? t.id : 'faceless'; }
  }
  if (item.kind === 'post') return 'post';
  const text = String(item.title || '');
  const t = TOPICS.find((x) => x.words.some((w) => hasWord(text, w)));
  return t ? t.id : null;
}

/** Best Now row for a topic (highest weight, then the higher row). */
function goalFor(topicId, goals) {
  const t = TOPICS.find((x) => x.id === topicId); if (!t || !t.goal) return null;
  let best = null;
  goals.forEach((g, i) => { if (t.goal.test(plain(g.name))) { const w = goalWeight(g.state); if (!best || w > best.weight) best = { name: g.name, label: shortGoal(g.name), weight: w, row: i }; } });
  return best;
}
/** Highest monthly dollar figure in a revenue line ("$20-150/mo" -> 150, "$100-$400/month" -> 400). */
function maxDollars(text) {
  const s = String(text || ''); const m = s.match(/\$\s?[\d,.]+(?:\s*[-to]+\s*\$?\s?[\d,.]+)?/g) || [];
  let best = 0; for (const x of m) for (const n of x.match(/[\d][\d,.]*/g) || []) best = Math.max(best, Number(n.replace(/,/g, '')) || 0);
  return best;
}
const minutesText = (m) => `about ${m} min`;
const daysText = (d) => (d < 1 ? 'today' : `${Math.floor(d)} ${Math.floor(d) === 1 ? 'day' : 'days'}`);

/** Score one item. Returns { score, reason, parts, goal, topic }. */
function scoreItem(item, ctx = {}) {
  const now = ctx.now ?? Date.now();
  const goals = ctx.goals || []; const findings = ctx.findings || {}; const trend = ctx.trend || null;
  const topic = topicOf(item);
  const g = goalFor(topic, goals);
  const goal = g ? Math.round(40 * g.weight) : 0;
  // money
  let money = 0; let moneyWhy = '';
  if (item.kind === 'offer' && OFFER_MONEY[item.offerType]) { [money, moneyWhy] = OFFER_MONEY[item.offerType]; }
  // growth
  let growth = 0; let growthWhy = '';
  if (item.offerType === 'outlier.found') {
    const mult = Number((String(item.why || '').match(/([\d.]+)x their usual/) || [])[1]) || 1;
    const views = Number((String(item.why || '').match(/([\d,]+) views/) || [])[1]?.replace(/,/g, '')) || 0;
    // log scale: 1x = 0, 2x = 2, 4x = 4, 32x and up = 10; 10k views = 0, 100k = 2, 1M = 4, 10M and up = 6
    growth += Math.max(0, Math.min(10, Math.round(Math.log2(Math.max(1, mult)) * 2))) + Math.max(0, Math.min(6, Math.round((Math.log10(views + 1) - 4) * 2)));
    growthWhy = `${mult >= 10 ? Math.round(mult) : mult}x breakout`;
  }
  if (item.offerType === 'comment.question') { growth += 6; growthWhy = 'a viewer asked'; }
  if (item.offerType === 'comment.lead') { growth += 4; growthWhy = 'a lead from comments'; }
  const wf = (TOPICS.find((x) => x.id === topic) || {}).wf;
  if (wf && findings[wf] > 0 && item.kind !== 'cron') { growth += 4; if (!growthWhy) growthWhy = `${wf} findings back it`; }
  if (growth > 0 && trend && trend.change != null && trend.change <= -0.1) { growth += 4; growthWhy = `views down ${Math.round(-trend.change * 100)}% this week`; }
  growth = Math.min(20, growth);
  // age
  const at = Date.parse(item.at || '') || null;
  const days = at ? Math.max(0, (now - at) / DAY) : 0;
  const blocker = BLOCKERS.has(item.kind);
  const age = blocker ? Math.min(10, Math.round(2 + 2 * days)) : Math.max(0, Math.round(8 - 2 * days));
  // effort
  const effortKey = item.kind === 'offer' ? item.offerType : item.kind;
  const minutes = EFFORT_MIN[effortKey] ?? 5;
  const effort = minutes <= 2 ? 10 : minutes <= 3 ? 8 : minutes <= 5 ? 6 : minutes <= 15 ? 3 : 0;
  const score = goal + money + growth + age + effort;
  // reason: what it moves, the biggest extra, the wait (blockers), the minutes
  const head = g ? `${blocker ? 'Unblocks' : 'Moves'}: ${g.label}` : blocker ? `Waiting ${daysText(days)}` : growthWhy ? `Grows the channel` : 'No goal link';
  const extra = money >= growth ? (moneyWhy || growthWhy) : (growthWhy || moneyWhy);
  const parts2 = [head, g && blocker && days >= 1 ? `waiting ${daysText(days)}` : '', extra && extra !== head ? extra : '', minutesText(minutes)].filter(Boolean);
  return { score, reason: parts2.join(', '), parts: { goal, money, growth, age, effort }, goal: g ? g.name : null, topic, minutes };
}

/** Rank items: score, then growth, then newer first, then id (stable and deterministic). Adds rank, score, reason. */
function rank(items, ctx = {}) {
  return (items || []).map((it) => ({ ...it, ...scoreItem(it, ctx) }))
    .sort((a, b) => b.score - a.score || b.parts.growth - a.parts.growth || (Date.parse(b.at || '') || 0) - (Date.parse(a.at || '') || 0) || String(a.id).localeCompare(String(b.id)))
    .map((it, i) => ({ ...it, rank: i + 1, doNext: i === 0 }));
}

/** Context from the vault and Mission Control data: goals, findings counts, 7-day views trend. */
function buildContext({ vaultRoot, dataDir, days = null, now = Date.now() } = {}) {
  const ctx = { now, goals: [], findings: {}, trend: null };
  try { ctx.goals = require('./home-now.cjs').parseGoals(fs.readFileSync(path.join(vaultRoot, require('./vault-layout.cjs').names().priorities), 'utf8')).goals; } catch { ctx.goals = []; }
  for (const wf of ['Clips', 'Faceless', 'Fireplace', 'Post', 'Music', 'Character reel']) {
    try {
      const md = fs.readFileSync(path.join(vaultRoot, require('./vault-layout.cjs').names().findings, `${wf} Findings.md`), 'utf8').replace(/\r/g, '');
      const sec = (md.split(/\n## /).find((s) => /^What worked/.test(s)) || '');
      ctx.findings[wf] = sec.split('\n').filter((l) => /^- /.test(l)).length;
    } catch { ctx.findings[wf] = 0; }
  }
  try { const list = days || require('./daily-note.cjs').readDays({ vaultRoot, count: 14, now }); ctx.trend = viewsTrend(list); } catch { ctx.trend = null; }
  return ctx;
}
/** Last 7 days of views vs the 7 before; needs 4+ days with numbers on each side, else change is null. */
function viewsTrend(days) {
  const v = (days || []).map((d) => d.yt_views).filter((x) => x != null);
  const sorted = [...(days || [])].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const last = sorted.slice(-7).map((d) => d.yt_views).filter((x) => x != null); const prev = sorted.slice(-14, -7).map((d) => d.yt_views).filter((x) => x != null);
  const sum = (a) => a.reduce((n, x) => n + Number(x), 0);
  const change = last.length >= 4 && prev.length >= 4 && sum(prev) > 0 ? (sum(last) - sum(prev)) / sum(prev) : null;
  return { last7: last.length ? sum(last) : null, prev7: prev.length ? sum(prev) : null, change, daysWithViews: v.length };
}

// ---------- the waiting items, gathered in Node (the cron script, Home's "Do this next", the proof) ----------
const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };
const STOPPED = new Set(['error', 'paused']); // not 'interrupted': closing LimeSauce is not work for a person (jobs.ts needsYou)
/**
 * Everything waiting for the owner, in the same shape the Needs me board uses. Breakouts are ideas, not work that waits,
 * so they are not in it (the board shows them under Backlog).
 * `jobs` is the jobs-core list (app: core.list(); script: jobs-store-sqlite dump). `approvals` and `crons` are
 * optional lists (NEXORA /api/approvals pending, Hermes cron jobs.json).
 */
function collectWaiting({ dataDir, jobs = [], approvals = [], crons = [] }) {
  const items = [];
  const runs = readJson(path.join(dataDir, 'recipe-runs.json'), { runs: {} }).runs || {};
  const dismissed = readJson(path.join(dataDir, 'jobs-dismissed.json'), {});
  const reviewIds = new Set(); const coveredPosts = new Set();
  for (const j of jobs) {
    if (String(j.kind || '').startsWith('recipe:') && j.status === 'done' && j.result && j.result.review) {
      reviewIds.add(j.id);
      if (!(runs[j.id] && runs[j.id].reviewed)) {
        items.push({ id: 'recipe:' + j.id, kind: 'recipe', jobKind: j.kind, title: (j.result.review.title || j.title), why: 'Finished, ready to review', source: 'Recipe', at: j.updatedAt });
        for (const it of j.result.review.items || []) if (it && it.postJobId) coveredPosts.add(it.postJobId);
        for (const pid of j.result.review.postJobIds || []) coveredPosts.add(pid);
      }
    }
  }
  const { RETIRED_KINDS } = require('./jobs-core.cjs'); // the daily note reads the job file directly, so it needs the same filter as the app
  for (const j of jobs) {
    if (reviewIds.has(j.id) || (j.kind === 'post' && !STOPPED.has(j.status)) || RETIRED_KINDS.has(j.kind)) continue;
    if (STOPPED.has(j.status) && dismissed[j.id] !== String(j.updatedAt || j.createdAt || '')) items.push({ id: 'job:' + j.id, kind: 'job', jobKind: j.kind, title: j.title, why: j.status === 'error' ? `Failed: ${String(j.error || '').slice(0, 120)}` : j.status, source: 'Job', at: j.updatedAt });
  }
  const { modernOffer } = require('./events-core.cjs');
  for (const o of (readJson(path.join(dataDir, 'offers.json'), { offers: [] }).offers || []).map(modernOffer)) if (o.state === 'open' && o.type !== 'outlier.found') items.push({ id: 'offer:' + o.id, kind: 'offer', offerType: o.type, offerId: o.id, title: o.title, why: o.why, source: 'Offer', at: o.createdAt, recipe: o.action && o.action.recipe });
  for (const a of approvals || []) items.push({ id: 'approval:' + a.id, kind: 'approval', title: a.text || a.proposedAction || 'An agent asks for your OK', why: `${a.agent || 'Agent'} needs your OK`, source: 'Agent', at: typeof a.createdAt === 'number' ? new Date(a.createdAt * (a.createdAt < 1e12 ? 1000 : 1)).toISOString() : a.createdAt });
  for (const p of readJson(path.join(dataDir, 'post-jobs.json'), { jobs: [] }).jobs || []) if (p.status === 'review' && !coveredPosts.has(p.id)) items.push({ id: 'post:' + p.id, kind: 'post', title: p.title || (p.content && p.content.title) || 'Post drafts', why: 'Drafts ready to review', source: 'Post', at: p.createdAt });
  const hidden = readJson(path.join(dataDir, 'schedules-dismissed.json'), {});
  for (const c of require('./automations.cjs').scheduleCards(crons, hidden)) items.push({ id: c.id, kind: 'cron', title: c.title, why: c.why, source: 'Schedule', at: c.at || undefined });
  return items;
}

/**
 * Needs me board cards (renderer BoardItem: id 'offer:..', 'job:..', 'recipe:..', 'approval:..', 'post:..',
 * 'cron:..') -> rank items. Offer type and job kind come from the real offers and jobs lists.
 */
function fromBoardItems(cards, { offers = [], jobs = [] } = {}) {
  const offerById = new Map(offers.map((o) => [o.id, o])); const jobById = new Map(jobs.map((j) => [j.id, j]));
  return (cards || []).filter((c) => c && c.id).map((c) => {
    const kind = String(c.id).split(':')[0]; const rest = String(c.id).slice(kind.length + 1);
    const base = { id: c.id, kind, title: String(c.title || ''), why: String(c.why || ''), source: c.source, at: c.at };
    if (kind === 'offer') { const o = offerById.get(c.offerId || rest); return { ...base, offerType: o ? o.type : null, offerId: c.offerId || rest, why: o ? o.why : base.why, at: base.at || (o && o.createdAt) }; }
    if (kind === 'job' || kind === 'recipe') { const j = jobById.get(c.jobId || c.recipeJob || rest); return { ...base, jobKind: j ? j.kind : (kind === 'recipe' ? 'recipe:' : null) }; }
    return base;
  });
}

module.exports = { fromBoardItems, scoreItem, rank, buildContext, collectWaiting, viewsTrend, topicOf, goalFor, goalWeight, shortGoal, maxDollars, TOPICS, EFFORT_MIN };
