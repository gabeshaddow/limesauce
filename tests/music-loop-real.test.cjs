// Perfect loop on REAL audio files, start to finish through the real cc:loop:perfect handler.
// Run: node --test tests/music-loop-real.test.cjs
// The song is generated here and encoded with the app's own ffmpeg. No stand-ins for the loop code.
// The two "no tag" beat finder tests need the app's Python and are skipped on a PC without it.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const P = require('../paths.cjs');
const M = require('../music-barloop.cjs');
const { registerLoopIpc } = require('../loop-ipc.cjs');

const FFMPEG = path.join(P.FFMPEG_DIR, 'ffmpeg.exe');
const PY = path.join(P.AGENT_APPS, 'viral-edit', '.venv', 'Scripts', 'python.exe');
const noTools = fs.existsSync(FFMPEG) ? false : 'ffmpeg is not on this PC';
const noPython = noTools || (fs.existsSync(PY) ? false : 'the beat finder is not on this PC');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'music-loop-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const SR = 44100, BPM = 80;
// 32 s at 80 BPM in stereo: a drum hit on every beat (the first of the bar harder), a chord that
// changes every bar over a 4-bar pattern, and a 0.4 s lead-in, so a loop from 0 would be wrong.
function song() {
  const n = 32 * SR, buf = Buffer.alloc(44 + n * 4), beat = 60 / BPM;
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVEfmt ', 8); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 4, 40);
  const notes = [220, 174.6, 261.6, 196];
  for (let i = 0; i < n; i++) {
    const t = i / SR - 0.4;
    let l = 0, r = 0;
    if (t >= 0) {
      const b = Math.floor(t / beat), into = t - b * beat, f = notes[Math.floor(b / 4) % 4];
      const drum = Math.sin(2 * Math.PI * 70 * into) * Math.exp(-into * 18) * (b % 4 ? 0.4 : 0.7);
      l = drum + 0.12 * Math.sin(2 * Math.PI * f * t); r = drum + 0.12 * Math.sin(2 * Math.PI * f * 1.5 * t);
    }
    buf.writeInt16LE(Math.round(l * 32000), 44 + i * 4); buf.writeInt16LE(Math.round(r * 32000), 46 + i * 4);
  }
  return buf;
}
let wav;
function make(name, tag) {
  if (!wav) { wav = path.join(dir, 'song.wav'); fs.writeFileSync(wav, song()); }
  const f = path.join(dir, name);
  execFileSync(FFMPEG, ['-y', '-v', 'error', '-i', wav, '-metadata', 'title=Test Song', ...(tag ? ['-metadata', 'bpm=' + tag] : []), f]);
  return f;
}
function handler({ python = path.join(dir, 'no-python.exe') } = {}) {
  const h = {};
  registerLoopIpc({ ipcMain: { handle: (c, fn) => { h[c] = fn; } }, dataDir: path.join(dir, 'data'), ffDir: P.FFMPEG_DIR, loopPython: python });
  // exactly what the screen sends
  return (o) => h['cc:loop:perfect']({}, { kind: 'music', ...o });
}
const seconds = (f) => Number(execFileSync(path.join(P.FFMPEG_DIR, 'ffprobe.exe'), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]));

function checkLoop(r, ext) {
  assert.equal(r.ok, true, r.error);
  assert.equal(r.kind, 'music');
  assert.equal(path.extname(r.file), ext);
  assert.ok(fs.existsSync(r.file) && fs.existsSync(r.proof));
  assert.equal(r.plan.bars, 4);
  const off = Math.abs(seconds(r.file) - 960 / r.plan.bpm); // a loop that is off by more than this drifts against a beat
  assert.ok(off < 0.006, 'four bars at 80 BPM are 12 s, got ' + seconds(r.file));
  assert.ok(Math.abs(r.plan.cutOut - r.plan.cutIn - seconds(r.file)) < 0.002, 'the loop points on screen are the ones in the file');
  assert.ok(Math.abs(seconds(r.proof) - 36) < 0.2, 'the proof holds three copies');
  assert.ok(Math.abs(((r.plan.cutIn - 0.4) / 0.75) % 1) < 0.05 || Math.abs(((r.plan.cutIn - 0.4) / 0.75) % 1) > 0.95, 'starts on a beat, got ' + r.plan.cutIn);
  assert.equal(r.verification.pass, true, r.verification.summary);
  assert.ok(r.verification.sectionMatch > 0.9, 'match ' + r.verification.sectionMatch);
}

for (const ext of ['.flac', '.mp3']) {
  test(`${ext} with a bpm tag loops, no beat finder needed`, { skip: noTools, timeout: 60000 }, async () => {
    const file = make('tagged' + ext, BPM);
    const before = fs.readFileSync(file);
    const r = await handler()({ file });
    checkLoop(r, ext);
    assert.equal(r.plan.bpm, 80);
    assert.equal(r.plan.bpmFrom, 'tag');
    assert.deepEqual(fs.readFileSync(file), before, 'the song itself is untouched');
    const again = await handler()({ file });
    assert.notEqual(again.file, r.file, 'a second loop does not write over the first');
  });

  test(`${ext} without a tag takes the tempo from the beat finder`, { skip: noPython, timeout: 180000 }, async () => {
    const r = await handler({ python: PY })({ file: make('plain' + ext) });
    checkLoop(r, ext);
    assert.equal(r.plan.bpmFrom, 'beat');
    assert.ok(Math.abs(r.plan.bpm - 80) < 0.2, 'found ' + r.plan.bpm);
  });

  test(`${ext} without a tag or a beat finder asks for the BPM, and a typed BPM then works`, { skip: noTools, timeout: 60000 }, async () => {
    const file = make('ask' + ext);
    const r = await handler()({ file });
    assert.equal(r.ok, false);
    assert.equal(r.needsBpm, true);
    assert.match(r.error, /beat finder is not on this PC.*Type the BPM/);
    const typed = await handler()({ file, bpm: '80' });
    checkLoop(typed, ext);
    assert.equal(typed.plan.bpmFrom, 'typed');
  });
}

test('a typed BPM wins over a wrong tag; bad numbers get a plain answer', { skip: noTools, timeout: 60000 }, async () => {
  const file = make('wrong.flac', 97), run = handler();
  const r = await run({ file, bpm: 80 });
  assert.equal(r.plan.bpm, 80);
  for (const bpm of ['abc', 0, -5, 1e9, Infinity]) {
    const bad = await run({ file, bpm });
    assert.equal(bad.ok, false);
    assert.match(bad.error, /number from 20 to 400/, String(bpm));
  }
  for (const beatsPerBar of [0, -4, 2.5, 1e9]) assert.match((await run({ file, bpm: 80, beatsPerBar })).error, /whole number from 1 to 16/);
});

test('the song itself can never be the output, and a folder problem leaves nothing half made', { skip: noTools, timeout: 60000 }, async () => {
  const file = make('own.flac', BPM), before = fs.readFileSync(file);
  for (const out of [file, file.toUpperCase(), path.join(dir, 'x', '..', 'own.flac')]) {
    const r = await handler()({ file, out });
    assert.equal(r.ok, false);
    assert.match(r.error, /cannot be saved over the song itself/);
    assert.deepEqual(fs.readFileSync(file), before);
  }
  const r = await handler()({ file, out: path.join(file, 'loop.flac') }); // a "folder" that is really a file
  assert.equal(r.ok, false);
  assert.match(r.error, /could not be saved in/);
  const two = await Promise.all([handler()({ file }), handler()({ file })]);
  assert.ok(two.every((x) => x.ok) && two[0].file !== two[1].file, 'two loops at once get two files');
});

test('a file that already loops keeps its exact length', { skip: noTools, timeout: 60000 }, async () => {
  const file = path.join(dir, 'ready.wav'); // 4 bars at 120 BPM: whole cycles of 110 and 2 Hz
  execFileSync(FFMPEG, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'aevalsrc=0.4*sin(2*PI*110*t)*(0.6+0.4*cos(2*PI*2*t)):s=44100:d=8', file]);
  const r = await handler()({ file, bpm: 120 });
  assert.equal(r.ok, true, r.error);
  assert.ok(Math.abs(seconds(r.file) - 8) < 0.0005, 'got ' + seconds(r.file));
  assert.equal(r.verification.pass, true);
});

test('measuring a clip shorter than a bar is a plain note, not a crash', { skip: noTools, timeout: 60000 }, async () => {
  const file = path.join(dir, 'tiny.wav');
  execFileSync(FFMPEG, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=d=1', file]);
  const h = {};
  registerLoopIpc({ ipcMain: { handle: (c, fn) => { h[c] = fn; } }, dataDir: path.join(dir, 'data'), ffDir: P.FFMPEG_DIR, loopPython: null });
  const r = await h['cc:loop:measure']({}, { file, kind: 'music', bpm: 80 });
  assert.equal(r.plan, null);
  assert.match(r.note, /shorter than one bar/);
});

test('a file with no sound in it is a plain message, not a crash', { skip: noTools, timeout: 60000 }, async () => {
  const f = path.join(dir, 'broken.mp3');
  fs.writeFileSync(f, 'not a song');
  const r = await handler()({ file: f, bpm: 80 });
  assert.equal(r.ok, false);
  assert.ok(r.error);
});

test('no number can make the bar grid run forever', () => {
  for (const bad of [{ beatsPerBar: 0 }, { beatsPerBar: -1 }, { beatsPerBar: NaN }, { bpm: Infinity }, { bpm: NaN }, { bpm: 1e12 }, { duration: Infinity }, { phase: -Infinity }, { phase: NaN }]) {
    assert.throws(() => M.beatGrid({ duration: 10, bpm: 120, ...bad }), undefined, JSON.stringify(bad));
  }
  assert.equal(M.beatGrid({ duration: 10, bpm: 120, beatsPerBar: null }).barInterval, 2);
  assert.equal(M.planBarLoop({ duration: 10, bpm: 120, beatsPerBar: null, barPreference: null }).loopEnd, 8);
  assert.equal(M.planBarLoop({ duration: 10, bpm: 120, zeroCrossings: [0.015, 7.99, 8.014] }).cutOut, 8.014, 'the end is measured from the moved start');
});

test('tempo comes from the beats themselves, and only sane tags count', () => {
  // 100 BPM with one beat missed and frame-sized wobble: the beat finder alone would say 99.38 or 103.36
  const beats = Array.from({ length: 80 }, (_, i) => Math.round((0.31 + i * 0.6) / 0.02322) * 0.02322).filter((_, i) => i !== 33);
  assert.ok(Math.abs(M.tempoFromBeats(beats) - 100) < 0.1, String(M.tempoFromBeats(beats)));
  assert.equal(M.tempoFromBeats([1, 2]), null);
  // a 160 BPM song where the beat finder loses count at every break (seen on a real song: it said 155)
  const slips = []; let t = 0;
  for (let part = 0; part < 6; part++) { for (let i = 0; i < 40; i++) { slips.push(t); t += 0.375; } t += 0.375 * 0.4; }
  assert.ok(Math.abs(M.tempoFromBeats(slips) - 160) < 0.1, String(M.tempoFromBeats(slips)));
  assert.equal(M.tempoFromTags({ bpm: '0', tbpm: '92,5' }), 92.5);
  assert.equal(M.tempoFromTags({ bpm: 'fast' }), null);
});

test('the join check still hears a click in bright music, and does not cry wolf on a clean join', () => {
  const sr = 44100, n = 4410, s = new Float32Array(n);
  for (let i = 0; i < n; i++) s[i] = Math.sin(2 * Math.PI * 2000 * i / sr); // 200 whole cycles
  assert.equal(M.joinCheck3x({ samples: s, sampleRate: sr, loopStart: 0, loopEnd: 0.1 }).ok, true);
  assert.equal(M.joinCheck3x({ samples: s, sampleRate: sr, loopStart: 0, loopEnd: 0.1 - 0.75 / 2000 }).ok, false);
});
