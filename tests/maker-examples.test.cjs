'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createMakerExamples, EXAMPLES } = require('../maker-examples.cjs');

test('every maker example is pinned to a revision and labelled with its maker', () => {
  for (const [id, ex] of Object.entries(EXAMPLES)) {
    assert.match(ex.rev, /^[0-9a-f]{40}$/, id);
    assert.ok(ex.label && ex.page.startsWith('https://huggingface.co/'), id);
  }
});

test('fetches once, cuts it small, then serves the local file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mex-'));
  let fetches = 0;
  const fetchImpl = async (url) => { fetches++; assert.ok(url.includes('/resolve/' + EXAMPLES['minimax-h3-t2va'].rev + '/')); return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) }; };
  const run = (bin, args, opts, cb) => { fs.writeFileSync(args[args.length - 1], 'clip'); cb(null); };
  const m = createMakerExamples({ dir, ffmpeg: 'ffmpeg', fetchImpl, run });
  const first = m.get('minimax-h3-t2va');
  assert.strictEqual(first.pending, true);
  m.get('minimax-h3-t2va');
  const done = await m.ready('minimax-h3-t2va');
  assert.strictEqual(done.ok, true);
  assert.ok(done.url.startsWith('file:'));
  assert.strictEqual(fetches, 1);
  assert.ok(!fs.existsSync(path.join(dir, 'minimax-h3-t2va.source.mp4')));
  assert.strictEqual(m.get('nope').ok, false);
});
