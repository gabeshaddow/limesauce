'use strict';
const test = require('node:test');
const assert = require('node:assert');
const p = require('../yt-pack.cjs');

test('resolutionGate allows exactly 1920x1080 and 3840x2160 only', () => {
  assert.equal(p.resolutionGate({ width: 1920, height: 1080 }).ok, true);
  assert.equal(p.resolutionGate({ width: 3840, height: 2160 }).is4k, true);
  const bad = p.resolutionGate({ width: 1920, height: 1068 });
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /1920x1068/);
});

test('fpsGate: 30 minimum, 60 for the 4K tier', () => {
  assert.equal(p.fpsGate({ fps: 24 }).ok, false);
  assert.equal(p.fpsGate({ fps: 29.97 }).ok, true);
  assert.equal(p.fpsGate({ fps: 30 }, { tier4k: true }).ok, false);
  assert.equal(p.fpsGate({ fps: 60 }, { tier4k: true }).ok, true);
});

test('scrub4k removes 4K claims unless verified', () => {
  assert.deepEqual(p.scrub4k('Cozy Fireplace Jazz 4K Ultra HD', false), { text: 'Cozy Fireplace Jazz', removed: 1 });
  assert.equal(p.scrub4k('Fireplace (4K) for Sleep', false).text, 'Fireplace for Sleep');
  assert.equal(p.scrub4k('Fireplace 4K', true).text, 'Fireplace 4K');
});

test('chaptersFromTracks starts at 0:00, has at least 3 and ends with Keep Going when the album repeats', () => {
  const tracks = [{ title: 'Night Lights', duration: 200 }, { title: 'After Hours', duration: 180 }, { title: 'Harlem Rain', duration: 220 }];
  const c = p.chaptersFromTracks(tracks, 3 * 3600);
  assert.equal(c.chapters[0].start, 0);
  assert.equal(c.chapters.length, 4);
  assert.equal(c.chapters[3].label, 'Keep Going');
  assert.match(c.text, /^0:00 Night Lights\n3:20 After Hours\n6:20 Harlem Rain\n10:00 Keep Going$/);
  assert.equal(p.validateChapters(c.chapters).ok, true);
  const exact = p.chaptersFromTracks(tracks, 600);
  assert.equal(exact.chapters.length, 3);
  assert.equal(p.chaptersFromTracks([], 600).valid, false);
});

test('chaptersFromTranscript makes at least 3 chapters from 0:00', () => {
  const segs = Array.from({ length: 40 }, (_, i) => ({ start: i * 15, text: 'segment number ' + i + ' says something' }));
  const c = p.chaptersFromTranscript(segs, { count: 4 });
  assert.equal(c.chapters[0].start, 0);
  assert.ok(c.chapters.length >= 3);
  assert.equal(p.validateChapters(c.chapters).ok, true);
});

test('validateChapters catches the YouTube rules', () => {
  assert.equal(p.validateChapters([{ start: 5 }, { start: 20 }, { start: 40 }]).ok, false);
  assert.equal(p.validateChapters([{ start: 0 }, { start: 5 }, { start: 40 }]).ok, false);
  assert.equal(p.validateChapters([{ start: 0 }, { start: 30 }]).ok, false);
});

test('tagsFrom dedupes, drops 4K unless verified and stays under 500 characters', () => {
  const t = p.tagsFrom(['fireplace jazz', 'Fireplace Jazz', 'fireplace 4k', ...Array.from({ length: 80 }, (_, i) => 'long keyword number ' + i)], ['Otto Lane']);
  assert.equal(t[0], 'otto lane');
  assert.ok(!t.includes('fireplace 4k'));
  assert.equal(t.filter(x => x === 'fireplace jazz').length, 1);
  assert.ok(t.join(',').length <= 500);
});

test('parseTitles reads JSON arrays and numbered lists and removes em dashes', () => {
  assert.deepEqual(p.parseTitles('Sure:\n["Quiet Library Fireplace \u2014 Slow Piano", "Snow Lodge Cabin, Brushes and Upright Bass"]'), ['Quiet Library Fireplace, Slow Piano', 'Snow Lodge Cabin, Brushes and Upright Bass']);
  assert.deepEqual(p.parseTitles('1. Harlem Rain Fireplace Jazz Night\n2) Snowy Lodge Saxophone Evening'), ['Harlem Rain Fireplace Jazz Night', 'Snowy Lodge Saxophone Evening']);
});

test('generateTitles scrubs false 4K from model output and scores each title', async () => {
  let seen = null;
  const chat = async (messages) => { seen = messages; return { text: '["Christmas Cabin Fireplace 4K, Soft Piano and Snow", "January Frost Morning, Slow Jazz Guitar by the Fire"]', model: 'stub' }; };
  const r = await p.generateTitles(chat, { kind: 'fireplace', brief: 'Christmas cabin', keywords: ['christmas fireplace'], recent: [], verified4k: false });
  assert.match(seen[1].content, /NOT verified 4K/);
  assert.ok(r.titles.every(t => !/4K/i.test(t.title)));
  assert.equal(r.titles.length, 2);
  assert.ok(r.titles[0].score >= r.titles[1].score);
});

test('buildDescription has credits, chapters, TODO for unknown links and no em dash or false 4K', () => {
  const ch = p.chaptersFromTracks([{ title: 'A', duration: 100 }, { title: 'B', duration: 100 }, { title: 'C', duration: 100 }], 300);
  const d = p.buildDescription({ title: 'Fireplace 4K \u2014 Jazz', artist: 'Otto Lane', album: 'Night Train Home', links: { Spotify: '', Website: 'https://x' }, chapters: ch });
  assert.match(d, /Music: Otto Lane, from the album Night Train Home\./);
  assert.match(d, /Chapters\n0:00 A/);
  assert.match(d, /Spotify: TODO add link/);
  assert.ok(!/\u2014/.test(d) && !/4K/.test(d));
});

test('prepublishAudit blocks 1068p, 24 fps, false 4K and missing chapters; passes a clean 1080p30 package', () => {
  const bad = p.prepublishAudit({ probe: { width: 1920, height: 1068, fps: 24, hasAudio: true }, title: 'Cozy Fireplace', description: '', tags: [], thumbnailText: 'JUST RELAX 7+ HOURS 4K', chapters: null });
  assert.equal(bad.ready, false);
  const failed = bad.checks.filter(c => !c.ok).map(c => c.id);
  assert.deepEqual(failed.sort(), ['chapters', 'fps', 'honest-4k', 'resolution'].sort());
  const ch = p.chaptersFromTracks([{ title: 'A', duration: 100 }, { title: 'B', duration: 100 }, { title: 'C', duration: 100 }], 300);
  const good = p.prepublishAudit({ probe: { width: 1920, height: 1080, fps: 30, hasAudio: true }, title: 'Quiet Library Fireplace, Slow Piano', description: 'x', tags: ['fireplace jazz'], thumbnailText: 'QUIET HOURS', chapters: ch, loudness: { lufs: -15, truePeak: -1.5 } });
  assert.equal(good.ready, true);
});

test('prepublishAudit bitrate line: blocks a thin video under the floor, passes at the floor, absent when not asked', () => {
  const ch = p.chaptersFromTracks([{ title: 'A', duration: 100 }, { title: 'B', duration: 100 }, { title: 'C', duration: 100 }], 300);
  const base = { probe: { width: 1920, height: 1080, fps: 30, hasAudio: true }, title: 'Quiet Library Fireplace', description: 'x', tags: [], thumbnailText: 'QUIET', chapters: ch };
  const thin = p.prepublishAudit({ ...base, bitrate: { mbps: 1.9, floorMbps: 8 } });
  const c = thin.checks.find((x) => x.id === 'bitrate');
  assert.equal(c.ok, false); assert.equal(thin.ready, false); assert.match(c.detail, /1\.9 Mb\/s \(floor 8 Mb\/s\)/);
  assert.equal(p.prepublishAudit({ ...base, bitrate: { mbps: 12.7, floorMbps: 8 } }).ready, true);
  assert.equal(p.prepublishAudit({ ...base, bitrate: { mbps: null, floorMbps: 8 } }).ready, false);
  assert.equal(p.prepublishAudit(base).checks.some((x) => x.id === 'bitrate'), false);
});

test('scrub4k keeps newlines and pipes when there is nothing to remove, and line structure when there is', () => {
  const d = 'Tokyo Night | Cozy\n\nChapters\n0:00 first';
  assert.equal(p.scrub4k(d, false).text, d);
  assert.equal(p.scrub4k('Fire 4K\n\nChapters\n0:00 a', false).text, 'Fire\n\nChapters\n0:00 a');
});
