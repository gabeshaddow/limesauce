'use strict';
// Event bus: rules make one offer per key ever, baselines are silent, watchers emit the right events, and
// nothing in the bus starts work (offers only carry the action for the owner's click).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const E = require('../events-core.cjs');
const { createJobsCore } = require('../jobs-core.cjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ev-'));

test('emit -> one offer per key, take and dismiss, folded past the cap', () => {
  const bus = E.createEvents({ dataDir: tmp() });
  const o = bus.emit('song.created', { file: 'C:/x/MusicStudio_00009.mp3', title: 'Rain' });
  assert.equal(o.action.kind, 'recipe'); assert.equal(o.action.recipe, 'release-song'); assert.equal(o.action.input.song, 'C:/x/MusicStudio_00009.mp3');
  assert.equal(bus.emit('song.created', { file: 'C:/x/MusicStudio_00009.mp3' }), null, 'same key never twice');
  assert.equal(bus.list().length, 1);
  assert.equal(bus.take(o.id).ok, true); assert.equal(bus.take(o.id).ok, false);
  assert.equal(bus.list().length, 0);
  assert.equal(bus.emit('song.created', { file: 'C:/x/MusicStudio_00009.mp3' }), null, 'a taken offer never comes back');
  for (let i = 0; i < 35; i++) bus.emit('comment.question', { commentId: 'c' + i, text: 'how?', reply: 'like this' });
  assert.equal(bus.list().length, 30);
});

test('no rule ever carries a publish, upload or spend action', () => {
  const evs = { 'outlier.found': { id: 'abc', title: 't', niche: 'n', channel: 'c' }, 'comment.question': { commentId: 'c', text: '?', reply: 'r' }, 'song.created': { file: 'f' } };
  for (const [type, e] of Object.entries(evs)) { const o = E.RULES[type](e, {}); assert.ok(['recipe', 'copy', 'page'].includes(o.action.kind), type); assert.doesNotMatch(JSON.stringify(o.action), /schedule|publish|upload|post\./i); }
});

test('pollOutliers: silent baseline, then new breakouts in niches become offers + Opportunities (max 3)', async () => {
  const bus = E.createEvents({ dataDir: tmp() });
  let rows = [{ id: 'a1', title: 'Own', role: 'own', niche: 'x', breakout: true }, { id: 'b1', title: 'Old breakout', niche: 'old breakout', relevant: true, breakout: true, multiple: 5 }];
  const siq = { call: async () => ({ ok: true, rows }) };
  const opps = [];
  const r1 = await E.pollOutliers(bus, siq, { addOpportunity: (b) => opps.push(b) });
  assert.equal(r1.baseline, 1); assert.equal(bus.list().length, 0);
  rows = [...rows, { id: 'c1', title: 'How this song was made: rain into drums', niche: 'how songs were made', channel: 'Y', views: 500000, relevant: true, multiple: 4 }, { id: 'd1', title: 'Low', niche: 'lofi', relevant: true, multiple: 1.2 }];
  const r2 = await E.pollOutliers(bus, siq, { addOpportunity: (b) => opps.push(b) });
  assert.equal(r2.offers, 1);
  assert.deepEqual(bus.list()[0].action, { kind: 'page', page: 'youtube?tab=scripts', topic: 'How this song was made: rain into drums', niche: 'how songs were made' });
  assert.equal(bus.list()[0].button, 'Write a script'); assert.equal(opps.length, 1); assert.match(opps[0].ideas[0].title, /rain into drums/);
});

test('pollComments and pollSongs: questions with drafts only; new songs after the baseline', async () => {
  const bus = E.createEvents({ dataDir: tmp() });
  let drafts = [{ comment: { id: 'k1', text: 'what beat is this?', author: '@a' }, reply: 'My own.' }];
  const siq = { call: async () => ({ ok: true, reports: [{ scope: 'replies', drafts }] }) };
  await E.pollComments(bus, siq);
  drafts = [...drafts, { comment: { id: 'k2', text: 'fire', author: '@b' }, reply: 'thanks' }, { comment: { id: 'k3', text: 'where can I buy it?', author: '@c', url: 'https://y' }, reply: 'Link in bio.' }];
  const r = await E.pollComments(bus, siq);
  assert.equal(r.offers, 1); assert.equal(bus.list()[0].action.text, 'Link in bio.');
  let songs = [{ file: 'C:/m/1.mp3', title: 'One' }];
  const assets = { list: () => songs };
  E.pollSongs(bus, assets); songs = [{ file: 'C:/m/2.mp3', title: 'Two' }, ...songs];
  assert.equal(E.pollSongs(bus, assets).offers, 1);
});

test('question rule matches the Comments tab (no "?" needed); songs named from the Music Generator history', async () => {
  const bus = E.createEvents({ dataDir: tmp() });
  const old = { comment: { id: 'q0', text: 'what is this?', author: '@o' }, reply: 'A beat.' };
  let drafts = [old];
  const siq = { call: async () => ({ ok: true, reports: [{ scope: 'replies', drafts }] }) };
  await E.pollComments(bus, siq);
  drafts = [old, { comment: { id: 'q1', text: 'which guitar is that in the second verse', author: '@m' }, reply: 'I will check.' }, { comment: { id: 'q2', text: 'nice song', author: '@n' }, reply: 'Thanks.' }];
  assert.equal((await E.pollComments(bus, siq)).offers, 1);
  const hist = [{ ts: Date.UTC(2026, 9, 18, 9), prompt: 'PIANO BEAT FOR RAIN [instrumental]', media: [{ filename: 'MusicStudio_00006.mp3' }] }];
  assert.deepEqual(E.songInfo('D:/out/MusicStudio_00006.mp3', hist), { style: 'PIANO BEAT FOR RAIN', instrumental: true, madeAt: '2026-10-18T09:00:00.000Z' });
  assert.equal(E.songInfo('D:/out/other.mp3', hist), null);
  let songs = [{ file: 'D:/out/MusicStudio_00005.mp3', title: 'MusicStudio 00005' }];
  const assets = { list: () => songs };
  E.pollSongs(bus, assets, { musicHistory: () => hist });
  songs = [{ file: 'D:/out/MusicStudio_00006.mp3', title: 'MusicStudio 00006' }, ...songs];
  assert.equal(E.pollSongs(bus, assets, { musicHistory: () => hist }).offers, 1);
  const o = bus.list().find((x) => x.type === 'song.created');
  assert.equal(o.title, 'Release "PIANO BEAT FOR RAIN"'); assert.match(o.why, /2026-10-18, instrumental/);
  assert.equal(o.action.input.song, 'D:/out/MusicStudio_00006.mp3');
});

test('breakout offers saved for the removed Faceless recipe open a page that is there with the same video; other offers and the file are untouched', () => {
  const dir = tmp();
  const old = { id: 'of-1', key: 'outlier:vid12345678', type: 'outlier.found', title: 'Faceless Short from "Rain: the "best" sound"', why: 'Breakout in rain ambience: Y, 19,134 views, 4x their usual.', button: 'Make the Short', action: { kind: 'recipe', recipe: 'faceless-breakout', input: { outlier: 'vid12345678' } }, page: 'studioiq', createdAt: new Date().toISOString(), state: 'open' };
  const song = { id: 'of-2', key: 'song:x', type: 'song.created', title: 'Release "Rain"', why: 'New song', button: 'Release it', action: { kind: 'recipe', recipe: 'release-song', input: { song: 'x' } }, createdAt: new Date().toISOString(), state: 'open' };
  const file = path.join(dir, 'offers.json');
  fs.writeFileSync(file, JSON.stringify({ v: 1, offers: [old, song], seen: { 'outlier:vid12345678': 1 } }));
  const before = fs.readFileSync(file, 'utf8');
  const by = Object.fromEntries(E.createEvents({ dataDir: dir }).list().map((o) => [o.id, o]));
  assert.equal(by['of-1'].title, 'Breakout: "Rain: the "best" sound"'); assert.equal(by['of-1'].button, 'Make a video');
  assert.deepEqual(by['of-1'].action, { kind: 'page', page: 'studio?tab=textvideo', topic: 'Rain: the "best" sound', niche: 'rain ambience' });
  assert.equal(by['of-1'].why, old.why);
  assert.deepEqual(by['of-2'].action, song.action);
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'reading does not rewrite the file');
});

test('a breakout with no talking offers Make a video, new or saved; one that talks keeps Write a script', () => {
  const b = (title, niche) => { const o = E.RULES['outlier.found']({ id: 'x', title, niche, channel: 'C' }); return [o.button, o.action.page]; };
  const video = ['Make a video', 'studio?tab=textvideo'], script = ['Write a script', 'youtube?tab=scripts'];
  assert.deepEqual(b('HEAVY RAIN at Night 10 Hours for Sleeping', 'rain ambience'), video);
  assert.deepEqual(b('Cozy Jazz by the Hearth | Soft Lights', 'fireplace jazz'), video);
  assert.deepEqual(b('Christmas Coffee Shop Ambience', 'lofi jazz'), video);
  assert.deepEqual(b('How a Funk Song About a Worm Shaped Hip-Hop', 'how songs were made'), script);
  assert.deepEqual(b('How I built a fireplace', 'fireplace'), script);
  for (const t of ['Does White Noise Actually Help You Sleep?', '5 Reasons Rain Sounds Work', 'The Truth About Brown Noise', 'Top 10 Ambient Albums']) assert.deepEqual(b(t, 'white noise'), script, t);
  for (const t of ["Can't Sleep? Rain Sounds 10 Hours", 'I-95 Rain Sounds']) assert.deepEqual(b(t, 'rain ambience'), video, t);
  // Music to sleep, study or work to has no talking either; a video about that music does.
  for (const [t, n] of [['lofi hip hop radio - beats to relax/study to', 'lofi'], ['Smooth Jazz Piano for Work & Study', 'jazz'], ['Heavy Rain on Window for Deep Sleep', 'rain'], ['christmas lofi 8 hours of cozy holiday music', 'lofi jazz']]) assert.deepEqual(b(t, n), video, t);
  for (const t of ['The Rise of Lofi Radio', 'Learning Jazz Piano in 24 Hours', 'Jazz Piano Lesson: Work on Your Left Hand', 'Making Lofi Beats to Study to', 'How I Made Jazz for Sleep']) assert.deepEqual(b(t, 'lofi jazz'), script, t);
  const dir = tmp();
  const saved = { id: 'of-1', key: 'outlier:x', type: 'outlier.found', title: 'Breakout: "Fire"', why: 'w', button: 'Write a script', action: { kind: 'page', page: 'youtube?tab=scripts', topic: 'Cozy Fireplace', niche: 'fireplace jazz' }, link: 'https://l', state: 'open' };
  fs.writeFileSync(path.join(dir, 'offers.json'), JSON.stringify({ v: 1, offers: [saved], seen: {} }));
  assert.deepEqual(E.createEvents({ dataDir: dir }).list()[0], { ...saved, button: 'Make a video', action: { ...saved.action, page: 'studio?tab=textvideo' } });
});

// Titles and multiples read from the owner's real cards on 2026-12-22.
const REAL = [
  [true, 'christmas fireplace', 3659.3, '🎄 Cozy Christmas Fireplace Ambience 🔥 Relaxing Christmas Music'],
  [true, 'fireplace jazz', 7.6, 'Warm Christmas Fireplace ❄️🔥 Smooth Jazz & Crackling Fire'],
  [true, 'fireplace jazz', 8.6, 'Christmas Coffee Shop Lo-Fi Ambience | Winter Holiday Fireplace'],
  [true, 'lofi jazz', 3.9, 'christmas lofi 🎄 8 hours of cozy holiday music'],
  [true, 'lofi jazz', 358.4, 'Snowy Forest Café - Cozy Indoor Jazz (Official Music Video)'],
  [true, 'fireplace jazz', 101.1, 'Cozy Jazz by the Hearth | Soft Lights'],
  [true, 'rain ambience', 2588.4, 'HEAVY RAIN at Night 10 Hours for Sleeping'],
  [true, 'how songs were made', 10.4, 'How a Funk Song About a Worm Shaped The Sound Of West Coast Hip-Hop'],
  [false, 'how songs were made', 4, 'Learn Fruits and Vegetables with Baby DB | D Billions Kids Songs'],
  [false, 'how songs were made', 3.3, 'I Want It! | Bananas, Apples & Strawberries Counting Song | Kids Funny Songs'],
  [false, 'how songs were made', 4.5, 'ISMO | How to be American'],
  [false, 'how songs were made', 15.1, 'How Chris Hemsworth Convinced His Daughter India to Return to MCU'],
  [false, 'how songs were made', 5, 'How the pyramids were made'],
  [false, 'lofi jazz', 2.6, 'christmas lofi radio 🎄 cozy ambience to relax to'],
  [false, 'fireplace jazz', null, 'Fireplace jazz from a channel with no usual views yet'],
];
test('a breakout card needs 3x its channel and a title about its niche (real titles)', async () => {
  const bus = E.createEvents({ dataDir: tmp() });
  let rows = [{ id: 'base', title: 'fireplace jazz', niche: 'fireplace jazz', multiple: 9 }];
  const siq = { call: async () => ({ ok: true, rows }) };
  await E.pollOutliers(bus, siq);
  rows = REAL.map(([, niche, multiple, title], i) => ({ id: 'v' + i, title, niche, multiple, breakout: true, relevant: true, channel: 'C', views: 1000 }));
  await E.pollOutliers(bus, siq, { max: 99 });
  assert.deepEqual(bus.list({ all: true }).map((o) => o.action.topic).sort(), REAL.filter((r) => r[0]).map((r) => r[3]).sort());
});

test('breakouts fold per type: at most 3 open, and they never push out a song, a suggestion or older history', () => {
  const bus = E.createEvents({ dataDir: tmp() });
  bus.emit('song.created', { file: 'C:/x/a.mp3', title: 'Rain' });
  bus.emit('feedback.candidate', { id: 'fb-1', title: 'Aim for 15 s' });
  for (let i = 0; i < 230; i++) bus.emit('outlier.found', { id: 'v' + i, title: 'Fireplace jazz ' + i, niche: 'fireplace jazz', multiple: 5 });
  const open = bus.list();
  assert.deepEqual(open.filter((o) => o.type === 'outlier.found').map((o) => o.key), ['outlier:v229', 'outlier:v228', 'outlier:v227']);
  assert.deepEqual(open.filter((o) => o.type !== 'outlier.found').map((o) => o.type).sort(), ['feedback.candidate', 'song.created']);
});

test('at app start old weak breakouts fold and usable songs and suggestions return, with nothing deleted', () => {
  const dir = tmp(); const song = path.join(dir, 'here.mp3'); fs.writeFileSync(song, 'x');
  const at = new Date().toISOString();
  const brk = (id, state, title, niche, x) => ({ id, key: 'outlier:' + id, type: 'outlier.found', state, createdAt: at, title: 'Breakout: "' + title + '"', why: `Breakout in ${niche}: C, 1,000 views, ${x}x their usual.`, action: { kind: 'page', page: 'youtube?tab=scripts', topic: title, niche } });
  const sng = (id, file, state = 'folded') => ({ id, key: 'song:' + file, type: 'song.created', state, createdAt: at, title: id, why: '', action: { kind: 'recipe', recipe: 'release-song', input: { song: file } } });
  const fbk = (id, c) => ({ id, key: 'feedback:' + c, type: 'feedback.candidate', state: 'folded', createdAt: at, title: id, why: '', action: { kind: 'feedback', candidate: c } });
  const offers = [brk('kids', 'open', 'Learn Fruits | Kids Songs', 'how songs were made', 4), brk('low', 'open', 'Lofi jazz radio', 'lofi jazz', 2.6),
    ...[1, 2, 3, 4].map((n) => brk('ok' + n, 'open', 'Fireplace jazz ' + n, 'fireplace jazz', 7)), brk('old', 'folded', 'Fireplace jazz old', 'fireplace jazz', 9),
    sng('back', song), sng('gone', path.join(dir, 'gone.mp3')), sng('no', song, 'dismissed'), fbk('new15', 'c15'), fbk('old16', 'c16'), fbk('done', 'cd'), fbk('norecipe', 'cr')];
  fs.writeFileSync(path.join(dir, 'offers.json'), JSON.stringify({ v: 1, offers, seen: {} }));
  fs.writeFileSync(path.join(dir, 'feedback.json'), JSON.stringify({ candidates: { c15: { key: 'style-duration:p:15', status: 'waiting', at: '2026-12-07' }, c16: { key: 'style-duration:p:16', status: 'waiting', at: '2026-11-11' }, cd: { key: 'recipe-length:1', status: 'applied', at: '2026-11-11' }, cr: { key: 'recipe-length:10800', kind: 'recipe-default', recipe: 'fireplace-video', status: 'waiting', at: '2026-12-08' } } }));
  const { bus } = E.registerEventsIpc({ ipcMain: { handle() {} }, isLocked: () => false, dataDir: dir, setIntervalImpl: () => null });
  assert.deepEqual(bus.list().map((o) => o.id), ['ok1', 'ok2', 'ok3', 'back', 'new15']);
  assert.equal(bus.list({ all: true }).length, offers.length);
});
