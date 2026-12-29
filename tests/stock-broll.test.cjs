'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const B = require('../stock-broll.cjs');

test('pickFile prefers the largest at or under 1080p width', () => {
  assert.equal(B.pickFile([{ url: 'a', width: 3840 }, { url: 'b', width: 1920 }, { url: 'c', width: 640 }]).url, 'b');
  assert.equal(B.pickFile([{ url: 'a', width: 3840 }]).url, 'a');
  assert.equal(B.pickFile([]), null);
});

test('search needs a key and a query, and mixes both libraries', async () => {
  const none = B.createBroll({ dir: os.tmpdir(), getKey: () => '' });
  assert.equal((await none.search({ query: 'city' })).needKey, true);
  assert.match((await none.search({ query: ' ' })).error, /Describe the shot/);
  const fake = async (u) => ({ ok: true, json: async () => u.includes('pexels')
    ? { videos: [{ id: 1, image: 't', url: 'https://pexels.com/v/1', duration: 5, user: { name: 'Ann' }, video_files: [{ link: 'https://x/1.mp4', width: 1920, height: 1080 }] }] }
    : { hits: [{ id: 2, pageURL: 'https://pixabay.com/v/2', duration: 7, user: 'Bo', videos: { medium: { url: 'https://y/2.mp4', width: 1280, height: 720, thumbnail: 't2' } } }] } })
  const b = B.createBroll({ dir: os.tmpdir(), getKey: () => 'k', fetchImpl: fake });
  const r = await b.search({ query: 'city at night' });
  assert.deepEqual(r.items.map(i => i.id), ['pexels:v1', 'pixabay:v2']);
  assert.equal(r.items[1].file, 'https://y/2.mp4');
});

test('get saves the file and credits it in SOURCES.md', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'broll-'));
  const b = B.createBroll({ dir, getKey: () => 'k', fetchImpl: async () => ({ ok: true, arrayBuffer: async () => new Uint8Array([1, 2]).buffer }) });
  const item = { id: 'pexels:v1', source: 'pexels', type: 'video', file: 'https://x/1.mp4', author: 'Ann', page: 'https://pexels.com/v/1' };
  const r = await b.get({ item, query: 'City at night' });
  assert.equal(r.ok, true);
  assert.match(r.file, /city-at-night-pexels-v1\.mp4$/);
  const credits = fs.readFileSync(path.join(dir, 'SOURCES.md'), 'utf8');
  assert.match(credits, /by Ann on Pexels/);
  assert.equal((await b.get({ item: { ...item, file: 'http://insecure' } })).ok, false);
});
