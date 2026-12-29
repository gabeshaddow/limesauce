'use strict';
// Live previews (issue e): the preview render is the export graph cut to a window, the removal preview uses
// the full pass's delogo chain, caches key on every input, and the Clips preview builds the exact preset the
// export builds. No ffmpeg here (fake engine); real timings are in docs/evolve/PHASE-LIVE-EDIT.md.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const VE = require('../viral-engine.cjs');
const LP = require('../live-preview.cjs');
const SC = require('../source-clean.cjs');
const { createClipsJobs } = require('../clips-jobs.cjs');
const { createStyles } = require('../viral-styles.cjs');

const CONFIG = path.join(__dirname, '..', 'config', 'viral-styles');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'livepv-'));

function plan(end = 12) {
  return { segments: [{ start: 0, end: 5 }, { start: 6, end: 13 }], sfx: [], zooms: [{ t0: 2, t1: 3, scale: 1.15, ease: 0.1, cx: 0.5, cy: 0.42 }], end, faceCx: 0.5, content: null, slots: [], cropPath: null, speakers: null };
}
const preset = { id: 'p', render: { finish: { look: 'warm', fps: 30 } } };
const base = { input: 'in.mp4', output: 'out.mp4', srcW: 1080, srcH: 1920, assFile: 'C:/x/cap.ass', fontsDir: 'C:/x/fonts' };

test('export args are unchanged when no preview is asked for', () => {
  const a = VE.renderArgs(plan(), preset, base);
  const fc = a[a.indexOf('-filter_complex') + 1];
  assert.match(fc, /concat=n=2:v=1:a=1\[vc\]\[ac\]/);
  assert.ok(!fc.includes('[vcf]') && !a.includes('ultrafast'));
  assert.equal(a[a.indexOf('-t') + 1], '12');
});

test('preview args: same graph, trimmed after the concat with timestamps kept, scaled, fast encode', () => {
  const full = VE.renderArgs(plan(), preset, base);
  const a = VE.renderArgs(plan(), preset, { ...base, preview: { start: 4, seconds: 3, height: 360, muted: true } });
  const fc = a[a.indexOf('-filter_complex') + 1];
  assert.match(fc, /\[vcf\]trim=start=4:end=7\[vc\]/, 'window cut keeps timestamps (no setpts before the look and zooms)');
  assert.match(fc, /trim=end=7,setpts=PTS-STARTPTS,scale=-2:360/);
  const fullFc = full[full.indexOf('-filter_complex') + 1];
  // every look/motion/caption filter of the export is in the preview graph
  for (const part of fullFc.split(';').filter(p => !/concat=|trim=end=|\[aout\]/.test(p))) assert.ok(fc.includes(part), 'missing in preview: ' + part.slice(0, 80));
  assert.ok(a.includes('-an') && a.includes('ultrafast'));
  assert.equal(a[a.indexOf('-t') + 1], '3');
});

test('preview window is clamped inside the edit', () => {
  assert.deepEqual(VE.previewWindow(plan(10), { start: 9, seconds: 3, height: 361 }), { start: 7, end: 10, height: 362, muted: false, crf: 26 });
  assert.equal(VE.previewWindow(plan(2), { start: 5, seconds: 3 }).end, 2);
});

test('cache keys: stable across key order, change with any input', () => {
  assert.equal(LP.cacheKey({ a: 1, b: { c: 2, d: 3 } }), LP.cacheKey({ b: { d: 3, c: 2 }, a: 1 }));
  assert.notEqual(LP.cacheKey({ a: 1 }), LP.cacheKey({ a: 2 }));
});

test('removal preview runs the full pass delogo chain on a short window', () => {
  const filter = SC.delogoFilter([{ x1: 0.1, y1: 0.8, x2: 0.5, y2: 0.9 }], 1080, 1920);
  const a = LP.delogoWindowArgs({ input: 'b.mp4', output: 'o.mp4', filter, start: 3, seconds: 2.5, height: 540 });
  assert.equal(a[a.indexOf('-ss') + 1], '3');
  assert.equal(a[a.indexOf('-vf') + 1], `${filter},scale=-2:540:flags=bilinear,format=yuv420p`);
  assert.deepEqual(LP.cleanRegions([{ x1: -1, y1: 0, x2: 0.5, y2: 2 }, { x1: 0, y1: 0, x2: 0.001, y2: 0.001 }]), [{ x1: 0, y1: 0, x2: 0.5, y2: 1 }]);
});

test('Clips style preview builds the same preset as the export, caches, and a new request cancels the old one', async () => {
  const out = tmp(), data = tmp();
  fs.mkdirSync(path.join(out, 'J1'), { recursive: true });
  for (const n of ['a_clip_1.mp4', 'subtitled_a_clip_1.mp4']) fs.writeFileSync(path.join(out, 'J1', n), n);
  const json = (body) => ({ ok: true, status: 200, json: async () => body });
  const fetchImpl = async (url) => {
    const p = url.replace(/^https?:\/\/[^/]+/, '');
    if (p === '/api/process') return json({ job_id: 'J1' });
    if (p.startsWith('/api/status/')) return json({ status: 'completed', result: { clips: [{ start: 1, end: 20, predicted_score: 70, video_url: '/videos/J1/subtitled_a_clip_1.mp4', video_title_for_youtube_short: 'One' }] } });
    return json({});
  };
  const seen = [];
  const engine = {
    edit: async (input, st, o) => { seen.push({ kind: 'export', input, render: st.render }); fs.writeFileSync(o.output, 'v'); return { ok: true, output: o.output, plan: { segments: 1, zooms: [] }, sfxLicences: [] }; },
    previewEdit: async (input, st, o) => {
      seen.push({ kind: 'preview', input, render: st.render, o });
      if (o.start === 9) await new Promise(r => { o.signal.addEventListener('abort', r); });
      if (o.signal.aborted) return { ok: false, cancelled: true, error: 'Preview cancelled.' };
      fs.writeFileSync(o.output, 'p'); return { ok: true, output: o.output, window: { start: o.start, end: o.start + 3, height: o.height }, timings: { total: 1 } };
    },
  };
  const jobs = createClipsJobs({ dataDir: data, outputRoot: out, downloadsDir: tmp(), fetchImpl, intervalMs: 999999, viral: engine, styles: createStyles({ configDir: CONFIG, dataDir: data }) });
  const r = jobs.start({ url: 'https://youtu.be/v', settings: { captions: false, hook: false, viralStyle: '', viralLook: 'vhs' } });
  await r.done; await jobs.pollOnce(); await jobs.idle();
  const j = jobs.list()[0];
  const p1 = await jobs.stylePreview(j.id, 0, { styleId: 'hiphop-interview', captionStyle: 'karaoke', start: 2 });
  assert.ok(p1.ok, p1.error); assert.equal(p1.cached, false);
  assert.ok(fs.existsSync(p1.file) && p1.file.includes('clip-previews'));
  await jobs.viralClip(j.id, 0, { styleId: 'hiphop-interview', captionStyle: 'karaoke' });
  const pv = seen.find(s => s.kind === 'preview'), ex = seen.find(s => s.kind === 'export');
  assert.deepEqual(pv.render, ex.render, 'preview and export render the same preset (caption swap + job FX overrides)');
  assert.equal(pv.render.captions.style, 'karaoke');
  assert.equal(pv.input, ex.input);
  assert.equal(pv.o.height, 360); assert.equal(pv.o.seconds, 3);
  const again = await jobs.stylePreview(j.id, 0, { styleId: 'hiphop-interview', captionStyle: 'karaoke', start: 2 });
  assert.equal(again.cached, true);
  // moving to another style cancels the render still running
  const slow = jobs.stylePreview(j.id, 0, { styleId: 'music-promo', start: 9 });
  await new Promise(r2 => setTimeout(r2, 20));
  const next = await jobs.stylePreview(j.id, 0, { styleId: 'podcast-clip', start: 2 });
  assert.ok(next.ok);
  const s = await slow;
  assert.equal(s.ok, false); assert.equal(s.cancelled, true);
  // closing the editor cancels too
  const slow2 = jobs.stylePreview(j.id, 0, { styleId: 'hiphop-interview', start: 9 });
  await new Promise(r2 => setTimeout(r2, 20));
  assert.equal(jobs.cancelPreview(j.id, 0).cancelled, 1);
  assert.equal((await slow2).cancelled, true);
  jobs.stop();
});
