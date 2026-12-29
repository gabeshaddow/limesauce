'use strict';
// Auto-title safety (Phase 5): shared word list, variants, leetspeak, fallback hook, manual override.
const test = require('node:test');
const assert = require('node:assert');
const T = require('../title-safety.cjs');

const flagged = (s) => !T.isSafe(s);

test('plain swears and slurs are flagged, clean titles pass', () => {
  for (const s of ["I'm just a fucking cook.", 'What a nigga thing', 'This is bullshit', 'Shut up bitch', 'what a dumbass']) assert.ok(flagged(s), s);
  for (const s of ['This Kitchen Song Is Pure Noise', 'Cozy Jazz by the Fireplace for Sleep', 'Behind the scenes with Kid Dollar Sign', 'Night drive beats', 'First class lounge tour']) assert.ok(!flagged(s), s);
});

test('leetspeak, masks, stretched and spaced letters are caught', () => {
  for (const s of ['f*ck it', 'sh!t happens', 'n1gga moment', 'what the fuuuuck', 'f u c k this', 'f.u.c.k.', '$hit', 'b1tch', 'n****', 'FUCKKK', 'niiiigga', 'sh1t', 'phuck that', '#fuckit', 'motherfuckin rapper']) assert.ok(flagged(s), s);
});

test('look-alike letters and accents are folded', () => {
  assert.ok(flagged('fυck'.replace('υ', 'u')));
  assert.ok(flagged('fúck this'));
  assert.ok(flagged('nіgga')); // Cyrillic i
});

test('no false hits on common words (Scunthorpe problem)', () => {
  for (const s of ['Scunthorpe United highlights', 'cocktail hour jazz', 'Raccoon in the snow', 'assassin creed', 'Dickens Christmas Carol reading', 'shiitake ramen recipe', 'Hancock Park walk', 'class of 2024', 'peacock feathers', 'Night in Tokyo', 'cumulative views', 'title card', 'bass boosted', 'Nutcracker suite', 'the snigger', 'documents', 'Spice Girls', 'grass fed', 'MF DOOM tribute', 'Pussycat Dolls cover']) assert.ok(!flagged(s), s);
  assert.ok(!flagged('100 days 2024 3 4 5'));
  assert.ok(!flagged('A B C easy as 1 2 3'));
});

test('check reports category, word and span', () => {
  const r = T.check('What a nigga thing');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.flags[0].category, 'slur');
  assert.strictEqual(r.flags[0].text, 'nigga');
  const e = T.check('Pure fucking chaos');
  assert.strictEqual(e.flags[0].category, 'explicit');
});

test('mask and maskText never print the word', () => {
  assert.strictEqual(T.mask('fucking'), 'f******');
  assert.strictEqual(T.maskText("I'm just a fucking cook."), "I'm just a f****** cook.");
});

test('scrub removes flagged words and gives up when too little is left', () => {
  assert.strictEqual(T.scrub("I'm just a fucking cook."), "I'm just a cook.");
  assert.strictEqual(T.scrub('fuck this'), '');
  assert.ok(T.isSafe(T.scrub('What a nigga thing') || 'x'));
});

test('pickSafe falls back to the next-best candidate, then a scrubbed one, never flagged text', () => {
  const a = T.pickSafe(['Shit got real', 'Things got real fast', 'Other']);
  assert.strictEqual(a.text, 'Things got real fast'); assert.strictEqual(a.index, 1); assert.strictEqual(a.fellBack, true);
  const b = T.pickSafe(["I'm just a fucking cook.", 'fuck it']);
  assert.strictEqual(b.text, "I'm just a cook."); assert.strictEqual(b.scrubbed, true);
  const c = T.pickSafe(['fuck', 'shit']);
  assert.strictEqual(c.text, ''); assert.strictEqual(c.index, -1);
  const d = T.pickSafe(['Clean first']);
  assert.strictEqual(d.fellBack, false);
});

test('safeClipCopy on made-up clip copy: no flagged words left in title or hook', () => {
  const clips = [
    { title: 'This Kitchen Song Is Pure Noise', hook: "I'm just a fucking cook.", tiktok: 'This kitchen song is pure happy noise. #punk #hype' },
    { title: 'What a Nigga Thing', hook: 'What a nigga thing.', tiktok: 'The last line gets a big laugh from everyone. #punk #laugh #hype' },
  ];
  for (const c of clips) {
    const r = T.safeClipCopy(c);
    assert.ok(r.title && T.isSafe(r.title), r.title); assert.ok(r.hook && T.isSafe(r.hook), r.hook);
    assert.strictEqual(r.safety.changed, true);
    assert.ok(r.safety.flagged.every((w) => /^\w\*+$/.test(w)));
  }
  assert.strictEqual(T.safeClipCopy(clips[0]).hook, 'This Kitchen Song Is Pure Noise');
  assert.strictEqual(T.safeClipCopy(clips[1]).title, 'The last line gets a big laugh from everyone.');
});

test('safeClipCopy prefers the model alternatives over other fields', () => {
  const r = T.safeClipCopy({ title: 'Fuck the label', hook: 'They shit on me' }, { altTitles: ['He fired the label live'], altHooks: ['They doubted him on camera'] });
  assert.strictEqual(r.title, 'He fired the label live');
  assert.strictEqual(r.hook, 'They doubted him on camera');
  const clean = T.safeClipCopy({ title: 'Clean title here', hook: 'Clean hook here' });
  assert.strictEqual(clean.safety.changed, false); assert.ok(!clean.safety.original);
});

test('manual override needs allowFlagged and always carries a clear warning', () => {
  const no = T.manual('Fuck it we ball');
  assert.strictEqual(no.ok, false); assert.match(no.error, /flagged word \(f\*\*\*\)/); assert.match(no.error, /Use it anyway/);
  const yes = T.manual('Fuck it we ball', { allowFlagged: true });
  assert.strictEqual(yes.ok, true); assert.strictEqual(yes.override, true); assert.match(yes.warning, /lose reach/);
  assert.deepStrictEqual(T.manual('We ball'), { ok: true, text: 'We ball', override: false });
});

test('the word list file loads and has both categories', () => {
  const L = T.loadList();
  assert.ok(L.words.size > 100);
  assert.ok([...L.words.values()].includes('slur') && [...L.words.values()].includes('explicit'));
});

// ---------- wiring: every auto title and hook writer uses the shared list ----------
test('Clips: OpenShorts titles and hooks are made safe when a clip is mapped, the original is kept on record', () => {
  const { mapClip } = require('../clips-jobs.cjs');
  const c = mapClip({ start: 1, end: 20, predicted_score: 80, video_title_for_youtube_short: 'What a Nigga Thing', viral_hook_text: 'What a nigga thing.', video_description_for_tiktok: 'The last line gets a big laugh from everyone. #punk' }, 0, { outputRoot: 'C:/nowhere', jobId: 'j' });
  assert.ok(T.isSafe(c.title) && T.isSafe(c.hook));
  assert.strictEqual(c.titleSafety.changed, true);
  assert.strictEqual(c.titleSafety.original.title, 'What a Nigga Thing');
  const ok = mapClip({ video_title_for_youtube_short: 'Clean one', viral_hook_text: 'Clean hook' }, 1, { outputRoot: 'C:/nowhere', jobId: 'j' });
  assert.strictEqual(ok.title, 'Clean one'); assert.strictEqual(ok.titleSafety.changed, false);
});

test('Clips 27B rewrite: the prompt forbids slurs and swears and asks for alternatives; parseCopy reads them', () => {
  const L = require('../clips-llm.cjs');
  const m = L.buildMessages({ transcript: 'x', instructions: 'LIB' })[1].content;
  assert.match(m, /Never put slurs or swear words in the title or the hook/);
  assert.match(m, /alt_titles/);
  const p = L.parseCopy('{"title":"Fuck it","hook":"h","alt_titles":["Clean alt"],"alt_hooks":["Alt hook"]}');
  assert.deepStrictEqual(p.altTitles, ['Clean alt']); assert.deepStrictEqual(p.altHooks, ['Alt hook']);
});

test('yt-pack: flagged titles drop out so the next-best leads', async () => {
  const { generateTitles } = require('../yt-pack.cjs');
  const chat = async () => ({ text: JSON.stringify(['This shit is a cozy jazz fireplace', 'Cozy jazz fireplace for a rainy night', 'Fireplace jazz for deep sleep tonight']), model: 'm' });
  const r = await generateTitles(chat, { kind: 'faceless', brief: 'b', findings: '' });
  assert.strictEqual(r.flaggedDropped, 1);
  assert.ok(r.titles.every((t) => T.isSafe(t.title || t.text || String(t))));
});

test('Post captions: safe variants win over higher scoring flagged ones', () => {
  const { pickDistinct } = require('../post-captions.cjs');
  const v = [{ id: 'a', variants: [{ text: 'fuck yes new song', score: { total: 90 }, safe: false }, { text: 'New song out now', score: { total: 60 }, safe: true }] }];
  pickDistinct(v);
  assert.strictEqual(v[0].caption, 'New song out now');
});
