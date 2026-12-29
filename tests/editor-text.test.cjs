'use strict';
// Editor text track (issue e / Phase 4 preview): the monitor's exact frame and the export's text pass draw
// with the same drawtext chain; text survives a save; a removed item is gone from the next frame. The last
// test runs real ffmpeg on the demo clip (no GPU).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const E = require('../editor-core.cjs');

const FF = path.join(require('../paths.cjs').FFMPEG_DIR || '', 'ffmpeg.exe');
const FONT = path.join(os.homedir(), 'agent-apps', 'openshorts', 'fonts', 'Montserrat-ExtraBold.ttf');
const DEMO = path.join(__dirname, '..', 'assets', 'style-demo', 'demo_9x16.mp4');

const proj = (texts) => ({ width: 1080, height: 1920, fps: 30, clips: [{ source: DEMO, inSec: 0, outSec: 7, id: 'a', label: 'a' }], texts: E.cleanTexts(texts) });

test('cleanTexts keeps only valid items and clamps the rest', () => {
  const t = E.cleanTexts([{ text: 'Hi', startSec: 1, endSec: 3, color: 'red', size: 9 }, { text: ' ', startSec: 0, endSec: 2 }, { text: 'x', startSec: 3, endSec: 2 }]);
  assert.equal(t.length, 1);
  assert.equal(t[0].color, '#ffffff'); assert.equal(t[0].size, 0.3); assert.equal(t[0].y, 0.82);
});

test('export text pass and monitor frame use the same drawtext chain (only the time offset differs)', () => {
  const p = proj([{ text: '100% real: it\'s live', startSec: 1, endSec: 4, box: true }]);
  const plan = E.buildExportPlan(p, { outPath: 'C:/o/out.mp4', tmpDir: 'C:/o/tmp', fontFile: FONT });
  assert.ok(plan.textPass, 'a project with text gets a text pass');
  assert.match(plan.concatArgs[plan.concatArgs.length - 1], /joined\.mp4$/);
  const exportVf = plan.textPass.args[plan.textPass.args.indexOf('-vf') + 1];
  const frame = E.frameArgs(p, 2, { fontFile: FONT, textFiles: plan.textPass.files.map(f => f.path) });
  const frameVf = frame[frame.indexOf('-vf') + 1];
  assert.ok(frameVf.startsWith(E.segmentVf(1080, 1920, 30)), 'monitor frame letterboxes like the export segments');
  assert.equal(frameVf.replace('between(t+2,', 'between(t+0,').replace(/,scale=-2:\d+$/, '').slice(E.segmentVf(1080, 1920, 30).length + 1), exportVf);
  assert.match(exportVf, /expansion=none/, 'a % in the text is drawn as typed');
  assert.equal(E.buildExportPlan(proj([]), { outPath: 'o.mp4', tmpDir: 't', fontFile: FONT }).textPass, null, 'no text, no extra encode');
});

test('real frames: the text shows at the playhead and is gone from the next frame once removed', { skip: !(fs.existsSync(FF) && fs.existsSync(FONT) && fs.existsSync(DEMO)) }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edtext-'));
  const tf = path.join(dir, 't.txt'); fs.writeFileSync(tf, 'NAME 100%');
  // raw RGB frames for a pixel diff
  const raw = (p) => {
    const a = E.frameArgs(p, 2, { fontFile: FONT, textFiles: [tf], height: 320 });
    const i = a.indexOf('image2pipe'); a.splice(i - 1, 7, '-f', 'rawvideo', '-pix_fmt', 'gray', '-');
    const r = spawnSync(FF, a, { maxBuffer: 1e8 });
    assert.equal(r.status, 0, String(r.stderr));
    return r.stdout;
  };
  const withText = raw(proj([{ text: 'NAME 100%', startSec: 1, endSec: 4, y: 0.5, size: 0.12, color: '#ffff00' }]));
  const none = raw(proj([]));
  const removed = raw({ ...proj([{ text: 'NAME 100%', startSec: 1, endSec: 4, y: 0.5, size: 0.12 }]), texts: [] });
  const diff = (a, b) => { let d = 0; for (let k = 0; k < a.length; k++) d += Math.abs(a[k] - b[k]); return d / a.length; };
  assert.ok(diff(withText, none) > 2, 'the text changes the frame');
  assert.equal(diff(removed, none), 0, 'after removal the frame is the untouched source');
});
