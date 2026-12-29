'use strict';
// thumb-service: one owner for thumbnails. Arguments, scoring formula and a real
// ffmpeg score of generated images (no network, no Python needed for these checks).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const t = require('../thumb-service.cjs');

const FF = path.join(os.homedir(), 'AppData', 'Local', 'hermes', 'tools', 'ffmpeg-9.0.1-win32-x64', 'bin', 'ffmpeg.exe');

test('compositeArgs drops 4K words unless verified and keeps the compositor flags', () => {
  const a = t.compositeArgs({ out: 'o.png', lines: ['JUST RELAX', '4K ULTRA HD', ''], bg: 'b.png', engineDir: 'E', script: 's.py' });
  assert.deepEqual(a, ['s.py', '--out', 'o.png', '--color', '#F3E6C8', '--line', 'JUST RELAX', '--bg', 'b.png', '--engine-dir', 'E']);
  assert.ok(t.compositeArgs({ out: 'o', lines: ['4K'], verified4k: true, script: 's' }).includes('4K'));
});

test('scoreFrom: 1 to 3 calm words, contrast and honesty; repeats lose points', () => {
  const good = t.scoreFrom({ rms: 70, words: 'QUIET HOURS', recent: ['JUST RELAX'] });
  assert.equal(good.score, 100);
  const bad = t.scoreFrom({ rms: 15, words: 'JUST RELAX 7+ HOURS 4K ULTRA HD', recent: [] });
  assert.equal(bad.parts.honesty, 0);
  assert.equal(bad.parts.words, 0);
  assert.equal(bad.flags.length, 3);
  const rep = t.scoreFrom({ rms: 70, words: 'Just Relax', recent: ['JUST RELAX'] });
  assert.equal(rep.score, 85);
  assert.match(t.SCORE_FORMULA, /168x94/);
});

test('score measures real contrast at 168x94 with ffmpeg', { skip: !fs.existsSync(FF) }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-'));
  const flat = path.join(dir, 'flat.png'), bars = path.join(dir, 'bars.png');
  execFileSync(FF, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=1280x720', '-frames:v', '1', flat]);
  execFileSync(FF, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720', '-frames:v', '1', bars]);
  const svc = t.createThumbService({ ffmpeg: FF });
  const a = await svc.score(flat, { words: 'QUIET' });
  const b = await svc.score(bars, { words: 'QUIET' });
  assert.equal(a.luma.rms, 0);
  assert.ok(b.luma.rms > 30, 'test pattern has contrast: ' + b.luma.rms);
  assert.ok(b.score > a.score);
  fs.rmSync(dir, { recursive: true, force: true });
});
