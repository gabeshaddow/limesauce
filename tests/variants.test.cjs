'use strict';
// 10 versions, keep the winner (Round 4A, upgrade 5): the plan, each one-thing change on a real project shape,
// and the winner pick simulated with recorded readings (Post stats + Studio IQ), end to end through decide().
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const V = require('../variants-core.cjs');

const words = [];
for (let i = 0; i < 40; i++) words.push({ w: i % 7 === 6 ? 'end.' : 'word' + i, s: +(0.2 + i * 0.55).toFixed(2), e: +(0.6 + i * 0.55).toFixed(2) });
const project = {
  v: 2, id: 'edp-src', name: 'Big Sample clip', width: 1080, height: 1920, fps: 30, loudness: -14,
  items: [
    { id: 'a', track: 'v1', source: 'C:/src.mp4', start: 0, inSec: 0.2, outSec: 10.2, hasAudio: true },
    { id: 'b', track: 'v1', source: 'C:/src.mp4', start: 10, inSec: 12, outSec: 24, hasAudio: true },
    { id: 'o', track: 'v2', source: 'C:/broll.mp4', start: 5, inSec: 0, outSec: 2.6 },
  ],
  texts: [], captions: { enabled: true, styleId: 'hormozi-education', words },
};

test('the plan: 10 versions by default, one change each, every kind when the source allows it', () => {
  const D = V.durationOf(project);
  assert.equal(D, 22);
  const plan = V.planVariants({ count: 10, duration: D, hasCaptions: true, styleId: 'hormozi-education', hooks: ['Nobody tells you this', 'Watch his face', 'One take only'], titles: ['A', 'B', 'C'], moments: V.moments(words, D) });
  assert.equal(plan.length, 10);
  const kinds = plan.reduce((m, v) => ((m[v.kind] = (m[v.kind] || 0) + 1), m), {});
  assert.deepEqual(kinds, { hook: 2, open: 2, caption: 2, length: 2, title: 2 });
  assert.ok(plan.every((v) => Object.keys(v.change).length >= 1));
  assert.ok(!plan.some((v) => v.kind === 'caption' && v.change.styleId === 'hormozi-education'), 'never the same caption look');
  // A plain file with burned-in captions: no caption-look versions; hooks and titles top it up to 10.
  const p2 = V.planVariants({ count: 10, duration: D, hasCaptions: false, hooks: ['a b c', 'd e f', 'g h i'], titles: ['A', 'B', 'C'], moments: V.moments(words, D) });
  assert.equal(p2.length, 10); assert.ok(!p2.some((v) => v.kind === 'caption'));
  assert.ok(p2.filter((v) => v.kind === 'title').length === 3);
});

test('each change touches only its own thing', () => {
  const plan = V.planVariants({ count: 10, duration: 22, hasCaptions: true, styleId: 'hormozi-education', hooks: ['Nobody tells you this part'], titles: ['New title'], moments: V.moments(words, 22) });
  const hook = V.applyVariant(project, plan.find((v) => v.kind === 'hook'));
  assert.equal(hook.texts.length, 1); assert.equal(hook.texts[0].startSec, 0); assert.ok(hook.texts[0].text.includes('\n'), 'wrapped to fit');
  assert.deepEqual(hook.items, project.items); assert.deepEqual(hook.captions, project.captions);
  const open = V.applyVariant(project, plan.find((v) => v.kind === 'open'));
  const L = +(open.items.filter((i) => /-open/.test(i.id)).reduce((s, i) => s + i.outSec - i.inSec, 0)).toFixed(3);
  assert.ok(L > 2 && L <= 2.5, 'cold open length ' + L);
  assert.equal(V.durationOf(open), +(22 + L).toFixed(3));
  assert.ok(open.captions.words[0].s < L && open.captions.words.length > words.length, 'the moment\'s words play first, then all of them');
  const cap = V.applyVariant(project, plan.find((v) => v.kind === 'caption'));
  assert.notEqual(cap.captions.styleId, 'hormozi-education'); assert.deepEqual(cap.items, project.items);
  const len = V.applyVariant(project, plan.find((v) => v.kind === 'length'));
  const LD = V.durationOf(len);
  assert.ok(LD < 22 * 0.8 && LD > 22 * 0.6, 'cut to about 75 %: ' + LD);
  assert.ok(len.captions.words.every((w) => w.e <= LD + 1e-6));
  const t = V.applyVariant(project, plan.find((v) => v.kind === 'title'));
  assert.deepEqual(t.items, project.items); assert.deepEqual(t.texts, []);
});

test('27B ideas are parsed and cleaned (no em dashes, no hashtags); fallbacks come from the transcript', () => {
  const r = V.parseIdeas('Sure: {"hooks": ["He did it in one take \u2014 watch", "#viral Why nobody saw this", "x"], "titles": ["The take nobody expected", "One take"]}');
  assert.deepEqual(r.hooks, ['He did it in one take , watch', 'Why nobody saw this']);
  assert.equal(r.titles.length, 2);
  const f = V.fallbackIdeas({ title: 'Clip', words: [{ w: 'Did' }, { w: 'you' }, { w: 'hear' }, { w: 'that?' }, { w: 'That' }, { w: 'is' }, { w: 'the' }, { w: 'music.' }] });
  assert.equal(f.hooks[0], 'Did you hear that?');
});

// Recorded readings: 10 versions posted at the same time; hook v1 clearly leads after 48 h.
const T0 = Date.parse('2026-10-20T17:00:00Z');
const group = { id: 'vg-test', title: 'Big Sample clip', windowH: 48, account: 'samrivera', workflow: 'clips',
  variants: V.planVariants({ count: 10, duration: 22, hasCaptions: true, styleId: 'hormozi-education', hooks: ['h1', 'h2', 'h3'], titles: ['t1'], moments: V.moments(words, 22) }).map((v) => ({ ...v, id: 'vg-test-v' + v.n, file: null, postJobId: 'pj' + v.n })) };
const VIEWS = { 1: 1310, 2: 410, 3: 380, 4: 520, 5: 300, 6: 450, 7: 470, 8: 390, 9: 280, 10: 400 };
const recorded = (hoursIn) => Object.fromEntries(group.variants.map((v) => [v.id, [
  { source: 'post', platform: 'tiktok', publishedAt: new Date(T0).toISOString(), views: Math.round(VIEWS[v.n] * 0.4 * hoursIn / 48), likes: 10, comments: 2 },
  { source: 'studio-iq', platform: 'youtube', publishedAt: new Date(T0 + 600e3).toISOString(), views: Math.round(VIEWS[v.n] * 0.6 * hoursIn / 48), likes: 20, comments: 3 },
  { source: 'post', platform: 'youtube', publishedAt: new Date(T0 + 600e3).toISOString(), views: 1, likes: 0, comments: 0 }, // Studio IQ wins for YouTube
]]));

test('the winner is not picked before the window ends', () => {
  const r = V.pickWinner(group, recorded(24), { now: T0 + 24 * 3600e3 });
  assert.equal(r.status, 'waiting'); assert.match(r.reason, /Measuring: 10 of 10/);
  assert.equal(V.pickWinner(group, {}, { now: T0 }).status, 'waiting');
});

test('after 48 h the recorded readings pick the hook change, with a clear lead', () => {
  const r = V.pickWinner(group, recorded(48), { now: T0 + 48.5 * 3600e3 });
  assert.equal(r.status, 'decided');
  assert.equal(r.winner, 'vg-test-v1'); assert.equal(r.kind, 'hook'); assert.equal(r.clear, true);
  assert.ok(r.lift > 2.5, 'lift ' + r.lift);
  assert.equal(r.table[0].views, Math.round(1310 * 0.4) + Math.round(1310 * 0.6));
  assert.ok(r.byKind.hook && r.byKind.length);
  // A tie is called close, not clear.
  const flat = Object.fromEntries(group.variants.map((v) => [v.id, [{ source: 'post', platform: 'tiktok', publishedAt: new Date(T0).toISOString(), views: 500 + v.n, likes: 0, comments: 0 }]]));
  assert.equal(V.pickWinner(group, flat, { now: T0 + 49 * 3600e3 }).clear, false);
});

test('decide(): the winner becomes a main-feed draft, an offer in Needs me and a findings line; nothing is posted', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'variants-'));
  const reel = path.join(dir, 'v1.mp4'); fs.writeFileSync(reel, 'x');
  const started = []; const emitted = []; const appended = [];
  const postStudio = { start: (o) => { started.push(o); return { ok: true, id: 'pj-winner' }; }, job: () => ({ ok: false }) };
  const bus = { emit: (type, e) => emitted.push({ type, e }) };
  const findings = { append: (wf, e) => appended.push({ wf, e }) };
  let now = T0 + 49 * 3600e3;
  const store = V.createVariants({ dataDir: dir, now: () => now, postStudio, bus, findings });
  store.create({ ...group, variants: group.variants.map((v) => (v.n === 1 ? { ...v, file: reel, title: 'Big Sample clip', hook: 'h1' } : v)) });
  const res = await store.decide('vg-test', { readings: recorded(48) });
  assert.equal(res.result.status, 'decided');
  assert.equal(started.length, 1); assert.deepEqual(started[0].accountIds, ['samrivera']);
  assert.equal(started[0].item.variantGroup, 'vg-test'); assert.equal(started[0].item.variantWinner, true);
  assert.equal(emitted[0].type, 'variants.winner'); assert.equal(emitted[0].e.postJobId, 'pj-winner');
  assert.equal(appended[0].wf, 'clips'); assert.equal(appended[0].e.section, 'worked'); assert.match(appended[0].e.result, /Hook text change won/);
  assert.equal(store.get('vg-test').status, 'decided');
  // Deciding again changes nothing.
  await store.decide('vg-test', { readings: recorded(60) }); assert.equal(started.length, 1);
  // The offer reads as the directive asks.
  const { RULES } = require('../events-core.cjs');
  const o = RULES['variants.winner'](emitted[0].e);
  assert.match(o.title, /^Post the winner to the main feed/); assert.equal(o.action.kind, 'page'); assert.match(o.why, /Nothing was posted/);
});

test('no variant code path can post or schedule', () => {
  for (const f of ['variants-core.cjs', 'recipes-variants.cjs']) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    assert.ok(!/postiz\.schedule\(|approvals\.issue|\.approve\(/.test(src), f);
  }
});
