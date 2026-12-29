'use strict';
// Studio IQ Coach as a Brain chat mode: Studio IQ data reaches the context pack only for the coach mode.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../brain-studio-iq.cjs');
const C = require('../brain-context.cjs');

const fake = {
  myChannel: { ok: true, channel: { name: 'Sam Rivera', subscribers: 1200, videos: 14, medianViews: 340, uploadsLast30: 3, cadenceDays: 9, best: [{ title: 'Quiet Library Fireplace', views: 5400, multiple: 15.9 }] } },
  outliers: { ok: true, rows: [{ title: 'Autumn Hearth Jazz | Soft Crackling Fire', channel: 'Quiet Teacup', niche: 'fireplace jazz', views: 2134025, multiple: 3620.1, duration: 7777, ageDays: 35.1 }] },
  ideas: { ok: true, day: '2026-10-18', ideas: [{ title: 'November Rain on Cabin Glass', angle: 'Rain demand plus a lead instrument.', keyword: 'rainy cabin jazz', sources: [{ title: 'Rainy September Evening', multiple: 1788.2 }] }] },
  competitors: { ok: true, channels: [{ name: 'Fireside Example', subscribers: 227000, medianViews: 6550, cadenceDays: 0.1, medianLengthSec: 36000, best: [{ title: 'Cozy Cabin', multiple: 40 }] }] },
  keywords: { ok: true, keywords: [{ keyword: 'big sample where it is at', niche: null, score: 83 }, { keyword: 'rain ambience', niche: 'rain ambience', score: 69 }] },
  bestTime: { ok: true, niche: 'all niches', sample: 9828, bestHours: [{ hour: 9 }, { hour: 10 }], bestDays: [{ day: 'Fri' }, { day: 'Thu' }], tz: 'America/Los_Angeles' },
  stats: { ok: true, videos: 17682, channels: 676, newest: '2026-10-18T15:20:34.083Z', source: 'Studio IQ index (studio-iq.db)' },
};

test('formatStudioIq: tagged sections in a fixed order, niche keywords first, no em dashes', () => {
  const r = S.formatStudioIq(fake);
  assert.deepEqual(r.sections, ['Your channel', 'Niche outliers', 'Latest ideas', 'Competitors', 'Keyword scores', 'Best time to post', 'Index']);
  assert.deepEqual(r.paths, r.sections.map((s) => 'Studio IQ: ' + s));
  assert.match(r.text, /\[Studio IQ: Niche outliers\]\n- "Autumn Hearth Jazz \| Soft Crackling Fire" by Quiet Teacup \(fireplace jazz\): 2\.1M views, 3620\.1x channel median, 130 min, 35 days old/);
  assert.match(r.text, /\[Studio IQ: Keyword scores\]\nrain ambience 69, big sample/);
  assert.match(r.text, /Sam Rivera: 1200 subscribers/);
  assert.equal(/\u2014/.test(r.text), false);
});

test('studioIqContext: read-only calls through the client, one failure does not block the rest, empty index says so', async () => {
  const calls = [];
  const r = await S.studioIqContext(async (name, args) => { calls.push(name); if (name === 'myChannel') return { ok: false, error: 'strict is not defined' }; return fake[name]; });
  assert.deepEqual(calls.sort(), ['bestTime', 'competitors', 'ideas', 'keywords', 'myChannel', 'outliers', 'stats']);
  const allowed = require('../studio-iq-ipc.cjs').ALLOWED; for (const c of calls) assert.ok(allowed.has(c), c);
  assert.match(r.text, /Your channel data could not be read \(strict is not defined\)/);
  assert.match(r.text, /\[Studio IQ: Niche outliers\]/);
  const empty = await S.studioIqContext(async () => ({ ok: false, error: 'The Studio IQ server did not start.' }));
  assert.equal(empty.empty, true); assert.match(empty.text, /Studio IQ returned no data/);
  const slow = await S.studioIqContext(() => new Promise(() => {}), { timeoutMs: 20 });
  assert.equal(slow.empty, true);
});

test('context pack: the Studio IQ chunk only for modes that include it; gatherContext only calls Studio IQ then', async () => {
  const modes = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'brain-modes.json'), 'utf8')).modes;
  const coach = modes.find((m) => m.id === 'coach'); const ask = modes.find((m) => m.id === 'ask');
  assert.ok(coach && coach.label === 'YouTube coach' && !coach.hidden);
  assert.ok(coach.context.include.includes('studioIq'));
  assert.match(coach.system, /\[Studio IQ: Niche outliers\]/); assert.equal(/\u2014/.test(coach.system), false);
  const siq = S.formatStudioIq(fake);
  const pack = C.buildContextPack({ message: 'what should I make next', docs: [], studioIq: siq, modeConfig: coach });
  const ch = pack.chunks.find((c) => c.id === 'studioIq');
  assert.ok(ch); assert.match(pack.text, /\[Studio IQ: Latest ideas\]/); assert.ok(pack.sources.includes('Studio IQ: Niche outliers'));
  assert.ok(pack.tokens <= C.HARD_CAP);
  assert.equal(C.buildContextPack({ message: 'x', docs: [], studioIq: siq, modeConfig: ask }).chunks.some((c) => c.id === 'studioIq'), false);
  let n = 0; const vault = { getIndex: async () => ({ docs: [] }) };
  const studioIq = async () => { n++; return siq; };
  await C.gatherContext({ message: 'x', modeConfig: ask, vault, studioIq });
  assert.equal(n, 0);
  const g = await C.gatherContext({ message: 'x', modeConfig: coach, vault, studioIq });
  assert.equal(n, 1); assert.ok(g.chunks.some((c) => c.id === 'studioIq'));
  const bad = await C.gatherContext({ message: 'x', modeConfig: coach, vault, studioIq: async () => { throw new Error('down'); } });
  assert.equal(bad.chunks.some((c) => c.id === 'studioIq'), false);
});

test('main.js wires the Studio IQ client into the Brain chat context', () => {
  const m = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(m, /const siqClient = require\('\.\/studio-iq-ipc\.cjs'\)\.registerStudioIqIpc\(/);
  assert.match(m, /studioIq: \(\) => require\('\.\/brain-studio-iq\.cjs'\)\.studioIqContext\(siqClient\.call\)/);
});
