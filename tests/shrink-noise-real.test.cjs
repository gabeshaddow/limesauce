'use strict';
// File shrinker, real run: moving colour noise is the hardest picture there is to squeeze, and it
// is what pushed a 30 s 1080p clip on "Discord 25 MB" to 29.4 MB. Here a short 1080p noise clip goes
// through the real engine and the real ffmpeg on a size limit, on the processor and on the graphics
// card (when this PC has one), and each finished file must be under its limit and still play.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createFileShrinker } = require('../file-shrinker.cjs');
const core = require('../shrink-core.cjs');

const DIR = require('../paths.cjs').FFMPEG_DIR || '';
const FFMPEG = path.join(DIR, 'ffmpeg.exe'), FFPROBE = path.join(DIR, 'ffprobe.exe');
const HAVE = fs.existsSync(FFMPEG) && fs.existsSync(FFPROBE);

async function shrinkOnce(s, file, opts) {
  const a = await s.add([{ file, opts }]);
  const id = a.added[0];
  for (let i = 0; i < 1200; i++) {
    const j = s.list().find((x) => x.id === id);
    if (j && ['done', 'failed', 'skipped', 'cancelled'].includes(j.status)) return j;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('the shrink did not finish in two minutes');
}

test('real ffmpeg: 1080p moving noise on a size limit lands under the limit, processor and graphics card', { skip: !HAVE && 'ffmpeg is not on this PC', timeout: 300000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shrink-noise-'));
  try {
    const src = path.join(root, 'noise.mp4');
    // 8 s of 1080p30 colour noise with noisy sound, stored nearly lossless (a few hundred MB a minute).
    execFileSync(FFMPEG, ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=1920x1080:r=30,noise=alls=100:allf=t+u', '-f', 'lavfi', '-i', 'anoisesrc=d=8:a=0.3',
      '-t', '8', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '16', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', src], { windowsHide: true, timeout: 120000 });
    const s = createFileShrinker({ ffmpeg: FFMPEG, ffprobe: FFPROBE, outDir: path.join(root, 'out'), dataDir: path.join(root, 'data'), workRoot: root });
    const caps = await s.caps();
    const preset = core.applyPreset('discord-25');
    // 25 MB over 30 s is the same squeeze as about 6.7 MB over 8 s.
    const runs = [['processor', 'software']];
    if (caps.video && caps.video.h264 && caps.video.h264.hardware) runs.push(['graphics card', 'hardware']);
    for (const [name, encoder] of runs) {
      const j = await shrinkOnce(s, src, { ...preset, video: { ...preset.video, targetMB: 6.7, encoder } });
      assert.equal(j.status, 'done', `${name}: ${j.error || j.status}`);
      assert.equal(j.targetBytes, core.targetBytes(6.7));
      assert.ok(j.outBytes <= j.targetBytes, `${name}: ${j.outBytes} bytes is over the ${j.targetBytes} limit after ${j.attempt} tries (${JSON.stringify(j.tries)})`);
      assert.equal(j.underTarget, true);
      assert.equal(fs.statSync(j.out).size, j.outBytes, 'the size shown is the size on disk');
      const probe = JSON.parse(execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', j.out], { windowsHide: true }).toString());
      assert.ok(Math.abs(Number(probe.format.duration) - 8) < 0.2, `${name}: the copy is the whole 8 s`);
      assert.ok(probe.streams.some((x) => x.codec_type === 'video' && x.width > 0) && probe.streams.some((x) => x.codec_type === 'audio'), `${name}: picture and sound are both there`);
    }
    if (s.shutdown) s.shutdown();
  } finally {
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 }); } catch {}
  }
});
