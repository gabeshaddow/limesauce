'use strict';
// A PC without a card ComfyUI can use: the engine starts on the processor, small picture models run, the rest says why not.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { processorOnly, onProcessor, engineOnProcessor, slowBlocker, NO_VIDEO, TOO_BIG } = require('../local-models/slow-mode.cjs');
const { startCommand } = require('../comfy-start.cjs');

const fake = (smi, py) => { const asked = []; const run = (file, args, opts, done) => { asked.push(file); const a = file === 'nvidia-smi' ? smi : py; done(a instanceof Error ? a : null, a instanceof Error ? '' : a); }; return { asked, run }; };

test('the processor is used only when Python says there is no card', async () => {
  const gone = new Error('ENOENT');
  const card = fake('GPU 0: NVIDIA GeForce RTX 5090 (UUID: x)\n', 'processor\n');
  assert.equal(await processorOnly({ python: 'p', run: card.run }), false); assert.deepEqual(card.asked, ['nvidia-smi'], 'a PC with a card is not slowed down');
  assert.equal(await processorOnly({ python: 'p', run: fake(gone, 'processor\r\n').run }), true);
  assert.equal(await processorOnly({ python: 'p', run: fake(gone, 'card\n').run }), false, 'an AMD or Intel card that works');
  assert.equal(await processorOnly({ python: 'p', run: fake(gone, gone).run }), false, 'no answer: started the normal way');
  assert.equal(await processorOnly({ python: 'p', run: card.run, failed: true }), true, 'a card ComfyUI quit on, such as an old driver');
  assert.equal(await processorOnly({ python: 'p', run: fake('GPU 0: x\n', 'card\n').run, failed: true }), false, 'the card works, so it quit for another reason');
});

test('an engine that is slow to answer is asked again, and never read as a PC with a card', async () => {
  const see = (list) => async () => list.shift() || { state: 'busy' }; const cpu = { state: 'ours', stats: { devices: [{ type: 'cpu' }] } };
  assert.equal(await engineOnProcessor({ see: see([{ state: 'busy' }, cpu]) }), true);
  assert.equal(await engineOnProcessor({ see: see([]) }), true, 'the last answer counts');
  assert.equal(await engineOnProcessor({ see: see([{ state: 'ours', stats: { devices: [{ type: 'cuda' }] } }]) }), false);
});

test('the start command and the running engine agree on it', () => {
  const P = { COMFY_ROOT: 'Z:/none/ComfyUI', comfyModelPathsFile: () => 'p.yaml' };
  const slow = startCommand(P, 'c', { processor: true, sage: true }).args;
  assert.ok(slow.includes('--cpu')); assert.ok(!slow.includes('--use-sage-attention'), 'that add-on needs a card');
  assert.ok(!startCommand(P, 'c', { sage: true }).args.includes('--cpu'));
  assert.equal(onProcessor({ devices: [{ type: 'cpu' }] }), true);
  for (const s of [{ devices: [{ type: 'cuda' }] }, { devices: [] }, {}, null, undefined]) assert.equal(onProcessor(s), false);
});

test('video and big models are refused with the reason, small picture models are not', () => {
  assert.equal(slowBlocker({ video: true }), NO_VIDEO);
  assert.equal(slowBlocker({ edit: true }), TOO_BIG);
  assert.equal(slowBlocker({ loader: 'UNETLoader' }), TOO_BIG);
  assert.equal(slowBlocker({ loader: 'CheckpointLoaderSimple' }), '');
});

test('the browser add-on files are valid scripts', () => {
  const dir = require('node:path').join(__dirname, '..', 'studio-iq-extension');
  for (const f of require('node:fs').readdirSync(dir).filter((x) => x.endsWith('.js'))) assert.equal(require('node:child_process').spawnSync(process.execPath, ['--check', require('node:path').join(dir, f)], { windowsHide: true }).status, 0, f);
});
