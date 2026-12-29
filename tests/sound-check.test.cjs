'use strict';
// The sound check tells a real tone from silence and from a file with no sound. Real ffmpeg, no graphics card.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const P = require('../paths.cjs');
const { measure } = require('./sound-check.cjs');
const FFMPEG = path.join(P.FFMPEG_DIR, 'ffmpeg.exe');

test('a tone is audible; silence, a video without sound and a missing file are not', { skip: !fs.existsSync(FFMPEG) && 'ffmpeg is not on this PC' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sound-check-'));
  const make = (name, src, ...args) => { const f = path.join(dir, name); execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', src, ...args, f], { windowsHide: true }); return f; };
  try {
    const tone = await measure(make('tone.wav', 'sine=frequency=440:duration=2', '-af', 'volume=6dB'));
    assert.equal(tone.audible, true); assert.equal(tone.quiet, false); assert.equal(tone.silentSec, 0);
    assert.ok(tone.lufs > -20 && tone.lufs < -10, 'lufs ' + tone.lufs);
    const quiet = await measure(make('silence.wav', 'anullsrc=r=48000:cl=stereo:d=2'));
    assert.equal(quiet.ok, true); assert.equal(quiet.audible, false); assert.equal(quiet.silentSec, 2);
    assert.equal((await measure(make('mute.mp4', 'color=black:s=64x64:d=1', '-c:v', 'mpeg4'))).audible, false);
    assert.equal((await measure(path.join(dir, 'nothing.wav'))).audible, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
