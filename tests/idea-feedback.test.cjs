'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { createIdeaFeedback } = require('../idea-feedback.cjs');
const { ideaPrompt } = require('../studio-iq-ideas.cjs');

test('votes rank ideas, survive a restart, and match titles loosely', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ifb-')), 'f.json');
  let t = 0; const f = createIdeaFeedback({ file, now: () => ++t * 1000 });
  f.vote({ title: 'Snowy cabin, slow piano', source: 'studio-iq', vote: 1 });
  f.vote({ title: 'Rainy Paris loft', vote: -1 });
  assert.equal(f.vote({ title: 'x', vote: 5 }).ok, false);
  const ranked = createIdeaFeedback({ file }).rank([{ title: 'Rainy Paris Loft!' }, { title: 'Plain idea' }, { title: 'snowy cabin slow piano' }]);
  assert.deepEqual(ranked.map(r => [r.title, r.vote]), [['snowy cabin slow piano', 1], ['Plain idea', 0], ['Rainy Paris Loft!', -1]]);
  assert.deepEqual(f.taste(), { liked: ['Snowy cabin, slow piano'], disliked: ['Rainy Paris loft'] });
  f.vote({ title: 'Rainy Paris loft', vote: 0 });
  assert.deepEqual(f.counts(), { up: 1, down: 0 });
});

test('the idea prompt carries thumbs into the next run, and is unchanged without them', () => {
  const src = { sources: [{ title: 'A', channel: 'C', niche: 'n', views: 1, why: 'w' }] };
  const plain = ideaPrompt(src, 'fireplace');
  assert.doesNotMatch(plain[1].content, /liked/);
  const fed = ideaPrompt(src, 'fireplace', { liked: ['Snowy cabin'], disliked: ['Rainy loft'] });
  assert.match(fed[1].content, /The creator liked these earlier ideas:\n- Snowy cabin/);
  assert.match(fed[1].content, /They turned these down:\n- Rainy loft/);
});
