'use strict';
// Downloader rules (dl-core.cjs): which qualities a link offers, the exact yt-dlp arguments, reading its
// progress lines, and errors in plain words. Pure: no network, no program, no files written.
// tests/fixtures/dl-info-youtube.json is a real yt-dlp answer, trimmed to the fields the app reads.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const core = require('../dl-core.cjs');

const REAL = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'dl-info-youtube.json'), 'utf8'));
const URL1 = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ';

test('platform detection', () => {
  assert.equal(core.platformOf('https://www.youtube.com/watch?v=x'), 'YouTube');
  assert.equal(core.platformOf('https://youtu.be/x'), 'YouTube');
  assert.equal(core.platformOf('https://www.tiktok.com/@a/video/1'), 'TikTok');
  assert.equal(core.platformOf('https://www.instagram.com/reel/abc/'), 'Instagram');
  assert.equal(core.platformOf('https://x.com/a/status/1'), 'X');
  assert.equal(core.platformOf('https://example.com/a'), 'Web');
  assert.equal(core.platformOf('https://box.com/a'), 'Web', 'a site that only ends in x.com is not X');
});

test('url validation', () => {
  assert.ok(core.validUrl('https://youtu.be/x'));
  assert.ok(!core.validUrl('youtu.be/x'));
  assert.ok(!core.validUrl('file:///c:/x'));
  assert.ok(!core.validUrl('--exec calc'));
});

test('pasted text: one link per line or split by spaces, each link once, the rest reported', () => {
  const r = core.splitLinks('https://youtu.be/a\n  https://youtu.be/b, https://youtu.be/a\nnot-a-link <https://vimeo.com/1>');
  assert.deepEqual(r.links, ['https://youtu.be/a', 'https://youtu.be/b', 'https://vimeo.com/1']);
  assert.deepEqual(r.bad, ['not-a-link']);
  assert.deepEqual(core.splitLinks('').links, []);
});

test('qualities come from the formats the link really lists, with the real sizes', () => {
  const s = core.summarize(REAL, URL1);
  assert.equal(s.type, 'video');
  assert.equal(s.title, 'Big Buck Bunny 60fps 4K - Official Blender Foundation Short Film');
  assert.equal(s.channel, 'Blender');
  assert.equal(s.duration, 635);
  assert.match(s.thumbnail, /^https:\/\/i\.ytimg\.com\//);
  const by = Object.fromEntries(s.choices.map((c) => [c.id, c]));
  assert.deepEqual(s.choices.map((c) => c.id), ['best', 'v1440', 'v1080', 'v720', 'v480', 'v360', 'v240', 'v144', 'mp3', 'm4a', 'wav']);
  // 1080p: the H.264 MP4 picture (299) with the M4A sound (140). The size is the two stated sizes added up.
  assert.equal(by.v1080.format.split('/')[0], '299+140');
  assert.equal(by.v1080.bytes, 282209171 + 10271496);
  assert.equal(by.v1080.known, 'exact');
  assert.equal(by.v1080.parts, 2);
  assert.match(by.v1080.detail, /H\.264/);
  assert.match(by.v1080.detail, /60 fps/);
  // Above 1080p the site has no H.264, so the MP4 that exists (AV1) is named.
  assert.equal(by.best.format.split('/')[0], '401+140');
  assert.match(by.best.detail, /^4K \(2160p\), MP4, AV1/);
  // Every video choice falls back to "the closest at or under this height" if the named pair is gone.
  assert.match(by.v720.format, /\/bv\*\[height<=720\]\+ba\/b\[height<=720\]\/b$/);
  // Sound: the M4A the site already has is saved as it is (exact size); MP3 and WAV are made here (about).
  assert.equal(by.m4a.format.split('/')[0], '140'); assert.equal(by.m4a.extract, null); assert.equal(by.m4a.bytes, 10271496); assert.equal(by.m4a.known, 'exact');
  assert.equal(by.mp3.extract, 'mp3'); assert.equal(by.mp3.known, 'about');
  assert.equal(by.wav.bytes, 635 * 48000 * 4);
  // Storyboards and sound-less playlist stubs are never offered.
  assert.ok(!s.choices.some((c) => /sb\d|233|234/.test(c.format.split('/')[0])));
});

test('protected formats are never offered; a link with only protected formats says so', () => {
  const j = { id: 'x', title: 'T', duration: 10, formats: [{ format_id: '1', ext: 'mp4', height: 720, width: 1280, vcodec: 'avc1', acodec: 'mp4a', has_drm: true }, { format_id: '2', ext: 'mp4', height: 360, width: 640, vcodec: 'avc1', acodec: 'mp4a', filesize: 1000 }] };
  const s = core.summarize(j);
  assert.deepEqual(s.choices.filter((c) => c.kind === 'video').map((c) => c.id), ['best']);
  assert.equal(s.choices[0].format.split('/')[0], '2');
  assert.equal(s.choices[0].parts, 1, 'picture and sound in one file');
  assert.equal(s.protectedOnly, false);
  assert.equal(core.summarize({ id: 'y', formats: [{ format_id: '1', has_drm: true, vcodec: 'avc1', height: 720 }] }).protectedOnly, true);
});

test('a plain file link, a sound-only link and an upright video', () => {
  const file = core.summarize({ id: 'clip', title: 'clip', formats: [{ format_id: 'mp4', ext: 'mp4' }] });
  assert.equal(file.choices[0].label, 'Original file');
  assert.equal(file.choices[0].bytes, null, 'no size is made up when the site states none');
  assert.deepEqual(file.choices.slice(1).map((c) => c.id), ['mp3', 'm4a', 'wav']);
  const sound = core.summarize({ id: 's', title: 'song', duration: 100, formats: [{ format_id: 'a', ext: 'mp3', vcodec: 'none', acodec: 'mp3', abr: 128, filesize: 1600000 }] });
  assert.deepEqual(sound.choices.map((c) => c.id), ['mp3', 'm4a', 'wav']);
  const tall = core.summarize({ id: 't', title: 'short', duration: 30, formats: [{ format_id: 'v', ext: 'mp4', width: 1080, height: 1920, vcodec: 'avc1', acodec: 'mp4a', filesize: 5000000 }] });
  assert.equal(tall.choices[0].detail.split(',')[0], '1080p', 'an upright 1080 by 1920 video is 1080p');
  assert.match(tall.choices[0].format, /height<=1920/);
});

test('subtitles: people-made first, then the site\'s own in the spoken language and English', () => {
  assert.deepEqual(core.summarize(REAL, URL1).subs, [{ lang: 'en', auto: true, label: 'English (made by the site)' }]);
  const s = core.subtitleChoices({ language: 'de', subtitles: { de: [], fr: [], live_chat: [] }, automatic_captions: { de: [], en: [], ja: [] } });
  assert.deepEqual(s.map((x) => [x.lang, x.auto]), [['de', false], ['fr', false], ['en', true]]);
  assert.equal(s[0].label, 'German');
});

test('a playlist is listed row by row; rows without a usable link are dropped', () => {
  const s = core.summarize({ _type: 'playlist', id: 'PL1', title: 'Mix', channel: 'Chan', webpage_url: 'https://www.youtube.com/playlist?list=PL1', playlist_count: 3,
    entries: [{ id: 'a', url: 'https://www.youtube.com/watch?v=a', title: 'One', duration: 61, thumbnails: [{ url: 'https://i.ytimg.com/a/small.jpg', width: 120 }, { url: 'https://i.ytimg.com/a/mid.jpg', width: 336 }] }, { id: 'b', url: 'b' }, null] });
  assert.equal(s.type, 'playlist'); assert.equal(s.count, 1); assert.equal(s.total, 3);
  assert.deepEqual(s.entries[0], { id: 'a', url: 'https://www.youtube.com/watch?v=a', title: 'One', channel: 'Chan', duration: 61, thumbnail: 'https://i.ytimg.com/a/mid.jpg' });
  assert.deepEqual(core.genericChoices().map((c) => c.id), ['best', 'v1080', 'v720', 'v480', 'mp3', 'm4a', 'wav']);
  assert.equal(core.genericChoices()[1].format, 'bv*[height<=1080]+ba/b[height<=1080]/bv*+ba/b');
});

test('look-up arguments: nothing is saved, the playlist switch is explicit, cookies only from a known browser', () => {
  const a = core.buildInfoArgs({ url: ' https://youtu.be/x ' });
  assert.equal(a[a.indexOf('--playlist-end') + 1], '500', 'a huge playlist is listed up to a limit');
  assert.ok(a.includes('--dump-single-json') && a.includes('--flat-playlist') && a.includes('--no-playlist') && a.includes('--ignore-config'));
  assert.equal(a[a.length - 1], 'https://youtu.be/x');
  assert.ok(core.buildInfoArgs({ url: 'https://youtu.be/x', playlist: true }).includes('--yes-playlist'));
  assert.ok(!core.buildInfoArgs({ url: 'https://youtu.be/x', cookies: 'safari; rm -rf' }).includes('--cookies-from-browser'));
  assert.deepEqual(core.buildInfoArgs({ url: 'https://youtu.be/x', cookies: 'firefox' }).slice(-3), ['--cookies-from-browser', 'firefox', 'https://youtu.be/x']);
});

test('download arguments: exact formats, MP4 out, sound making, subtitles, clip range, link last', () => {
  const s = core.summarize(REAL, URL1);
  const by = Object.fromEntries(s.choices.map((c) => [c.id, c]));
  const v = core.buildArgs({ url: URL1, choice: by.v1080, outDir: 'C:/work', ffmpeg: 'C:/ff' });
  assert.equal(v[v.indexOf('-f') + 1], by.v1080.format);
  assert.deepEqual(v.slice(v.indexOf('-P'), v.indexOf('-P') + 2), ['-P', 'C:/work']);
  assert.ok(!path.isAbsolute(v[v.indexOf('-o') + 1]), 'the name is relative, so it lands in the work folder');
  assert.ok(v.includes('--merge-output-format') && v.includes('--no-playlist') && v.includes('--ffmpeg-location') && v.includes('--progress') && !v.includes('-x'));
  assert.equal(v[v.length - 1], URL1);
  for (const banned of ['--exec', '--allow-unplayable-formats', '--cookies', '--username', '--password']) assert.ok(!v.includes(banned), banned + ' is never passed');
  const m = core.buildArgs({ url: URL1, choice: by.mp3, outDir: 'C:/work' });
  assert.deepEqual(m.slice(m.indexOf('-x'), m.indexOf('-x') + 5), ['-x', '--audio-format', 'mp3', '--audio-quality', '0']);
  assert.ok(m.includes('--embed-thumbnail') && !m.includes('--merge-output-format'));
  assert.ok(!core.buildArgs({ url: URL1, choice: by.m4a, outDir: 'C:/work' }).includes('-x'), 'the M4A the site has is kept as it is');
  const sub = core.buildArgs({ url: URL1, choice: by.v720, outDir: 'C:/work', subs: { lang: 'en', auto: true } });
  assert.deepEqual(sub.slice(sub.indexOf('--write-auto-subs'), sub.indexOf('--write-auto-subs') + 5), ['--write-auto-subs', '--sub-langs', 'en', '--convert-subs', 'srt']);
  assert.ok(!core.buildArgs({ url: URL1, choice: by.v720, outDir: 'C:/work', subs: { lang: 'en --exec x', auto: false } }).includes('--write-subs'));
  const c = core.buildArgs({ url: URL1, choice: by.v720, outDir: 'C:/work', clip: { start: 65, end: 80.5 } });
  assert.deepEqual(c.slice(c.indexOf('--download-sections'), c.indexOf('--download-sections') + 3), ['--download-sections', '*65-80.5', '--force-keyframes-at-cuts']);
  assert.match(c[c.indexOf('-o') + 1], /clip 1m05s-1m21s \[/, 'a clip gets its own file name, with times that read as times');
  // A format string that is not a plain selector is replaced by the general "best" one.
  const bad = core.buildArgs({ url: URL1, choice: { kind: 'video', format: 'best" --exec "calc' }, outDir: 'C:/work' });
  assert.equal(bad[bad.indexOf('-f') + 1], 'bv*+ba/b');
});

test('clip range: tenths of a second, whole video means no clip, too short is refused', () => {
  assert.equal(core.normalizeClip({ start: 0, end: 0 }, 100), null);
  assert.equal(core.normalizeClip({ start: 0, end: 100 }, 100), null, 'start to the very end is the whole video');
  assert.deepEqual(core.normalizeClip({ start: 10.04, end: 20.26 }, 100), { start: 10, end: 20.3 });
  assert.deepEqual(core.normalizeClip({ start: 90, end: 500 }, 100), { start: 90, end: 0 }, 'past the end means to the end');
  assert.equal(core.normalizeClip({ start: 10, end: 10.2 }, 100), null);
});

test('yt-dlp lines: progress with real byte counts, the saved file, finishing steps, errors', () => {
  assert.deepEqual(core.parseLine('PROG|downloading|1047552|3967436|NA|1600743.05|1|C:\\w\\a b [id].mp4'),
    { progress: { status: 'downloading', downloaded: 1047552, total: 3967436, exact: true, speed: 1600743.05, eta: 1, filename: 'C:\\w\\a b [id].mp4' } });
  const est = core.parseLine('PROG|downloading|1024|NA|2883920.0|0|NA|C:\\w\\a|b.mp4').progress;
  assert.equal(est.total, 2883920); assert.equal(est.exact, false); assert.equal(est.speed, 0); assert.equal(est.eta, null); assert.equal(est.filename, 'C:\\w\\a|b.mp4');
  assert.deepEqual(core.parseLine('FILE C:\\out\\a.mp3'), { file: 'C:\\out\\a.mp3' });
  assert.deepEqual(core.parseLine('POST|started|Merger'), { post: { status: 'started', name: 'Merger' } });
  assert.equal(core.postWord('Merger'), 'Joining picture and sound');
  assert.equal(core.postWord('SomethingNew'), 'Finishing');
  assert.deepEqual(core.parseLine('ERROR: [Instagram] Login required'), { error: '[Instagram] Login required' });
  assert.equal(core.parseLine('[youtube] Extracting URL'), null);
});

test('progress over picture and sound is one number: bytes done over all bytes expected', () => {
  let t = core.newTracker({ parts: 2, expect: 1000 });
  const p = (status, downloaded, total, filename, speed = 100) => ({ status, downloaded, total, exact: true, speed, eta: 1, filename });
  t = core.track(t, p('downloading', 400, 800, 'v.f299.mp4'));
  assert.equal(t.percent, 40); assert.equal(t.total, 1000); assert.equal(t.eta, 6);
  t = core.track(t, p('finished', 800, 800, 'v.f299.mp4'));
  assert.equal(t.percent, 80);
  t = core.track(t, p('downloading', 100, 200, 'v.f140.m4a'));
  assert.equal(t.downloaded, 900); assert.equal(t.percent, 90); assert.equal(t.eta, 1);
  // A subtitle or cover file downloading in between is not counted as a piece.
  const side = core.track(t, p('downloading', 5, 10, 'v.en.vtt'));
  assert.equal(side.downloaded, 900); assert.equal(side.index, 1);
  t = core.track(side, p('finished', 200, 200, 'v.f140.m4a'));
  assert.equal(t.percent, 100);
  // No size known up front: each piece counts as an equal share until the last one states its size.
  let u = core.newTracker({ parts: 2 });
  u = core.track(u, p('downloading', 50, 100, 'a.mp4'));
  assert.equal(u.percent, 25); assert.equal(u.total, null); assert.equal(u.eta, null);
  u = core.track(core.track(u, p('finished', 100, 100, 'a.mp4')), p('downloading', 10, 100, 'a.m4a'));
  assert.equal(u.total, 200); assert.equal(Math.round(u.percent), 55);
  // A guess that turns out too small never shows more than 100.
  let w = core.newTracker({ parts: 1, expect: 100 });
  w = core.track(w, { status: 'downloading', downloaded: 150, total: 9999, exact: false, speed: null, eta: null, filename: 'x.mp4' });
  assert.equal(w.percent, 100); assert.equal(w.total, 150);
});

test('errors are said in plain words, with a code the page can act on', () => {
  const e = (t) => core.plainError(t);
  assert.equal(e("ERROR: [youtube] abc: Private video. Sign in if you've been granted access to this video").code, 'private');
  assert.equal(e('ERROR: [youtube] abc: Sign in to confirm your age. This video may be inappropriate for some users.').code, 'age');
  assert.equal(e('ERROR: [youtube] abc: The uploader has not made this video available in your country').code, 'geo');
  assert.equal(e('ERROR: [youtube] abc: Video unavailable. This video has been removed by the uploader').code, 'gone');
  assert.equal(e("ERROR: [youtube] abc: Sign in to confirm you're not a bot. Use --cookies-from-browser").code, 'login');
  assert.equal(e('ERROR: [youtube] abc: Join this channel to get access to members-only content').code, 'members');
  assert.equal(e('ERROR: Unsupported URL: https://example.com/').code, 'unsupported');
  assert.equal(e('ERROR: [youtube] abc: Unable to extract player response; please report this issue on https://github.com/yt-dlp').code, 'outdated');
  assert.equal(e('ERROR: unable to download video data: HTTP Error 403: Forbidden').canUpdate, true);
  assert.equal(e('ERROR: [x] abc: This video is DRM protected').code, 'protected');
  assert.equal(e('ERROR: ffprobe and ffmpeg not found. Please install or provide the path').code, 'ffmpeg');
  assert.equal(e('ERROR: unable to write data: [Errno 28] No space left on device').code, 'disk');
  assert.equal(e('ERROR: [generic] Unable to download webpage: <urlopen error [Errno 11001] getaddrinfo failed>').code, 'network');
  assert.equal(e("ERROR: [youtube] x: Unable to download API page: ('Unable to connect to proxy', NewConnectionError('Failed to establish a new connection')); please report this issue on https://github.com/yt-dlp/yt-dlp/issues . Confirm you are on the latest version").code, 'network', 'no internet is not an old downloader');
  assert.equal(e('ERROR: [youtube] x: Unable to extract player response; please report this issue on https://github.com/yt-dlp . Confirm you are on the latest version').code, 'outdated');
  assert.equal(e('ERROR: [youtube] abc: HTTP Error 429: Too Many Requests').code, 'busy');
  assert.equal(e('ERROR: could not find chrome cookies database in "C:\\Users"').code, 'cookies');
  assert.equal(e('ERROR: [youtube] abc: Requested format is not available').code, 'format');
  assert.equal(e('ERROR: the current video failed').code, 'other', '"current" is not read as "rent"');
  assert.equal(e('ERROR: [abc] 123: something odd (caused by X)').message, 'The download did not work. The downloader said: something odd');
  assert.ok(e('ERROR: Sign in to confirm your age').wantsSignIn);
  for (const t of ['Private video', 'geo restricted', 'HTTP Error 404', 'Unsupported URL', 'nsig extraction failed', 'weird']) assert.ok(!/[\u2014]/.test(e(t).message), 'no long dashes in what people read');
});

test('version age, free file names, who starts next', () => {
  const now = Date.UTC(2026, 11, 19);
  assert.deepEqual(core.versionInfo('2026.08.19', now), { version: '2026.08.19', days: 122, old: true });
  assert.equal(core.versionInfo('2026.12.01', now).old, false);
  assert.deepEqual(core.versionInfo('nightly', now), { version: 'nightly', days: null, old: false });
  const taken = new Set(['a.mp4', 'a (2).mp4']);
  assert.equal(core.uniqueName('b.mp4', taken), 'b.mp4');
  assert.equal(core.uniqueName('A.mp4', taken), 'A (3).mp4');
  // A plain file link repeats its title as its id; a real id is kept.
  assert.equal(core.tidyName('clip [clip].mp4'), 'clip.mp4'); assert.equal(core.tidyName('master 720p [master].mp4'), 'master 720p.mp4');
  assert.equal(core.tidyName('clip clip 0m02s-0m06s [clip].mp4'), 'clip clip 0m02s-0m06s.mp4'); assert.equal(core.tidyName('clip clip 1h02m03s-end [clip].mp4'), 'clip clip 1h02m03s-end.mp4'); assert.equal(core.tidyName('a [a].en.srt'), 'a.en.srt');
  assert.equal(core.tidyName('Zoom test 1080p [Zoom test 1080p].mp4'), 'Zoom test 1080p.mp4');
  assert.equal(core.tidyName('Grad 720p clip 0m05s-0m11s [Grad 720p].mp4'), 'Grad 720p clip 0m05s-0m11s.mp4');
  assert.equal(core.tidyName('Blender - Big Buck Bunny 1080p [aqz-KE-bpKQ].mp4'), 'Blender - Big Buck Bunny 1080p [aqz-KE-bpKQ].mp4');
  assert.ok(core.isPiece('a.mp4.part') && core.isPiece('a.mp4.part-Frag3.part') && core.isPiece('a.mp4.ytdl') && !core.isPiece('a.mp4') && !core.isPiece('part one.mp4'));
  const jobs = [{ id: 'a', status: 'running' }, { id: 'b', status: 'queued', addedAt: 2 }, { id: 'c', status: 'queued', addedAt: 1 }, { id: 'd', status: 'paused', addedAt: 0 }];
  assert.deepEqual(core.nextToStart(jobs, 2), ['c']);
  assert.deepEqual(core.nextToStart(jobs, 3), ['c', 'b']);
  assert.deepEqual(core.nextToStart(jobs, 1), []);
  assert.equal(core.clampConcurrency(99), 5); assert.equal(core.clampConcurrency(0), 2); assert.equal(core.clampConcurrency('3'), 3);
});

test('gallery-dl: one folder per job, exact args, line parsing', () => {
  const dir = core.galleryFolder('C:/out', 'https://www.pinterest.com/pin/1/', new Date(2026, 11, 7, 9, 5, 3));
  assert.equal(dir, path.join('C:/out', 'Images', 'Pinterest 20261207-090503'));
  assert.deepEqual(core.buildGalleryArgs({ url: ' https://reddit.com/r/a/x ', dir: 'C:/d' }), ['--no-mtime', '-D', 'C:/d', 'https://reddit.com/r/a/x']);
  assert.deepEqual(core.parseGalleryLine('C:\\out\\Images\\a.jpg'), { saved: 'C:\\out\\Images\\a.jpg' });
  assert.deepEqual(core.parseGalleryLine('# C:/out/Images/a.jpg'), { saved: 'C:/out/Images/a.jpg' });
  assert.deepEqual(core.parseGalleryLine('[instagram][error] HttpError: 401 Unauthorized'), { error: 'HttpError: 401 Unauthorized' });
  assert.equal(core.parseGalleryLine('[instagram][info] Use cookies'), null);
});

test('a row saved by an older version still loads', () => {
  const j = core.migrateJob({ id: 'd1', url: 'https://youtu.be/x', kind: 'mp3', status: 'done', speed: '3.1MiB/s', eta: '00:07', file: 'C:/a.mp3', startedAt: 5 });
  assert.equal(j.kind, 'audio'); assert.equal(j.choiceLabel, 'MP3'); assert.equal(j.speed, null); assert.equal(j.eta, null); assert.equal(j.addedAt, 5); assert.equal(j.platform, 'YouTube');
  assert.equal(core.migrateJob({ id: 'x', url: 'file:///c:/a' }), null);
  assert.deepEqual(j.opts, { subs: null, clip: null, cookies: '', outDir: '' }, 'an old row gets empty options, so nothing that reads them can fail');
  assert.equal(core.migrateJob({ id: 'd2', url: 'https://youtu.be/x', opts: { outDir: 'C:/v', clip: { start: 1, end: 2 } } }).opts.outDir, 'C:/v');
});

test('found in review: sign-in errors name the control the page shows; a program that cannot be started is said plainly', () => {
  for (const t of ['Sign in to confirm your age', 'Join this channel to get access to members-only content', 'Sign in to confirm you are not a bot', 'HTTP Error 401: Unauthorized']) {
    const e = core.plainError('ERROR: [x] abc: ' + t);
    assert.ok(e.wantsSignIn, t); assert.match(e.message, /under Sign-in/, t); assert.doesNotMatch(e.message, /Turn on/, t);
  }
  const m = core.plainError('ERROR: spawn C:\\Users\\me\\agent-apps\\yt-dlp\\yt-dlp.exe ENOENT');
  assert.equal(m.code, 'missing'); assert.doesNotMatch(m.message, /spawn|ENOENT|agent-apps/);
});
