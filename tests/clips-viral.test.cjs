'use strict';
// Clips studio x viral edit engine: auto style after finishing, per-clip edit with pass toggles,
// before/after scoring, undo, and the batch queue (resumes after a restart, stops on Cancel).
// Fake OpenShorts + fake engine: no network, no ffmpeg.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createClipsJobs, registerClipsJobsIpc } = require('../clips-jobs.cjs');
const { createStyles } = require('../viral-styles.cjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'clipsviral-'));
const json = (status, body) => ({ ok: true, status, json: async () => body });
const settle = () => new Promise(r => setTimeout(r, 30));
const CONFIG = path.join(__dirname, '..', 'config', 'viral-styles');

function fakeApi(out, jobId = 'JV') {
  fs.mkdirSync(path.join(out, jobId), { recursive: true });
  for (const n of ['a_clip_1.mp4', 'a_clip_2.mp4', 'subtitled_a_clip_1.mp4', 'subtitled_a_clip_2.mp4']) fs.writeFileSync(path.join(out, jobId, n), n);
  return async (url) => {
    const p = url.replace(/^https?:\/\/[^/]+/, '');
    if (p === '/api/process') return json(200, { job_id: jobId });
    if (p.startsWith('/api/status/')) return json(200, { status: 'completed', result: { clips: [
      { start: 1, end: 20, predicted_score: 70, video_url: `/videos/${jobId}/subtitled_a_clip_1.mp4`, video_title_for_youtube_short: 'One' },
      { start: 30, end: 50, predicted_score: 80, video_url: `/videos/${jobId}/subtitled_a_clip_2.mp4`, video_title_for_youtube_short: 'Two' }] } });
    return json(200, {});
  };
}

function fakeEngine() {
  const calls = [];
  return {
    calls,
    edit: async (input, style, o) => { calls.push({ input, style: style.id, passes: o.passes, targets: style.targets }); o.onStep('Rendering'); fs.writeFileSync(o.output, 'v'); await settle(); return { ok: true, output: o.output, plan: { segments: 3, zooms: [] }, probe: { w: 1080, h: 1920, fps: 30, duration: 20 }, score: o.score ? { score: 88, off: [] } : undefined, sfxLicences: [] }; },
    scoreFile: async (f) => ({ score: { score: /viral_/.test(f) ? 90 : 41, off: ['Loudness is -22 LUFS'] }, metrics: { lufs: -22 } }),
  };
}

test('viral style: auto after finishing, per-clip toggles, before/after score, undo', async () => {
  const out = tmp(), data = tmp();
  const engine = fakeEngine();
  const jobs = createClipsJobs({ dataDir: data, outputRoot: out, downloadsDir: tmp(), fetchImpl: fakeApi(out), intervalMs: 999999, viral: engine, styles: createStyles({ configDir: CONFIG, dataDir: data }) });
  const r = jobs.start({ url: 'https://youtu.be/v', settings: { captions: false, hook: false, viralStyle: 'podcast-clip' } });
  await r.done; await jobs.pollOnce(); await jobs.idle(); await settle();
  let j = jobs.list()[0];
  assert.equal(j.status, 'completed', j.note || '');
  assert.equal(engine.calls.length, 2);
  assert.match(engine.calls[0].input.replace(/\\/g, '/'), /\/a_clip_\d\.mp4$/, 'the clean render is edited, not the subtitled one');
  const c0 = j.clips.find(c => c.index === 0);
  assert.match(c0.file, /viral_podcast-clip_a_clip_1\.mp4$/);
  assert.equal(c0.viral.styleId, 'podcast-clip');
  // per-clip with toggles + score
  const one = await jobs.viralClip(j.id, 0, { styleId: 'hiphop-interview', passes: { sfx: false, captions: true, broll: false }, score: true });
  assert.ok(one.ok, one.error);
  assert.deepEqual(engine.calls[2].passes, { sfx: false, broll: false });
  assert.equal(one.score.score, 88);
  const sc = await jobs.viralScoreBefore(j.id, 0);
  assert.equal(sc.before.score, 41); assert.equal(sc.after.score, 88);
  j = jobs.list()[0];
  assert.match(j.clips.find(c => c.index === 0).viral.before.file, /subtitled_a_clip_1/);
  assert.ok((await jobs.viralUndo(j.id, 0)).ok);
  assert.match(jobs.list()[0].clips.find(c => c.index === 0).file, /subtitled_a_clip_1/);
  assert.equal((await jobs.viralClip(j.id, 0, { styleId: 'nope' })).ok, false);
  jobs.stop();
});

test('viral batch: queue persists, resumes after restart, cancel stops the rest; IPC registered and gated', async () => {
  const out = tmp(), data = tmp();
  const engine = fakeEngine();
  const styles = createStyles({ configDir: CONFIG, dataDir: data });
  const jobs = createClipsJobs({ dataDir: data, outputRoot: out, downloadsDir: tmp(), fetchImpl: fakeApi(out), intervalMs: 999999, viral: engine, styles });
  const r = jobs.start({ url: 'https://youtu.be/b', settings: { captions: false, hook: false } });
  await r.done; await jobs.pollOnce(); await jobs.idle(); await settle();
  const id = jobs.list()[0].id;
  const b = jobs.viralBatch(id, [], { styleId: 'music-promo' });
  assert.deepEqual(b, { ok: true, queued: 2 });
  const c = jobs.viralCancel(id);
  assert.equal(c.stopped, 1);
  await jobs.idle(); await settle(); await settle();
  assert.equal(engine.calls.length, 1, 'only the clip in progress finished');
  // a saved queue resumes on the next start
  const saved = JSON.parse(fs.readFileSync(path.join(data, 'clips-jobs.json'), 'utf8'));
  saved.jobs[0].viralQueue = [{ index: 1, styleId: 'music-promo', passes: {} }];
  fs.writeFileSync(path.join(data, 'clips-jobs.json'), JSON.stringify(saved));
  jobs.stop();
  const engine2 = fakeEngine();
  const again = createClipsJobs({ dataDir: data, outputRoot: out, downloadsDir: tmp(), fetchImpl: fakeApi(out), intervalMs: 999999, viral: engine2, styles });
  const handlers = {};
  registerClipsJobsIpc({ ipcMain: { handle: (n, f) => { handlers[n] = f; } }, dialog: {}, shell: {}, clipboard: {}, getWin: () => null, isLocked: () => false, lockedReply: () => ({ ok: false, locked: true }), clipsJobs: again });
  await settle(); await again.idle(); await settle();
  assert.equal(engine2.calls.length, 1, 'resumed the saved queue');
  const l = await handlers['cc:viralstyles:list']();
  assert.ok(l.ok && l.styles.length >= 6 && l.accounts['Music promo']);
  again.stop();
});
