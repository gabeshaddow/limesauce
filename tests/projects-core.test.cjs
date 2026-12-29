'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createProjects, refsForRecipe, ytId } = require('../projects-core.cjs');

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'projects-'));
  const media = path.join(dir, 'media'); fs.mkdirSync(media);
  const f = (n) => { const p = path.join(media, n); fs.writeFileSync(p, 'x'); return p.replace(/\\/g, '/'); };
  return { dir, f };
}

test('ytId reads every YouTube link shape', () => {
  assert.equal(ytId('https://youtu.be/aaaaBBBB_01?si=abc'), 'aaaaBBBB_01');
  assert.equal(ytId('https://www.youtube.com/watch?v=ownVideo001&t=3'), 'ownVideo001');
  assert.equal(ytId('https://www.youtube.com/shorts/jr2xKD5dLhg'), 'jr2xKD5dLhg');
  assert.deepEqual(refsForRecipe('fireplace-video', { oneshotId: 'fo-1' }), ['oneshot:fo-1']);
});

test('create, attach (deduped) and the timeline runs idea -> made -> drafts -> published -> measured', () => {
  const { dir, f } = scratch();
  let t = Date.parse('2026-10-19T10:00:00Z');
  const pj = createProjects({ dataDir: dir, now: () => (t += 1000) });
  assert.equal(pj.create({ title: '' }).ok, false);
  const p = pj.create({ title: 'Snow lodge', kind: 'fireplace', refs: ['oneshot:fo-1'] }).project;
  assert.equal(pj.get(p.id).stage, 'idea');
  assert.equal(pj.get(p.id).next.kind, 'recipe');
  assert.equal(pj.get(p.id).next.input.oneshotId, 'fo-1');
  const video = f('snow-lodge.mp4');
  pj.attach(p.id, { assets: [video, video, { file: f('teaser-1.mp4'), kind: 'teaser' }, { file: f('thumbnail-1.png'), kind: 'thumbnail' }] });
  assert.equal(pj.get(p.id).assets.length, 3);
  assert.equal(pj.get(p.id).stage, 'made');
  pj.attach(p.id, { drafts: [{ postJobId: 'post-1', file: video, status: 'review', versions: 7 }] });
  let v = pj.get(p.id);
  assert.equal(v.stage, 'drafts');
  assert.equal(v.next.label, 'Review drafts');
  pj.attach(p.id, { links: [{ url: 'https://youtu.be/ownVideo001', label: 'Settle In Tonight' }] });
  pj.attach(p.id, { drafts: [{ postJobId: 'post-1', status: 'approved' }] });
  v = pj.get(p.id);
  assert.equal(v.stage, 'published');
  assert.equal(v.next.kind, 'measure');
  assert.ok(pj.findByRef('yt:ownVideo001'));
  pj.attach(p.id, { results: [{ source: 'studio-iq', ref: 'yt:ownVideo001', at: '2026-10-19T12:00:00Z', label: 'Settle In Tonight', views: 1956, viewsPerDay: 115 }] });
  pj.attach(p.id, { results: [{ source: 'studio-iq', ref: 'yt:ownVideo001', at: '2026-10-19T13:00:00Z', label: 'Settle In Tonight', views: 1960 }] });
  v = pj.get(p.id);
  assert.equal(v.stage, 'measured');
  assert.equal(v.results.length, 1, 'one result per ref per day');
  const stages = v.timeline.map((x) => x.stage);
  assert.equal(stages[0], 'idea');
  assert.ok(stages.includes('made') && stages.includes('drafts') && stages.includes('measured'));
  // One line per published video, with its newest reading on it.
  assert.match(v.timeline.find((x) => x.stage === 'measured').label, /^Published: Settle In Tonight. Now 1,960 views/);
  assert.equal(v.timeline.filter((x) => /Settle In Tonight/.test(x.label)).length, 1);
  assert.ok(v.timeline.some((x) => /1 teaser$/.test(x.label)));
  assert.equal(pj.list()[0].id, p.id);
});

test('a recipe run joins the project that holds its input, or gets a new one, and its outputs attach when it finishes', () => {
  const { dir, f } = scratch();
  const jobs = [];
  const core = { list: () => jobs, onChange: (fn) => { core.fn = fn; return () => {}; } };
  const pj = createProjects({ dataDir: dir, core });
  const seeded = pj.create({ title: 'Otto Lane - Snow lodge', kind: 'fireplace', refs: ['oneshot:fo-mvdyllad'] }).project;
  const a = pj.forRecipeStart({ recipe: 'fireplace-video', input: { oneshotId: 'fo-mvdyllad' }, jobId: 'recipe:fireplace-video-1', title: 'Fireplace video: snow-lodge' });
  assert.equal(a.project.id, seeded.id, 'offer for a known video lands in its project');
  const b = pj.forRecipeStart({ recipe: 'release-song', input: { song: f('song.mp3'), title: 'Night drive', artist: 'Sam Rivera' }, jobId: 'recipe:release-song-1', title: 'Release a song: Night drive' });
  assert.ok(b.created);
  assert.equal(b.project.kind, 'song');
  assert.equal(b.project.title, 'Sam Rivera - Night drive');
  assert.equal(pj.get(b.project.id).assets[0].kind, 'song');
  // The job engine reports the run finished with a review: outputs, thumbnail and drafts attach.
  const teaser = f('teaser-1.mp4'); const thumb = f('thumbnail.png');
  jobs.push({ id: 'recipe:fireplace-video-1', kind: 'recipe:fireplace-video', title: 'Fireplace video: snow-lodge', status: 'done', createdAt: '2026-10-19T10:00:00Z', updatedAt: '2026-10-19T10:30:00Z', steps: [], result: { review: { items: [{ file: teaser, kind: 'teaser' }, { file: 'C:/nope/missing.mp4' }], package: { thumbnail: thumb }, drafts: [] } } });
  pj.watch(core, () => ({ 'recipe:fireplace-video-1': { postJobIds: { [teaser]: 'post-9' } } }));
  const v = pj.get(seeded.id);
  assert.deepEqual(v.assets.map((x) => x.kind).sort(), ['teaser', 'thumbnail']);
  assert.equal(v.drafts[0].postJobId, 'post-9');
  assert.equal(v.jobs[0].status, 'done');
  assert.equal(v.stage, 'drafts');
});

test('projects persist in projects.json', () => {
  const { dir } = scratch();
  const pj = createProjects({ dataDir: dir });
  pj.create({ title: 'Big $ample archive clips', kind: 'clips' });
  const again = createProjects({ dataDir: dir });
  assert.equal(again.list()[0].title, 'Big $ample archive clips');
  assert.ok(fs.existsSync(path.join(dir, 'projects.json')));
});

test('every project gets a cover: hero image, then a re-made Clips job on disk, then a cached YouTube thumbnail', async () => {
  const { dir, f } = scratch();
  const pj = createProjects({ dataDir: dir, ffmpeg: null, fetchImpl: async () => ({ ok: true, arrayBuffer: async () => new Uint8Array(5000).buffer }) });
  const hero = pj.create({ title: 'Song', kind: 'song' }).project;
  pj.attach(hero.id, { assets: [{ file: f('a.mp4') }, { file: f('thumbnail.png') }] });
  assert.strictEqual(pj.get(hero.id).cover.from, 'hero');
  const clip = f('clip_1.mp4');
  fs.writeFileSync(path.join(dir, 'clips-jobs.json'), JSON.stringify({ jobs: [{ id: 'old', remadeAs: 'new', clips: [{ video: path.join(dir, 'gone.mp4') }] }, { id: 'new', clips: [{ video: clip }] }] }));
  const clips = pj.create({ title: 'Clips', kind: 'clips', refs: ['clips:old'] }).project;
  const c = pj.get(clips.id).cover;
  assert.strictEqual(c.type, 'video', 'no ffmpeg here: the clip itself is the cover');
  assert.match(decodeURIComponent(c.url), /clip_1\.mp4$/);
  const yt = pj.create({ title: 'Uploads', kind: 'fireplace', refs: ['yt:ownVideo009'] }).project;
  assert.strictEqual(pj.get(yt.id).cover, null);
  const r = await pj.ensureCovers();
  assert.deepStrictEqual(r.fetched, ['ownVideo009']);
  assert.strictEqual(pj.get(yt.id).cover.from, 'youtube');
  assert.ok(pj.list().every((p) => p.cover), 'no project without a cover');
});

test('attaching a file again keeps its kind, title and time', () => {
  const { dir, f } = scratch();
  const pj = createProjects({ dataDir: dir }), p = pj.create({ title: 'Again', kind: 'idea' }).project, file = f('cut.mp4');
  pj.attach(p.id, { assets: [{ file, kind: 'teaser', title: 'My teaser', at: '2026-01-02T00:00:00.000Z' }] });
  pj.attach(p.id, { assets: [file] });
  const a = pj.get(p.id).assets;
  assert.deepEqual(a.map((x) => [x.kind, x.title, x.at]), [['teaser', 'My teaser', '2026-01-02T00:00:00.000Z']]);
  pj.attach(p.id, { assets: [{ file, title: 'New name' }] });
  assert.deepEqual(pj.get(p.id).assets.map((x) => [x.kind, x.title]), [['teaser', 'New name']]);
});
