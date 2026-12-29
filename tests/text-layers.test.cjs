'use strict';
// Per-clip text layers: the title card and end card can be removed or reworded per clip.
// Engine-level: the ASS, the caption track and the plan summary. Pipeline-level: remembered on the
// clip, sent to the engine on re-render, and synced back from the live caption editor's saves.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const lc = require('../live-captions.cjs');
const { planEdit, storeLayers, summary } = require('../viral-engine.cjs');

const STYLES = path.join(__dirname, '..', 'config', 'viral-styles');
const style = (n) => JSON.parse(fs.readFileSync(path.join(STYLES, n), 'utf8'));

const RAW = [
  ['So', 0.8, 1.0], ['yeah', 1.05, 1.3], ['I', 1.35, 1.45], ['was', 1.5, 1.7], ['there.', 1.75, 2.1],
  ['um', 3.3, 3.6], ['I', 3.65, 3.75], ['made', 3.8, 4.0], ['$700K', 4.05, 4.6], ['this', 4.65, 4.8], ['year!', 4.85, 5.3],
  ['Nobody', 5.6, 6.0], ['tells', 6.05, 6.3], ['you', 6.35, 6.5], ['this', 6.55, 6.8], ['shit.', 6.85, 7.4],
  ['Money', 7.6, 7.9], ['moves', 7.95, 8.3], ['fast', 8.35, 8.7], ['when', 8.75, 8.9], ['you', 8.95, 9.1], ['listen.', 9.15, 9.6],
].map(([w, s, e]) => ({ w, s, e }));
const analysis = { duration: 10, words: RAW, faces: [], beats: [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5] };
const HOOK_LINE = /Dialogue: 1,[^,]+,[^,]+,Hook/;

test('baseline: with no text layers the plan is unchanged and the track still rebuilds the ASS', () => {
  const plan = planEdit(analysis, style('podcast-clip.json'), {});
  assert.ok(plan.title, 'the detected title card is in the plan');
  assert.strictEqual(lc.assFor(JSON.parse(JSON.stringify(plan.captionTrack))), plan.ass);
  assert.match(plan.ass, HOOK_LINE, 'the title dialogue is present by default');
});

test('title card: reworded text goes into the ASS and the track; the track still matches byte for byte', () => {
  const plan = planEdit(analysis, style('podcast-clip.json'), { layers: { title: { text: 'My own headline' } } });
  assert.match(plan.ass, /MY OWN HEADLINE/);
  assert.notStrictEqual(plan.title, undefined);
  assert.strictEqual(plan.title, 'My own headline');
  assert.strictEqual(lc.assFor(JSON.parse(JSON.stringify(plan.captionTrack))), plan.ass);
  assert.strictEqual(plan.captionTrack.hook && plan.captionTrack.hook.text, 'My own headline');
  const s = summary(plan);
  assert.strictEqual(s.title, 'My own headline');
});

test('title card: off removes the title dialogue, on:true after off restores the engine default', () => {
  const off = planEdit(analysis, style('podcast-clip.json'), { layers: { title: { on: false } } });
  assert.doesNotMatch(off.ass, HOOK_LINE);
  assert.strictEqual(lc.assFor(JSON.parse(JSON.stringify(off.captionTrack))), off.ass);
  assert.strictEqual(off.title, null);
  const restored = planEdit(analysis, style('podcast-clip.json'), { layers: { title: { on: true } } });
  assert.match(restored.ass, HOOK_LINE, 'no text means the engine picks the line again');
});

test('title card: an edited title still shows when the hook pass itself is off', () => {
  const plan = planEdit(analysis, style('podcast-clip.json'), { passes: { hook: false }, layers: { title: { text: 'Standalone title' } } });
  assert.match(plan.ass, /STANDALONE TITLE/);
  assert.strictEqual(lc.assFor(JSON.parse(JSON.stringify(plan.captionTrack))), plan.ass);
});

test('end card: the style default shows, off removes it, a reworded one replaces it', () => {
  const st = style('story-voice.json');
  const base = planEdit(analysis, st, {});
  assert.match(base.ass, /FOLLOW FOR PART 2/, 'the style CTA is in the baseline');
  assert.strictEqual(base.cta && base.cta.text, 'Follow for part 2');
  const off = planEdit(analysis, st, { layers: { cta: { on: false } } });
  assert.doesNotMatch(off.ass, /FOLLOW FOR PART 2/);
  assert.strictEqual(off.cta, null);
  assert.strictEqual(lc.assFor(JSON.parse(JSON.stringify(off.captionTrack))), off.ass);
  const re = planEdit(analysis, st, { layers: { cta: { text: 'Subscribe now' } } });
  assert.match(re.ass, /SUBSCRIBE NOW/);
  assert.doesNotMatch(re.ass, /FOLLOW FOR PART 2/);
  assert.strictEqual(re.cta && re.cta.text, 'Subscribe now');
  assert.strictEqual(lc.assFor(JSON.parse(JSON.stringify(re.captionTrack))), re.ass);
});

test('end card: a reword adds one to a style that has no CTA', () => {
  const plan = planEdit(analysis, style('podcast-clip.json'), { layers: { cta: { text: 'Part 2 out now' } } });
  assert.match(plan.ass, /PART 2 OUT NOW/);
  assert.strictEqual(lc.assFor(JSON.parse(JSON.stringify(plan.captionTrack))), plan.ass);
});

test('storeLayers: keeps only the meaningful keys, trims and caps the text', () => {
  assert.strictEqual(storeLayers(null), null);
  assert.strictEqual(storeLayers({}), null);
  assert.strictEqual(storeLayers({ title: {} }), null);
  assert.strictEqual(storeLayers({ title: { on: true } }), null);
  assert.deepStrictEqual(storeLayers({ title: { on: false } }), { title: { on: false } });
  assert.deepStrictEqual(storeLayers({ title: { on: false, text: 'keep me' } }), { title: { on: false, text: 'keep me' } });
  assert.deepStrictEqual(storeLayers({ title: { text: '  Hi there  ' } }), { title: { text: 'Hi there' } });
  assert.strictEqual(storeLayers({ title: { text: 'a'.repeat(200) } }).title.text.length, 140);
  assert.strictEqual(storeLayers({ cta: { text: 'a'.repeat(200) } }).cta.text.length, 60);
  assert.deepStrictEqual(storeLayers({ title: { text: 'A' }, cta: { on: false } }), { title: { text: 'A' }, cta: { on: false } });
});

// Pipeline level: setClipLayers is remembered on the clip and the engine gets it on re-render.
const { createClipsJobs, registerClipsJobsIpc } = require('../clips-jobs.cjs');
const { createStyles } = require('../viral-styles.cjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'textlayers-'));
const json = (status, body) => ({ ok: true, status, json: async () => body });
const settle = () => new Promise(r => setTimeout(r, 30));
const CONFIG = STYLES;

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
    edit: async (input, style, o) => { calls.push({ style: style.id, layers: o.layers }); o.onStep && o.onStep('Rendering'); fs.writeFileSync(o.output, 'v'); await settle(); return { ok: true, output: o.output, plan: { segments: 3, zooms: [] }, probe: { w: 1080, h: 1920, fps: 30, duration: 20 }, sfxLicences: [] }; },
    scoreFile: async (f) => ({ score: { score: /viral_/.test(f) ? 90 : 41, off: [] }, metrics: { lufs: -14 } }),
  };
}

test('pipeline: text layers persist on the clip, survive a restart, and reach the engine on re-render', async () => {
  const out = tmp(), data = tmp();
  const engine = fakeEngine();
  const jobs = createClipsJobs({ dataDir: data, outputRoot: out, downloadsDir: tmp(), fetchImpl: fakeApi(out), intervalMs: 999999, viral: engine, styles: createStyles({ configDir: CONFIG, dataDir: data }) });
  const r = jobs.start({ url: 'https://youtu.be/v', settings: { captions: false, hook: false, viralStyle: 'podcast-clip' } });
  await r.done; await jobs.pollOnce(); await jobs.idle(); await settle();
  const j = jobs.list()[0];
  assert.equal(j.status, 'completed', j.note || '');

  // no layers stored yet
  assert.strictEqual(engine.calls[0].layers, null);

  const p1 = jobs.setClipLayers(j.id, 0, { title: { text: 'My own headline' } });
  assert.ok(p1.ok, p1.error);
  assert.strictEqual(p1.textLayers.title.text, 'My own headline');

  const p2 = jobs.setClipLayers(j.id, 0, { title: { on: false } });
  assert.deepStrictEqual(p2.textLayers.title, { on: false });

  // re-enabling with on:true clears the stored off
  const p3 = jobs.setClipLayers(j.id, 0, { title: { on: true } });
  assert.strictEqual(p3.textLayers, null);

  const p4 = jobs.setClipLayers(j.id, 0, { title: { on: false }, cta: { text: 'Subscribe now' } });
  assert.deepStrictEqual(p4.textLayers, { title: { on: false }, cta: { text: 'Subscribe now' } });

  // the engine receives the stored layers on re-render
  const one = await jobs.viralClip(j.id, 0, { styleId: 'podcast-clip' });
  assert.ok(one.ok, one.error);
  assert.deepStrictEqual(engine.calls[2].layers, { title: { on: false }, cta: { text: 'Subscribe now' } });

  // remembered across a restart
  jobs.stop();
  const engine2 = fakeEngine();
  const again = createClipsJobs({ dataDir: data, outputRoot: out, downloadsDir: tmp(), fetchImpl: fakeApi(out), intervalMs: 999999, viral: engine2, styles: createStyles({ configDir: CONFIG, dataDir: data }) });
  const j2 = again.list()[0];
  assert.deepStrictEqual(j2.clips.find(c => c.index === 0).textLayers, { title: { on: false }, cta: { text: 'Subscribe now' } });
  const two = await again.viralClip(j2.id, 0, { styleId: 'podcast-clip' });
  assert.ok(two.ok, two.error);
  assert.deepStrictEqual(engine2.calls[0].layers, { title: { on: false }, cta: { text: 'Subscribe now' } });

  // the live caption editor's save syncs back into the clip's text layers: a reword is pinned,
  // and a save that leaves the cards alone pins nothing new
  const clip0 = again.list()[0].clips.find(c => c.index === 0);
  const video = clip0.viral.output;
  const untouched = lc.makeTrack({ words: [], marks: [], C: {}, enabled: false, hook: null, cta: null, W: 1080, H: 1920, platform: 'all', duration: 20, styleId: 'podcast-clip', styleName: 'Podcast' });
  lc.writeSidecar(video, { nocap: video + '.nocap.mp4', track: untouched, edit: null });
  assert.ok((await again.captionsSaved(video)).ok);
  assert.deepStrictEqual(again.list()[0].clips.find(c => c.index === 0).textLayers, { title: { on: false }, cta: { text: 'Subscribe now' } }, 'an untouched save pins nothing');
  const reworded = lc.makeTrack({ words: [], marks: [], C: {}, enabled: false, hook: { text: 'Reworded in the live editor', seconds: 2.2 }, cta: null, W: 1080, H: 1920, platform: 'all', duration: 20, styleId: 'podcast-clip', styleName: 'Podcast' });
  lc.writeSidecar(video, { nocap: video + '.nocap.mp4', track: reworded, edit: null });
  assert.ok((await again.captionsSaved(video)).ok);
  assert.strictEqual(again.list()[0].clips.find(c => c.index === 0).textLayers.title.text, 'Reworded in the live editor', 'a reword in the live editor is remembered for the next re-render');
  again.stop();
});

