'use strict';
// Clips studio: batch queue, finishing pass, per-clip edits, selected downloads, presets IPC and
// the local-model copy writer, all against a fake OpenShorts API (no network, no GPU).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createClipsJobs, registerClipsJobsIpc, parseLinks } = require('../clips-jobs.cjs');
const { parseCopy, buildMessages, createClipsLlm } = require('../clips-llm.cjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'clipsfinish-'));
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const settle = () => new Promise(r => setTimeout(r, 30));

/** A fake OpenShorts: one job with two clips; rerender/subtitle/hook write new files and record calls. */
function fakeOpenShorts(out, jobId = 'JX') {
  fs.mkdirSync(path.join(out, jobId), { recursive: true });
  const put = (name) => { fs.writeFileSync(path.join(out, jobId, name), name); return `/videos/${jobId}/${name}`; };
  put('a_clip_1.mp4'); put('a_clip_2.mp4');
  const calls = [];
  let n = 0;
  const fetchImpl = async (url, opts = {}) => {
    const p = url.replace(/^https?:\/\/[^/]+/, '');
    const body = opts.body && typeof opts.body === 'string' ? JSON.parse(opts.body) : null;
    calls.push({ method: opts.method || 'GET', p, body });
    if (p === '/api/process') return json(200, { job_id: jobId + (n++ ? n : '') });
    if (p.startsWith('/api/status/')) return json(200, { status: 'completed', result: { clips: [
      { start: 10, end: 30, predicted_score: 60, video_url: `/videos/${jobId}/a_clip_1.mp4`, video_title_for_youtube_short: 'One', viral_hook_text: 'Hook one' },
      { start: 40, end: 70, predicted_score: 90, video_url: `/videos/${jobId}/a_clip_2.mp4`, video_title_for_youtube_short: 'Two', viral_hook_text: 'Hook two' }] } });
    const m = p.match(/^\/api\/clip\/[^/]+\/(\d+)\/(edl|transcript)$/);
    if (m && m[2] === 'edl') {
      const i = Number(m[1]); const [s, e] = i === 0 ? [10, 30] : [40, 70];
      return json(200, { segments: [{ start: s, end: e }], canonical_range: { start: s, end: e }, duration: e - s, framing: 'auto',
        words: [{ w: 'hello', s: s + 0.2, e: s + 0.6 }, { w: 'um', s: s + 0.7, e: s + 1 }, { w: 'there', s: s + 1.1, e: s + 1.5 }, { w: 'friend', s: s + 6, e: s + 6.5 }, { w: 'end', s: e - 1, e: e - 0.5 }],
        source: { available: true, duration: 300 }, limits: { max_segments: 12 } });
    }
    if (m && m[2] === 'transcript') return json(200, { captions: [{ text: 'what', startMs: 0, endMs: 200 }, { text: 'the', startMs: 200, endMs: 300 }, { text: 'fuck', startMs: 300, endMs: 600 }] });
    if (p === '/api/clip/rerender') return json(200, { new_video_url: put(`recut_${Date.now()}_${calls.length}.mp4`), start: body.segments[0].start, end: body.segments[body.segments.length - 1].end, duration: 8, render_path: 'fast' });
    if (p === '/api/subtitle') return json(200, { new_video_url: put(`subtitled_${calls.length}.mp4`) });
    if (p === '/api/subtitle/remove') return json(200, { new_video_url: put(`clean_${calls.length}.mp4`) });
    if (p === '/api/hook') return json(200, { new_video_url: put(`hooked_${calls.length}.mp4`) });
    return json(404, { detail: 'nope ' + p });
  };
  return { fetchImpl, calls };
}

const fakePost = () => {
  const applied = [];
  return {
    applied,
    apply: async (input, output, opts) => { fs.copyFileSync(input, output); applied.push({ input, output, opts }); return { ok: true, encoder: 'nvenc', after: { w: 1080, h: 1350, duration: 22 } }; },
    thumbnail: async (input, output) => { fs.writeFileSync(output, 'jpg'); return { ok: true, output }; },
  };
};

test('parseLinks: one per line, dedupe, report bad lines', () => {
  assert.deepStrictEqual(parseLinks('https://a.b/1\n\nnot a link\r\nhttps://a.b/1 https://a.b/2'), { ok: ['https://a.b/1', 'https://a.b/2'], bad: ['not', 'a', 'link'] });
});

test('batch: links run one after another and the queue survives a restart', async () => {
  const data = tmp(), out = tmp();
  const api = fakeOpenShorts(out);
  const jobs = createClipsJobs({ dataDir: data, outputRoot: out, downloadsDir: tmp(), fetchImpl: api.fetchImpl, intervalMs: 999999 });
  const r = jobs.startMany({ text: 'https://youtu.be/1\nhttps://youtu.be/2\nhttps://youtu.be/3', settings: { clips: 2 }, presetName: 'SONGDIARY' });
  assert.ok(r.ok); assert.strictEqual(r.added, 3);
  await settle();
  const st = () => jobs.list().slice().reverse().map(j => j.status);
  assert.deepStrictEqual(st(), ['queued', 'waiting', 'waiting']);
  assert.strictEqual(api.calls.filter(c => c.p === '/api/process').length, 1);
  jobs.stop();
  // Restart: the two waiting links are still there and the next one is sent once the first finishes.
  const again = createClipsJobs({ dataDir: data, outputRoot: out, downloadsDir: tmp(), fetchImpl: api.fetchImpl, intervalMs: 999999 });
  assert.deepStrictEqual(again.list().slice().reverse().map(j => j.status), ['queued', 'waiting', 'waiting']);
  assert.strictEqual(again.list()[0].presetName, 'SONGDIARY');
  again.resume();
  await again.pollOnce(); await settle();
  assert.deepStrictEqual(again.list().slice().reverse().map(j => j.status), ['completed', 'queued', 'waiting']);
  const w = again.list()[0];
  assert.strictEqual(again.cancel(w.id).note, 'Removed from your queue before it was sent.');
  again.stop();
});

test('finishing pass: blur re-render with silence and filler trims, caption style with profanity mask, hook, then the ffmpeg post-step', async () => {
  const out = tmp();
  const api = fakeOpenShorts(out);
  const post = fakePost();
  const jobs = createClipsJobs({ dataDir: tmp(), outputRoot: out, downloadsDir: tmp(), fetchImpl: api.fetchImpl, intervalMs: 999999, post });
  const settings = { layout: 'blur', trimSilence: true, removeFillers: true, captionPreset: 'hormozi', profanityFilter: true, hookPosition: 'top', hookSize: 'L', aspect: '4:5', logoPath: 'C:/logo.png', thumbnails: true };
  const r = jobs.start({ url: 'https://youtu.be/f', settings });
  await r.done;
  const sent = JSON.parse(api.calls[0].body ? JSON.stringify(api.calls[0].body) : '{}');
  assert.strictEqual(sent.auto_hook, 'false', 'the hook comes from the per-clip pass');
  assert.strictEqual(sent.layouts.join(','), 'none');
  await jobs.pollOnce();
  assert.strictEqual(jobs.list()[0].status, 'finishing');
  await jobs.idle(); await settle();
  const j = jobs.list()[0];
  assert.strictEqual(j.status, 'completed', j.note || '');
  const re = api.calls.filter(c => c.p === '/api/clip/rerender');
  assert.strictEqual(re.length, 2);
  assert.strictEqual(re[0].body.framing, 'full');
  assert.ok(re[0].body.segments.length >= 2, 'the 4.5 s pause and the "um" are cut: ' + JSON.stringify(re[0].body.segments));
  const sub = api.calls.filter(c => c.p === '/api/subtitle');
  assert.strictEqual(sub[0].body.preset, 'hormozi');
  assert.strictEqual(sub[0].body.words[2].text, 'f**k');
  const hk = api.calls.filter(c => c.p === '/api/hook');
  assert.deepStrictEqual([hk[0].body.position, hk[0].body.size, hk[0].body.text], ['top', 'L', 'Hook two'], 'best clip first');
  assert.strictEqual(post.applied.length, 2); assert.strictEqual(post.applied[0].opts.aspect, '4:5');
  const c = j.clips[0];
  assert.match(c.file, /mc_hooked_/); assert.ok(c.finished); assert.ok(c.thumb.endsWith('thumb_2.jpg'));
  assert.deepStrictEqual(c.post, { size: '1080x1350', seconds: 22, encoder: 'nvenc' });
  jobs.stop();
});

test('per-clip: re-cut, restyle, new copy from the local model, thumbnail, download selected with the naming template', async () => {
  const out = tmp(), dl = tmp();
  const api = fakeOpenShorts(out);
  const llm = { rewrite: async (i) => { assert.match(i.transcript, /what the/); return { title: 'Fresh title', hook: 'Fresh hook', tiktok: 'tt #a', instagram: 'ig #b' }; } };
  const jobs = createClipsJobs({ dataDir: tmp(), outputRoot: out, downloadsDir: dl, fetchImpl: api.fetchImpl, intervalMs: 999999, post: fakePost(), llm });
  const r = jobs.start({ url: 'https://youtu.be/p', settings: { naming: '{score} - {title}' } });
  await r.done; await jobs.pollOnce();
  assert.strictEqual(jobs.list()[0].status, 'completed', 'default settings need no finishing pass');
  const id = r.job.id;
  const e = await jobs.edl(id, 1);
  assert.ok(e.ok); assert.strictEqual(e.start, 40); assert.strictEqual(e.window.from, 25); assert.strictEqual(e.window.to, 85);
  assert.strictEqual((await jobs.recutClip(id, 1, { start: 41, end: 42 })).ok, false, 'too short');
  const rc = await jobs.recutClip(id, 1, { start: 38, end: 60, framing: 'track' });
  assert.ok(rc.ok, rc.error);
  const last = api.calls.filter(c => c.p === '/api/clip/rerender').pop();
  assert.deepStrictEqual(last.body.segments, [{ start: 38, end: 60 }]); assert.strictEqual(last.body.framing, 'track');
  assert.ok(api.calls.filter(c => c.p === '/api/hook').length >= 1, 'the hook is burned again after a re-cut');
  const rs = await jobs.restyleClip(id, 1, { captionPreset: 'lime', captionPosition: 'top', hookText: 'My own hook', hook: true });
  assert.ok(rs.ok, rs.error);
  const sub = api.calls.filter(c => c.p === '/api/subtitle').pop();
  assert.deepStrictEqual([sub.body.preset, sub.body.position], ['lime', 'top']);
  assert.strictEqual(api.calls.filter(c => c.p === '/api/hook').pop().body.text, 'My own hook');
  const off = await jobs.restyleClip(id, 0, { captions: false, hook: false });
  assert.ok(off.ok);
  assert.ok(api.calls.some(c => c.p === '/api/subtitle/remove'));
  const rw = await jobs.rewriteClip(id, 1, {});
  assert.ok(rw.ok, rw.error); assert.strictEqual(jobs.list()[0].clips[0].title, 'Fresh title');
  assert.strictEqual(jobs.list()[0].clips[0].previous.title, 'Two');
  const th = await jobs.thumbnailClip(id, 0);
  assert.ok(th.ok && th.thumb.endsWith('thumb_1.jpg'));
  const s = jobs.saveSelected(id, [1]);
  assert.ok(s.ok, s.error); assert.deepStrictEqual(s.files, ['90 - Fresh title.mp4']);
  assert.strictEqual(jobs.saveSelected(id, []).ok, false);
  jobs.stop();
});

test('local model copy: prompt and parsing', async () => {
  const msgs = buildMessages({ transcript: 'we made it', title: 'Old', tone: 'music', account: 'SONGDIARY' });
  assert.match(msgs[1].content, /SONGDIARY/); assert.match(msgs[1].content, /Tone: music/); assert.match(msgs[1].content, /Old/);
  assert.deepStrictEqual(parseCopy('sure {"title":"A \u2014 B","hook":"H","tiktok":"t","instagram":"i"} done'), { title: 'A, B', hook: 'H', tiktok: 't', instagram: 'i', altTitles: [], altHooks: [] });
  assert.throws(() => parseCopy('no json'), /did not return JSON/);
  const dir = tmp(); const sj = path.join(dir, 'server.json');
  fs.writeFileSync(sj, JSON.stringify({ base_url: 'http://127.0.0.1:1/v1', api_key: 'k' }));
  let sentBody = null;
  const llm = createClipsLlm({ serverJson: sj, fetchImpl: async (u, o) => {
    if (u.endsWith('/models')) return json(200, { data: [{ id: 'm1' }] });
    sentBody = JSON.parse(o.body);
    return json(200, { choices: [{ message: { content: '{"title":"T","hook":"H","tiktok":"x","instagram":"y"}' } }] });
  } });
  assert.deepStrictEqual(await llm.rewrite({ transcript: 'hi' }), { title: 'T', hook: 'H', tiktok: 'x', instagram: 'y', altTitles: [], altHooks: [] });
  assert.strictEqual(sentBody.model, 'm1'); assert.strictEqual(sentBody.chat_template_kwargs.enable_thinking, false);
});
