'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAssets, reduceProbe, idOf } = require('../assets-core.cjs');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'assets-'));
  const w = (rel, body = 'x') => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); return f.replace(/\\/g, '/'); };
  const long = w('imports/talk.mp4');
  const clip = w('openshorts/output/j1/clip_1.mp4');
  w('openshorts/output/j1/.live-captions/clip_1.captions.json', '{}');
  fs.writeFileSync(path.join(root, 'clips-jobs.json'), JSON.stringify([{ id: 'c1', source: { kind: 'file', path: long }, clips: [{ index: 0, file: clip, title: 'Big moment', score: 81, hook: 'Wait for it' }, { index: 1, file: path.join(root, 'gone.mp4') }] }]));
  w('fire/Milo Finch/2026-10-18 - Pine lodge/milo-pine-lodge-10-00.mp4');
  w('fire/Milo Finch/2026-10-18 - Pine lodge/still-4k.png');
  w('fire/Milo Finch/2026-10-18 - Pine lodge/seam-preview-4x-slow.mp4');
  w('fire/Milo Finch/2026-10-18 - Pine lodge/_work/part.mp4');
  w('comfy/MusicStudio_00001.mp3'); w('comfy/Studio_00001_.png'); w('comfy/other.png');
  w('comfy/Nexora_preview_00001.mp4'); w('comfy/swap_abc123_00001.mp4'); w('comfy/XPORT_00001.mp4');
  w('comfy/YuE2_test_00001.flac'); w('comfy/fireplace4k_00001_.png');
  w('comfy/Faceless/proof_00001_.png');
  fs.writeFileSync(path.join(root, 'post-jobs.json'), JSON.stringify({ jobs: [{ content: { file: clip }, versions: [{ account: 'samrivera', platformLabel: 'YouTube Shorts', state: 'scheduled', postizIds: ['p9'] }, { account: 'x', state: 'draft' }] }] }));
  return { root, long, clip };
}

test('indexes existing outputs into one list with source, parents, scores, transcript and published links', () => {
  const { root, long, clip } = fixture();
  const a = createAssets({ dataDir: path.join(root, 'data'), sources: { clipsJobsFile: path.join(root, 'clips-jobs.json'), postJobsFile: path.join(root, 'post-jobs.json'), fireplaceDirs: [path.join(root, 'fire')], comfyOutput: path.join(root, 'comfy') } });
  const all = a.list();
  const c = all.find((x) => x.file === clip);
  assert.equal(c.origin, 'Clips'); assert.equal(c.kind, 'clip'); assert.equal(c.title, 'Big moment'); assert.equal(c.scores.viral, 81);
  assert.deepEqual(c.parents, [idOf(long)]); assert.match(c.transcript, /captions\.json$/);
  assert.deepEqual(c.published.map((p) => [p.account, p.platform, p.ref]), [['samrivera', 'YouTube Shorts', 'p9']]);
  assert.equal(all.find((x) => x.file === long).kind, 'long video');
  const fire = all.filter((x) => x.origin === 'Fireplace').map((x) => x.kind).sort();
  assert.deepEqual(fire, ['fireplace video', 'image', 'still'], 'seam previews and _work parts are not assets');
  assert.equal(all.find((x) => x.origin === 'Music' && x.file.endsWith('MusicStudio_00001.mp3')).kind, 'song');
  assert.equal(all.find((x) => x.file.endsWith('other.png')).origin, 'Creative Studio', 'unknown ComfyUI prefixes are Creative Studio runs');
  assert.ok(!all.some((x) => x.file.endsWith('gone.mp4')), 'missing files are skipped');
  assert.ok(a.list({ types: ['audio'] }).every((x) => x.origin === 'Music'), 'audio assets are all Music');
  assert.equal(a.list({ q: 'big moment' }).length, 1);
});

test('ffprobe runs once per file version and the result is cached on disk', async () => {
  const { root, clip } = fixture();
  let calls = 0;
  const probeJson = JSON.stringify({ format: { duration: '23.3', bit_rate: '9000000' }, streams: [{ codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920, avg_frame_rate: '30000/1001', bit_rate: '8000000' }, { codec_type: 'audio', codec_name: 'aac' }] });
  const mk = () => createAssets({ dataDir: path.join(root, 'data'), sources: { clipsJobsFile: path.join(root, 'clips-jobs.json') }, exec: async () => { calls += 1; return probeJson; } });
  const a = mk();
  const id = a.byFile(clip).id;
  const p1 = await a.probe(id);
  assert.deepEqual([p1.probe.duration, p1.probe.width, p1.probe.height, p1.probe.fps, p1.cached], [23.3, 1080, 1920, 29.97, false]);
  assert.equal((await a.probe(id)).cached, true);
  assert.equal((await mk().probe(id)).cached, true, 'cache survives a restart');
  fs.appendFileSync(clip, 'changed');
  assert.equal((await mk().probe(id)).cached, false, 'a changed file is probed again');
  assert.equal(calls, 2);
});

test('add() registers a recipe output with parents; attach() keeps scores and links; files are never moved', () => {
  const { root, clip } = fixture();
  const out = path.join(root, 'recipe', 'final.mp4'); fs.mkdirSync(path.dirname(out)); fs.writeFileSync(out, 'v');
  const a = createAssets({ dataDir: path.join(root, 'data'), sources: {} });
  const r = a.add(out, { origin: 'Recipes', kind: 'short', source: { tool: 'Long video to Shorts', jobId: 'r1' }, parents: [idOf(clip)] });
  assert.equal(r.origin, 'Recipes'); assert.deepEqual(r.parents, [idOf(clip)]);
  a.attach(r.id, { scores: { style: 0.8 }, published: { account: 'samrivera', platform: 'TikTok' } });
  const again = createAssets({ dataDir: path.join(root, 'data'), sources: {} }).get(r.id);
  assert.equal(again.scores.style, 0.8); assert.equal(again.published[0].platform, 'TikTok'); assert.equal(again.source.jobId, 'r1');
  assert.ok(fs.existsSync(out));
  assert.equal(a.add(path.join(root, 'nope.mp4')), null);
});

test('every engine output in ComfyUI output is an asset, origin attributed by filename prefix', () => {
  const { root } = fixture();
  const a = createAssets({ dataDir: path.join(root, 'data-attr'), sources: { comfyOutput: path.join(root, 'comfy') } });
  const all = a.list({ limit: 500 });
  const byFile = (suf) => all.find((x) => x.file.endsWith(suf));
  assert.equal(byFile('Studio_00001_.png').origin, 'Creative Studio', 'Studio_ renders stay Creative Studio');
  assert.equal(byFile('other.png').origin, 'Creative Studio', 'unknown prefixes are Creative Studio runs');
  assert.equal(byFile('Nexora_preview_00001.mp4').origin, 'NEXORA');
  assert.equal(byFile('swap_abc123_00001.mp4').origin, 'Creative Studio');
  assert.equal(byFile('swap_abc123_00001.mp4').title, 'Character Swap');
  assert.equal(byFile('XPORT_00001.mp4').origin, 'Xport');
  assert.equal(byFile('YuE2_test_00001.flac').origin, 'Music');
  assert.equal(byFile('YuE2_test_00001.flac').kind, 'song');
  assert.equal(byFile('fireplace4k_00001_.png').origin, 'Fireplace');
  assert.equal(byFile('proof_00001_.png').origin, 'Faceless', 'Faceless subfolder is indexed');
  assert.equal(byFile('proof_00001_.png').kind, 'proof');
});

test('reduceProbe ignores cover art streams', () => {
  const p = reduceProbe({ format: { duration: '60' }, streams: [{ codec_type: 'video', codec_name: 'mjpeg', disposition: { attached_pic: 1 } }, { codec_type: 'audio', codec_name: 'mp3' }] });
  assert.equal(p.vcodec, null); assert.equal(p.acodec, 'mp3'); assert.equal(p.duration, 60);
});

test('songs are titled by their Music Generator prompt and tagged instrumental', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'assets-'));
  fs.mkdirSync(path.join(root, 'comfy')); fs.writeFileSync(path.join(root, 'comfy', 'MusicStudio_00006.mp3'), 'x'); fs.writeFileSync(path.join(root, 'comfy', 'MusicStudio_00007.mp3'), 'x'); fs.writeFileSync(path.join(root, 'comfy', 'MusicStudio_00006.flac'), 'x');
  fs.writeFileSync(path.join(root, 'gens.json'), JSON.stringify([{ prompt: 'SLOW WALTZ FOR A TOY PIANO [instrumental]', media: [{ filename: 'MusicStudio_00006.mp3' }] }]));
  const a = createAssets({ dataDir: path.join(root, 'data'), sources: { comfyOutput: path.join(root, 'comfy'), generationsFile: path.join(root, 'gens.json') } });
  const songs = a.list({ types: ['audio'] });
  assert.equal(songs.length, 2, 'the .flac twin of an .mp3 is one song');
  const s6 = songs.find((x) => x.file.endsWith('00006.mp3'));
  assert.equal(s6.title, 'SLOW WALTZ FOR A TOY PIANO'); assert.deepEqual(s6.tags, ['instrumental']);
  assert.match(songs.find((x) => x.file.endsWith('00007.mp3')).title, /^Song from [A-Z][a-z]{2} \d+, \d+:\d\d [AP]M$/, 'no prompt saved: what it is and when');
});

test('a made picture or video is named by what was asked for; the file keeps its name and a typed title wins', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'assets-')), out = path.join(root, 'comfy');
  fs.mkdirSync(out);
  for (const n of ['Studio_00077_.png', 'Studio_00078_.mp4', 'Studio_00079_.png', 'my cover art.png']) fs.writeFileSync(path.join(out, n), 'x');
  const long = 'A red fox sleeping under a snowy pine tree, soft morning light, very detailed fur, wide shot from the ground, calm mood';
  fs.writeFileSync(path.join(root, 'gens.json'), JSON.stringify([{ prompt: 'neon city at night', media: [{ filename: 'Studio_00077_.png' }, { filename: 'my cover art.png' }] }, { prompt: long, media: [{ filename: 'Studio_00078_.mp4' }] }]));
  const a = createAssets({ dataDir: path.join(root, 'data'), sources: { comfyOutput: out, generationsFile: path.join(root, 'gens.json') } });
  const by = (n) => a.list({}).find((x) => x.file.endsWith(n));
  assert.equal(by('Studio_00077_.png').title, 'neon city at night');
  assert.equal(by('Studio_00078_.mp4').title, 'A red fox sleeping under a snowy pine tree');
  assert.match(by('Studio_00079_.png').title, /^Picture from /);
  assert.equal(by('my cover art.png').title, 'my cover art', 'a name that already says something is kept');
  assert.deepEqual(a.list({ q: 'morning light' }).map((x) => path.basename(x.file)), ['Studio_00078_.mp4'], 'search reads the words that were asked for');
  assert.ok(fs.existsSync(path.join(out, 'Studio_00077_.png')), 'nothing on disk is renamed');
});

test('a big library is all there: no small cap per folder, quick songs and sound effects included', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'assets-big-'));
  try {
    const comfy = path.join(root, 'comfy');
    fs.mkdirSync(path.join(comfy, 'MusicStudio'), { recursive: true });
    for (let i = 0; i < 700; i++) fs.writeFileSync(path.join(comfy, 'Studio_' + String(i).padStart(5, '0') + '_.png'), 'x');
    for (let i = 0; i < 120; i++) fs.writeFileSync(path.join(comfy, 'MusicStudio_' + String(i).padStart(5, '0') + '_.mp3'), 'x');
    fs.writeFileSync(path.join(comfy, 'MusicStudio', 'acestep_00001_.mp3'), 'x');
    fs.writeFileSync(path.join(comfy, 'MusicStudio', 'sfx_00001_.mp3'), 'x');
    const a = createAssets({ dataDir: path.join(root, 'data'), sources: { comfyOutput: comfy } });
    const all = a.list({ limit: Infinity });
    assert.equal(all.filter((x) => x.type === 'image').length, 700);
    assert.equal(all.filter((x) => x.type === 'audio').length, 122);
    const by = (n) => all.find((x) => x.file.endsWith(n));
    assert.deepEqual([by('acestep_00001_.mp3').kind, by('sfx_00001_.mp3').kind], ['song', 'sound effect']);
    assert.match(by('sfx_00001_.mp3').title, /^Sound from /);
    // Refresh sees a file made after the last look.
    fs.writeFileSync(path.join(comfy, 'Studio_new.png'), 'x');
    assert.equal(a.refresh(), 823);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('old origin names stay in the records, people and agents read the new ones, and both can be searched', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'assets-label-'));
  try {
    for (const d of ['videos', 'comfy']) fs.mkdirSync(path.join(root, d));
    fs.writeFileSync(path.join(root, 'videos', 'holiday.mp4'), 'x');
    fs.writeFileSync(path.join(root, 'comfy', 'Nexora_preview_00001.mp4'), 'x');
    fs.writeFileSync(path.join(root, 'comfy', 'ripple_test_00001.mp4'), 'x');
    const a = createAssets({ dataDir: path.join(root, 'data'), sources: { videoDirs: [path.join(root, 'videos')], comfyOutput: path.join(root, 'comfy') } });
    const names = (o) => a.list(o).map((x) => path.basename(x.file)).sort();
    assert.equal(a.list({ q: 'holiday' })[0].origin, 'Mission Control', 'the stored value is untouched');
    assert.deepEqual(names({ origin: 'Mission Control' }), ['holiday.mp4'], 'the filter still compares the stored value');
    assert.deepEqual(names({ q: 'limesauce' }), ['holiday.mp4']);
    assert.deepEqual(names({ q: 'mission control' }), ['holiday.mp4']);
    const swaps = ['Nexora_preview_00001.mp4', 'ripple_test_00001.mp4'];
    assert.deepEqual(names({ origin: 'NEXORA' }), swaps); assert.deepEqual(names({ q: 'character swap' }), swaps); assert.deepEqual(names({ q: 'nexora' }), swaps);
    assert.ok(a.list().every((x) => !/nexora/i.test(x.title)), 'no title shows the private name');

    // What an agent and the Home chat are told.
    const ops = require('../agent-bridge.cjs').createAgentOps({ registry: {}, assets: a, dataDir: path.join(root, 'data') }).OPS;
    assert.deepEqual(ops.assets({ q: 'LimeSauce' }).assets.map((x) => [x.title, x.origin]), [['holiday', 'LimeSauce']]);
    assert.deepEqual([...new Set(ops.assets({ q: 'nexora' }).assets.map((x) => x.origin))], ['Character swap']);
    const find = require('../chat-tools.cjs').createChatTools({ pages: ['home'], assets: a }).list.find((t) => t.name === 'find_files');
    const said = await find.run({ words: 'limesauce' });
    assert.match(said.text, /holiday \| from LimeSauce/); assert.doesNotMatch(said.text, /from Mission Control/);
    // What an idea says about where its video came from.
    const long = a.list({ q: 'holiday' }).map((x) => ({ ...x, kind: 'long video', probe: { duration: 1800 } }));
    const ideas = require('../idea-sources.cjs').libraryIdeas(long);
    assert.equal(ideas.length, 1); assert.match(ideas[0].why, /video from LimeSauce/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
