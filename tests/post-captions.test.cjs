'use strict';
const test = require('node:test');
const assert = require('node:assert');
const C = require('../post-captions.cjs');
const { planVersions } = require('../post-variants.cjs');
const SEED = require('./fixtures/post-accounts-sample.json').accounts;
const { PLATFORMS } = require('../post-platforms.cjs');

const acc = (id) => SEED.find(a => a.id === id);
const content = { kind: 'clip', w: 1080, h: 1920, duration: 23, title: 'Tell Them Why You Left Early', hook: 'They left because the van was full', contentType: 'behind the scenes' };

test('clean removes em and en dashes', () => {
  assert.equal(C.clean('Night shift \u2014 still here \u2013 day 12'), 'Night shift, still here, day 12');
});

test('fitCaption enforces hashtag ranges, LinkedIn none, X length', () => {
  const tags = '#a #b #c #d #e #f #g #h';
  const ig = C.fitCaption('Hook line\n\nBody ' + tags, 'instagram-reels');
  assert.equal(C.hashtagsIn(ig.text).length, 5);
  const li = C.fitCaption('Hook line ' + tags, 'linkedin');
  assert.equal(C.hashtagsIn(li.text).length, 0);
  const x = C.fitCaption('word '.repeat(120) + '#one', 'x');
  assert.ok(Array.from(x.text).length <= 280);
  assert.ok(x.notes.some(n => /shortened/.test(n)));
});

test('scoreCaption rewards a hooky first line and keywords, zeroes banned words', () => {
  const good = C.scoreCaption('Day 12 and they still never saw it coming\n\nlate night jazz', 'tiktok', { keywords: ['late night jazz'] });
  const bait = C.scoreCaption('Tag a friend who needs this', 'tiktok', { keywords: ['late night jazz'] });
  assert.ok(good.total > bait.total);
  assert.deepEqual(bait.banned, ['tag a friend']);
  assert.equal(bait.withinLimit, true);
});

test('AI-sounding patterns from the writing-style note lower the score', () => {
  assert.deepEqual(C.aiPatterns('The focus. The passion. The drive.'), ['three-part fragment list']);
  assert.deepEqual(C.aiPatterns('It is not just a track. It is a statement.'), ['"It is not X. It is Y."']);
  assert.deepEqual(C.aiPatterns('Shot at the Ace Hotel before the show.'), []);
  const plain = C.scoreCaption('Day 12 and the room still went quiet\n\nShot before the show.', 'tiktok');
  const ai = C.scoreCaption('Day 12 and the room still went quiet\n\nThe focus. The passion. The drive.', 'tiktok');
  assert.ok(ai.total <= plain.total - 15);
});

test('overlap and pickDistinct keep captions across accounts under 60 percent shared words', () => {
  assert.ok(C.overlap('the studio was loud tonight', 'the studio was loud tonight') === 1);
  const vs = [
    { id: 'a', platform: 'tiktok', variants: [{ text: 'studio loud tonight crowd chant', score: { total: 90 } }, { text: 'other words entirely here', score: { total: 50 } }] },
    { id: 'b', platform: 'tiktok', variants: [{ text: 'studio loud tonight crowd chant', score: { total: 95 } }, { text: 'different opening about the room', score: { total: 60 } }] },
  ];
  C.pickDistinct(vs);
  assert.equal(vs[1].caption, 'different opening about the room');
  assert.equal(C.varietyReport(vs).ok, true);
});

test('createCaptioner with a mocked local model: 3 variants per version, all within limits, no duplicates', async () => {
  const accounts = [acc('risingdaily'), acc('samrivera')];
  const { versions } = planVersions(content, accounts, { only: ['tiktok', 'instagram-reels', 'x', 'linkedin'] });
  const calls = [];
  const chat = async (messages, opts) => {
    calls.push({ messages, opts });
    const ids = [...messages[0].content.matchAll(/^- (\S+):/gm)].map(m => m[1]);
    const out = {};
    ids.forEach((id, i) => { out[id] = [0, 1, 2].map(k => `${id.split('--')[0]} opener ${i}${k} \u2014 unique words ${id} variant${k}\n\nbody text ${k} #tag${k} #more${i} #x${k}${i}`); });
    return { ok: true, content: '```json\n' + JSON.stringify(out) + '\n```' };
  };
  const byId = Object.fromEntries(accounts.map(a => [a.id, a]));
  const r = await C.createCaptioner({ chat }).write({ versions, accountsById: byId, content, keywords: ['behind the scenes'] });
  assert.equal(calls.length, 2, 'one model call per account');
  assert.equal(calls[0].opts.thinking, false);
  assert.match(calls[1].messages[0].content, /do not reuse their wording/);
  for (const v of r.versions) {
    assert.equal(v.variants.length, 3);
    assert.equal(v.captionSource, 'local-27b');
    assert.ok(!/\u2014/.test(v.caption));
    assert.ok(Array.from(v.caption).length <= PLATFORMS[v.platform].captionMax);
  }
  assert.equal(C.hashtagsIn(r.versions.find(v => v.platform === 'linkedin').caption).length, 0);
  assert.equal(r.variety.ok, true);
});

test('createCaptioner falls back to per-account templates when the model fails', async () => {
  const accounts = [acc('lofilounge')];
  const { versions } = planVersions({ ...content, contentType: 'ambience', kind: 'clip' }, accounts, { only: ['tiktok', 'pinterest'] });
  const r = await C.createCaptioner({ chat: async () => ({ ok: false, error: 'fetch failed' }) }).write({ versions, accountsById: { lofilounge: accounts[0] }, content: { ...content, contentType: 'ambience' } });
  assert.equal(r.source, 'mixed');
  assert.ok(r.versions.every(v => v.captionSource === 'fallback' && v.variants.length === 3));
});

test('buildPrompt carries voice, limits, credits and the no em dash rule', () => {
  const { versions } = planVersions(content, [acc('lofilounge')], { only: ['tiktok'] });
  const p = C.buildPrompt({ account: acc('lofilounge'), versions, content, credits: ['Music: Otto Lane, Night Train Home'] });
  assert.match(p.system, /em dashes/);
  assert.match(p.system, /Never invent clients/);
  assert.match(p.system, /quiet, warm/);
  assert.match(p.user, /Max 2200 characters/);
  assert.match(p.user, /Otto Lane, Night Train Home/);
});
