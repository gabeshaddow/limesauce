'use strict';
// Errors of the picture engine in plain words: what happened, and a next step that exists in the app.
const test = require('node:test');
const assert = require('node:assert/strict');
const { plainEngineError, forPage } = require('../engine-errors.cjs');

test('the common failures say what happened and what to do, without engine words', () => {
  const cases = {
    'Generation error: Allocation on device (VAEDecode, node 12). VRAM: 2.0 of 32.0 GB free': /ran out of memory.*smaller size/,
    'Generation error: Error(s) in loading state_dict for UNet: size mismatch for x (KSampler, node 3)': /do not fit together.*another model/,
    'Generation error: Error while deserializing header: MetadataIncompleteBuffer (CheckpointLoaderSimple, node 1)': /did not finish downloading.*Models page/,
    'Generation error: [Errno 2] No such file or directory (LoadImage, node 5)': /cannot find one of the files.*Open Models/,
    'Generation error: [Errno 28] No space left on device (SaveImage, node 9)': /disk is full/,
    'Generation error: something odd (NodeX, node 9)': /stopped with an error.*Try again/,
    'fetch failed': /not answering.*Activity, Is it working\?/,
    'Stalled: no progress for 12 minutes while running on KSampler (node 3).': /shows up in History/,
    'ComfyUI finished but returned no output media.': /without a result/,
    'The picture engine did not accept this. Set the choices back to normal, then try again. Details: 400 "x"': /Set the choices back to normal, then try again\.$/,
  };
  for (const [raw, want] of Object.entries(cases)) {
    const said = plainEngineError(raw);
    assert.match(said, want, raw);
    assert.ok(!/ComfyUI|node \d|KSampler|VRAM|\u2014/.test(said), said);
    assert.equal(forPage(raw).errorDetail, raw, 'the engine\'s own words stay within reach');
  }
});

test('words that are plain already, and a cancel, stay as they are', () => {
  for (const t of ['Cancelled.', '', 'Type what should be different first.', 'The attached picture could not be read, so nothing was made. Remove it and pick it again.']) assert.deepEqual(forPage(t), { error: t });
});
