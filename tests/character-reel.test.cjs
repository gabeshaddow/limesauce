// Character reel (Round 3B): split rule, credential refusal, InfiniteTalk graph shape, dead air plan,
// AI label, guarded LLM unload rules, and the recipe end to end on fakes (no GPU, nothing posted).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const C = require('../character-reel.cjs');
const { busyFrom, createLlmGuard } = require('../llm-guard.cjs');

const PROOF_LINES = [
  "Hey, I'm Ellis, an AI character made for this channel. Tonight I want to tell you why slow jazz feels so good after a long day.",
  "It's the space between the notes. The drummer brushes, the bass walks, and your shoulders drop before you even notice.",
  "So pour something warm, dim the lights, and let the next song play all the way through. I'll be right here.",
];

test('split: one clip per line of about 7 to 9 s at the measured Kokoro rate', () => {
  const clips = C.splitLines(PROOF_LINES, { wps: C.wpsFor('am_michael') });
  assert.strictEqual(clips.length, 3);
  for (const c of clips) assert.ok(c.estSec > 5 && c.estSec < 11, c.estSec);
  assert.strictEqual(C.wpsFor('am_michael'), 3.1);
  assert.strictEqual(C.wpsFor('unknown'), C.DEFAULT_WPS);
});
test('split: a long paragraph becomes clips of about 10 s, never over the max; short lines join', () => {
  const para = Array.from({ length: 12 }, (_, i) => `This is sentence number ${i + 1} and it has about ten words.`).join(' ');
  const clips = C.splitLines([para], { wps: 3 });
  assert.ok(clips.length >= 3);
  for (const c of clips) assert.ok(c.estSec <= C.MAX_SEC + 0.01, c.estSec);
  const short = C.splitLines(['Hi there.', 'I am Ellis.', 'Tonight we talk about the slow songs that make a long day feel lighter.'], { wps: 3 });
  assert.strictEqual(short.length, 1);
  const longSentence = C.splitLines(['word, '.repeat(60)], { wps: 3 });
  assert.ok(longSentence.length >= 2);
});
test('credentials: invented careers, degrees and licences are refused, fiction is fine', () => {
  for (const bad of ['Ellis is a former investment banker who now plays sax.', 'He spent 20 years at Goldman before music.', 'She worked as a trader on Wall Street.', 'A Harvard-educated host.', 'Dr. Marlowe explains jazz.', 'Ellis, CFA, talks money.', 'a licensed financial advisor', 'He graduated from Stanford.']) {
    const r = C.checkCredentials(bad);
    assert.strictEqual(r.ok, false, bad);
  }
  for (const ok of ['Ellis plays tenor sax in the made-up harbour town of Port Lumen.', 'An AI character who loves rainy nights and old records.', 'He is fictional and says so.']) assert.strictEqual(C.checkCredentials(ok).ok, true, ok);
  assert.match(C.credentialError([{ text: 'former investment banker', why: 'a past career' }]), /no real-world credentials/);
});
test('talk graph: windows chain through previous_frames and trimmed motion frames, core nodes only', () => {
  assert.deepStrictEqual(C.talkFrames(3), { windows: 1, frames: 81, need: 75 });
  assert.strictEqual(C.talkFrames(8.4).frames, 225);
  const g = C.talkGraph({ image: 'a.png', audio: 'a.wav', prompt: 'p', windows: 3 });
  const types = Object.values(g).map((n) => n.class_type);
  assert.strictEqual(types.filter((t) => t === 'WanInfiniteTalkToVideo').length, 3);
  assert.ok(!types.some((t) => /WanVideo|MultiTalk/.test(t)), 'no WanVideoWrapper / custom InfiniteTalk nodes');
  assert.strictEqual(g.talk0.inputs.previous_frames, undefined);
  assert.deepStrictEqual(g.talk1.inputs.previous_frames, ['dec0', 0]);
  assert.deepStrictEqual(g.talk2.inputs.previous_frames, ['acc1', 0]);
  assert.deepStrictEqual(g.trim2.inputs.batch_index, ['talk2', 4]);
  assert.strictEqual(g.unet.inputs.unet_name, C.TALK.unet);
  assert.strictEqual(g.patch.inputs.name, 'wan2.1_infiniteTalk_single_fp16.safetensors');
  assert.deepStrictEqual(g.save.inputs.images, ['acc2', 0]);
  assert.strictEqual(g.talk0.inputs.width, 720); assert.strictEqual(g.talk0.inputs.height, 1280);
});
test('dead air: lead and tail trimmed, long inner pauses shortened, short ones kept', () => {
  const sil = C.parseSilences('[silencedetect] silence_start: 0\n[silencedetect] silence_end: 0.5 | silence_duration: 0.5\nsilence_start: 3.0\nsilence_end: 3.4\nsilence_start: 5.0\nsilence_end: 6.4\nsilence_start: 8.5\n');
  assert.deepStrictEqual(sil.map((s) => s.start), [0, 3.0, 5.0, 8.5]);
  const segs = C.keepSegments(sil, 9.0);
  assert.deepStrictEqual(segs, [{ start: 0.38, end: 5.15 }, { start: 6.25, end: 8.8 }]);
  const args = C.cutArgs('in.mp4', segs, 'out.mp4');
  assert.ok(args.join(' ').includes('concat=n=2:v=1:a=1'));
  assert.deepStrictEqual(C.keepSegments([], 5), [{ start: 0, end: 5 }]);
});
test('AI label: on the reel by default and in front of any draft caption without it', () => {
  const p = C.reelProject({ name: 'Ellis', clips: [{ file: 'a.mp4', duration: 7.5 }, { file: 'b.mp4', duration: 6.25 }], idSeed: 't' });
  assert.strictEqual(p.texts[0].text, 'AI character');
  assert.strictEqual(p.texts[0].endSec, 13.75);
  assert.deepStrictEqual(p.items.map((i) => i.start), [0, 7.5]);
  assert.strictEqual(p.captions.enabled, true);
  assert.strictEqual(p.captions.positionPct, 60, 'captions under the lifted chin, inside every platform safe zone');
  const pa = C.polishArgs('in.mp4', 'out.mp4', { punch: 1.1 }).join(' ');
  assert.match(pa, /scale=908:1612/); assert.match(pa, /overlay=\(W-w\)\/2:0/); assert.match(pa, /crop=iw\/1.100/);
  assert.doesNotMatch(C.polishArgs('in.mp4', 'out.mp4', { lift: 1 }).join(' '), /overlay/);
  assert.strictEqual(C.reelProject({ name: 'x', clips: [{ file: 'a', duration: 1 }], aiLabel: false }).texts.length, 0);
  assert.strictEqual(C.labelCaption('Slow jazz after a long day #jazz'), 'AI character. Slow jazz after a long day #jazz');
  assert.strictEqual(C.labelCaption('An AI character talks jazz'), 'An AI character talks jazz');
});
test('frames: chosen images first, else the kit sheet front panel for every clip, else a face', () => {
  const kit = { folder: 'C:/kits/ellis', faces: ['faces/a.png'], characterSheet: { panels: ['character-sheet/x-side.png', 'character-sheet/x-front.png'] } };
  assert.deepStrictEqual(C.pickFrames({ kit, clips: 2 }), ['C:/kits/ellis/character-sheet/x-front.png', 'C:/kits/ellis/character-sheet/x-front.png']);
  assert.deepStrictEqual(C.pickFrames({ kit: { folder: 'K', faces: ['f.png'], characterSheet: { panels: [] } }, clips: 1 }), ['K/f.png']);
  assert.deepStrictEqual(C.pickFrames({ images: ['a.png', 'b.png'], kit, clips: 3 }), ['a.png', 'b.png', 'a.png']);
  assert.deepStrictEqual(C.pickFrames({ clips: 2 }), []);
});
test('llm guard: unreadable or busy slots never license an unload', async () => {
  assert.strictEqual(busyFrom('nope').busy, true);
  assert.strictEqual(busyFrom([{ id: 0, is_processing: true }]).busy, true);
  assert.strictEqual(busyFrom([{ id: 0 }], 'llamacpp:requests_processing 1\n').busy, true);
  assert.strictEqual(busyFrom([{ id: 0 }, { id: 1 }], 'llamacpp:requests_processing 0\n').busy, false);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llmg-'));
  const cfg = path.join(dir, 'server.json'); fs.writeFileSync(cfg, JSON.stringify({ base_url: 'http://r/v1', api_key: 'k' }));
  const calls = []; let processing = true; let status = 'loaded';
  const fetchImpl = async (url, o = {}) => {
    calls.push((o.method || 'GET') + ' ' + url.replace('http://r', ''));
    const body = (x) => ({ ok: true, status: 200, text: async () => (typeof x === 'string' ? x : JSON.stringify(x)), json: async () => x });
    if (url.includes('/models/unload')) { status = 'unloaded'; return body({ success: true }); }
    if (url.includes('/models/load')) { status = 'loaded'; return body({ success: true }); }
    if (url.includes('/models')) return body({ data: [{ id: 'M', status: { value: status } }] });
    if (url.includes('/slots')) return body([{ id: 0, is_processing: processing }]);
    if (url.includes('/metrics')) return body('llamacpp:requests_processing 0\n');
    if (url.includes('/chat/completions')) return body({ choices: [{ message: { content: 'ok' } }] });
    return { ok: false, status: 404, text: async () => '' };
  };
  let t = 0; const g = createLlmGuard({ cfgFile: cfg, model: 'M', fetchImpl, sleep: async (ms) => { t += ms; if (t > 20000) processing = false; }, now: () => t, settleMs: 1000, pollMs: 10000 });
  const busyRun = await createLlmGuard({ cfgFile: cfg, model: 'M', fetchImpl: async (u, o) => (u.includes('/slots') ? { ok: false, status: 500, text: async () => '' } : fetchImpl(u, o)), sleep: async () => { t += 10000; }, now: () => t }).unloadIfIdle({ maxWaitMs: 30000 });
  assert.deepStrictEqual(busyRun, { unloaded: false, reason: 'busy' });
  assert.ok(!calls.some((c) => c.includes('/models/unload')));
  const r = await g.unloadIfIdle({ maxWaitMs: 600000 });
  assert.strictEqual(r.unloaded, true);
  assert.ok(calls.some((c) => c.includes('/slots?model=M&autoload=false')));
  const back = await g.restore();
  assert.strictEqual(back.status, 'loaded'); assert.strictEqual(back.answered, true);
  assert.ok(calls.filter((c) => c.startsWith('POST') && c.includes('/models/load')).length === 1);
  // keepFree: a reload by another client is unloaded again only while idle, never while answering
  status = 'loaded'; processing = true; t = 0;
  const kf = g.keepFree({ timer: () => 0, clear: () => {} });
  await kf.tick(); assert.strictEqual(kf.count(), 0);
  processing = false; t = 0; const g2 = createLlmGuard({ cfgFile: cfg, model: 'M', fetchImpl, sleep: async () => {}, now: () => t });
  const kf2 = g2.keepFree({ timer: () => 0, clear: () => {} });
  await kf2.tick(); assert.strictEqual(kf2.count(), 1); assert.strictEqual(status, 'unloaded');
  status = 'loaded'; t += 1000; await kf2.tick(); assert.strictEqual(kf2.count(), 1, 'at most once a minute');
  t += 61000; await kf2.tick(); assert.strictEqual(kf2.count(), 2);
  assert.strictEqual(kf2.stop(), 2);
});

test('recipe: refuses a non-fictional face and fake credentials before anything runs', async () => {
  const { createJobsCore } = require('../jobs-core.cjs');
  const { createRecipes } = require('../recipes.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-'));
  const comfyRoot = path.join(dir, 'comfy'); fs.mkdirSync(path.join(comfyRoot, 'input'), { recursive: true }); fs.mkdirSync(path.join(comfyRoot, 'output', 'character-reel'), { recursive: true });
  const core = createJobsCore({ file: path.join(dir, 'jobs.db'), retryDelayMs: () => 1 });
  const rec = createRecipes({ core, dataDir: dir, outRoot: path.join(dir, 'out'), comfyRoot });
  let est = await rec.estimate('character-reel', { script: PROOF_LINES.join('\n'), backstory: 'A former investment banker turned host.' });
  assert.strictEqual(est.ok, false); assert.match(est.error, /real-world credentials/);
  est = await rec.estimate('character-reel', { script: PROOF_LINES.join('\n'), fictional: true });
  assert.strictEqual(est.ok, true); assert.ok(est.steps.some((s) => /3 clips/.test(s)), est.steps.join('|'));
  const r = rec.start('character-reel', { script: PROOF_LINES.join('\n') });
  assert.strictEqual(r.ok, false); assert.match(r.error, /fictional characters only/);
  const bad = await rec.estimate('character-reel', { script: 'As a former investment banker I can tell you this.', fictional: true });
  assert.strictEqual(bad.ok, false); assert.match(bad.error, /from the lines/);
});

test('router probes never load the model back after a guarded unload (autoload=false on every /slots probe)', () => {
  for (const f of ['local-llm.cjs', 'jobs-ipc.cjs']) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    const probes = src.split(/\r?\n/).filter((l) => /\/slots\?model=/.test(l) && !/^\s*\/\//.test(l));
    assert.ok(probes.length, f);
    for (const l of probes) assert.match(l, /autoload=false/, `${f}: ${l.trim().slice(0, 90)}`);
  }
});

test('how a saved person moves reaches the talking prompt; without it the prompt is the old one', async () => {
  assert.strictEqual(C.talkPrompt('Ellis'), 'A person talks straight to the camera in a calm, friendly way, natural head movement and blinking, lips in sync with the speech, steady framing, soft studio light. Ellis');
  assert.match(C.talkPrompt('Ellis', 'Slow camera.'), /soft studio light\. How it moves: Slow camera\. Ellis$/);
  let def; const said = [];
  require('../recipes-character.cjs').defineCharacter({ core: { define: (_k, d) => { def = d; } }, h: {}, dataDir: '.', kits: { get: (id) => (id === 'a' ? { motionNote: 'Slow camera' } : { motionNote: 'TODO: how this kit moves' }) } });
  const run = (kitId) => def.steps[0].run({ input: { fictional: true, script: 'Hello there.', kitId }, progress: (_p, t) => said.push(t) });
  assert.strictEqual((await run('a')).motion, 'Slow camera'); assert.match(said[0], /How it moves: Slow camera/);
  assert.strictEqual((await run('b')).motion, ''); assert.strictEqual((await run(undefined)).motion, '');
});
