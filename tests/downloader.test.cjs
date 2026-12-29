'use strict';
// Downloader queue (downloader.cjs). No network and no real program: the queue is driven by a stand-in
// for yt-dlp that prints the same lines the real one prints and saves files the same way.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createDownloader } = require('../downloader.cjs');

const REAL = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'dl-info-youtube.json'), 'utf8'));
const URL1 = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ';

/** A stand-in program: the test decides what it prints and when it ends. */
function fakePrograms() {
  const started = [];
  const spawnFn = (exe, args) => {
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.pid = 1000 + started.length;
    const work = args[args.indexOf('-P') + 1];
    Object.assign(p, { exe, args, work, url: args[args.length - 1], print: (s) => p.stdout.emit('data', Buffer.from(s + '\n')), fail: (s, code = 1) => { p.stderr.emit('data', Buffer.from('ERROR: ' + s + '\n')); p.emit('close', code); },
      /** Save a file in the work folder the way yt-dlp does, report it and end. */
      finish: (name = 'Video [id].mp4', bytes = 1234) => { fs.mkdirSync(work, { recursive: true }); const f = path.join(work, name); fs.writeFileSync(f, Buffer.alloc(bytes)); p.print('FILE ' + f); p.emit('close', 0); return f; } });
    started.push(p);
    return p;
  };
  const killFn = (p) => { p.killed = true; setImmediate(() => p.emit('close', 1)); };
  return { started, spawnFn, killFn };
}
function setup(extra = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-'));
  const bin = path.join(tmp, 'yt-dlp.exe'); fs.writeFileSync(bin, '');
  const out = path.join(tmp, 'out'); fs.mkdirSync(out);
  const f = fakePrograms();
  const info = JSON.stringify(REAL);
  const captureFn = async (exe, args) => (args.includes('--version') ? { code: 0, out: '2026.08.19\n', err: '' } : args.includes('--dump-single-json') ? { code: 0, out: info, err: '' } : { code: 0, out: '', err: '' });
  const make = (more = {}) => createDownloader({ bin, galleryBin: path.join(tmp, 'gallery-dl.exe'), outDir: out, dataDir: tmp, spawnFn: f.spawnFn, killFn: f.killFn, captureFn, fetchFn: async () => { throw new Error('no network in tests'); }, ...extra, ...more });
  return { tmp, out, ...f, make, d: make() };
}
const tick = () => new Promise((r) => setImmediate(r));

test('look-up answers with the real card; a download uses the quality that was offered', async () => {
  const { d, started, out } = setup();
  const r = await d.info(URL1);
  assert.ok(r.ok); assert.equal(r.info.channel, 'Blender'); assert.equal(r.info.thumbFile, '', 'no picture is made up when it cannot be fetched');
  assert.equal((await d.info('not a link')).code, 'badlink');
  const a = d.add([{ url: URL1, choiceId: 'v1080', title: 'ignored: the looked-up title wins' }], { subs: { lang: 'en', auto: true }, clip: { start: 10, end: 20 } });
  assert.ok(a.ok); assert.equal(a.added, 1);
  const job = d.list()[0];
  assert.equal(job.title, REAL.title); assert.equal(job.choiceLabel, '1080p'); assert.equal(job.status, 'running'); assert.equal(job.choice, undefined, 'the page never sees format strings');
  const p = started[0];
  assert.equal(p.args[p.args.indexOf('-f') + 1].split('/')[0], '299+140');
  assert.ok(p.args.includes('--download-sections') && !p.args.includes('--write-auto-subs'), 'a part of a video gets no subtitle file: a whole one would be out of step with the part');
  assert.equal(p.work, path.join(out, '.parts', job.id), 'each download works in its own folder');
  assert.equal(d.add([{ url: URL1, choiceId: 'v1080' }], { clip: { start: 10, end: 20 } }).code, 'duplicate', 'the same link at the same quality is not queued twice');
});

test('progress, finish, the file is moved out of the work folder and never over an older file', async () => {
  const { d, started, out } = setup();
  await d.info(URL1);
  fs.writeFileSync(path.join(out, 'Video [id].mp4'), 'an older download');
  d.add([{ url: URL1, choiceId: 'v720' }]);
  const p = started[0];
  const seen = []; d.onChange((jobs) => seen.push(jobs[0].percent));
  p.print('PROG|downloading|85126626|159981757|NA|2000000|40|' + path.join(p.work, 'Video [id].f298.mp4'));
  let j = d.list()[0];
  assert.equal(j.stage, 'Downloading'); assert.equal(j.total, 159981757 + 10271496); assert.equal(Math.round(j.percent), 50); assert.equal(j.speed, 2000000); assert.equal(j.eta, 43);
  p.print('POST|started|Merger');
  assert.equal(d.list()[0].stage, 'Joining picture and sound');
  fs.mkdirSync(p.work, { recursive: true }); fs.writeFileSync(path.join(p.work, 'Video [id].en.srt'), 'subs'); fs.writeFileSync(path.join(p.work, 'Video [id].f140.m4a.part'), 'half');
  p.finish('Video [id].mp4', 4321);
  j = d.list()[0];
  assert.equal(j.status, 'done'); assert.equal(j.bytes, 4321); assert.equal(j.percent, 100);
  assert.equal(j.file, path.join(out, 'Video [id] (2).mp4'));
  assert.equal(fs.readFileSync(path.join(out, 'Video [id].mp4'), 'utf8'), 'an older download', 'the older file is untouched');
  assert.ok(fs.existsSync(path.join(out, 'Video [id].en.srt')), 'the subtitle file comes along');
  assert.ok(!fs.existsSync(path.join(out, '.parts')), 'the work folder is gone');
  assert.equal(d.outputOf(j.id), j.file);
  assert.equal(seen[seen.length - 1], 100, 'the page is told when it ends');
});

test('only so many run at once; pause keeps the saved part, resume and cancel work, cancel cleans up', async () => {
  const { d, started, out } = setup();
  d.setConcurrency(2);
  d.add([{ url: 'https://example.com/a' }, { url: 'https://example.com/b' }, { url: 'https://example.com/c' }]);
  const st = () => Object.fromEntries(d.list().map((j) => [j.url.slice(-1), j.status]));
  assert.deepEqual(st(), { a: 'running', b: 'running', c: 'queued' });
  assert.equal(started[0].args[started[0].args.indexOf('-f') + 1], 'bv*+ba/b', 'a link that was not looked up gets the general best choice');
  const a = d.list().find((j) => j.url.endsWith('/a'));
  fs.mkdirSync(started[0].work, { recursive: true }); fs.writeFileSync(path.join(started[0].work, 'x.mp4.part'), 'half');
  assert.ok(d.pause(a.id).ok); assert.ok(started[0].killed);
  assert.equal(st().a, 'paused');
  started[0].print('PROG|downloading|10|100|NA|5|1|late.mp4');
  assert.equal(d.list().find((j) => j.id === a.id).speed, null, 'late lines from a stopping program change nothing');
  await tick();
  assert.deepEqual(st(), { a: 'paused', b: 'running', c: 'running' }, 'the freed place goes to the next in line');
  assert.ok(fs.existsSync(path.join(started[0].work, 'x.mp4.part')), 'the saved part is kept for Resume');
  assert.ok(d.resume(a.id).ok); assert.equal(st().a, 'queued');
  started[1].finish('b.mp4'); await tick();
  assert.equal(st().a, 'running'); assert.equal(started[3].work, started[0].work, 'resume carries on in the same work folder');
  const c = d.list().find((j) => j.url.endsWith('/c'));
  fs.mkdirSync(started[2].work, { recursive: true }); fs.writeFileSync(path.join(started[2].work, 'c.mp4.part'), 'half');
  assert.ok(d.cancel(c.id).ok); await tick();
  assert.equal(st().c, 'cancelled'); assert.ok(!fs.existsSync(started[2].work), 'cancel removes the half-saved pieces');
  assert.equal(d.remove(a.id).ok, false, 'a running download cannot be removed from the list');
  assert.ok(d.retry(c.id).ok); assert.equal(st().c, 'running');
  assert.equal(d.pause('nope').ok, false);
  assert.ok(fs.existsSync(path.join(out, 'b.mp4')));
});

test('a failure is kept with plain words; the update hint only when updating can help', async () => {
  const { d, started } = setup();
  d.add([{ url: 'https://example.com/a' }, { url: 'https://example.com/b' }]);
  started[0].fail('[youtube] abc: Private video. Sign in if you have been granted access');
  started[1].fail('[youtube] abc: Unable to extract player response; please report this issue');
  const [b, a] = d.list();
  assert.equal(a.status, 'failed'); assert.equal(a.errorCode, 'private'); assert.equal(a.canUpdate, false); assert.match(a.error, /private/);
  assert.equal(b.errorCode, 'outdated'); assert.equal(b.canUpdate, true);
  d.clear();
  assert.equal(d.list().length, 0);
});

test('history survives a restart; what was running comes back paused and nothing starts by itself', async () => {
  const s = setup();
  s.d.add([{ url: 'https://example.com/a' }, { url: 'https://example.com/b' }, { url: 'https://example.com/c' }]);
  s.started[0].finish('a.mp4', 10); await tick();
  s.d.shutdown();
  const before = s.started.length;
  const d2 = s.make();
  const by = Object.fromEntries(d2.list().map((j) => [j.url.slice(-1), j]));
  assert.equal(by.a.status, 'done'); assert.equal(by.a.bytes, 10);
  assert.equal(by.b.status, 'paused'); assert.equal(by.c.status, 'paused'); assert.match(by.b.note, /closed/);
  assert.equal(s.started.length, before, 'nothing was started by the restart');
  assert.equal(d2.status().concurrency, 2);
  assert.ok(d2.resume(by.b.id).ok);
  assert.equal(s.started.length, before + 1, 'Resume is what starts it');
});

test('folder, sign-in browser and how many at once are saved; a folder that is not there is refused', () => {
  const s = setup();
  assert.equal(s.d.setFolder(path.join(s.tmp, 'nope')).ok, false);
  const other = path.join(s.tmp, 'other'); fs.mkdirSync(other);
  assert.equal(s.d.setFolder(other).outDir, other);
  assert.equal(s.d.setCookies('firefox').cookies, 'firefox'); assert.equal(s.d.setCookies('netscape').cookies, '');
  s.d.setCookies('edge'); s.d.setConcurrency(4);
  const st = s.make().status();
  assert.equal(st.outDir, other); assert.equal(st.customFolder, true); assert.equal(st.cookies, 'edge'); assert.equal(st.concurrency, 4);
  assert.equal(s.d.setFolder('').custom, false);
});

test('version and update: the age is worked out, update refuses while something runs', async () => {
  const s = setup();
  const v = await s.d.version();
  assert.equal(v.version, '2026.08.19'); assert.equal(typeof v.days, 'number');
  s.d.add([{ url: 'https://example.com/a' }]);
  assert.equal((await s.d.update()).ok, false);
  s.started[0].finish(); await tick();
  const u = await s.d.update();
  assert.ok(u.ok); assert.equal(u.changed, false); assert.match(u.message, /already the newest/);
});

test('missing programs are said plainly', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-'));
  const d = createDownloader({ bin: path.join(tmp, 'none.exe'), galleryBin: path.join(tmp, 'gdl.exe'), outDir: tmp, dataDir: tmp });
  assert.equal(d.available(), false); assert.equal(d.imagesAvailable(), false);
  assert.equal((await d.info(URL1)).code, 'missing');
  assert.equal(d.add([{ url: URL1 }]).code, 'missing');
  assert.match(d.addImages(['https://imgur.com/a/x']).error, /gallery-dl/);
  assert.equal((await d.version()).ok, false);
});

test('pictures: saved files are counted once, some skipped still counts as done, none found is said', async () => {
  const s = setup();
  fs.writeFileSync(path.join(s.tmp, 'gallery-dl.exe'), '');
  assert.ok(s.d.addImages(['https://www.reddit.com/r/a/1', 'https://www.reddit.com/r/a/2']).ok);
  const [p1, p2] = s.started;
  assert.match(p1.exe, /gallery-dl/);
  const dir = p1.args[p1.args.indexOf('-D') + 1];
  p1.print(path.join(dir, 'a.jpg')); p1.print('# ' + path.join(dir, 'a.jpg')); p1.print(path.join(dir, 'b.jpg'));
  p1.stderr.emit('data', Buffer.from('[reddit][error] HttpError: 404\n')); p1.emit('close', 4);
  p2.emit('close', 0);
  const by = Object.fromEntries(s.d.list().map((j) => [j.url.slice(-1), j]));
  assert.equal(by['1'].status, 'done'); assert.equal(by['1'].count, 2); assert.match(by['1'].note, /skipped/);
  assert.equal(by['2'].status, 'failed'); assert.equal(by['2'].error, 'No pictures were found at that link.');
});

// ---------- found in review ----------

test('subtitles are saved with a whole video', async () => {
  const { d, started } = setup();
  await d.info(URL1);
  assert.ok(d.add([{ url: URL1, choiceId: 'v720' }], { subs: { lang: 'en', auto: true } }).ok);
  assert.ok(started[0].args.includes('--write-auto-subs') && !started[0].args.includes('--download-sections'));
});

test('changing the sign-in after a look-up keeps the title and the quality that was picked', async () => {
  const { d, started } = setup();
  await d.info(URL1);
  d.setCookies('chrome');
  assert.ok(d.add([{ url: URL1, choiceId: 'v720' }]).ok);
  const job = d.list()[0];
  assert.equal(job.title, REAL.title); assert.equal(job.choiceLabel, '720p', 'not quietly swapped for Best quality');
  const a = started[0].args;
  assert.equal(a[a.indexOf('--cookies-from-browser') + 1], 'chrome');
  assert.match(a[a.indexOf('-f') + 1], /height<=720/);
});

test('the program goes missing after the click: plain words, no program path, and Try again waits for it', async () => {
  const { d, tmp, started, killFn } = setup();
  const bin = path.join(tmp, 'yt-dlp.exe');
  await d.info(URL1);
  d.add([{ url: URL1, choiceId: 'v720' }]);
  const id = d.list()[0].id;
  d.pause(id); await tick(); await tick();
  fs.unlinkSync(bin);
  assert.ok(d.resume(id).ok);
  let job = d.list()[0];
  assert.equal(job.status, 'failed'); assert.equal(job.errorCode, 'missing');
  assert.match(job.error, /link helper is not on this PC yet\. Press Get helpers/); assert.doesNotMatch(job.error, /spawn|ENOENT|[A-Z]:\\/);
  assert.equal(started.length, 1, 'nothing was started');
  assert.equal(d.retry(id).code, 'missing');
  // The program is there but cannot be started (the file vanished between the check and the start).
  fs.writeFileSync(bin, '');
  const boom = createDownloader({ bin, outDir: path.join(tmp, 'out'), dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'dl-')), killFn,
    spawnFn: () => { const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); setImmediate(() => p.emit('error', new Error('spawn ' + bin + ' ENOENT'))); return p; } });
  boom.add([{ url: URL1, choiceId: 'best' }]); await tick(); await tick();
  job = boom.list()[0];
  assert.equal(job.errorCode, 'missing'); assert.doesNotMatch(job.error, /spawn|ENOENT/);
});

test('a row saved by an older version (no options) can be carried on without a crash, in its own work folder', async () => {
  const { tmp, out, make, started } = setup();
  fs.writeFileSync(path.join(tmp, 'downloads.json'), JSON.stringify({ jobs: [
    { id: 'dmold1ab2', url: URL1, kind: 'video', platform: 'YouTube', status: 'running', percent: 40, speed: '3.1MiB/s', eta: '00:07', stage: 'Downloading', file: null, error: null, startedAt: 5, finishedAt: null },
    { id: 'dmold2cd3', url: URL1, kind: 'mp3', platform: 'YouTube', status: 'done', percent: 100, speed: '', eta: '', stage: 'Done', file: path.join(out, 'old.mp3'), error: null, startedAt: 4, finishedAt: 6 },
  ] }));
  fs.writeFileSync(path.join(out, 'old.mp3'), 'x');
  const d = make();
  assert.deepEqual(d.list().map((j) => j.status), ['paused', 'done'], 'old rows are all still there');
  assert.equal(d.list()[1].file, path.join(out, 'old.mp3')); assert.equal(d.list()[1].choiceLabel, 'MP3');
  assert.ok(d.resume('dmold1ab2').ok);
  const p = started[0];
  assert.ok(p, 'it started'); assert.equal(p.work, path.join(out, '.parts', 'dmold1ab2'), 'never straight into the folder where older files are');
  p.print('PROG|downloading|500|1000|NA|100|5|' + path.join(p.work, 'a.mp4')); // read the options of a row that had none
  p.finish('Old video [x].mp4', 10); await tick();
  assert.equal(d.list()[0].status, 'done'); assert.ok(fs.existsSync(path.join(out, 'Old video [x].mp4'))); assert.ok(fs.existsSync(path.join(out, 'old.mp3')), 'the older file is untouched');
});

test('a row that leaves the history takes its half-saved pieces with it, never a finished file', async () => {
  const { d, started, out } = setup();
  await d.info(URL1);
  d.add([{ url: URL1, choiceId: 'v720' }]);
  const id = d.list()[0].id, work = started[0].work;
  fs.mkdirSync(work, { recursive: true }); fs.writeFileSync(path.join(work, 'a.mp4.part'), 'half');
  started[0].fail('HTTP Error 401: Unauthorized'); await tick();
  const job = d.list()[0];
  assert.equal(job.errorCode, 'login'); assert.ok(job.wantsSignIn); assert.match(job.error, /under Sign-in/);
  assert.ok(fs.existsSync(path.join(work, 'a.mp4.part')), 'kept for Try again');
  fs.writeFileSync(path.join(out, 'keep.mp4'), 'whole');
  assert.ok(d.remove(id).ok);
  assert.ok(!fs.existsSync(work)); assert.ok(fs.existsSync(path.join(out, 'keep.mp4')));
});

test('Pause all then Resume all at once: a download that is still stopping carries on when it has stopped', async () => {
  const { d, started } = setup();
  d.setConcurrency(2);
  d.add([{ url: 'https://example.com/a' }, { url: 'https://example.com/b' }, { url: 'https://example.com/c' }]);
  const st = () => Object.fromEntries(d.list().map((j) => [j.url.slice(-1), j.status]));
  assert.ok(d.pauseAll().ok);
  assert.deepEqual(st(), { a: 'paused', b: 'paused', c: 'paused' });
  assert.ok(started[0].killed && started[1].killed);
  // The two programs have been told to stop but have not gone yet.
  assert.ok(d.resumeAll().ok);
  const a = d.list().find((j) => j.url.endsWith('/a'));
  assert.equal(a.status, 'paused'); assert.match(a.stage, /Stopping, then it carries on/);
  assert.equal(st().c, 'running', 'the one that had no program starts at once');
  await tick(); await tick();
  const after = st();
  assert.ok(!Object.values(after).includes('paused'), 'nothing is left paused: ' + JSON.stringify(after));
  assert.equal(Object.values(after).filter((x) => x === 'running').length, 2);
  // Pause pressed again while one is stopping wins over the earlier Resume.
  const run = d.list().find((j) => j.status === 'running');
  d.pause(run.id); assert.ok(d.resume(run.id).waiting); d.pause(run.id);
  await tick(); await tick();
  assert.equal(d.list().find((j) => j.id === run.id).status, 'paused');
});

test('a link with no picture of its own gets a real frame of the saved video from the shared thumbnail service', async () => {
  const until = async (fn) => { for (let i = 0; i < 200 && !fn(); i++) await new Promise((r) => setTimeout(r, 5)); };
  // On its own: the tool's own copy of the service runs ffmpeg through capture and keeps the picture in its picture folder.
  const ffDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-ff-')); fs.writeFileSync(path.join(ffDir, 'ffmpeg.exe'), '');
  const grabs = [];
  const s = setup({ ffmpeg: ffDir });
  const d = s.make({ captureFn: async (exe, args) => {
    if (/ffmpeg/.test(exe) && args.includes('-frames:v')) { grabs.push(args); fs.writeFileSync(args.at(-1), 'jpg'); return { code: 0, out: '', err: '' }; }
    return args.includes('--dump-single-json') ? { code: 0, out: JSON.stringify(REAL), err: '' } : { code: 0, out: '', err: '' };
  } });
  await d.info(URL1);
  d.add([{ url: URL1, choiceId: 'v720' }]);
  s.started.at(-1).finish('Clip [id].mp4', 2048);
  await until(() => d.list()[0].thumb);
  const j = d.list()[0];
  assert.ok(j.thumb && fs.existsSync(j.thumb), 'the row shows a real frame');
  assert.equal(path.dirname(j.thumb), path.join(s.tmp, 'dl-thumbs'), 'kept with the other link pictures, so history keeps it');
  assert.equal(grabs.length, 1);
  const at = Number(grabs[0][grabs[0].indexOf('-ss') + 1]);
  assert.ok(Math.abs(at - Math.min(REAL.duration * 0.1, 30)) < 0.01, 'a tenth of the way in, at most 30 s');
  assert.equal(grabs[0][grabs[0].indexOf('-vf') + 1], 'scale=480:-2');
  // In the app: the shared service is asked, with the same options.
  const asked = [];
  const shared = { still: async (file, o) => { asked.push([file, o]); return { ok: true, file: path.join(ffDir, 'shared.jpg') }; } };
  const s2 = setup({ ffmpeg: ffDir, thumbs: shared });
  await s2.d.info(URL1); s2.d.add([{ url: URL1, choiceId: 'v720' }]);
  const f2 = s2.started.at(-1).finish('Other [id].mp4', 2048);
  await until(() => s2.d.list()[0].thumb);
  assert.equal(s2.d.list()[0].thumb, path.join(ffDir, 'shared.jpg'));
  assert.equal(asked.length, 1); assert.equal(asked[0][1].width, 480); assert.equal(asked[0][1].timeoutMs, 30000); assert.ok(f2);
});

test('Try again right after Cancel waits for the old program to close, then starts one new one', async () => {
  const { d, started } = setup();
  d.add([{ url: 'https://example.com/a' }]);
  const row = () => d.list()[0];
  fs.mkdirSync(started[0].work, { recursive: true }); fs.writeFileSync(path.join(started[0].work, 'a.mp4.part'), 'half');
  assert.ok(d.cancel(row().id).ok); assert.ok(d.retry(row().id).ok);
  assert.equal(started.length, 1, 'no second program while the first is still open'); assert.equal(row().status, 'queued');
  await tick();
  assert.equal(started.length, 2); assert.equal(row().status, 'running'); assert.equal(row().error, null);
  assert.ok(!fs.existsSync(path.join(started[0].work, 'a.mp4.part')), 'the old pieces are gone');
  assert.ok(d.cancel(row().id).ok); assert.ok(started[1].killed, 'the new program can still be cancelled');
  await tick(); assert.equal(row().status, 'cancelled');
});
