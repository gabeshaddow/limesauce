'use strict';
// Clip loudness, real run: small generated clips go through the real ffmpeg on the processor. Loud and quiet clips
// must land at the same level, the picture, length and sync must not change, and silence, near silence and a
// clip with no sound must come out as they went in.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const core = require('../clip-core.cjs');

const DIR = require('../paths.cjs').FFMPEG_DIR || '';
const FFMPEG = path.join(DIR, 'ffmpeg.exe'), FFPROBE = path.join(DIR, 'ffprobe.exe');
const HAVE = fs.existsSync(FFMPEG) && fs.existsSync(FFPROBE);
const ff = (args) => { const r = spawnSync(FFMPEG, args, { windowsHide: true, encoding: 'utf8', timeout: 60000, maxBuffer: 1 << 26 }); assert.equal(r.status, 0, r.stderr.slice(-600)); return r; };
const probe = (f) => JSON.parse(spawnSync(FFPROBE, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', f], { windowsHide: true, encoding: 'utf8' }).stdout);
const level = (f) => Number(ff(['-hide_banner', '-nostats', '-i', f, '-af', 'ebur128', '-f', 'null', '-']).stderr.match(/Integrated loudness:\s+I:\s+(-?[\d.]+)/)[1]);
const pictures = (f) => ff(['-v', 'error', '-i', f, '-map', '0:v', '-f', 'framemd5', '-']).stdout;
/** When the first beep starts, in seconds. */
const beepAt = (f) => Number(ff(['-hide_banner', '-nostats', '-i', f, '-af', 'silencedetect=n=-45dB:d=0.3', '-f', 'null', '-']).stderr.match(/silence_end: ([\d.]+)/)[1]);

test('real ffmpeg: clips land at one loudness, with the same picture, length and sync', { skip: !HAVE && 'ffmpeg is not on this PC', timeout: 180000 }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-loud-'));
  try {
    const make = (name, sound) => {
      const file = path.join(root, name + '.mp4');
      ff(['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=9', ...(sound ? ['-f', 'lavfi', '-i', sound] : []), '-t', '9', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-ar', '44100', file]);
      return file;
    };
    /** Export 1 s to 8 s the way clipper.cjs does, and once more without levelling. */
    const cut = (input, hasAudio = true, end = 8) => {
      const plan = core.planExport({ input, probe: { width: 320, height: 180, fps: 30, hasAudio }, start: 1, end, edit: { aspect: '16:9', captions: 'none' }, exportOpts: { encoder: 'software' }, outDir: root, name: path.basename(input) });
      const loud = hasAudio ? core.loudnessChain(ff(core.loudnessArgs(plan)).stderr) : null;
      const out = input.replace('.mp4', '-out.mp4'), plain = input.replace('.mp4', '-plain.mp4');
      ff(core.exportArgs(plan, { loud, output: out })); ff(core.exportArgs(plan, { output: plain }));
      const p = probe(out), q = probe(plain);
      assert.equal(pictures(out), pictures(plain), 'the picture is untouched');
      assert.ok(Math.abs(p.format.duration - q.format.duration) < 0.05, `length ${p.format.duration} and ${q.format.duration}`);
      const a = p.streams.find((s) => s.codec_type === 'audio');
      if (hasAudio) assert.deepEqual([a.sample_rate, a.channels], ['48000', 2]); else assert.equal(a, undefined);
      return { loud, out, plain };
    };
    const beeps = (v) => `aevalsrc='${v}*sin(2*PI*600*t)*gte(mod(t\\,2)\\,1.5)':s=44100:d=9`; // starts at 1.5 s, so 0.5 s into the clip
    const quiet = cut(make('quiet', beeps(0.05))), noisy = cut(make('noisy', beeps(0.9)));
    const [a, b] = [level(quiet.out), level(noisy.out)];
    assert.ok(level(noisy.plain) - level(quiet.plain) > 20, 'they start far apart');
    assert.ok(Math.abs(a - b) < 2 && Math.abs(a + 14) < 2, `levels ${a} and ${b}`);
    for (const c of [quiet, noisy]) assert.ok(Math.abs(beepAt(c.out) - beepAt(c.plain)) < 0.03, 'sound stays in step with the picture');
    const short = cut(make('short', beeps(0.05)), true, 2.5);
    assert.ok(short.loud && level(short.out) > level(short.plain) + 5, 'a clip under three seconds is levelled too');

    const hiss = cut(make('hiss', 'anoisesrc=d=9:a=0.002:r=44100'));
    assert.equal(hiss.loud, null); assert.ok(Math.abs(level(hiss.out) - level(hiss.plain)) < 0.5, 'room noise is not raised');
    assert.equal(cut(make('silent', 'anullsrc=r=44100:cl=stereo')).loud, null);
    cut(make('mute', null), false);
    // Badly clipped sound measures above 0, which ffmpeg does not take as a measured level. The clip must still be made.
    const crushed = cut(make('crushed', "aevalsrc='3*sgn(sin(2*PI*1000*t))|3*sgn(sin(2*PI*1000*t))':s=44100:d=9"));
    assert.ok(level(crushed.plain) > 0 && Math.abs(level(crushed.out) + 14) < 2, `levels ${level(crushed.plain)} and ${level(crushed.out)}`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a very quiet clip is raised by 20 dB at most', () => {
  const said = (i) => JSON.stringify({ input_i: String(i), input_tp: '-20', input_lra: '3', input_thresh: '-55', target_offset: '0' });
  assert.match(core.loudnessChain(said(-45)), /loudnorm=I=-25:/);
  assert.match(core.loudnessChain(said(-24)), /loudnorm=I=-14:/);
  assert.equal(core.loudnessChain(said(-51)), null);
  assert.equal(core.loudnessChain(said('-inf')), null);
  assert.equal(core.loudnessChain('no numbers here'), null);
});
