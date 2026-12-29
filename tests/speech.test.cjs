'use strict';
// The word listener (speech.cjs). The JSON below is written the way whisper.cpp v1.9.2 writes it with -ojf and
// -dtw (examples/cli/cli.cpp). The program itself is not on this PC, so a small script stands in for it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const { createSpeech, parseWhisper, whisperProgress, whisperArgs, readLoud, linesOf, asSong } = require('../speech.cjs');

const tok = (text, from, to, dtw = -1, p = 0.9) => ({ text, offsets: { from, to }, id: 1, p, t_dtw: dtw });
const seg = (from, to, tokens) => ({ offsets: { from, to }, text: tokens.map((t) => t.text).filter((t) => !/^\[_/.test(t)).join(''), tokens });
const ANSWER = { result: { language: 'en' }, transcription: [
  seg(0, 2000, [{ text: '[_BEG_]', id: 50364, p: 1, t_dtw: -1 }, tok(' Paper', 0, 600, 60), tok(' lan', 600, 800, 80), tok('terns', 800, 1200, 120), tok(' glow', 1200, 1700, 170), tok('.', 1700, 2000, 180), tok('[_TT_100]', 2000, 2000)]),
  seg(2000, 4000, [tok(' [', 2000, 2100), tok('Music', 2100, 3000), tok(']', 3000, 4000)]),
  seg(4000, 6000, [tok(" Don't", 4000, 4400, 440), tok(' stop', 4400, 6000)]),
] };

function wavFile(dir, seconds, amp = 8000) {
  const n = 16000 * seconds, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(i < n / 2 ? amp : 0, 44 + i * 2);
  const f = path.join(dir, 'in.wav'); fs.writeFileSync(f, b); return f;
}

test('words: pieces are joined, a word starts where the one before it ended, sounds are left out', () => {
  const { words, segments } = parseWhisper(ANSWER, 6);
  assert.deepEqual(words.map((w) => w.w), ['Paper', 'lanterns', 'glow.', "Don't", 'stop']);
  assert.deepEqual(words.map((w) => w.s), [0.35, 0.64, 1.24, 3.7, 4.4], 'from the end of the word before, or the estimate when there is none');
  assert.equal(words[1].e, 1.24); assert.ok(words[2].e <= 2.5, 'a word is not held through the music');
  assert.equal(words[4].e, 6); assert.deepEqual(segments.map((s) => s.text), ['Paper lanterns glow.', "Don't stop"]);
});

test('after a pause a word starts where the sound comes back, and the one before it ends where the sound stopped', () => {
  const fine = Array.from({ length: 600 }, (_, i) => ((i >= 30 && i < 178) || i >= 402 ? -20 : -70)); // talk from 0.30 to 1.78 and from 4.02
  const { words } = parseWhisper(ANSWER, 6, fine);
  assert.deepEqual(words.map((w) => w.s), [0.29, 0.64, 1.24, 4.01, 4.4]);
  assert.equal(words[2].e, 1.81);
  // Music under the talk: nothing is quiet, so the sound is not used.
  assert.equal(parseWhisper(ANSWER, 6, fine.map((d) => Math.max(d, -25))).words[3].s, 3.7);
});

test('a last word that is said to end in the pause after it is put back where the sound stopped', () => {
  // "Hi you." is said from 0.20 to 0.90, then it is quiet until 3.00. The listener says "you" ends at 1.80.
  const j = { transcription: [seg(0, 4000, [tok(' Hi', 0, 400, 40), tok(' you', 400, 900, 180), tok('.', 900, 1000, 200), tok(' Now', 3000, 3400, 340)])] };
  const fine = Array.from({ length: 400 }, (_, i) => ((i >= 20 && i < 90) || i >= 300 ? -20 : -70));
  const { words } = parseWhisper(j, 4, fine);
  assert.deepEqual(words.map((w) => w.s), [0.19, 0.44, 2.99]);
  assert.ok(words[1].e <= 0.95, 'and it does not go on through the pause');
});

test('words never overlap or run backwards, whatever times come back', () => {
  const j = { transcription: [seg(0, 3000, [tok(' a', 0, 500, 90), tok(' b', 500, 900, 40), tok(' c', 900, 1000, 40), tok(' d', 1000, 9000, 4000)])] };
  const { words } = parseWhisper(j, 3);
  for (let i = 0; i < words.length; i++) { assert.ok(words[i].e > words[i].s); assert.ok(words[i].e <= 3); if (i) assert.ok(words[i].s >= words[i - 1].e, `${i}`); }
  assert.deepEqual(parseWhisper(null).words, []); assert.deepEqual(parseWhisper({ transcription: [seg(0, 900, [tok(' (applause)', 0, 900)])] }).words, []);
  assert.deepEqual(parseWhisper({ transcription: [seg(0, 900, [tok('\u4f60', 0, 400), tok('\u597d', 400, 900)])] }).words.map((w) => w.w), ['\u4f60', '\u597d']);
});

test('progress is read from the finished stretches and from its own percent', () => {
  assert.equal(whisperProgress('[00:00:00.000 --> 00:00:30.000]   words', 60), 0.5);
  assert.equal(whisperProgress('whisper_print_progress_callback: progress =  45%', 60), 0.45);
  assert.equal(whisperProgress('something else', 60), null);
  const a = whisperArgs({ model: 'm.bin', wav: 'a.wav', out: 'o', dtw: 'base' });
  assert.ok(a.includes('-nfa'), 'word times need this'); assert.equal(a[a.indexOf('-l') + 1], 'auto'); assert.equal(whisperArgs({ language: '--evil' })[whisperArgs({ language: '--evil' }).indexOf('-l') + 1], 'auto');
});

test('how loud each half second is comes from the wav', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'speech-'));
  const { duration, loud, fine } = await readLoud(wavFile(d, 2));
  assert.equal(duration, 2); assert.equal(fine.length, 200); assert.deepEqual([fine[0], fine[99], fine[100]], [-12.2, -12.2, -90]); assert.deepEqual(loud.db, [-12.2, -12.2, -90, -90]);
});

/** A folder laid out like a fetched word listener, and a spawn that runs a script in place of the program. */
function app({ answer = ANSWER, code = 0, hang = false } = {}) {
  const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'speech-')), 'J\u00f6rg data', 'helpers'), models = path.join(root, 'speech', 'models');
  fs.mkdirSync(models, { recursive: true }); fs.writeFileSync(path.join(models, 'ggml-base.bin'), 'm');
  const seen = [];
  const script = `const a=process.argv;const v=(k)=>a[a.indexOf(k)+1];const fs=require('fs');fs.accessSync(v('-f'));fs.accessSync(v('-m'));${hang ? 'setInterval(()=>{},1000);' : `console.log('[00:00:00.000 --> 00:00:03.000]  Paper lanterns');fs.writeFileSync(v('-of')+'.json',${JSON.stringify(JSON.stringify(answer))});process.exitCode=${code};`}`;
  const spawnFn = (bin, args, o) => { seen.push({ bin, args, cwd: o.cwd }); return /whisper-cli/.test(bin) ? spawn(process.execPath, ['-e', script, '--', ...args], o) : spawn(bin, args, o); };
  const helpers = { root, whisper: () => ({ exe: path.join(root, 'speech', 'engine', 'whisper-cli.exe'), model: { id: 'small', name: 'Small', dtw: 'base', file: path.join(models, 'ggml-base.bin') } }) };
  return { helpers, spawnFn, seen, root };
}

test('the fetched listener: runs from its own folder with plain names, and answers with words, lines and loudness', async () => {
  const a = app(), d = fs.mkdtempSync(path.join(os.tmpdir(), 'speech-')), steps = [];
  const s = createSpeech({ python: path.join(d, 'none.exe'), helpers: a.helpers, spawnFn: a.spawnFn });
  assert.deepEqual(s.status(), { ready: true, from: 'app', engine: 'whisper.cpp' });
  const r = await s.hearWav(wavFile(d, 6), { onProgress: (m) => steps.push(m) });
  assert.equal(r.ok, true, r.error); assert.equal(r.duration, 6); assert.equal(r.words.length, 5); assert.equal(r.loud.db.length, 12); assert.equal(r.info.engine, 'whisper.cpp'); assert.equal(r.info.language, 'en');
  assert.deepEqual(steps.map((x) => x.p), [0.5, 1]); assert.equal(steps[0].words, 2);
  assert.doesNotMatch(a.seen[0].args.join(' '), /J\u00f6rg|:/, 'no user name and no full path reaches the program');
  assert.deepEqual(fs.readdirSync(path.join(a.root, '.work')), [], 'nothing is left behind');
  const song = asSong(r); assert.deepEqual(song.beats, []); assert.equal(Math.max(...song.rms.db), 0); assert.equal(song.words.length, 5);
});

test('the engine already on the PC is used when it is there', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'speech-')), py = path.join(d, 'python.exe'), sc = path.join(d, 't.py'), a = app();
  fs.writeFileSync(py, ''); fs.writeFileSync(sc, '');
  const spawnFn = (bin, args) => { assert.equal(bin, py); fs.writeFileSync(args[args.indexOf('--out') + 1], JSON.stringify({ duration: 6, words: [{ w: 'Hi.', s: 0, e: 1, p: 1 }, { w: 'Bye', s: 1.1, e: 2, p: 1 }], loud: { hop: 0.5, db: [] }, info: { engine: 'whisperx' } })); const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); setImmediate(() => { c.stdout.emit('data', '@@{"p":0.4,"words":1}\n'); c.emit('close', 0); }); return c; };
  const s = createSpeech({ python: py, script: sc, helpers: a.helpers, spawnFn }), steps = [];
  assert.equal(s.from(), 'pc'); const r = await s.hearWav(wavFile(d, 6), { onProgress: (m) => steps.push(m.p) });
  assert.equal(r.info.engine, 'whisperx'); assert.deepEqual(steps, [0.4]); assert.deepEqual(r.segments.map((x) => x.text), ['Hi.', 'Bye']);
});

test('nothing to listen with, a program that fails and a stop each answer in plain words', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'speech-')), wav = wavFile(d, 1);
  const none = createSpeech({}); assert.equal(none.ready(), false); assert.deepEqual((await none.hear(wav)).need, ['speech']);
  let a = app({ code: 3 }); let r = await createSpeech({ helpers: a.helpers, spawnFn: a.spawnFn }).hearWav(wav); assert.equal(r.ok, false); assert.doesNotMatch(r.error, /ENOENT|whisper|exit/i);
  a = app({ hang: true }); const c = new AbortController(); setTimeout(() => c.abort(), 300);
  r = await createSpeech({ helpers: a.helpers, spawnFn: a.spawnFn }).hearWav(wav, { signal: c.signal }); assert.equal(r.cancelled, true);
  r = await createSpeech({ helpers: a.helpers }).hear(wav); assert.deepEqual(r.need, ['ffmpeg']);
  assert.deepEqual(linesOf([]), []);
});
