// Idea Engine sources: Idea Ledger history (Brain), Library rules and own-video performance. Run: node --test tests/idea-sources.test.cjs
'use strict';
require('./fixtures/mapped-vault.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const I = require('../idea-sources.cjs');

const LEDGER = [
  '# Idea Ledger', '', '## Ideas', '',
  '- 2026-10-16 0000 | Sell the tools as a bundle | new | [[2026-10-16 - New Ideas]]',
  '- 2026-10-17 2100 | Sell the tools as a bundle | dismiss | [[2026-10-16 - New Ideas]]',
  '- 2026-10-28 0730 | Winter train window video, out by December 1 | new | [[2026-10-28 0730 - New Ideas]]',
  '- 2026-12-07 0815 | Winter train window video, out by December 1 | revisited | [[2026-12-07 0815 - New Ideas]]',
  '- 2026-12-07 1400 | **Newest note idea** | new | [[2026-12-07 1400 - New Ideas]]',
  '- 2026-11-02 1100 | Print shop for the posters | done | [[2026-11-02 1100 - New Ideas]]',
  'not a ledger line',
].join('\r\n');

test('ledger: newest status wins, times seen counted, links and bold cleaned', () => {
  const l = I.parseLedger(LEDGER);
  assert.equal(l.size, 4);
  assert.deepEqual(I.historyOf(l, 'Sell the tools as a bundle'), { first: '2026-10-16 0000', last: '2026-10-17 2100', seen: 2, status: 'dismissed' });
  assert.deepEqual(I.historyOf(l, 'winter train window video out by december 1'), { first: '2026-10-28 0730', last: '2026-12-07 0815', seen: 2, status: 'revisited' });
  assert.equal(I.historyOf(l, 'Newest note idea').status, 'new');
  assert.equal(I.historyOf(l, 'Never listed'), null);
});

test('brain ideas: only still-open ideas from earlier notes, newest first; done and dismissed stay out', () => {
  const l = I.parseLedger(LEDGER);
  assert.deepEqual(I.brainIdeas(l, { excludeNote: '2026-12-07 1400 - New Ideas' }).map((b) => b.title), ['Winter train window video, out by December 1']);
  assert.deepEqual(I.brainIdeas(l, { exclude: ['Winter train window video, out by December 1'] }).map((b) => b.title), ['Newest note idea']);
});

test('readLedger reads the vault file and never writes', () => {
  const v = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
  assert.equal(I.readLedger(v).ok, false);
  fs.mkdirSync(path.join(v, '3 Projects', 'Idea Engine'), { recursive: true });
  const f = path.join(v, I.LEDGER);
  fs.writeFileSync(f, LEDGER);
  const before = fs.statSync(f).mtimeMs;
  assert.equal(I.readLedger(v).ledger.size, 4);
  assert.equal(fs.statSync(f).mtimeMs, before);
});

test('library ideas: long video without Shorts, song without a video, strong clip never posted; each names its file', () => {
  const now = Date.parse('2026-12-07T12:00:00Z'), day = 86400000;
  const A = (o) => ({ parents: [], published: [], scores: {}, mtime: now - day, at: new Date(now - day).toISOString(), origin: 'Files', ...o });
  const assets = [
    A({ id: 'a_long', type: 'video', kind: 'video', title: 'Podcast ep 4', file: 'C:/v/ep4.mp4', probe: { duration: 3600 } }),
    A({ id: 'a_long_done', type: 'video', kind: 'long video', title: 'Interview', file: 'C:/v/int.mp4' }),
    A({ id: 'a_clip1', type: 'video', kind: 'clip', title: 'Best bit', file: 'C:/v/c1.mp4', parents: ['a_long_done'], scores: { viral: 91 } }),
    A({ id: 'a_clip2', type: 'video', kind: 'clip', title: 'Posted bit', file: 'C:/v/c2.mp4', parents: ['a_long_done'], scores: { viral: 95 }, published: [{ platform: 'TikTok' }] }),
    A({ id: 'a_clip3', type: 'video', kind: 'clip', title: 'Weak bit', file: 'C:/v/c3.mp4', parents: ['a_long_done'], scores: { viral: 40 } }),
    A({ id: 'a_song', type: 'audio', kind: 'song', origin: 'Music', title: 'Night Drive', file: 'C:/out/MusicStudio_00001.mp3' }),
    A({ id: 'a_song_done', type: 'audio', kind: 'song', origin: 'Music', title: 'Released one', file: 'C:/out/MusicStudio_00002.mp3' }),
    A({ id: 'a_lyric', type: 'video', kind: 'lyric video', title: 'Released one lyric video', file: 'C:/v/ly.mp4', parents: ['a_song_done'] }),
    A({ id: 'a_old', type: 'audio', kind: 'song', title: 'Old song', file: 'C:/out/old.mp3', mtime: now - 400 * day }),
    A({ id: 'a_shortvid', type: 'video', kind: 'video', title: 'Short thing', file: 'C:/v/s.mp4', probe: { duration: 40 } }),
  ];
  const out = I.libraryIdeas(assets, { now });
  const by = Object.fromEntries(out.map((i) => [i.assetId, i]));
  assert.deepEqual(Object.keys(by).sort(), ['a_clip1', 'a_long', 'a_song']);
  assert.deepEqual(by.a_long.recipe, { id: 'long-to-shorts', input: { video: 'C:/v/ep4.mp4' } });
  assert.match(by.a_long.why, /60 min video/);
  assert.deepEqual(by.a_song.recipe, { id: 'release-song', input: { song: 'C:/out/MusicStudio_00001.mp3', title: 'Night Drive' } });
  assert.equal(by.a_song.group, 'music');
  assert.equal(by.a_clip1.recipe.id, 'variants');
  for (const i of out) { assert.ok(i.file); assert.doesNotMatch(i.title + i.why, /\u2014/); }
});

test('performance: matches on distinctive words only, median of your own multiples', () => {
  const own = [
    { id: 'o1', title: 'Rainy Cabin Fireplace, Slow Piano Jazz', views: 5000, multiple: 3 },
    { id: 'o2', title: 'Rainy Cabin Fireplace with Soft Piano Jazz', views: 3000, multiple: 2 },
    { id: 'o3', title: 'Snowy Library Fireplace Jazz', views: 400, multiple: 0.5 },
    { id: 'o4', title: 'Autumn Lodge Fireplace Saxophone Jazz', views: 800, multiple: 1 },
  ];
  const p = I.makePerformance(own);
  const r = p('Rainy Cabin Fireplace Jazz for Sleep');
  assert.equal(r.matches, 2); assert.equal(r.median, 2.5); assert.equal(r.best.id, 'o1');
  assert.equal(p('Fireplace Jazz for Sleep'), null, 'channel-wide words alone are not a match');
  assert.equal(p('Sell the tools as a bundle'), null);
  assert.equal(I.makePerformance([])('Rainy cabin piano'), null);
});

test('ideas the owner wrote: only lines that say they are an idea, newest first, no repeats', () => {
  const IS = require('../idea-sources.cjs');
  assert.equal(IS.ideaFromLine('idea: rainy jazz cafe 10 hours'), 'Rainy jazz cafe 10 hours');
  assert.equal(IS.ideaFromLine('I should make a Christmas lyric video.'), 'Make a Christmas lyric video');
  assert.equal(IS.ideaFromLine('what can I make tonight'), null);
  assert.equal(IS.ideaFromLine('ideas are hard today'), null);
  const out = IS.noteIdeas([
    { text: 'idea: rain cabin', where: 'journal', at: '2026-12-01T09:00' },
    { text: 'Idea - Rain cabin', where: 'chat', at: '2026-12-05T09:00' },
    { text: "let's try 3 hooks per song", where: 'journal', at: '2026-12-03T10:00' },
    { text: 'idea: already in the note', where: 'journal', at: '2026-12-06T10:00' },
  ], { exclude: ['Already in the note'] });
  assert.deepEqual(out.map((o) => [o.title, o.where]), [['Rain cabin', 'chat'], ['Try 3 hooks per song', 'journal']]);
});

test('readNoteEntries reads the journal days and saved Brain chat questions', () => {
  const IS = require('../idea-sources.cjs');
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'v-')); const data = fs.mkdtempSync(path.join(os.tmpdir(), 'd-'));
  fs.mkdirSync(path.join(vault, '9 History', 'Journal'), { recursive: true });
  const now = new Date(2026, 11, 7, 12).getTime();
  fs.writeFileSync(path.join(vault, '9 History', 'Journal', '2026-12-06.md'), '# Journal\n\n- 09:15 idea: snowy porch timelapse\n- 10:00 coffee\n');
  fs.writeFileSync(path.join(data, 'brain-chat-history.json'), JSON.stringify({ savedAt: '2026-12-07T08:00:00Z', turns: [{ question: 'I want to make a lo-fi album' }] }));
  const e = IS.readNoteEntries({ vault, dataDir: data, now });
  assert.equal(e.length, 3);
  assert.deepEqual(IS.noteIdeas(e).map((o) => o.title).sort(), ['Make a lo-fi album', 'Snowy porch timelapse']);
});
