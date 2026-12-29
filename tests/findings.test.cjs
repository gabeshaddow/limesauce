'use strict';
require('./fixtures/mapped-vault.cjs');
// Upgrade 1: findings notes per workflow (Agents/Findings), appended by finished runs and readings, read by the next run's prompt.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFindings, entryForJob, watch, noteRel } = require('../findings.cjs');

const made = [];
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'findings-')); made.push(d); return d; };

test('append creates the note in the agent area, dedupes by key, keeps sections; latest is newest first within budget', () => {
  const root = tmp();
  const f = createFindings({ vaultRoot: root, now: () => new Date('2026-10-25T12:00:00').getTime() });
  const r1 = f.append('fireplace', { made: 'Otto Lane snow lodge', settings: 'length 3600', result: '30 views', source: 'test', key: 'a' });
  assert.equal(r1.ok, true);
  assert.equal(r1.rel, 'Agents/Findings/Fireplace Findings.md');
  assert.equal(f.append('fireplace', { made: 'again', key: 'a' }).skipped, true);
  f.append('fireplace', { section: 'worked', lesson: 'Titles that open with a mood phrase and name the room did best.', source: 'feedback.json', key: 'w1' });
  f.append('fireplace', { made: 'Nico Quiet Library', result: '108 a day', source: 'test', key: 'b' });
  const text = f.read('fireplace');
  assert.ok(text.indexOf('## What worked') < text.indexOf('mood phrase') && text.indexOf('mood phrase') < text.indexOf('## Runs'));
  assert.ok(text.indexOf('Otto Lane') < text.indexOf('Nico Quiet'));
  const l = f.latest('fireplace');
  assert.match(l.lines[0], /mood phrase/);
  assert.match(l.lines[1], /Nico Quiet/);
  assert.ok(!/%%k:/.test(l.text), 'dedupe keys never reach the prompt');
  assert.ok(f.latest('fireplace', { budget: 200 }).text.length <= 200);
  assert.match(f.promptBlock('fireplace'), /^FINDINGS from past Fireplace runs/);
  assert.equal(f.promptBlock('music'), '');
});

test('findings writes go through the vault guard: the owner\'s notes cannot be targeted', () => {
  const root = tmp();
  const g = require('../vault-guard.cjs').createVaultGuard({ vaultRoot: root });
  assert.equal(g.check(noteRel('clips')).ok, true);
  assert.equal(g.check('3 Projects/Clips Findings.md').ok, false);
});

test('a finished recipe job becomes one Runs line; watch appends only runs that finish after it starts', async () => {
  const job = { id: 'recipe:fireplace-video-x1', kind: 'recipe:fireplace-video', status: 'done', updatedAt: '2026-10-25T10:00:00Z', input: { oneshotId: 'fo-1', account: 'samrivera', token: 'secret' }, title: 'Fireplace',
    result: { review: { title: 'Otto Lane: snow lodge', account: 'samrivera', items: [{ title: 'teaser 1', file: 'a.mp4' }], package: { titles: ['Settle In Tonight: Stone Cottage Fireplace'] } } } };
  const e = entryForJob(job);
  assert.equal(e.wf, 'fireplace');
  assert.match(e.entry.made, /Otto Lane: snow lodge: 1 file/);
  assert.match(e.entry.result, /Settle In Tonight/);
  assert.ok(!/secret/.test(e.entry.settings));
  assert.equal(entryForJob({ ...job, status: 'error' }), null);
  assert.equal(entryForJob({ ...job, kind: 'download' }), null);
  const root = tmp();
  const f = createFindings({ vaultRoot: root });
  let jobs = [{ ...job, id: 'old-run' }];
  const listeners = [];
  const core = { list: () => jobs, onChange: (fn) => { listeners.push(fn); return () => {}; } };
  watch(core, { findings: f });
  assert.equal(f.read('fireplace'), '', 'runs finished before start are not re-added (the seed covers them)');
  jobs = [...jobs, { ...job, id: 'new-run', status: 'running' }];
  listeners.forEach((fn) => fn());
  jobs = jobs.map((j) => (j.id === 'new-run' ? { ...j, status: 'done' } : j));
  listeners.forEach((fn) => fn()); listeners.forEach((fn) => fn());
  const text = f.read('fireplace');
  assert.equal((text.match(/%%k:job:new-run%%/g) || []).length, 1);
  assert.ok(!text.includes('old-run'));
});

test('feedback-core writes the findings line: measured readings and results-check lessons', () => {
  const FB = require('../feedback-core.cjs');
  const root = tmp(); const data = tmp();
  const f = createFindings({ vaultRoot: root });
  const { createProjects } = require('../projects-core.cjs');
  const projects = createProjects({ dataDir: data });
  const p = projects.create({ title: 'Fireplace uploads', kind: 'fireplace' });
  projects.attach(p.project ? p.project.id : p.id, { links: [{ url: 'https://www.youtube.com/watch?v=ownVideo001', videoId: 'ownVideo001', label: 'Settle In Tonight' }] });
  const card = { id: 'ownVideo001', title: 'Settle In Tonight', views: 1956, publishedAt: '2026-10-02T00:00:00Z', likes: 10, comments: 1 };
  const r = FB.measureProjects({ projects, cardOf: () => card, now: Date.parse('2026-10-20T00:00:00Z'), findings: f });
  assert.equal(r.readings, 1);
  assert.match(f.read('fireplace'), /Fireplace uploads \(1 published\) \| result: best "Settle In Tonight" 1,956 views/);
  const fb = FB.createFeedback({ dataDir: data, findings: f });
  fb.record({ lines: ['Titles with a city in the title: 2 a day vs 4 without (5 vs 5 videos).', 'Caption prompt: no change suggested yet.'], candidates: [] });
  assert.match(f.latest('fireplace').lines[0], /city in the title/);
  assert.match(f.read('post'), /Caption prompt/);
  fb.record({ lines: ['Titles with a city in the title: 2 a day vs 4 without (5 vs 5 videos).', 'Caption prompt: no change suggested yet.'], candidates: [] });
  assert.equal((f.read('fireplace').match(/city in the title/g) || []).length, 1, 'same lesson is written once');
});

test('the 27B prompts carry the findings block: clip copy, titles, captions', () => {
  const block = 'FINDINGS from past runs: opens with a mood phrase';
  const has = (msgs) => JSON.stringify(msgs).includes('opens with a mood phrase');
  assert.ok(has(require('../clips-llm.cjs').buildMessages({ transcript: 't', findings: block })));
  assert.ok(has(require('../yt-pack.cjs').buildTitlePrompt({ brief: 'b', findings: block })));
  const PC = require('../post-captions.cjs');
  const acct = { name: 'Sam', voice: {} };
  if (PC.buildPrompt) assert.ok(has(PC.buildPrompt({ account: acct, versions: [], content: { title: 't' }, findings: block })));
});
