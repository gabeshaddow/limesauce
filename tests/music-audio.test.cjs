'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../music-audio.cjs');

test('ACE-Step graph: turbo settings, clamped length, instrumental lyrics', () => {
  const g = A.aceStepGraph({ tags: 'lofi, rhodes', instrumental: true, seconds: 9999, seed: 7, key: 'f# minor' });
  assert.equal(g[1].inputs.ckpt_name, A.ACE.ckpt);
  assert.equal(g[6].inputs.steps, 8);
  assert.equal(g[6].inputs.cfg, 1);
  assert.equal(g[3].inputs.lyrics, '[Instrumental]');
  assert.equal(g[3].inputs.duration, A.SONG.max);
  assert.equal(g[5].inputs.seconds, A.SONG.max);
  assert.equal(g[3].inputs.keyscale, 'F# minor');
  assert.equal(g[6].inputs.seed, 7);
  assert.throws(() => A.aceStepGraph({ tags: ' ' }), /Describe the sound/);
});

test('sound effect graph uses the fp16 MMAudio files', () => {
  const g = A.soundGraph({ prompt: 'rain on a tin roof', seconds: 0 });
  assert.equal(g[1].inputs.mmaudio_model, A.MMA.model);
  assert.equal(g[2].inputs.clip_model, A.MMA.clip);
  assert.equal(g[3].inputs.duration, A.SFX.min);
  assert.equal(g[4].class_type, 'SaveAudioMP3');
  assert.throws(() => A.soundGraph({ prompt: '' }), /Say what the sound is/);
});

test('readiness says what is missing in plain words', () => {
  const none = A.readiness({});
  assert.equal(none.acestep.ready, false);
  assert.match(none.acestep.why, /too old for quick songs/); assert.equal(none.acestep.need, 'engine');
  const r = A.readiness({ nodes: ['TextEncodeAceStepAudio1.5', 'EmptyAceStep1.5LatentAudio', 'MMAudioSampler'], checkpoints: [A.ACE.ckpt], mmaudio: [A.MMA.model] });
  assert.equal(r.acestep.ready, true);
  assert.equal(r.sounds.ready, false);
  assert.match(r.sounds.why, /not on this PC yet/); assert.equal(r.sounds.need, 'model');
});
