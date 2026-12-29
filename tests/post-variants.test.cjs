'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const V = require('../post-variants.cjs');
const SEED = require('./fixtures/post-accounts-sample.json').accounts;
const { PLATFORMS } = require('../post-platforms.cjs');
const { run } = require('../clips-post.cjs');

const FF = path.join(os.homedir(), 'AppData', 'Local', 'hermes', 'tools', 'ffmpeg-9.0.1-win32-x64', 'bin');
const FONT = path.join(os.homedir(), 'agent-apps', 'openshorts', 'fonts', 'Anton-Regular.ttf');
const acc = (id) => SEED.find(a => a.id === id);
const clip = { id: 'c1', kind: 'clip', w: 1080, h: 1920, duration: 23.3, hasAudio: true, title: 'Tell Them Why You Left Early', hook: 'They left because the van was full', why: 'behind the scenes shot by Sam' };

test('classifyContent picks the content type from metadata', () => {
  assert.equal(V.classifyContent(clip).type, 'behind the scenes');
  assert.equal(V.classifyContent({ kind: 'fireplace', title: 'Cozy Jazz' }).type, 'ambience');
  assert.equal(V.classifyContent({ kind: 'clip', title: 'How to split stems in 30 seconds' }).type, 'education');
  assert.equal(V.classifyContent({ kind: 'image', title: 'Portrait' }).type, 'photo');
});

test('planVersions gives every account and platform its own cut, zoom, hook and frame plan', () => {
  const accounts = [acc('risingdaily'), acc('songdiary'), acc('samrivera')];
  const { versions } = V.planVersions(clip, accounts, { outDir: 'C:/tmp/out' });
  const ids = versions.map(v => v.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes('risingdaily--tiktok') && ids.includes('samrivera--x') && ids.includes('samrivera--linkedin'));
  const vids = versions.filter(v => v.kind === 'video');
  for (const v of vids) {
    const P = PLATFORMS[v.platform];
    assert.deepEqual(v.size, [1080, 1920]);
    assert.ok(v.duration <= P.maxSec && v.duration >= 3, v.id);
    assert.ok(v.start + v.duration <= clip.duration + 0.001, v.id);
    assert.ok(v.hookOverlay && !/\u2014|#/.test(v.hookOverlay.text), v.id);
  }
  // Same platform, different accounts: never the same opening cut and zoom.
  const tiktoks = vids.filter(v => v.platform === 'tiktok');
  assert.ok(tiktoks.length >= 2);
  assert.notDeepEqual([tiktoks[0].start, tiktoks[0].zoom], [tiktoks[1].start, tiktoks[1].zoom]);
  const edits = vids.map(v => v.start + '|' + v.zoom);
  assert.equal(new Set(edits).size, edits.length, 'no two video versions share the same cut and zoom');
  // Hooks differ per platform for one account.
  const hooks = new Set(vids.filter(v => v.accountId === 'risingdaily').map(v => v.hookOverlay.text));
  assert.ok(hooks.size >= 3);
  const feed = versions.find(v => v.id === 'risingdaily--instagram-feed');
  assert.equal(feed.frames.length, 3);
  assert.deepEqual(feed.size, [1080, 1350]);
  assert.match(feed.output, /risingdaily--instagram-feed\.jpg$/);
  const g = (p) => versions.find(v => v.id === 'samrivera--' + p).frames.map(f => f.at).join(',');
  assert.notEqual(g('threads'), g('instagram-feed'), 'carousels differ per platform');
});

test('Clips renders with a burned-in hook get no second overlay, only a different cut and zoom', () => {
  const { versions } = V.planVersions({ ...clip, burnedHook: true }, [acc('risingdaily'), acc('songdiary')], { only: ['tiktok'] });
  assert.ok(versions.every(v => v.hookOverlay === null));
  assert.notDeepEqual([versions[0].start, versions[0].zoom], [versions[1].start, versions[1].zoom]);
});

test('long fireplace masters go to YouTube long form untouched', () => {
  const { versions } = V.planVersions({ kind: 'fireplace', w: 3840, h: 2160, duration: 3 * 3600, title: 'Late night jazz' }, [acc('lofilounge')]);
  const yt = versions.find(v => v.platform === 'youtube-long');
  assert.ok(yt.untouched);
  assert.equal(yt.duration, 3 * 3600);
  assert.ok(!versions.some(v => v.platform === 'youtube-shorts'));
  assert.ok(yt.aiDisclosure.needed, 'Jazz visuals are realistic AI: disclosure flagged');
});

test('cropFor fills the target aspect inside the source', () => {
  assert.deepEqual(V.cropFor(1920, 1080, 1080, 1920), { cw: 608, ch: 1080, x: 656, y: 0 });
  const c = V.cropFor(1080, 1920, 1080, 1350, 1.04);
  assert.ok(c.cw <= 1080 && c.ch <= 1920 && Math.abs(c.cw / c.ch - 0.8) < 0.01);
});

test('average hash + duplicate guard', () => {
  const gray = Buffer.from(Array.from({ length: 64 }, (_, i) => (i % 2 ? 200 : 10)));
  const h = V.ahashFromGray(gray);
  assert.equal(h, '5555555555555555');
  assert.equal(V.hamming(h, h), 0);
  const a = { id: 'a--tiktok', platform: 'tiktok', accountId: 'a', phash: h, start: 0, zoom: 1, caption: 'x' };
  const b = { id: 'b--tiktok', platform: 'tiktok', accountId: 'b', phash: h, start: 0, zoom: 1, caption: 'y' };
  assert.equal(V.duplicateWarnings([a, b]).length, 1);
  assert.equal(V.duplicateWarnings([a, { ...b, start: 0.6 }]).length, 0);
  assert.equal(V.duplicateWarnings([a, { ...b, start: 0.6, caption: 'x' }])[0].sameCaption, true);
});

test('real render: a tiny clip becomes a 1080x1920 TikTok version and a 4:5 still', { skip: !fs.existsSync(path.join(FF, 'ffmpeg.exe')) }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'post-variants-'));
  const src = path.join(dir, 'src.mp4');
  const r = await run(path.join(FF, 'ffmpeg.exe'), ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=540x960:r=30:d=5', '-f', 'lavfi', '-i', 'sine=f=440:d=5', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', src]);
  assert.equal(r.code, 0, r.err);
  const runner = V.createVariantRunner({ ffmpeg: path.join(FF, 'ffmpeg.exe'), ffprobe: path.join(FF, 'ffprobe.exe'), fontFile: FONT, scratchDir: dir });
  const content = { ...clip, w: 540, h: 960, duration: 5 };
  const { versions } = V.planVersions(content, [acc('risingdaily')], { outDir: dir, only: ['tiktok', 'instagram-feed'] });
  const tt = await runner.render(src, versions.find(v => v.platform === 'tiktok'));
  assert.equal(tt.probe.w, 1080);
  assert.equal(tt.probe.h, 1920);
  assert.ok(tt.probe.hasAudio);
  assert.match(tt.phash, /^[0-9a-f]{16}$/);
  const feed = await runner.render(src, versions.find(v => v.platform === 'instagram-feed'));
  assert.equal(feed.files.length, 3);
  assert.deepEqual([feed.probe.w, feed.probe.h], [1080, 1350]);
});

test('youtubeOnly plans one whole untouched YouTube video, and nothing for a picture or an account without YouTube', () => {
  for (const c of [{ w: 1080, h: 1920, duration: 60 }, { w: 1920, h: 1080, duration: 120 }]) {
    const { versions } = V.planVersions({ kind: 'file', title: 'My video', ...c, youtubeOnly: true }, [acc('risingdaily')]);
    assert.deepEqual(versions.map(v => v.platform), ['youtube-long']);
    const v = versions[0];
    assert.deepEqual([v.untouched, v.start, v.duration, v.zoom, v.hookOverlay], [true, 0, c.duration, 1, null]);
    assert.deepEqual(v.size, [c.w, c.h]);
  }
  const noYt = { ...acc('risingdaily'), platforms: ['tiktok'] };
  assert.equal(V.planVersions({ ...clip, youtubeOnly: true }, [noYt]).versions.length, 0);
  assert.equal(V.planVersions({ kind: 'image', isImage: true, title: 'x', youtubeOnly: true }, [acc('risingdaily')]).versions.length, 0);
  assert.deepEqual(V.planVersions({ ...clip, youtubeOnly: false }, [acc('risingdaily')]), V.planVersions(clip, [acc('risingdaily')]));
  assert.ok(V.planVersions(clip, [acc('risingdaily')]).versions.length > 1);
});
