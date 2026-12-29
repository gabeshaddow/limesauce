'use strict';
// Easy video rules (easy-video-core.cjs): what the page may ask, FreeVideo's settings, the prompt form, plain words.
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../easy-video-core.cjs');

test('Easy video: a request is checked, and small choices have a normal value', () => {
  assert.deepEqual(C.readRequest({ prompt: '  a red ball  ' }).request, { prompt: 'a red ball', seconds: 5, shape: 'wide', quality: 'fast' });
  for (const bad of [null, {}, { prompt: '   ' }, { prompt: 'x', seconds: 7 }, { prompt: 'x', shape: 'constructor' }, { prompt: 'x', quality: 'toString' }, { prompt: 'x', picture: 'rel.png' }, { prompt: 'x', picture: 'C:/a.exe' }, { prompt: 'x'.repeat(C.PROMPT_MAX + 1) }]) {
    const r = C.readRequest(bad); assert.equal(r.ok, false, JSON.stringify(bad)); assert.ok(r.error.length > 5);
  }
});

test('Easy video: shapes and quality are sizes and levels FreeVideo has', () => {
  const want = { wide: [1344, 768], tall: [768, 1344], square: [1024, 1024] };
  for (const [shape, [w, h]] of Object.entries(want)) {
    const b = C.jobBody({ prompt: 'x', seconds: 10, shape, quality: 'fast' });
    assert.deepEqual([b.width, b.height, b.seconds, b.quality], [w, h, 10, 'light']); assert.equal(w % 32 + h % 32, 0); assert.equal(b.media, undefined);
  }
  assert.equal(C.jobBody({ prompt: 'A red kite flies', seconds: 5, shape: 'wide', quality: 'fast' }).label, 'A red kite flies', 'FreeVideo lists it by the person\'s words');
  const b = C.jobBody({ prompt: 'x', seconds: 5, shape: 'wide', quality: 'best' }, { first: 'a/b.png' });
  assert.equal(b.quality, 'max'); assert.deepEqual(b.media, { first: { file: 'a/b.png' } }); assert.match(b.prompt, /<Picture 1>/);
});

test('Easy video: the words stay as typed inside the form FreeVideo asks for', () => {
  const p = C.shapePrompt('A paper boat sails down a rainy street at night');
  assert.equal(p, 'integrated_multimodal_description: [Shot 1] A paper boat sails down a rainy street at night.\n\noverall_soundscape: Natural sounds that belong to this scene.\n\nnon_diegetic_music: N/A');
  assert.match(C.shapePrompt('a cat dances to happy music'), /non_diegetic_music: The music/);
  assert.match(C.shapePrompt('a cat dances with no music'), /non_diegetic_music: N\/A/);
  assert.match(C.shapePrompt('a cat, no sound'), /overall_soundscape: N\/A/);
  const own = 'integrated_multimodal_description: [Shot 1] mine.\n\noverall_soundscape: rain'; assert.equal(C.shapePrompt(own), own);
});

test('Easy video: words someone says are marked as spoken, words on a sign stay on the sign', () => {
  assert.match(C.shapePrompt('A girl says "hello there" and waves'), /A girl \(S1\) says: <d>\[English\] hello there<\/d> and waves/);
  assert.match(C.shapePrompt('A shop with a sign that reads "OPEN"'), /reads "OPEN"/);
  assert.match(C.shapePrompt('A man says "\u00a1hola!"'), /says "\u00a1hola!"/, 'another language is not called English');
});

test('Easy video: percent is real, and the time left only shows once steps are counted', () => {
  const load = C.readProgress({ status: 'running', progress: { phase: 'load', fraction: 0.1, remaining_seconds: 120 } });
  assert.deepEqual([load.percent, load.eta], [10, null]);
  const s = C.readProgress({ status: 'running', progress: { phase: 'sampling', fraction: 0.5, remaining_seconds: 60.4, step: { done: 4, total: 11 } } });
  assert.deepEqual([s.percent, s.eta, s.stage], [50, null, 'Making your video, step 5 of 11'], 'one number is not a trend');
  // A slow computer: the number climbs, so it is not shown. It comes back when it really goes down.
  let seen = {}; const at = (left, phase = 'sampling') => { const r = C.readProgress({ status: 'running', progress: { phase, remaining_seconds: left, step: { done: 2, total: 11 } } }, seen); seen = r.seen; return r.eta; };
  assert.deepEqual([80, 78, 84, 95, 79, 70].map((x) => at(x)), [null, 78, null, null, null, 70]);
  assert.equal(at(60, 'load'), null, 'starting the steps again starts the count again'); assert.equal(at(50), null); assert.equal(at(40), 40);
  assert.equal(C.readProgress({ status: 'running', progress: { phase: 'starting', fraction: 0 } }).percent, null);
  assert.equal(C.readProgress({ status: 'running', progress: { phase: 'complete', fraction: 1 } }).percent, 99, 'only a saved video is 100');
  assert.doesNotThrow(() => C.readProgress(null));
});

test('Easy video: every error is plain words', () => {
  for (const code of ['out_of_memory', 'interrupted', 'generation_failed', 'constructor', undefined, 'unauthorized']) assert.doesNotMatch(C.plainError(code), /_|token|HTTP|VRAM|\u2014/i);
  assert.equal(C.errorCode({ code: 'generation_failed', message: 'Cause: MemoryError: RAM guard: system_or_commit_pressure' }), 'out_of_memory');
  assert.equal(C.errorCode({ code: 'generation_failed', message: 'x' }), 'generation_failed');
  assert.equal(C.waitText({ reason: 'cooling the GPU' }), 'Letting the computer cool down');
  assert.match(C.waitText({ reason: 'needs 8 GB, 2 GB free' }), /^Waiting for room on the computer/);
  assert.equal(C.readyText('Making room on the graphics card'), 'Getting the computer ready'); assert.match(C.readyText('Waiting for the chat to finish answering'), /chat/);
  for (const code of ['out_of_memory', 'invalid_request', 'no_token', 'storage_unavailable', 'capabilities_computing']) assert.doesNotMatch(C.plainError(code), /FreeVideo|graphics|memory|drive|engine/i, code);
  assert.doesNotMatch(C.waitText({ text: 'Waiting for GPU: ComfyUI has 1 job queued' }), /GPU|ComfyUI/);
});

test('Easy video: file names are readable and safe on Windows', () => {
  assert.equal(C.fileStem('A puppy runs through a field of yellow flowers on a sunny day'), 'A puppy runs through a field of yellow flowers');
  assert.equal(C.fileStem('../..\\evil: <a>?'), 'evil a'); assert.equal(C.fileStem('CON'), 'CON video'); assert.equal(C.fileStem('...'), 'Easy video');
  assert.ok(C.fileStem('x'.repeat(500)).length <= 60);
});

test('Easy video: a file only counts when it has a picture and is long enough', () => {
  const j = (d, s) => JSON.stringify({ format: { duration: d }, streams: s }), v = { codec_type: 'video', width: 1344, height: 768 };
  assert.deepEqual(C.readProbe(j('5.166', [v, { codec_type: 'audio' }])), { seconds: 5.17, width: 1344, height: 768, sound: true });
  assert.equal(C.readProbe(j('5', [{ codec_type: 'audio' }])), null); assert.equal(C.readProbe('nope'), null);
  assert.ok(C.checkVideo(null, { seconds: 5 })); assert.ok(C.checkVideo({ seconds: 2 }, { seconds: 5 })); assert.equal(C.checkVideo({ seconds: 5.17 }, { seconds: 5 }), '');
});

test('Easy video: FreeVideo not set up is said plainly', () => {
  assert.equal(C.readSetup({ discovery: { ready: true } }).engine, 'ready');
  assert.equal(C.readSetup({ discovery: { ready: false } }).engine, 'setup');
  assert.match(C.readSetup({ discovery: {}, task: { status: 'running' } }).text, /still setting up/); assert.equal(C.readSetup(null).engine, 'setup');
});
