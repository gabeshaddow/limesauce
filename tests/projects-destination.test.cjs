'use strict';
// Slice 8 Projects: the next action is ONE primary action derived from real status (projects-core), Delivery
// is a click-only context action that never generates or approves, own work only, no revenue ledger.
// Also: a running job survives switching every primary destination (navigation never cancels).
// Owned scratch dirs, in-memory jobs-core and fixture job kinds only; no GPU, network or user data.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createProjects } = require('../projects-core.cjs');
const { createJobsCore } = require('../jobs-core.cjs');
const C = require('../capabilities.cjs');

const SRC = path.join(__dirname, '..', 'renderer2', 'src');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');
let P, R;
test.before(async () => {
  globalThis.window = { cc: {}, dispatchEvent() {}, addEventListener() {}, removeEventListener() {} };
  P = await import(pathToFileURL(path.join(SRC, 'lib', 'projects.ts')).href);
  R = await import(pathToFileURL(path.join(SRC, 'lib', 'routes.ts')).href);
});
test.after(() => { delete globalThis.window; });

function fixture() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'projects-dest-'));
  let jobs = []; let posts = [];
  const projects = createProjects({ dataDir, core: { list: () => jobs }, postJobs: () => posts, ffmpeg: null, fetchImpl: async () => { throw new Error('offline'); } });
  return { dataDir, projects, setJobs: (j) => { jobs = j; }, setPosts: (x) => { posts = x; }, done: () => fs.rmSync(dataDir, { recursive: true, force: true }) };
}

test('the primary action follows actual status: running -> watch, stopped -> retry, drafts -> review, published -> measure', () => {
  const f = fixture();
  try {
    const { project } = f.projects.create({ title: 'Night drive single', kind: 'song' });
    const at = '2026-11-01T10:00:00.000Z';
    const next = () => P.primaryAction(f.projects.get(project.id));
    // Idea: the kind's recipe (opens the launcher; its own Start click runs it).
    let a = next(); assert.equal(a.kind, 'recipe'); assert.equal(a.target, 'release-song');
    f.projects.attach(project.id, { jobs: [{ id: 'j1', title: 'Release song', status: 'queued', at }] });
    f.setJobs([{ id: 'j1', status: 'running', title: 'Release song', createdAt: at, steps: [{ label: 'Lyric video', state: 'running' }] }]);
    a = next(); assert.equal(a.label, 'Watch it being made'); assert.equal(a.target, 'activity');
    f.setJobs([{ id: 'j1', status: 'error', title: 'Release song', createdAt: at, updatedAt: at, error: 'ffmpeg exited 1', steps: [{ label: 'Lyric video', state: 'error' }] }]);
    a = next(); assert.equal(a.label, 'Fix what stopped'); assert.equal(a.target, 'needs'); assert.match(a.why, /ffmpeg/);
    f.setJobs([{ id: 'j1', status: 'done', title: 'Release song', createdAt: at, updatedAt: at }]);
    f.projects.attach(project.id, { drafts: [{ postJobId: 'post1', status: 'review', versions: 3, at }] });
    f.setPosts([{ id: 'post1', status: 'review', versions: [{ state: 'review' }] }]);
    a = next(); assert.equal(a.label, 'Check your posts'); assert.equal(a.target, 'post');
    f.setPosts([{ id: 'post1', status: 'done', versions: [{ state: 'published' }] }]);
    f.projects.attach(project.id, { links: [{ url: 'https://youtu.be/abcdefghijk', at }] });
    a = next(); assert.equal(a.kind, 'measure');
    // Exactly one primary action, always a click, never generation or approval.
    for (const x of [a]) { assert.equal(x.trigger, 'click'); assert.equal(x.generates, false); assert.equal(x.approves, false); }
  } finally { f.done(); }
});

test('Delivery is a click-only context action into Post: it never generates, approves or publishes', () => {
  const base = { next: { label: 'Run next step', kind: 'recipe', recipe: 'release-song' }, counts: { assets: 2, jobs: 1, drafts: 0, links: 0, results: 0 } };
  const d = P.deliveryAction(base);
  assert.deepEqual({ page: d.page, trigger: d.trigger, generates: d.generates, approves: d.approves, publishes: d.publishes, enabled: d.enabled }, { page: 'post', trigger: 'click', generates: false, approves: false, publishes: false, enabled: true });
  assert.equal(P.deliveryAction({ ...base, counts: { ...base.counts, assets: 0 } }).enabled, false, 'no source, no delivery');
  assert.equal(P.deliveryAction({ ...base, next: { label: 'Review drafts', kind: 'page', page: 'post' } }), null, 'one primary action, no duplicate');
  // The Projects surface has no approve/publish/generate path of its own; approval stays in Post + the registry.
  for (const rel of ['lib/projects.ts', 'views/Projects.tsx']) {
    const src = read(rel);
    assert.ok(!/'approve'|post\(\s*'approve'|studioGenerate|generate\(|schedule\(/.test(src), `${rel} has no approve/generate call`);
  }
  const reg = C.createRegistry();
  for (const caller of ['agent', 'recipe', 'chat', 'cron', 'mcp']) assert.equal(reg.approve('post.schedule', { drafts: ['d1'] }, { caller }).ok, false, caller);
  assert.equal(reg.get('post.schedule').needsApproval, true);
});

test('own releases and client work only; proof/test records are hidden, not deleted; no revenue ledger restored', () => {
  const list = [{ id: 'a', kind: 'song' }, { id: 'b', kind: 'client' }, { id: 'c', kind: 'clips', proof: true }, { id: 'd', kind: 'idea', source: 'test' }, { id: 'e', kind: 'proof-run' }];
  assert.deepEqual(P.ownProjects(list).map(p => p.id), ['a', 'b']);
  assert.equal(list.length, 5, 'input untouched');
  const projectsView = read('views/Projects.tsx');
  assert.match(projectsView, /ownProjects\(r\.projects/);
  for (const rel of ['views/Projects.tsx']) assert.ok(!/revenue ledger|money ledger|\.csv|text\/csv|<LineChart|<BarChart|recharts/i.test(read(rel)), `${rel} has no revenue chart/CSV/ledger`);
  // Money and Opportunities were cut in v3; Projects is a Library section.
  const contract = require('../config/route-aliases.json');
  assert.ok(contract.destinations.find(d => d.id === 'library').sections.includes('projects'));
});

test('a running job survives switching every primary destination and section; navigation never cancels', async () => {
  const core = createJobsCore({});
  let release;
  const gate = new Promise(r => { release = r; });
  core.define('fixture-render', { steps: [{ name: 'render', run: async () => { await gate; return { file: 'fixture.mp4' }; } }] });
  let cancels = 0;
  const realCancel = core.cancel; core.cancel = (...a) => { cancels++; return realCancel && realCancel(...a); };
  const started = core.start('fixture-render', {}, { title: 'Owned fixture job' });
  assert.equal(started.ok, true);
  await new Promise(r => setTimeout(r, 10));
  assert.equal(core.list().find(j => j.id === started.id).status, 'running');
  // Walk every destination and every declared section through the real route layer, twice.
  const contract = require('../config/route-aliases.json');
  const ws = [{ id: 'fireplace', label: 'Fireplace' }, { id: 'faceless', label: 'Faceless' }, { id: 'money', label: 'Money' }, { id: 'tools', label: 'Tools' }];
  const visited = new Set();
  for (let round = 0; round < 2; round++) for (const d of contract.destinations) for (const s of [null, ...d.sections]) {
    const r = R.resolveRoute('#/' + d.id + (s ? '?tab=' + s : ''), ws);
    assert.equal(r.unknown, undefined, d.id + ':' + s);
    assert.equal(R.primaryForView(r.view), d.id, d.id + ':' + s);
    visited.add(R.paneKey(r.view));
  }
  assert.ok(visited.size >= 15);
  assert.equal(core.list().find(j => j.id === started.id).status, 'running', 'still running after every switch');
  assert.equal(cancels, 0, 'navigation never called cancel');
  release();
  await started.promise;
  assert.equal(core.list().find(j => j.id === started.id).status, 'done');
  // The shell keeps every opened pane mounted (display toggle), and its navigation path has no cancel.
  const app = read('App.tsx');
  assert.match(app, /style=\{\{ display: curKey === k \? undefined : 'none' \}\}/);
  for (const k of ['outputs', 'projects', 'kits', 'memory', 'models']) assert.ok(app.includes(`pane('${k}',`), k);
  const nav = app.slice(app.indexOf('const setView ='), app.indexOf('const [kept, setKept]')) + app.slice(app.indexOf('const pick = (id: string)'), app.indexOf('const pickRef'));
  assert.ok(nav.length > 100 && !/cancel/i.test(nav), 'setView/pick never cancel');
});
