const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
// Exercise the real builder without starting the media bridge.
const source = fs.readFileSync(path.join(__dirname, '..', 'local-models.cjs'), 'utf8');
const sandbox = { require: require('node:module').createRequire(path.join(__dirname, '..', 'local-models.cjs')), module: { exports: {} }, console, __dirname: path.join(__dirname, '..') };
vm.runInNewContext(source + '\nmodule.exports.h3VideoWorkflow = h3VideoWorkflow;', sandbox);
const { h3VideoWorkflow } = sandbox.module.exports;
test('H3 uses named autogrow reference sockets, not a raw tensor as a dictionary', () => {
  const wf = h3VideoWorkflow({ prompt: 'test', width: 320, height: 192, length: 22, refImage: 'portrait.png', refVideo: 'source.mp4' });
  assert.equal(wf['20'].inputs.ref_images, undefined);
  assert.equal(wf['20'].inputs.ref_videos, undefined);
  assert.equal(JSON.stringify(wf['20'].inputs['ref_images.ref_image_0']), '["12",0]');
  assert.equal(JSON.stringify(wf['20'].inputs['ref_videos.ref_video_0']), '["13",0]');
});
