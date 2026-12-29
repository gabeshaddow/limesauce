'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createAudioTools, buildArgs } = require('../audio-tools.cjs');

test('buildArgs: convert drops video, trim seeks a range', () => {
  assert.deepEqual(buildArgs('convert', 'a.wav', 'b.mp3', { format: 'mp3' }), ['-y', '-i', 'a.wav', '-vn', '-c:a', 'libmp3lame', '-q:a', '2', 'b.mp3']);
  const t = buildArgs('trim', 'a.wav', 'b.wav', { format: 'wav', start: 2, end: 5.5 });
  assert.deepEqual(t.slice(0, 5), ['-y', '-ss', '2', '-to', '5.5']);
  assert.throws(() => buildArgs('trim', 'a', 'b', { start: 5, end: 2 }), /after the start/);
});

test('run: refuses missing files and lands output through the runner', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'at-'));
  const src = path.join(d, 'song.wav'); fs.writeFileSync(src, 'x');
  const ff = path.join(d, 'ffmpeg.exe'); fs.writeFileSync(ff, 'x');
  const added = [];
  const t = createAudioTools({ ffmpeg: ff, outDir: path.join(d, 'out'), assets: { add: (f) => { added.push(f); return { id: 'a1' }; } }, run: async (bin, args) => { fs.writeFileSync(args[args.length - 1], 'mp3'); return { code: 0 }; } });
  assert.equal((await t.run('convert', path.join(d, 'nope.wav'))).ok, false);
  const r = await t.run('convert', src, { format: 'flac' });
  assert.equal(r.ok, true); assert.match(r.file, /\.flac$/); assert.equal(r.assetId, 'a1'); assert.equal(added.length, 1);
});
