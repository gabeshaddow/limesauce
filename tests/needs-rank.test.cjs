// Needs me ranked by impact (DIRECTIVE-UPGRADES-16 item 12): deterministic, explainable scores and reasons.
'use strict';
require('./fixtures/mapped-vault.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const R = require('../needs-rank.cjs');

const NOW = Date.parse('2026-10-24T20:00:00Z');
const goals = require('../home-now.cjs').parseGoals(`# P

## Now

| Workstream | Last activity | State |
|---|---|---|
| Mission Control: Fireplace one-shot | Oct 18 | Working: one button |
| Mission Control: Post Studio | Oct 18 | Queued, not started |
| [[Lofi Lounge]] dedicated channel | Oct 18 | Pending Sam: setup |
| [[90 Day Music Campaign]] | Oct 16 | Active |
`).goals;
// Leftover Money play data (the Money page was cut): Needs me must ignore it.
const plays = [
  { id: 'p1', title: 'Produce the 3 recommended fireplace jazz videos', revenue: '$20-150/mo per video', stage: 'queued', steps: [] },
  { id: 'p2', title: 'License the jazz ambience brand', revenue: '$100-$400/month', stage: 'queued', steps: [{ title: 'Draft the pitch', status: 'review' }] },
];
const ctx = { now: NOW, goals, findings: { Fireplace: 6, Music: 0, Clips: 5 }, trend: null };
const iso = (daysAgo) => new Date(NOW - daysAgo * 86400000).toISOString();
const song = { id: 'offer:s', kind: 'offer', offerType: 'song.created', title: 'Release "Late Night Drive"', why: 'New song from Music Generator', at: iso(0.1) };
const fire = { id: 'offer:o1', kind: 'offer', offerType: 'outlier.found', title: 'Faceless Short from "Cozy Fireplace Jazz"', why: 'Breakout in fireplace jazz: X, 5,171,815 views, 94.9x their usual. Saved to Opportunities.', at: iso(0.5) };
const rain = { id: 'offer:o2', kind: 'offer', offerType: 'outlier.found', title: 'Faceless Short from "Soft Rain Sounds"', why: 'Breakout in rain ambience: Y, 19,134 views, 1x their usual. Saved to Opportunities.', at: iso(0.5) };
const failed = { id: 'job:j1', kind: 'job', jobKind: 'faceless', title: 'Faceless: how songs were made', why: 'Failed: render', at: iso(2) };
const reply = { id: 'offer:c', kind: 'offer', offerType: 'comment.question', title: 'Reply to Sam: "what camera?"', why: 'Question on a video', at: iso(1) };

test('goal labels and weights are plain', () => {
  assert.equal(R.shortGoal('[[90 Day Music Campaign]]'), '90 campaign');
  assert.equal(R.shortGoal('Mission Control: Fireplace one-shot'), 'Fireplace one-shot');
  assert.equal(R.goalWeight('Active'), 1); assert.equal(R.goalWeight('Working: x'), 1);
  assert.equal(R.goalWeight('Pending Sam: setup'), 0.7); assert.equal(R.goalWeight('Queued, not started'), 0.6);
  assert.equal(R.maxDollars('$20-150/mo per video'), 150); assert.equal(R.maxDollars('$100-$400/month'), 400); assert.equal(R.maxDollars(null), 0);
});

test('a song release moves the 90 day campaign, with a one-line reason and minutes', () => {
  const s = R.scoreItem(song, ctx);
  assert.equal(s.goal, '[[90 Day Music Campaign]]'.replace(/\[|\]/g, ''));
  assert.equal(s.parts.goal, 40);
  assert.equal(s.reason, 'Moves: 90 campaign, a release can earn, about 3 min');
});

test('breakouts: fireplace niche links to the Fireplace goal, rain does not; bigger breakouts grow more', () => {
  const f = R.scoreItem(fire, ctx); const r = R.scoreItem(rain, ctx);
  assert.equal(f.topic, 'fireplace'); assert.equal(r.topic, 'faceless');
  assert.equal(f.parts.goal, 40); assert.equal(r.parts.goal, 0);
  assert.ok(f.parts.growth > r.parts.growth);
  assert.match(f.reason, /^Moves: Fireplace one-shot, 95x breakout, about 3 min$/);
  assert.equal(f.parts.money, 4);
});

test('job kinds name their topic: a Faceless job about songs is not a music item', () => {
  assert.equal(R.topicOf(failed), 'faceless');
  assert.equal(R.topicOf({ kind: 'recipe', jobKind: 'recipe:release-song', title: 'x' }), 'music');
});

test('blockers gain points while they wait, offers lose them', () => {
  const young = R.scoreItem({ ...failed, at: iso(0) }, ctx).parts.age; const old = R.scoreItem(failed, ctx).parts.age;
  assert.ok(old > young);
  assert.ok(R.scoreItem({ ...rain, at: iso(3) }, ctx).parts.age < R.scoreItem(rain, ctx).parts.age);
  assert.equal(R.scoreItem(failed, ctx).reason, 'Waiting 2 days, about 2 min');
});

test('a finished job scores no play money; quick replies score effort 10', () => {
  assert.equal(R.scoreItem({ ...failed, at: iso(1) }, { ...ctx, plays }).parts.money, 0);
  assert.equal(R.scoreItem(reply, ctx).parts.effort, 10);
  assert.match(R.scoreItem(reply, ctx).reason, /^Grows the channel, a viewer asked, about 1 min$/);
});

test('ranking is deterministic and marks one Do this next', () => {
  const items = [rain, failed, song, fire, reply];
  const a = R.rank(items, ctx).map((x) => x.id);
  const b = R.rank([...items].reverse(), ctx).map((x) => x.id);
  assert.deepEqual(a, b);
  const r = R.rank(items, ctx);
  assert.equal(r.filter((x) => x.doNext).length, 1);
  assert.equal(r[0].rank, 1);
  assert.ok(r[0].score >= r[1].score);
  assert.equal(a[0], 'offer:o1');
});

test('a falling 7-day views trend lifts growth items and says so', () => {
  const days = Array.from({ length: 14 }, (_, i) => ({ date: `2026-10-${String(11 + i).padStart(2, '0')}`, yt_views: i < 7 ? 200 : 100 }));
  const trend = R.viewsTrend(days);
  assert.equal(trend.change, -0.5);
  const s = R.scoreItem(reply, { ...ctx, trend });
  assert.match(s.reason, /views down 50% this week/);
  assert.equal(R.viewsTrend(days.slice(-6)).change, null);
});

test('board cards map to rank items with the real offer type and job kind', () => {
  const out = R.fromBoardItems([{ id: 'offer:of-1', title: 't', why: 'w', offerId: 'of-1' }, { id: 'job:clips:9', title: 'Clips', why: 'x', jobId: 'clips:9' }],
    { offers: [{ id: 'of-1', type: 'song.created', why: 'New song', createdAt: iso(0) }], jobs: [{ id: 'clips:9', kind: 'clips' }] });
  assert.equal(out[0].offerType, 'song.created'); assert.equal(out[1].jobKind, 'clips'); assert.equal(out.length, 2);
});

test('collectWaiting reads the real file shapes: open offers only, dismissed jobs and reviewed recipes left out', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rank-'));
  fs.writeFileSync(path.join(dir, 'offers.json'), JSON.stringify({ offers: [{ id: 'a', state: 'open', type: 'song.created', title: 'S', why: 'w', createdAt: iso(0) }, { id: 'b', state: 'folded', type: 'outlier.found', title: 'F', why: 'w' }, { id: 'c', state: 'open', type: 'outlier.found', title: 'An idea, not work', why: 'w' }] }));
  fs.writeFileSync(path.join(dir, 'pipeline.json'), JSON.stringify({ plays }));
  fs.writeFileSync(path.join(dir, 'jobs-dismissed.json'), JSON.stringify({ 'job-d': '2026-10-20T00:00:00Z' }));
  fs.writeFileSync(path.join(dir, 'recipe-runs.json'), JSON.stringify({ runs: { r2: { reviewed: true } } }));
  const jobs = [{ id: 'job-e', kind: 'fireplace', status: 'error', title: 'E', updatedAt: iso(1) }, { id: 'job-d', kind: 'clips', status: 'error', title: 'D', updatedAt: '2026-10-20T00:00:00Z' },
    { id: 'r1', kind: 'recipe:release-song', status: 'done', title: 'R1', updatedAt: iso(0), result: { review: { title: 'Song pack' } } }, { id: 'r2', kind: 'recipe:release-song', status: 'done', title: 'R2', result: { review: {} } }];
  const items = R.collectWaiting({ dataDir: dir, jobs, approvals: [{ id: 'ap', agent: 'research', text: 'OK to send?' }], crons: [{ id: 'c1', name: 'weekly', last_status: 'delivery_failed' }, { id: 'c2', name: 'ok', last_status: 'ok' }] });
  assert.deepEqual(items.map((i) => i.id).sort(), ['approval:ap', 'cron:undelivered', 'job:job-e', 'offer:a', 'recipe:r1'], 'a leftover pipeline.json adds no Money play cards');
});

test('buildContext reads goals, findings counts and the day notes trend', () => {
  const v = fs.mkdtempSync(path.join(os.tmpdir(), 'rankv-')); const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rankd-'));
  fs.mkdirSync(path.join(v, '0 Home')); fs.writeFileSync(path.join(v, '0 Home/Current Priorities.md'), '# P\n\n## Now\n\n| A | B | C |\n|---|---|---|\n| [[90 Day Music Campaign]] | Oct | Active |\n');
  fs.mkdirSync(path.join(v, 'Agents/Findings'), { recursive: true }); fs.writeFileSync(path.join(v, 'Agents/Findings/Music Findings.md'), '# M\n\n## What worked\n\n- one\n- two\n\n## Runs\n\n- r\n');
  fs.writeFileSync(path.join(d, 'pipeline.json'), JSON.stringify({ plays }));
  const c = R.buildContext({ vaultRoot: v, dataDir: d, now: NOW });
  assert.equal(c.goals.length, 1); assert.equal(c.plays, undefined); assert.equal(c.findings.Music, 2); assert.equal(c.findings.Clips, 0);
  assert.equal(c.trend.change, null);
});

test('a hidden schedule card and its later bad run: same rule as the board', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rank-'));
  fs.writeFileSync(path.join(dir, 'schedules-dismissed.json'), JSON.stringify({ c1: 'T1' }));
  const at = (t) => R.collectWaiting({ dataDir: dir, crons: [{ id: 'c1', name: 'weekly', last_status: 'error', last_error: 'x', last_run_at: t }] }).length;
  assert.equal(at('T1'), 0); assert.equal(at('T2'), 1);
});
