'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createIdeaLinks, suggestVideos, linkedResult } = require('../idea-links.cjs');

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'il-')), 'idea-links.json');

test('made records what an idea started, newest first, one entry per job', () => {
  let t = Date.parse('2026-12-07T10:00:00Z');
  const L = createIdeaLinks({ file: tmp(), now: () => t });
  assert.equal(L.made({ title: '', kind: 'recipe' }).ok, false);
  assert.equal(L.made({ title: 'X idea', kind: 'post' }).ok, false);
  L.made({ title: 'Christmas fireplace jazz', kind: 'page', ref: 'music', label: 'Make the song in Music' });
  t += 60000;
  L.made({ title: 'Christmas Fireplace Jazz!', kind: 'recipe', ref: 'job-1', label: 'Long video to Shorts' });
  L.made({ title: 'Christmas fireplace jazz', kind: 'recipe', ref: 'job-1', label: 'Long video to Shorts' });
  const l = L.get('christmas fireplace jazz');
  assert.equal(l.made.length, 2);
  assert.equal(l.made[0].ref, 'job-1');
  assert.equal(l.video, null);
});

test('setVideo: only after something was made, only a real-looking id, and it can be unlinked', () => {
  const L = createIdeaLinks({ file: tmp() });
  assert.equal(L.setVideo({ title: 'Nothing made', video: { id: 'abcdefghijk' } }).ok, false);
  L.made({ title: 'Rain cabin', kind: 'page', ref: 'faceless', label: 'Faceless' });
  assert.equal(L.setVideo({ title: 'Rain cabin', video: { id: 'bad id!' } }).ok, false);
  assert.equal(L.setVideo({ title: 'Rain cabin', video: { id: 'abcdefghijk', title: 'Rain Cabin 8h' } }).ok, true);
  assert.equal(L.get('Rain cabin').video.id, 'abcdefghijk');
  L.setVideo({ title: 'Rain cabin', video: null });
  assert.equal(L.get('Rain cabin').video, null);
});

test('suggestVideos: published since the idea was made, most shared words first; nothing linked by itself', () => {
  const link = { title: 'Christmas fireplace jazz', made: [{ at: '2026-12-01T00:00:00Z' }], video: null };
  const own = [
    { id: 'old', title: 'Christmas fireplace jazz 2025', publishedAt: '2025-12-01T00:00:00Z', views: 9, multiple: 1 },
    { id: 'a', title: 'Rain sounds', publishedAt: '2026-12-05T00:00:00Z', views: 5, multiple: 0.5 },
    { id: 'b', title: 'Cozy Christmas Jazz by the Fireplace', publishedAt: '2026-12-03T00:00:00Z', views: 50, multiple: 2.4 },
  ];
  assert.deepEqual(suggestVideos(link, own).map((v) => v.id), ['b', 'a']);
  assert.deepEqual(suggestVideos({ ...link, made: [] }, own), []);
});

test('linkedResult: current numbers from Studio IQ, or missing', () => {
  const link = { video: { id: 'b', title: 'Cozy' } };
  assert.deepEqual(linkedResult(link, [{ id: 'b', title: 'Cozy jazz', views: 50, multiple: 2.43 }]), { id: 'b', title: 'Cozy jazz', views: 50, multiple: 2.4, missing: false });
  assert.equal(linkedResult(link, []).missing, true);
  assert.equal(linkedResult({ video: null }, []), null);
});
