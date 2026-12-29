'use strict';
// Lyrics videos, the part that runs (lyric-studio.cjs). These tests use the real ffmpeg on a short
// song made on the spot; the speech model is stood in for by a tiny script that prints known words.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const P = require('../paths.cjs');
const { createLyricStudio } = require('../lyric-studio.cjs');

const ffmpeg = path.join(P.FFMPEG_DIR, 'ffmpeg.exe'), ffprobe = path.join(P.FFMPEG_DIR, 'ffprobe.exe');
const HAVE = fs.existsSync(ffmpeg) && fs.existsSync(ffprobe);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lyric-studio-test-'));
const song = path.join(root, 'song.wav'), pic = path.join(root, 'pic.png'), fakeEar = path.join(root, 'ear.cjs');
const HEARD = [{ w: 'Hello', s: 1.0, e: 1.4 }, { w: 'there', s: 1.5, e: 1.9 }, { w: 'my', s: 3.0, e: 3.2 }, { w: 'friend.', s: 3.3, e: 3.8 }];
if (HAVE) {
  // Six seconds: one second of silence, then a tone that gets louder.
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5', '-af', 'adelay=1000:all=1,volume=0.5', '-ar', '44100', '-t', '6', song]);
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x336699:s=640x360', '-frames:v', '1', pic]);
  fs.writeFileSync(fakeEar, `console.log('loading');console.log(JSON.stringify({ duration: 6, tempo: 120, beats: [1, 1.5, 2], words: ${JSON.stringify(HEARD)}, whisper: { engine: 'test', model: 'ear' } }));`);
}
const make = (over = {}) => createLyricStudio({
  ffmpeg, python: process.execPath, script: fakeEar, outDir: path.join(root, 'out'), dataDir: path.join(root, 'data' + (over.tag || '')),
  fontDirs: { lyrics: path.join(__dirname, '..', 'config', 'lyrics-fonts'), templates: path.join(__dirname, '..', 'hyperframes-templates', 'fonts') }, songDirs: [root], workRoot: root, ...over,
});
const finished = (studio, id) => new Promise((resolve) => { const off = studio.onChange((s) => { const j = s.jobs.find((x) => x.id === id); if (j && ['done', 'failed', 'cancelled'].includes(j.status)) { off(); resolve(j); } }); });
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } catch {} });

test('a song is opened with its real length and an outline that follows the sound', { skip: !HAVE }, async () => {
  const s = make();
  const o = await s.open(song);
  assert.equal(o.ok, true, o.error);
  assert.equal(o.song.duration, 6);
  assert.equal(o.peaks.length, 600);
  assert.equal(Math.max(...o.peaks.subarray(0, 90)), 0, 'the silent first second is flat');
  assert.ok(o.peaks[300] > 200);
  assert.equal(o.project.audio, o.song.file);
  assert.equal(o.project.title, 'song');
  assert.equal(o.fresh, true);
  assert.equal(o.heard, null);
  const list = s.songList();
  assert.ok(list.songs.some((x) => x.file === song));
  assert.equal(s.resolveMusic('../../song.wav'), song, 'a name from the Music page is only looked for inside the Music folders');
  assert.equal(s.resolveMusic('nope.wav'), null);
});

test('files that are not songs are turned away in plain words', { skip: !HAVE }, async () => {
  const s = make();
  const bad = path.join(root, 'bad.mp3'); fs.writeFileSync(bad, 'not sound');
  assert.match((await s.open(bad)).error, /could not be read as sound/);
  assert.match((await s.open(path.join(root, 'gone.mp3'))).error, /not there any more/);
  assert.match((await s.open(pic)).error, /Pick a sound file/);
  assert.match((await s.open({ musicFile: 'nope.mp3' })).error, /Music folder/);
});

test('listening writes down the words once and keeps them; pasted lyrics are matched to them', { skip: !HAVE }, async () => {
  const s = make({ tag: '-listen' });
  assert.match((await s.words({ file: song, text: 'Hello there', how: 'match' })).error, /not listened/);
  const states = [];
  s.onChange((st) => states.push(st.listen.status));
  const h = await s.listenTo(song);
  assert.equal(h.ok, true, h.error);
  assert.equal(h.words.length, 4);
  assert.equal(h.model, 'test ear');
  assert.deepEqual([states[0], states[states.length - 1]], ['running', 'done']);
  assert.equal((await s.listenTo(song)).cached, true);
  assert.deepEqual((await s.open(song)).heard, { words: 4, model: 'test ear' });
  const m = await s.words({ file: song, text: '[Verse]\nHello there\nmy dear friend', how: 'match' });
  assert.equal(m.matched, 4); assert.equal(m.total, 5);
  assert.equal(m.lines[1].words[1].g, true);
  assert.equal(m.lines[1].words[2].s, 3.3);
  const heard = await s.words({ file: song, how: 'heard' });
  assert.deepEqual(heard.lines.map((l) => l.words.map((w) => w.w).join(' ')), ['Hello there', 'my friend.']);
  const spread = await s.words({ file: song, text: 'a b\nc', how: 'spread' });
  assert.ok(spread.lines.every((l) => l.words.every((w) => w.g && w.e <= 6)));
});

test('a project is saved for its song and comes back when the song is opened again', { skip: !HAVE }, async () => {
  const s = make({ tag: '-save' });
  const o = await s.open(song);
  assert.equal(s.save({ ...o.project, template: 'neon', accent: '#ff0000', lines: [{ words: [{ w: 'Hi', s: 1, e: 2 }] }] }).ok, true);
  const again = await make({ tag: '-save' }).open(song);
  assert.equal(again.fresh, false);
  assert.equal(again.project.template, 'neon');
  assert.equal(again.project.accent, '#FF0000');
  assert.equal(again.project.lines[0].words[0].w, 'Hi');
});

test('an export with a real result and a poster, from pasted words alone', { skip: !HAVE }, async () => {
  // No speech engine, no picture maker, no graphics card tool: only ffmpeg.
  const s = make({ tag: '-export', python: null });
  assert.equal(s.canListen(), false);
  const o = await s.open(song);
  const w = await s.words({ file: song, text: 'Hello there\nmy friend', how: 'spread' });
  assert.equal(w.total, 4);
  const project = { ...o.project, title: 'Test Song', artist: 'Nobody', titleCard: false, lines: [{ words: HEARD.slice(0, 2) }, { words: HEARD.slice(2) }], template: 'colour-fill', aspect: '1:1', visual: 'bars', background: { kind: 'image', file: pic, dim: 0.3 } };
  const pl = await s.plan(project);
  assert.equal(pl.ok, true, pl.error);
  assert.deepEqual(pl.blockers, []);
  assert.deepEqual(pl.plan, { W: 1080, H: 1080, duration: 6, start: 0 });
  assert.equal(pl.outName, 'Nobody - Test Song (colour fill, 1x1).mp4');
  const added = await s.add(project);
  assert.equal(added.ok, true, added.error);
  const j = await finished(s, added.id);
  assert.equal(j.status, 'done', j.error);
  assert.equal(j.styleLabel, 'Colour fill');
  assert.equal(j.width, 1080); assert.equal(j.height, 1080);
  assert.equal(j.outDuration, 6); assert.equal(j.outFps, 30); assert.equal(j.frames, 180);
  assert.equal(j.vcodec, 'h264'); assert.equal(j.acodec, 'aac');
  assert.ok(j.outBytes > 20000);
  assert.ok(j.poster && fs.existsSync(j.poster));
  assert.equal(s.outputOf(added.id), j.out);
  // The words are really in the picture: the frame while "there" is sung is brighter than a frame with no words on screen.
  const lum = (t) => { const f = path.join(root, 'f' + t + '.gray'); execFileSync(ffmpeg, ['-v', 'error', '-y', '-ss', String(t), '-i', j.out, '-frames:v', '1', '-vf', 'crop=900:500:90:240,scale=90:50,format=gray', '-f', 'rawvideo', f]); return [...fs.readFileSync(f)].reduce((a, b) => Math.max(a, b), 0); };
  assert.ok(lum(1.7) > lum(5.7) + 60, `words at 1.7 s (${lum(1.7)}) against none at 5.7 s (${lum(5.7)})`);
  // A second export of the same project gets its own name.
  const second = await s.add(project);
  const j2 = await finished(s, second.id);
  assert.match(path.basename(j2.out), /\) 2\.mp4$/);
  assert.equal(s.remove(second.id).ok, true);
  assert.ok(fs.existsSync(j2.out), 'taking a row off the list leaves the video alone');
  assert.equal(fs.readdirSync(root).filter((n) => /^limesauce-lyric-/.test(n)).length, 0, 'no work folder is left behind');
});

test('the preview: the owner\'s own words in the picked template, moving, with sound, in the picked shape', { skip: !HAVE }, async () => {
  const s = make({ tag: '-preview' });
  const o = await s.open(song);
  const project = { ...o.project, titleCard: false, lines: [{ words: HEARD.slice(0, 2) }, { words: HEARD.slice(2) }] };
  const facts = (f) => JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_type,width,height:format=duration', '-of', 'json', f], { encoding: 'utf8' }));
  for (const [aspect, ratio] of [['9:16', 9 / 16], ['1:1', 1], ['16:9', 16 / 9]]) {
    const r = await s.preview({ ...project, aspect });
    assert.equal(r.ok, true, r.error);
    const f = facts(r.file), v = f.streams.find((x) => x.codec_type === 'video');
    assert.ok(Math.abs(v.width / v.height - ratio) < 0.02, `${aspect}: ${v.width}x${v.height}`);
    assert.ok(f.streams.some((x) => x.codec_type === 'audio'), 'the song plays with it');
    assert.ok(Math.abs(Number(f.format.duration) - (r.end - r.start)) < 0.25);
  }
  const a = await s.preview(project), again = await s.preview(project), other = await s.preview({ ...project, template: 'slam' });
  assert.equal(a.file, again.file, 'the same question is answered from the kept clip');
  assert.notEqual(a.file, other.file);
  // The newest question wins.
  const [x, y] = await Promise.all([s.preview({ ...project, template: 'neon' }), s.preview({ ...project, template: 'chalk' })]);
  assert.equal(x.superseded, true); assert.equal(y.ok, true, y.error);
  assert.match((await s.preview({ ...project, lines: [] })).error, /no words/i);
});

test('a video with no words: a title card over the sound picture; a missing title is refused', { skip: !HAVE }, async () => {
  const s = make({ tag: '-inst' });
  const o = await s.open(song);
  const project = { ...o.project, mode: 'instrumental', title: 'Tone', visual: 'wave', aspect: '16:9' };
  assert.match((await s.add({ ...project, title: '' })).error, /title/);
  const j = await finished(s, (await s.add(project)).id);
  assert.equal(j.status, 'done', j.error);
  assert.equal(j.styleLabel, 'No words');
  assert.equal(j.width, 1920); assert.equal(j.height, 1080);
});

test('cancel stops the run and leaves no file; what cannot be made is refused before it starts', { skip: !HAVE }, async () => {
  const s = make({ tag: '-cancel' });
  const o = await s.open(song);
  const project = { ...o.project, title: 'Cancel me', lines: [{ words: HEARD }] };
  assert.match((await s.add({ ...project, lines: [] })).error, /no words yet/);
  assert.match((await s.add({ ...project, background: { kind: 'image', file: path.join(root, 'gone.png') } })).error, /background file/);
  const added = await s.add(project);
  const done = finished(s, added.id);
  assert.equal(s.cancel(added.id).ok, true);
  const j = await done;
  assert.equal(j.status, 'cancelled');
  assert.ok(!j.out || !fs.existsSync(j.out));
  assert.equal(s.cancel(added.id).ok, false);
  assert.equal(s.retry(added.id).ok, true);
  assert.equal((await finished(s, added.id)).status, 'done');
});

test('the page gets the templates, shapes and the fonts that are really on this PC', { skip: !HAVE }, async () => {
  const st = make().status();
  assert.equal(st.available, true);
  assert.equal(st.canListen, true);
  assert.equal(st.templates.length, 24);
  assert.ok(st.templates.every((t) => st.groups.includes(t.group) && t.name && t.preview && fs.existsSync(t.preview)), 'every template has a real moving preview');
  assert.deepEqual(st.aspects.map((x) => x.id), ['9:16', '4:5', '1:1', '16:9']);
  assert.ok(st.fonts.length >= 1 && st.fonts.every((f) => f.family && (f.file === null || fs.existsSync(f.file))));
  assert.ok(st.templates.some((t) => t.id === st.defaults.template));
  const none = createLyricStudio({ ffmpeg: path.join(root, 'no-ffmpeg.exe'), outDir: root, dataDir: path.join(root, 'd0') });
  assert.equal(none.status().available, false);
  assert.match((await none.open(song)).error, /helper is not on this PC yet\. Press Get helpers/);
});

test('songs are remembered in the data folder, and the ones the older page kept beside the app are still found', { skip: !HAVE }, async () => {
  const other = path.join(root, 'elsewhere'); fs.mkdirSync(other, { recursive: true });
  const olds = [1, 2].map((n) => { const f = path.join(other, 'old ' + n + '.wav'); fs.copyFileSync(song, f); return f; });
  const dataDir = path.join(root, 'data-songs'), oldSongsFile = path.join(other, 'lyrics-tracks.json');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(oldSongsFile, JSON.stringify({ tracks: [olds[0], path.join(other, 'gone.wav')] }));
  const before = fs.readFileSync(oldSongsFile, 'utf8');
  // A finished reel of the older page: its video stays on the list, its song is offered.
  const reel = path.join(other, 'reel.mp4'); fs.writeFileSync(reel, Buffer.alloc(3000, 1));
  fs.writeFileSync(path.join(dataDir, 'lyrics-renders.json'), JSON.stringify([{ id: 'r1', out: reel, track: olds[1], name: 'My reel', at: '2026-12-01T10:00:00Z' }, { id: 'r2', out: path.join(other, 'gone.mp4') }]));
  const s = make({ dataDir, oldSongsFile, songDirs: [] });
  const files = () => s.songList().songs.map((x) => x.file);
  assert.deepEqual(files().sort(), [...olds].sort());
  await s.open(song);
  assert.equal(files()[0], song, 'the song opened last comes first');
  assert.ok(JSON.parse(fs.readFileSync(path.join(dataDir, 'lyric-songs.json'), 'utf8')).songs.some((x) => x.file === song));
  assert.equal(fs.readFileSync(oldSongsFile, 'utf8'), before, 'nothing is written beside the app');
  const row = s.status().jobs.filter((j) => j.old);
  assert.equal(row.length, 1); assert.equal(row[0].status, 'done'); assert.equal(s.outputOf(row[0].id), reel);
  assert.equal(s.remove(row[0].id).ok, true);
  assert.equal(s.status().jobs.filter((j) => j.old).length, 0);
  assert.ok(fs.existsSync(reel), 'the video itself is never deleted');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'lyrics-renders.json'), 'utf8')).length, 2, 'and the older list is left as it was');
});

// ---------------------------------------------------------------- found in review

test('found in review: a JPEG picture behind the words still gives a file in the usual colour range', { skip: !HAVE }, async () => {
  const s = make({ tag: '-range' });
  const jpg = path.join(root, 'full-range.jpg');
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1600x900', '-frames:v', '1', jpg]);
  const o = await s.open(song);
  const j = await finished(s, (await s.add({ ...o.project, title: 'Range', lines: [{ words: HEARD }], aspect: '1:1', background: { kind: 'image', file: jpg, dim: 0.3 } })).id);
  assert.equal(j.status, 'done', j.error);
  assert.equal(j.frames, 180, 'the one picture is held for every frame of the video');
  const v = execFileSync(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=pix_fmt,color_range', '-of', 'csv=p=0', j.out], { encoding: 'utf8' }).trim();
  assert.equal(v, 'yuv420p,tv');
});

test('found in review: a background that stopped being a picture fails in plain words instead of hanging', { skip: !HAVE }, async () => {
  const s = make({ tag: '-fake' });
  const bg = path.join(root, 'swap.png');
  fs.copyFileSync(pic, bg);
  const o = await s.open(song);
  const project = { ...o.project, title: 'Swap', lines: [{ words: HEARD }], background: { kind: 'image', file: bg, dim: 0.3 } };
  // The file is fine when the video is queued and is not a picture any more when its turn comes.
  const first = await s.add({ ...project, title: 'First' });
  const second = await s.add(project);
  fs.writeFileSync(bg, 'this is not a picture');
  await finished(s, first.id);
  const j = await finished(s, second.id);
  assert.equal(j.status, 'failed');
  assert.match(j.error, /background file could not be read/);
  assert.ok(!j.out || !fs.existsSync(j.out));
});

test('found in review: a run that says nothing for too long is ended and the list moves on', { skip: !HAVE }, async () => {
  const { spawn } = require('node:child_process');
  const silent = (_bin, _args, opts) => spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], opts);
  const s = make({ tag: '-stall', spawnFn: silent, stallMs: 400 });
  const o = await s.open(song);
  const t0 = Date.now();
  const j = await finished(s, (await s.add({ ...o.project, title: 'Stuck', lines: [{ words: HEARD }] })).id);
  assert.equal(j.status, 'failed');
  assert.match(j.error, /stopped moving/);
  assert.ok(Date.now() - t0 < 10000);
  assert.equal(fs.readdirSync(root).filter((n) => /^limesauce-lyric-/.test(n)).length, 0, 'no work folder is left behind');
});

test('starting a video does not throw away the preview that is being drawn, and a Russian song gets a font with its letters', { skip: !HAVE }, async () => {
  const s = make({ tag: '-both', outDir: path.join(root, 'out-both') });
  const o = await s.open(song);
  const project = { ...o.project, titleCard: false, template: 'word-box', lines: [{ words: ['\u043B\u044E\u0431\u043B\u044E', '\u0442\u0435\u0431\u044F'].map((w, i) => ({ w, s: 1 + i, e: 1.8 + i })) }] };
  const drawing = s.preview(project), added = await s.add(project), done = finished(s, added.id);
  const clip = await drawing;
  assert.equal(clip.ok, true, 'the page would wait for this preview for ever: ' + JSON.stringify(clip));
  assert.equal((await done).status, 'done');
});

test('when the parts cannot be made side by side, the video is still made in one go', { skip: !HAVE }, async () => {
  const { spawn } = require('node:child_process');
  let parts = 0;
  const noParts = (bin, args, opts) => (/^part\d+\.mp4$/.test(args[args.length - 1]) ? (parts++, spawn(process.execPath, ['-e', 'console.error("Cannot allocate memory"); process.exit(1)'], opts)) : spawn(bin, args, opts));
  const s = make({ tag: '-parts', outDir: path.join(root, 'out-parts'), spawnFn: noParts, load: { cores: 32, freeMB: 30000 } });
  const o = await s.open(song);
  const j = await finished(s, (await s.add({ ...o.project, title: 'One go', lines: [{ words: HEARD }] })).id);
  assert.equal(j.status, 'done', j.error);
  assert.ok(parts > 1, 'the parts were tried first');
  assert.ok(fs.statSync(j.out).size > 1000);
  const whole = make({ tag: '-parts2', outDir: path.join(root, 'out-parts2'), load: { cores: 32, freeMB: 30000 } });
  await whole.open(song);
  const k = await finished(whole, (await whole.add({ ...o.project, title: 'In parts', lines: [{ words: HEARD }] })).id);
  assert.equal(k.status, 'done', k.error);
  const count = execFileSync(ffprobe, ['-v', 'error', '-count_frames', '-select_streams', 'v', '-show_entries', 'stream=nb_read_frames:format=duration', '-of', 'csv=p=0', k.out], { encoding: 'utf8' }).trim().split(/\s+/);
  assert.equal(Number(count[0]), 180, 'no picture is missing or there twice');
  assert.ok(Math.abs(Number(count[1]) - 6) < 0.05);
});
