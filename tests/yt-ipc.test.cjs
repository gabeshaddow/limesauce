'use strict';
// yt-ipc: every handler is gated by the security lock; safe handlers work with no network.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WATCHED = [1, 2, 3, 4, 5].map((n) => ({ id: 'UCsample000000000000000' + n, name: 'Sample channel ' + n, handle: '@sample' + n }));
// Made-up lists, so this test never reads the personal pack of the PC it runs on. Set before the modules that read it.
require('../personal-pack.cjs').useForThisProcess({ 'youtube-research': { competitors: WATCHED, niches: [{ id: 'fireplace jazz', group: 'fireplace' }] } });
require('../owner-core.cjs').useForThisProcess({});
const { registerYtIpc } = require('../yt-ipc.cjs');

function setup(locked) {
  const handlers = {};
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ytipc-'));
  registerYtIpc({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, getWin: () => null, isLocked: () => locked, lockedReply: () => ({ ok: false, error: 'locked', locked: true }),
    dataDir, ytdlp: 'missing-yt-dlp.exe', ffmpegDir: dataDir, serverJson: path.join(dataDir, 'none.json'), hermesEnv: path.join(dataDir, 'none.env') });
  return { handlers, dataDir };
}

test('every cc:yt handler returns the locked reply while locked', async () => {
  const { handlers, dataDir } = setup(true);
  const names = Object.keys(handlers);
  assert.ok(names.length >= 12, 'handlers registered: ' + names.length);
  for (const ch of names) {
    assert.match(ch, /^cc:yt:/);
    const r = await handlers[ch]({}, 'x', {});
    assert.equal(r.locked, true, ch);
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('state, chapters and title score work offline', async () => {
  const { handlers, dataDir } = setup(false);
  const st = await handlers['cc:yt:state']({});
  assert.equal(st.ok, true);
  assert.deepEqual(st.state.competitorList.map((c) => c.id), WATCHED.map((c) => c.id));
  assert.equal(st.vidiq, undefined);
  for (const ch of Object.keys(handlers)) assert.doesNotMatch(ch, /vidiq/i);
  assert.ok(st.season.windows.length >= 5);
  assert.match(st.formulas.keyword, /Demand/);
  const ch = await handlers['cc:yt:chapters']({}, [{ title: 'A', duration: 100 }, { title: 'B', duration: 100 }, { title: 'C', duration: 100 }], 300);
  assert.equal(ch.valid, true);
  const ts = await handlers['cc:yt:scoreTitle']({}, 'Quiet Library Fireplace, Slow Jazz Piano', { keywords: ['fireplace jazz'] });
  assert.ok(ts.score > 0);
  const bad = await handlers['cc:yt:keywords']({}, '   ');
  assert.equal(bad.ok, false);
  const cancel = await handlers['cc:yt:cancel']({}, 'nope');
  assert.equal(cancel.ok, false);
  const setc = await handlers['cc:yt:setCompetitors']({}, [{ id: 'bad' }]);
  assert.equal(setc.ok, false);
  fs.rmSync(dataDir, { recursive: true, force: true });
});
