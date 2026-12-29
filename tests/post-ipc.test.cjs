'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPostStudio, vaultLogLines, listSources } = require('../post-ipc.cjs');
const { createPostizClient, createApprovals } = require('../postiz-client.cjs');
require('../personal-pack.cjs').useForThisProcess({ 'vault-map': require('./fixtures/mapped-vault.cjs').map, 'post-accounts': require('./fixtures/post-accounts-sample.json') });

function setup({ key = true, failRenderAt = -1 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'post-ipc-'));
  const env = path.join(dir, '.env');
  fs.writeFileSync(env, key ? 'POSTIZ_API_KEY=pz-FAKE\n' : '');
  const src = path.join(dir, 'clip.mp4'); fs.writeFileSync(src, Buffer.alloc(4000));
  const vault = path.join(dir, 'vault'); fs.mkdirSync(vault);
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body && typeof init.body === 'string' ? JSON.parse(init.body) : null });
    if (url.endsWith('/integrations')) return new Response(JSON.stringify([
      { id: 'int-tt-rd', name: 'RISINGDAILY', identifier: 'tiktok', profile: 'risingdaily' },
      { id: 'int-ig-rd', name: 'RISINGDAILY', identifier: 'instagram', profile: 'risingdaily' },
    ]), { status: 200 });
    if (url.endsWith('/upload')) return new Response(JSON.stringify({ id: 'up-' + calls.length, path: 'http://localhost:4007/uploads/x' }), { status: 200 });
    if (url.endsWith('/posts')) return new Response(JSON.stringify([{ postId: 'pz-' + calls.length, integration: 'x' }]), { status: 200 });
    if (url.includes('/posts?')) return new Response(JSON.stringify({ posts: [] }), { status: 200 });
    return new Response('', { status: 307 });
  };
  let n = 0;
  const runner = {
    probe: async () => ({ w: 1080, h: 1920, duration: 23, hasAudio: true }),
    render: async (input, v) => { if (n++ === failRenderAt) throw new Error('ffmpeg boom'); fs.mkdirSync(path.dirname(v.output), { recursive: true }); fs.writeFileSync(v.output, 'x'); return { ...v, probe: { w: v.size[0], h: v.size[1], duration: v.duration || 0 }, phash: (n % 7).toString(16).padStart(16, '0'), files: v.kind === 'image' ? [v.output] : undefined }; },
  };
  const BANK = 'amber basin cedar dune ember fjord grove harbor island jetty kettle lantern meadow nectar orchard pebble quarry river summit timber umber valley willow yonder zephyr anchor bramble canyon delta estuary falcon glacier hollow inlet juniper knoll lagoon marsh nimbus oasis prairie quill reef savanna tundra upland vista wharf'.split(' ');
  let seq = 0;
  const words = () => Array.from({ length: 6 }, () => BANK[(seq * 7) % BANK.length] + (seq++)).join(' ');
  const chat = async (messages) => {
    const ids = [...messages[0].content.matchAll(/^- (\S+):/gm)].map(m => m[1]);
    return { ok: true, content: JSON.stringify(Object.fromEntries(ids.map((id) => [id, [0, 1, 2].map(() => `${words()}\n\n${words()} #newmusic #comeup #hiphop`)]))) };
  };
  const approvals = createApprovals();
  // Same fixed clock as the studio below, so a schedule slot picked for 2026-10-18 is not 'in the past' on later days.
  const postiz = createPostizClient({ envFile: env, fetchImpl, approvals, now: () => Date.parse('2026-10-18T19:00:00Z') });
  const mk = (more = {}) => createPostStudio({ dataDir: dir, ffmpegDir: dir, fontFile: null, hermesEnv: env, vaultRoot: vault, chat, runner, postiz, approvals, fetchImpl, now: () => Date.parse('2026-10-18T19:00:00Z'), ...more });
  return { dir, src, vault, calls, mk };
}
const until = async (fn, ms = 3000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = fn(); if (v) return v; await new Promise(r => setTimeout(r, 10)); } throw new Error('timeout'); };
const item = (src) => ({ id: 'clip:1', kind: 'clip', origin: 'Clips', file: src, title: 'Tell Them Why You Left Early', hook: 'They left because the van was full' });

test('one click runs understand -> render -> captions -> schedule and stops at review (nothing sent)', async () => {
  const s = setup();
  const st = s.mk();
  const r = st.start({ item: item(s.src), accountIds: ['risingdaily', 'songdiary', 'samrivera'] });
  assert.ok(r.ok);
  const j = await until(() => { const x = st.job(r.id).job; return x.status === 'review' && x; });
  assert.ok(j.versions.length >= 10);
  for (const v of j.versions) { assert.ok(v.caption && v.schedule && v.schedule.at, v.id); assert.equal(v.variants.length, 3); assert.equal(v.state, 'rendered'); }
  assert.equal(j.variety.ok, true, JSON.stringify(j.variety));
  assert.ok(!s.calls.some(c => c.url.endsWith('/posts')), 'no post request before the owner acts');
});

test('no account ticked is refused and makes no job; leaving accounts out still means every active one', async () => {
  const s = setup();
  const st = s.mk();
  assert.deepEqual(st.start({ item: item(s.src), accountIds: [] }), { ok: false, error: 'Pick at least one account.' });
  assert.equal(st._jobs().length, 0);
  const { id } = st.start({ item: item(s.src) });
  assert.deepEqual(st._jobs()[0].accountIds, st.accounts.list().filter(a => a.active).map(a => a.id));
  await until(() => st.job(id).job.status === 'review');
});

test('Save as drafts creates Postiz drafts only; Approve is the only path that schedules', async () => {
  const s = setup();
  const st = s.mk();
  const { id } = st.start({ item: item(s.src), accountIds: ['risingdaily'] });
  const j = await until(() => { const x = st.job(id).job; return x.status === 'review' && x; });
  const tt = j.versions.find(v => v.platform === 'tiktok').id;
  const ig = j.versions.find(v => v.platform === 'instagram-reels').id;
  const yt = j.versions.find(v => v.platform === 'youtube-shorts').id;
  const d = await st.saveDrafts(id, [tt]);
  assert.equal(d.results[0].ok, true);
  assert.deepEqual(s.calls.filter(c => c.url.endsWith('/posts')).map(c => c.body.type), ['draft']);
  const a = await st.approve(id, [ig, yt]);
  const ytRes = a.results.find(r => r.id === yt);
  assert.match(ytRes.error, /Connect RISINGDAILY on YouTube Shorts in Postiz first/);
  assert.equal(a.results.find(r => r.id === ig).ok, true);
  assert.deepEqual(s.calls.filter(c => c.url.endsWith('/posts')).map(c => c.body.type), ['draft', 'schedule']);
  assert.ok(!s.calls.some(c => c.body && c.body.type === 'now'));
  const after = st.job(id).job;
  assert.equal(after.versions.find(v => v.id === ig).state, 'scheduled');
  assert.equal(after.versions.find(v => v.id === tt).state, 'draft');
  // The Home calendar reads this summary: a count, and only the scheduled ones with their time.
  const sum = (await st.state()).jobs[0];
  assert.equal(sum.versions, after.versions.length);
  assert.deepEqual(sum.scheduled, [{ at: after.versions.find(v => v.id === ig).schedule.at, platformLabel: 'Instagram Reels' }]);
  const log = JSON.parse(fs.readFileSync(path.join(s.dir, 'post-log.json'), 'utf8'));
  assert.equal(log.posts.length, 2);
  const month = fs.readdirSync(path.join(s.vault, '3 Projects', 'Post Log'));
  assert.equal(month.length, 1);
  assert.match(fs.readFileSync(path.join(s.vault, '3 Projects', 'Post Log', month[0]), 'utf8'), /Scheduled \(approved\): RISINGDAILY on Instagram Reels/);
});

test('a carousel is never sent with missing pictures: one failed upload stops that version, once', async () => {
  for (const op of ['approve', 'saveDrafts']) {
    const s = setup();
    let uploads = 0, posts = 0;
    const fetchImpl = async (url) => {
      if (url.endsWith('/integrations')) return new Response(JSON.stringify([{ id: 'int-ig', name: 'RISINGDAILY', identifier: 'instagram', profile: 'risingdaily' }]), { status: 200 });
      if (url.endsWith('/upload')) return ++uploads === 2 ? new Response('no', { status: 500 }) : new Response(JSON.stringify({ id: 'up-' + uploads, path: 'http://localhost:4007/uploads/' + uploads }), { status: 200 });
      if (url.endsWith('/posts')) { posts++; return new Response(JSON.stringify([{ postId: 'pz-1' }]), { status: 200 }); }
      return new Response('', { status: 307 });
    };
    const approvals = createApprovals();
    const st = s.mk({ approvals, postiz: createPostizClient({ envFile: path.join(s.dir, '.env'), fetchImpl, approvals, now: () => Date.parse('2026-10-18T19:00:00Z') }) });
    const { id } = st.start({ item: item(s.src), accountIds: ['risingdaily'] });
    await until(() => st.job(id).job.status === 'review');
    const v = st._jobs()[0].versions.find(x => x.platform === 'instagram-feed');
    v.files = [1, 2, 3].map(n => { const f = path.join(s.dir, n + '.jpg'); fs.writeFileSync(f, 'x'); return f; });
    const r = await st[op](id, [v.id]);
    assert.equal(posts, 0, op);
    assert.equal(v.state, 'rendered', op);
    assert.deepEqual(r.results.map(x => [x.id, x.ok]), [[v.id, false]], op);
    // With every upload working, all three pictures go out.
    assert.equal((await st[op](id, [v.id])).ok, true, op);
    assert.deepEqual([uploads, posts], [5, 1], op);
  }
});

test('crons and agents get a drafts-only view without approve or schedule', () => {
  const s = setup();
  const cron = s.mk().forCron();
  assert.deepEqual(Object.keys(cron).sort(), ['saveDrafts', 'start', 'state']);
  assert.ok(Object.isFrozen(cron));
});

test('no code path outside the approve click schedules or sends type now', () => {
  const root = path.join(__dirname, '..');
  const files = fs.readdirSync(root).filter(f => f.endsWith('.cjs') || f === 'main.js' || f === 'preload.js');
  const scheduleCallers = [];
  for (const f of files) {
    const t = fs.readFileSync(path.join(root, f), 'utf8');
    if (/postiz\.schedule\(/.test(t)) scheduleCallers.push(f);
    if (f.startsWith('post') || f.startsWith('postiz')) assert.ok(!/type:\s*'now'|"type":\s*"now"/.test(t), f + ' sends type now');
  }
  assert.deepEqual(scheduleCallers, ['post-ipc.cjs']);
  const ipc = fs.readFileSync(path.join(root, 'post-ipc.cjs'), 'utf8');
  assert.equal((ipc.match(/approvals\.issue\(/g) || []).length, 1, 'tokens are minted in exactly one place (approve)');
});

test('without a Postiz key the review still works and sending says what the owner must do', async () => {
  const s = setup({ key: false });
  const st = s.mk();
  const { id } = st.start({ item: item(s.src), accountIds: ['lofilounge'] });
  const j = await until(() => { const x = st.job(id).job; return x.status === 'review' && x; });
  const r = await st.saveDrafts(id, [j.versions[0].id]);
  assert.equal(r.ok, false);
  assert.equal(r.needsKey, true);
  assert.match(r.error, /paste the key in Settings/);
});

test('inline edits: caption variant, edited text fitted to limits, time; jobs resume after a restart', async () => {
  const s = setup({ failRenderAt: 2 });
  const st = s.mk();
  const { id } = st.start({ item: item(s.src), accountIds: ['samrivera'] });
  const err = await until(() => { const x = st.job(id).job; return x.status === 'error' && x; });
  assert.match(err.error, /ffmpeg boom/);
  // Simulate a restart mid-run: mark running, new instance resumes and finishes without re-rendering done versions.
  const raw = JSON.parse(fs.readFileSync(path.join(s.dir, 'post-jobs.json'), 'utf8'));
  raw.jobs[0].status = 'running';
  fs.writeFileSync(path.join(s.dir, 'post-jobs.json'), JSON.stringify(raw));
  const st2 = s.mk();
  st2.resume();
  const j = await until(() => { const x = st2.job(id).job; return x.status === 'review' && x; });
  const x = j.versions.find(v => v.platform === 'x');
  assert.equal(st2.update(id, x.id, { captionIndex: 2 }).ok, true);
  const long = st2.update(id, x.id, { caption: 'A very long caption \u2014 '.repeat(30) });
  const v = long.job.versions.find(q => q.id === x.id);
  assert.ok(Array.from(v.caption).length <= 280 && !/\u2014/.test(v.caption));
  assert.equal(st2.update(id, x.id, { scheduleAt: '2026-10-20T17:00:00Z' }).job.versions.find(q => q.id === x.id).schedule.reason, 'set by you');
});

test('vault log lines are plain and carry the Postiz ids', () => {
  const [l] = vaultLogLines([{ account: 'Sam Rivera', platformLabel: 'X', schedule: { local: 'Mon, Oct 19, 9:05 AM' }, postizIds: ['pz-1'], caption: 'First line\nsecond' }], 'Scheduled (approved)', new Date('2026-10-18T20:00:00Z'));
  assert.equal(l, '- 2026-10-18 20:00 Scheduled (approved): Sam Rivera on X, for Mon, Oct 19, 9:05 AM, Postiz pz-1. "First line"');
});

test('live captions re-burn: rerender makes the video versions again from the source, keeps captions and schedule, sends nothing', async () => {
  const s = setup();
  const st = s.mk();
  const { id } = st.start({ item: item(s.src), accountIds: ['risingdaily'] });
  const j = await until(() => { const x = st.job(id).job; return x.status === 'review' && x; });
  const captions = j.versions.map(v => v.caption);
  const vids = j.versions.filter(v => v.kind === 'video').length;
  const r = st.rerender(id);
  assert.deepEqual(r, { ok: true, count: vids });
  const k = await until(() => { const x = st.job(id).job; return x.status === 'review' && x.versions.every(v => v.rendered) && x; });
  assert.deepEqual(k.versions.map(v => v.caption), captions, 'captions kept');
  assert.ok(!s.calls.some(c => c.url.endsWith('/posts')), 'nothing sent');
  assert.equal(st.rerender('nope').ok, false);
});

test('listSources offers every engine output, origin by filename prefix (not only Studio_)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'post-src-'));
  const comfy = path.join(dir, 'comfy');
  fs.mkdirSync(path.join(comfy, 'Faceless'), { recursive: true });
  for (const n of ['Studio_00001_.png', 'Studio_00002.mp4', 'swap_abc_00001.mp4', 'Nexora_preview_00001.mp4', 'Ripple_preview_00001.mp4', 'XPORT_00001.mp4', 'fireplace4k_00001_.png', 'retro_x_00001.mp4', 'MusicStudio_00001.mp3', 'notes.txt']) fs.writeFileSync(path.join(comfy, n), 'x');
  fs.writeFileSync(path.join(comfy, 'Faceless', 'proof_00001_.png'), 'x');
  const clip = path.join(dir, 'clip.mp4'); fs.writeFileSync(clip, 'x');
  fs.writeFileSync(path.join(dir, 'clips-jobs.json'), JSON.stringify([{ id: 'j1', clips: [{ index: 0, file: clip, title: 'Clip one' }], createdAt: '2026-10-01T00:00:00Z' }]));
  const out = listSources({ dataDir: dir, comfyOutput: comfy, downloadsDir: path.join(dir, 'nope') });
  const byFile = (n) => out.find((x) => path.basename(x.file) === n);
  assert.equal(byFile('Studio_00002.mp4').origin, 'Creative Studio');
  assert.equal(byFile('swap_abc_00001.mp4').origin, 'Creative Studio', 'effects runs are offered');
  assert.equal(byFile('Nexora_preview_00001.mp4').origin, 'NEXORA');
  assert.equal(byFile('Ripple_preview_00001.mp4').origin, 'NEXORA');
  const { originLabel } = require('../assets-core.cjs');
  assert.equal(originLabel(byFile('Ripple_preview_00001.mp4').origin), 'Character swap', 'the stored key stays, people read a plain name');
  assert.equal(byFile('XPORT_00001.mp4').origin, 'Xport');
  assert.equal(byFile('fireplace4k_00001_.png').origin, 'Fireplace');
  assert.equal(byFile('retro_x_00001.mp4').origin, 'Creative Studio', 'unknown prefixes are Creative Studio runs');
  assert.equal(byFile('proof_00001_.png').origin, 'Faceless', 'Faceless subfolder is offered');
  assert.ok(!out.some((x) => path.basename(x.file) === 'MusicStudio_00001.mp3'), 'audio is not a post source');
  assert.ok(!out.some((x) => path.basename(x.file) === 'notes.txt'), 'non-media is not a post source');
  assert.equal(out.find((x) => x.kind === 'clip').title, 'Clip one');
  // A counter is not a name: the words that made it are, else what it is and when.
  const gens = path.join(dir, 'gens.json'); fs.writeFileSync(gens, JSON.stringify([{ prompt: 'a paper boat on a pond', media: [{ filename: 'Studio_00002.mp4' }] }]));
  const named = listSources({ dataDir: dir, comfyOutput: comfy, downloadsDir: path.join(dir, 'nope'), generationsFile: gens });
  assert.equal(named.find((x) => /Studio_00002/.test(x.file)).title, 'a paper boat on a pond');
  assert.match(named.find((x) => /Studio_00001_/.test(x.file)).title, /^Picture from /);
});

test('key frames for the review screen come from the shared thumbnail service: 20, 50 and 80 percent in, 540 wide, in the job folder', async () => {
  const s = setup();
  const asked = [];
  const thumbs = { still: async (file, o) => { asked.push([file, o]); fs.mkdirSync(o.dir, { recursive: true }); const f = path.join(o.dir, 'k' + asked.length + '.jpg'); fs.writeFileSync(f, 'jpg'); return { ok: true, file: f }; } };
  const st = s.mk({ thumbs });
  const r = st.start({ item: item(s.src), accountIds: ['risingdaily'] });
  const j = await until(() => { const x = st.job(r.id).job; return x.status === 'review' && x; });
  assert.deepEqual(asked.map(([, o]) => Math.round(o.at * 10) / 10), [4.6, 11.5, 18.4]);
  assert.ok(asked.every(([f, o]) => f === s.src && o.width === 540 && o.q === 3 && o.dir === path.join(s.dir, 'post-studio', r.id, 'frames')));
  assert.deepEqual(j.content.frames.map((f) => f.at), [4.6, 11.5, 18.4]);
  assert.ok(j.content.frames.every((f) => fs.existsSync(f.file)));
});

// ---------- one YouTube upload ----------
const YT = { id: 'int-yt', name: 'RISINGDAILY', identifier: 'youtube', profile: 'risingdaily' };
async function youtubeJob(size = { w: 1920, h: 1080 }) {
  const s = setup();
  const base = s.mk();
  const uploads = [];
  const sent = [];
  const fetchImpl = async (url, init = {}) => {
    if (url.endsWith('/integrations')) return new Response(JSON.stringify([YT]), { status: 200 });
    if (url.endsWith('/upload')) { uploads.push(init.body.get('file').name); return new Response(JSON.stringify({ id: 'up-' + uploads.length, path: 'http://localhost:4007/uploads/' + uploads.length }), { status: 200 }); }
    if (url.endsWith('/posts')) { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify([{ postId: 'pz-1' }]), { status: 200 }); }
    return new Response('', { status: 307 });
  };
  const postiz = createPostizClient({ envFile: path.join(s.dir, '.env'), fetchImpl, now: () => Date.parse('2026-10-18T19:00:00Z') });
  const runner = {
    probe: async () => ({ ...size, duration: 124, hasAudio: true }),
    render: async (_input, v) => { fs.mkdirSync(path.dirname(v.output), { recursive: true }); fs.writeFileSync(v.output, 'x'); return { ...v, probe: { ...size, duration: 124 }, phash: '0'.repeat(16) }; },
  };
  const more = { postiz, runner };
  const st = s.mk(more);
  const { id } = st.start({ item: { ...item(s.src), kind: 'file' }, accountIds: ['risingdaily'], youtubeOnly: true });
  const j = await until(() => { const x = st.job(id).job; return x.status === 'review' && x; });
  const jpg = path.join(s.dir, 'thumb.jpg'); fs.writeFileSync(jpg, 'first');
  return { s, st, base, more, id, j, v: j.versions[0], jpg, uploads, sent, get: (x = st) => x.job(id).job.versions[0] };
}

test('YouTube upload: a picture or no YouTube account is refused and makes no job', () => {
  const s = setup();
  const st = s.mk();
  const png = path.join(s.dir, 'a.png'); fs.writeFileSync(png, 'x');
  assert.deepEqual(st.start({ item: { ...item(png), kind: 'image' }, accountIds: ['risingdaily'], youtubeOnly: true }), { ok: false, error: 'Pick a video. A picture cannot go to YouTube as a video.' });
  assert.equal(st._jobs().length, 0);
  const seed = require('./fixtures/post-accounts-sample.json');
  const noYt = s.mk({ dataDir: path.join(s.dir, 'other'), accountsSeed: seed.accounts.map(a => ({ ...a, platforms: ['tiktok'] })) });
  assert.deepEqual(noYt.start({ item: item(s.src), accountIds: ['risingdaily'], youtubeOnly: true }), { ok: false, error: 'Pick an account that has YouTube.' });
  assert.equal(noYt._jobs().length, 0);
});

test('YouTube upload: one whole video, and tags and keyword are cleaned, saved and kept after a restart', async () => {
  const t = await youtubeJob();
  assert.deepEqual(t.j.versions.map(v => [v.platform, v.duration]), [['youtube-long', 124]]);
  const many = Array.from({ length: 20 }, (_, i) => 'Tag ' + i);
  assert.equal(t.st.update(t.id, t.v.id, { tags: ['Slow Jazz', 'slow jazz', 'jazz 4k', ...many], keyword: '  slow jazz ' }).ok, true);
  const v = t.get(t.s.mk(t.more));
  assert.equal(v.tags.length, 15);
  assert.deepEqual(v.tags.slice(0, 2), ['slow jazz', 'tag 0']);
  assert.equal(v.keyword, 'slow jazz');
  const big = await youtubeJob({ w: 3840, h: 2160 });
  big.st.update(big.id, big.v.id, { tags: ['jazz 4k'] });
  assert.deepEqual(big.get().tags, ['jazz 4k']);
});

test('YouTube upload: the thumbnail is copied into the job, cleared by null, and a refused one changes nothing', async () => {
  const t = await youtubeJob();
  assert.equal(t.st.update(t.id, t.v.id, { thumbnail: t.jpg }).ok, true);
  const v = t.get();
  assert.equal(path.dirname(v.thumbnail), path.join(t.s.dir, 'post-studio', t.id));
  assert.match(v.thumbnailUrl, /^file:\/\/\/.*-thumbnail-/);
  fs.writeFileSync(t.jpg, 'second');
  assert.equal(fs.readFileSync(v.thumbnail, 'utf8'), 'first');
  const webp = path.join(t.s.dir, 'a.webp'); fs.writeFileSync(webp, 'x');
  const big = path.join(t.s.dir, 'big.png'); fs.writeFileSync(big, Buffer.alloc(2 * 1024 * 1024 + 1));
  for (const [file, why] of [[webp, /PNG or JPG/], [path.join(t.s.dir, 'gone.png'), /not there/], [big, /over 2 MB/]]) {
    const r = t.st.update(t.id, t.v.id, { title: 'Changed', thumbnail: file });
    assert.equal(r.ok, false); assert.match(r.error, why);
  }
  assert.equal(t.get().title, t.v.title);
  assert.equal(t.get().thumbnail, v.thumbnail);
  t.st.update(t.id, t.v.id, { thumbnail: null });
  assert.equal(t.get().thumbnailUrl, null);
  const st = t.s.mk();
  const other = st.start({ item: item(t.s.src), accountIds: ['risingdaily'] }).id;
  const o = await until(() => { const x = st.job(other).job; return x.status === 'review' && x; });
  assert.match(st.update(other, o.versions.find(x => x.platform === 'youtube-shorts').id, { thumbnail: t.jpg }).error, /Only full YouTube videos/);
});

test('YouTube upload: a draft carries the thumbnail and tags; a lost thumbnail sends no post; editing sends nothing', async () => {
  const t = await youtubeJob();
  t.st.update(t.id, t.v.id, { title: 'My video', tags: ['slow jazz'], thumbnail: t.jpg });
  assert.deepEqual([t.uploads.length, t.sent.length], [0, 0]);
  const copy = t.get().thumbnail;
  fs.renameSync(copy, copy + '.away');
  const lost = await t.st.saveDrafts(t.id, [t.v.id]);
  assert.match(lost.results[0].error, /thumbnail file is missing/);
  assert.equal(t.sent.length, 0);
  fs.renameSync(copy + '.away', copy);
  t.uploads.length = 0;
  assert.equal((await t.st.saveDrafts(t.id, [t.v.id])).ok, true);
  assert.match(t.uploads[0], /\.mp4$/); assert.match(t.uploads[1], /-thumbnail-.*\.jpg$/);
  assert.equal(t.sent[0].type, 'draft');
  const set = t.sent[0].posts[0].settings;
  assert.deepEqual(set.thumbnail, { id: 'up-2', path: 'http://localhost:4007/uploads/2' });
  assert.deepEqual(set.tags, [{ value: 'slow jazz', label: 'slow jazz' }]);
  assert.equal(set.title, 'My video');
});

test('YouTube upload: the same version is never sent twice at once, and it says it is being sent', async () => {
  const t = await youtubeJob();
  const first = t.st.saveDrafts(t.id, [t.v.id]);
  assert.equal(t.get().sending, true);
  assert.deepEqual(await t.st.approve(t.id, [t.v.id]), { ok: false, error: 'This is already being sent.' });
  assert.equal((await first).ok, true);
  assert.equal(t.get().sending, undefined);
});

test('YouTube upload: the description is kept exactly as typed, up to 5,000 characters', async () => {
  const t = await youtubeJob();
  const text = 'Line one #jazz\n\n0:00 Start — here\n#a #b #c #d #e #f #g\nhttps://example.com/#part\n\n\nLast line  ';
  assert.equal(t.st.update(t.id, t.v.id, { caption: text }).ok, true);
  assert.equal(t.get().caption, text);
  const long = t.st.update(t.id, t.v.id, { caption: 'x'.repeat(5001), title: 'Changed' });
  assert.match(long.error, /5,001/);
  assert.equal(t.get().caption, text); assert.notEqual(t.get().title, 'Changed');
});

test('times use the saved time zone, not the zone of this PC', async () => {
  const LA = 'America/Los_Angeles', pc = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zone = pc === 'Asia/Tokyo' ? LA : 'Asia/Tokyo';
  const S = require('../post-schedule.cjs');
  const s = setup();
  s.mk().accounts.list(); // writes the accounts file
  const f = path.join(s.dir, 'post-accounts.json');
  fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), tz: zone }));
  const st = s.mk();
  assert.equal((await st.state()).tz, zone, 'the cards can say which zone the times are planned in');
  const { id } = st.start({ item: item(s.src), accountIds: ['samrivera'] });
  const j = await until(() => { const x = st.job(id).job; return x.status === 'review' && x; });
  const byId = { samrivera: st.accounts.get('samrivera') };
  for (const v of j.versions) {
    const at = Date.parse(v.schedule.at), lp = S.localParts(at, zone), mins = lp.h * 60 + lp.min;
    assert.ok(S.windowsFor(byId[v.accountId], v.platform).some((w) => mins >= w.a && mins <= w.b + 30), v.id + ' at ' + v.schedule.local);
    assert.equal(v.schedule.local, S.fmtLocal(at, zone));
  }
  const at = '2026-10-20T17:00:00Z';
  const v = st.update(id, j.versions[0].id, { scheduleAt: at }).job.versions[0];
  assert.equal(v.schedule.at, '2026-10-20T17:00:00.000Z');
  assert.equal(v.schedule.local, S.fmtLocal(Date.parse(at), zone));
  fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), tz: 'Los Angeles' }));
  assert.equal(st.update(id, j.versions[0].id, { scheduleAt: at }).job.versions[0].schedule.local, S.fmtLocal(Date.parse(at)), 'a zone that does not exist: this PC');
});

test('an account made only from ticked places runs the whole way to a caption and a file', async () => {
  const s = setup({ key: false });
  const st = s.mk();
  const a = st.accounts.own(['tiktok', 'youtube']);
  assert.ok(a.ok);
  const r = st.start({ item: item(s.src), accountIds: [a.account.id] });
  assert.ok(r.ok);
  const j = await until(() => { const x = st.job(r.id).job; return (x.status === 'review' || x.status === 'error') && x; });
  assert.equal(j.status, 'review', j.error);
  assert.ok(j.versions.length >= 2 && j.versions.every(v => v.caption && fs.existsSync(v.output)));
});
