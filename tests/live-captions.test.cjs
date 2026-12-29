'use strict';
// Live captions: the caption track as data, the same ASS as the engine, caption-only re-burn with versions,
// Cancel and Undo, security roots, and the IPC gate. Includes a real tiny ffmpeg burn.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const lc = require('../live-captions.cjs');
const { planEdit } = require('../viral-engine.cjs');
const { run } = require('../clips-post.cjs');

const STYLES = path.join(__dirname, '..', 'config', 'viral-styles');
const FF = require('../paths.cjs').FFMPEG_DIR || '';
const ffmpeg = path.join(FF, 'ffmpeg.exe');
const FONTS = path.join(__dirname, '..', 'config', 'lyrics-fonts'); // the fonts the app ships
const tmp = () => fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'live-cap-'));

const RAW = [
  ['So', 0.8, 1.0], ['yeah', 1.05, 1.3], ['I', 1.35, 1.45], ['was', 1.5, 1.7], ['there.', 1.75, 2.1],
  ['um', 3.3, 3.6], ['I', 3.65, 3.75], ['made', 3.8, 4.0], ['$700K', 4.05, 4.6], ['this', 4.65, 4.8], ['year!', 4.85, 5.3],
  ['Nobody', 5.6, 6.0], ['tells', 6.05, 6.3], ['you', 6.35, 6.5], ['this', 6.55, 6.8], ['shit.', 6.85, 7.4],
  ['Money', 7.6, 7.9], ['moves', 7.95, 8.3], ['fast', 8.35, 8.7], ['when', 8.75, 8.9], ['you', 8.95, 9.1], ['listen.', 9.15, 9.6],
].map(([w, s, e]) => ({ w, s, e }));
const analysis = { duration: 10, words: RAW, faces: [], beats: [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5] };

test('every built-in style: the track rebuilds exactly the ASS the engine burns', () => {
  const files = fs.readdirSync(STYLES).filter(n => n.endsWith('.json') && n !== 'metrics.json');
  assert.ok(files.length >= 6);
  for (const n of files) {
    const st = JSON.parse(fs.readFileSync(path.join(STYLES, n), 'utf8'));
    for (const platform of ['all', 'tiktok']) {
      for (const passes of [{}, { captions: true }, { captions: false }]) {
        const plan = planEdit(analysis, st, { passes, platform });
        assert.ok(plan.captionTrack, 'track for ' + n);
        assert.strictEqual(lc.assFor(plan.captionTrack), plan.ass, `${n} ${platform} ${JSON.stringify(passes)}`);
        // the track survives a JSON round trip (that is how it reaches the renderer and comes back)
        assert.strictEqual(lc.assFor(JSON.parse(JSON.stringify(plan.captionTrack))), plan.ass);
      }
    }
  }
});

test('edits: word text, emphasis, mask, split and merge, style all show up in the ASS', () => {
  const st = JSON.parse(fs.readFileSync(path.join(STYLES, 'podcast-clip.json'), 'utf8'));
  const plan = planEdit(analysis, st, { passes: { hook: false } });
  const t = JSON.parse(JSON.stringify(plan.captionTrack));
  const i = t.words.findIndex(w => /made/i.test(w.w));
  t.words[i].w = 'earned';
  const base = lc.assFor(plan.captionTrack);
  let ass = lc.assFor(t);
  assert.match(ass, /EARNED/); assert.doesNotMatch(ass, /MADE/);
  // emphasis on: colour + scale tag around the word
  t.words[i].emph = true;
  ass = lc.assFor(t);
  assert.match(ass, /\\fscx115\\fscy115}EARNED/);
  // profanity: masked by default, unmasked by hand, any word masked by hand
  const p = t.words.findIndex(w => /shit/i.test(w.w));
  assert.match(lc.assFor(t), /S\*\*\*/);
  t.words[p].mask = false; assert.match(lc.assFor(t), /SHIT/);
  t.words[i].mask = true; assert.match(lc.assFor(t), /E\*\*\*\*\*/);
  // split a line: one more caption line start
  const n0 = t.lineStarts.length;
  t.lineStarts.push(i);
  const u = lc.normalizeTrack(t);
  assert.ok(u.lineStarts.length === n0 + 1 || t.lineStarts.filter(x => x === i).length > 1);
  // merge everything into one line: one karaoke event per word, each showing every word
  const one = { ...u, lineStarts: [0] };
  const lines = lc.assFor(one).split('\n').filter(l => { const p = l.split(','); return l.startsWith('Dialogue:') && p[3] === 'Cap'; });
  assert.strictEqual(lines.length, u.words.length);
  // style: colours, size, case, animation, position
  u.words[i].mask = null;
  const s2 = { ...u, captions: { ...u.captions, color: '#00FF00', size: 0.07, uppercase: false, style: 'phrase', positionPct: 40 } };
  const a2 = lc.assFor(s2);
  assert.match(a2, /Style: Cap,Montserrat ExtraBold,134,&H0000FF00/);
  assert.match(a2, /earned/);
  assert.notStrictEqual(a2, base);
  // diff in plain words
  assert.deepStrictEqual(lc.diffTracks(plan.captionTrack, s2).slice(0, 3), ['1 word fixed', '1 emphasis change', '1 mask change']);
});

test('normalizeTrack clamps renderer input and refuses broken tracks', () => {
  assert.throws(() => lc.normalizeTrack(null));
  assert.throws(() => lc.normalizeTrack({ words: [{ w: 'b', s: 2, e: 3 }, { w: 'a', s: 1, e: 1.5 }], duration: 5 }), /order/);
  const t = lc.normalizeTrack({ duration: 5, words: [{ w: 'hi\nthere', s: -1, e: 99 }, { w: '   ', orig: 'yo', s: 1, e: 0.5 }], lineStarts: [3, 'x', 1], captions: { color: 'red', highlight: '#ABCDEF', size: 9, style: 'evil', font: 'Anton"; rm' } });
  assert.strictEqual(t.words[0].w, 'hi there');
  assert.strictEqual(t.words[0].s, 0); assert.strictEqual(t.words[0].e, 6);
  assert.strictEqual(t.words[1].w, 'yo', 'blank text falls back to the original word');
  assert.ok(t.words[1].e > t.words[1].s);
  assert.deepStrictEqual(t.lineStarts, [0, 1]);
  assert.strictEqual(t.captions.color, undefined); assert.strictEqual(t.captions.highlight, '#ABCDEF');
  assert.strictEqual(t.captions.size, 0.12); assert.strictEqual(t.captions.style, 'pop'); assert.strictEqual(t.captions.font, 'Anton rm');
});

function fakeSpawn() {
  const kids = [];
  const fn = () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => { c.killed = true; setTimeout(() => c.emit('close', 255), 5); }; kids.push(c); return c; };
  fn.kids = kids;
  return fn;
}

test('security roots, no sidecar, Cancel kills the burn and keeps the old file', async () => {
  const root = tmp();
  const video = path.join(root, 'clip.mp4');
  fs.writeFileSync(video, 'old');
  const sp = fakeSpawn();
  const svc = lc.createLiveCaptions({ ffmpeg: 'ffmpeg', fontsDir: FONTS, roots: [root], spawnImpl: sp });
  assert.match(svc.open(path.join(os.homedir(), 'x.mp4')).error, /outside/);
  const none = svc.open(video);
  assert.strictEqual(none.needsRerun, true); assert.match(none.error, /Re-run style once to enable live captions/);
  const nocap = path.join(root, 'nc.mp4'); fs.writeFileSync(nocap, 'n');
  const track = lc.makeTrack({ words: RAW.slice(0, 5), C: { style: 'pop' }, duration: 3 });
  lc.writeSidecar(video, { nocap, track });
  assert.strictEqual(svc.open(video).ok, true);
  const r = svc.save(video, { ...track, words: track.words.map((w, i) => (i ? w : { ...w, w: 'Hey' })) });
  assert.strictEqual(r.ok, true); assert.deepStrictEqual(r.changes, ['1 word fixed']);
  assert.match(svc.save(video, track).error, /already being saved/);
  await new Promise(res => setTimeout(res, 20));
  assert.strictEqual(svc.listJobs()[0].state, 'running');
  sp.kids[0].stdout.emit('data', 'out_time_us=1500000\n');
  assert.ok(svc.listJobs()[0].progress >= 0.49);
  assert.strictEqual(svc.cancel(r.jobId).state, 'cancelled');
  await svc.idle();
  assert.ok(sp.kids[0].killed);
  assert.strictEqual(fs.readFileSync(video, 'utf8'), 'old', 'the old video is untouched');
  assert.strictEqual(lc.readSidecar(video).track.words[0].w, 'So', 'the saved track is untouched');
  assert.ok(!fs.readdirSync(path.join(root, '.live-captions')).some(n => /burn-/.test(n)), 'no leftovers');
});

test('real ffmpeg: save re-burns only the captions, keeps the previous version, Undo restores it', { skip: !fs.existsSync(ffmpeg) && 'no ffmpeg here' }, async () => {
  const root = path.join(tmp(), "Don't stop"); // a clip folder is named after its video, apostrophe and all
  const video = path.join(root, 'clip.mp4');
  const nocap = path.join(root, '.live-captions', 'clip.nocap.mp4');
  fs.mkdirSync(path.dirname(nocap), { recursive: true });
  let r = await run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x204060:s=270x480:r=30:d=3', '-f', 'lavfi', '-i', 'sine=f=440:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', nocap], { timeoutMs: 60000 });
  assert.strictEqual(r.code, 0, r.err);
  fs.copyFileSync(nocap, video);
  const track = lc.makeTrack({ words: RAW.slice(0, 5), C: { style: 'karaoke', font: 'Anton', size: 0.08 }, W: 270, H: 480, duration: 3 });
  lc.writeSidecar(video, { nocap, track });
  const events = [];
  const svc = lc.createLiveCaptions({ ffmpeg, fontsDir: FONTS, roots: [root], onChange: (l) => events.push(l.map(j => j.state + ':' + j.progress).join()) });
  const edited = { ...track, words: track.words.map((w, i) => (i === 1 ? { ...w, w: 'Yes', emph: true } : w)) };
  const s = svc.save(video, edited);
  assert.ok(s.ok, s.error);
  await svc.idle();
  const j = svc.listJobs()[0];
  assert.strictEqual(j.state, 'done', j.error);
  assert.ok(events.some(e => e.startsWith('running')));
  const doc = lc.readSidecar(video);
  assert.strictEqual(doc.track.words[1].w, 'Yes');
  assert.strictEqual(doc.versions.length, 1);
  assert.ok(fs.existsSync(doc.versions[0].file));
  // burned output differs from the captionless copy, audio stream copied, same length
  const probe = await run(path.join(FF, 'ffprobe.exe'), ['-v', 'error', '-show_streams', '-of', 'json', video], { timeoutMs: 30000 });
  const streams = JSON.parse(probe.out).streams;
  assert.ok(streams.some(x => x.codec_type === 'audio' && x.codec_name === 'aac'));
  assert.ok(streams.some(x => x.codec_type === 'video' && x.width === 270 && x.height === 480));
  assert.notStrictEqual(fs.statSync(video).size, fs.statSync(nocap).size);
  const opened = svc.open(video);
  assert.strictEqual(opened.versions.length, 1);
  assert.deepStrictEqual(opened.versions[0].changes, ['1 word fixed', '1 emphasis change']);
  const u = svc.undo(video);
  assert.strictEqual(u.ok, true);
  assert.strictEqual(u.track.words[1].w, 'yeah');
  assert.strictEqual(fs.statSync(video).size, fs.statSync(nocap).size, 'the first file is back');
  assert.match(svc.undo(video).error, /no earlier version/);
});

test('IPC: every live captions channel is gated by the lock', async () => {
  const handlers = new Map();
  const svc = lc.createLiveCaptions({ ffmpeg: 'ffmpeg', fontsDir: FONTS, roots: [tmp()] });
  let locked = true;
  lc.registerLiveCaptionsIpc({ ipcMain: { handle: (n, f) => handlers.set(n, f) }, getWin: () => null, isLocked: () => locked, lockedReply: () => ({ ok: false, locked: true }), liveCaptions: svc });
  const names = ['open', 'status', 'ass', 'save', 'cancel', 'undo', 'jobs', 'fonts', 'backfill'].map(n => 'cc:captions:' + n);
  for (const n of names) { assert.ok(handlers.has(n), n); assert.deepStrictEqual(await handlers.get(n)({}, 'x'), { ok: false, locked: true }); }
  locked = false;
  const f = await handlers.get('cc:captions:fonts')({});
  assert.ok(f.fonts.some(x => x.family === 'Montserrat ExtraBold'));
  assert.ok(f.fonts.some(x => x.family === 'Anton'));
  const a = await handlers.get('cc:captions:ass')({}, lc.makeTrack({ words: RAW.slice(0, 3), duration: 3 }));
  assert.match(a.ass, /^\[Script Info\]/);
  assert.match((await handlers.get('cc:captions:backfill')({}, 'x.mp4')).error, /Re-run style once/);
});

test('saved local-model marks survive JSON (backfill rebuilds the same plan) and samePlan spots a different edit', () => {
  const { storeLlm, reviveLlm, summary, samePlan } = require('../viral-engine.cjs');
  const st = JSON.parse(fs.readFileSync(path.join(STYLES, 'hormozi-education.json'), 'utf8'));
  const llm = { hookScores: null, emphasisWords: new Set(['tells', 'listen']) };
  const a = planEdit(analysis, st, { llm });
  const b = planEdit(analysis, st, { llm: reviveLlm(JSON.parse(JSON.stringify(storeLlm(llm)))) });
  assert.strictEqual(b.ass, a.ass);
  assert.ok(samePlan(summary(a), JSON.parse(JSON.stringify(summary(b)))));
  const c = planEdit(analysis, st, { llm: {} });
  assert.ok(!samePlan(summary(a), summary(c)) || a.ass === c.ass, 'different marks show up as a different plan');
  assert.strictEqual(reviveLlm({ emphasisWords: {} }).emphasisWords, null, 'old sidecars with a lost Set are not trusted');
});
