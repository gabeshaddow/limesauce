'use strict';
// Faceless and Cinematics were taken out. No page, button, route, command or tool may lead to
// them, old links open Create, and records of old runs stay on disk without showing up as dead rows.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createJobsCore } = require('../jobs-core.cjs');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const walk = (d) => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(d + '/' + e.name) : [d + '/' + e.name]));

test('their files are gone and nothing loads them', () => {
  for (const f of ['cinematics.cjs', 'cinematics-ipc.cjs', 'faceless-ipc.cjs', 'faceless-pipeline.cjs', 'faceless-scenes.cjs', 'faceless-evidence.cjs', 'recipes-more.cjs', 'renderer2/src/views/Cinematics.tsx', 'renderer2/src/views/Faceless.tsx']) assert.equal(fs.existsSync(path.join(ROOT, f)), false, f);
  const code = [...fs.readdirSync(ROOT).filter((f) => /\.c?js$/.test(f)), ...walk('renderer2/src').filter((f) => /\.tsx?$/.test(f))];
  for (const f of code) assert.doesNotMatch(read(f), /cc:(faceless|cinematics):|faceless-(pipeline|ipc|scenes|evidence)|cinematics(-ipc)?\.cjs|recipes-more|openInFaceless|to: 'faceless'|openmontage/i, f);
});

test('every module the main process requires exists', () => {
  for (const f of fs.readdirSync(ROOT).filter((x) => /\.c?js$/.test(x))) for (const m of read(f).matchAll(/require\('(\.\/[^']+)'\)/g)) assert.ok(['', '.js', '.cjs', '.json'].some((x) => fs.existsSync(path.join(ROOT, m[1] + x))), f + ' needs ' + m[1]);
});

test('no screen names them', () => {
  for (const f of walk('renderer2/src').filter((x) => /\.tsx?$/.test(x))) {
    const text = read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    if (f.endsWith('lib/assets.ts')) continue; // the origin of videos made before stays a filter in Library
    assert.doesNotMatch(text, />[^<>{}'\n]*\b([Ff]aceless|Cinematics)\b|(label|title|hint|placeholder|sub)[:=]\s*['"`][^'"`\n]*\b(Faceless|faceless (idea|video|short|channel)|Cinematics)\b/, f);
  }
});

test('no capability, recipe, section or place leads there; old links open Create', () => {
  const caps = JSON.parse(read('config/capabilities.json'));
  assert.ok(!caps.capabilities.some((c) => /faceless|cinematics/.test(c.id + ' ' + c.page + ' ' + c.bridge)));
  assert.ok(!Object.keys(caps.pages).some((p) => /faceless|cinematics/.test(p)));
  assert.ok(!require('../recipes.cjs').RECIPES.some((r) => /faceless/.test(r.id)));
  const c = JSON.parse(read('config/route-aliases.json'));
  for (const d of c.destinations) assert.ok(!d.sections.some((s) => /faceless|cinematics/.test(s)), d.id);
  for (const id of ['faceless', 'cinematics']) assert.equal(id in c.places, false, id);
  const { resolveRoute } = require('../route-registry.cjs');
  for (const id of ['faceless', 'cinematics']) for (const link of [id, '#/' + id, 'create?tab=' + id]) { const r = resolveRoute(link); assert.deepEqual([r.destination, r.section, r.fallback], ['create', null, false], link); }
});

test('jobs of the removed tools are not listed, and stay in the store', () => {
  const at = new Date().toISOString();
  const job = (id, kind) => ({ id, kind, title: id, status: 'error', createdAt: at, updatedAt: at });
  const initial = { jobs: [job('faceless:1', 'faceless'), job('cin:1', 'cinematics'), job('r:1', 'recipe:faceless-breakout'), job('clips:1', 'clips')], steps: [{ jobId: 'faceless:1', name: 'edit', state: 'error' }, { jobId: 'clips:1', name: 'cut', state: 'error' }] };
  const ops = [];
  const store = { load: () => initial, apply: (op) => ops.push(op), close: () => {}, kind: 'memory' };
  const core = createJobsCore({ store });
  assert.deepEqual(core.list({ limit: 50 }).map((j) => j.id), ['clips:1']);
  assert.ok(!ops.some((o) => /delete|remove/.test(o.op)), 'nothing is deleted');
});

test('the untouched stock script prompt is hidden, an edited one stays, and neither is deleted', () => {
  const L = require('../prompt-library.cjs');
  const stock = { id: 'faceless-script', title: 'Faceless Shorts script prompt', target: 'chat', feature: 'Faceless pipeline', evaluator: 'judge', createdAt: '2026-10-18T18:20:33.996Z', updatedAt: '2026-10-18T18:20:33.996Z', tags: [], favorite: false, current: 1, versions: [{ v: 1, text: 'Write a vertical Short.', source: 'built in', date: '2026-10-18T18:20:33.996Z', approved: true, score: null }] };
  const seeds = [{ id: 'faceless-script', title: stock.title, target: 'chat', text: stock.versions[0].text }];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gone-pl-'));
  const lib = L.createLibrary({ dataDir: dir, seeds });
  assert.deepEqual(lib.list().map((p) => p.id), []); assert.equal(lib.status().count, 0);
  assert.ok(lib.get('faceless-script'), 'still in the file');
  assert.equal(lib.save({ id: 'faceless-script', text: 'My own wording.' }).ok, true);
  assert.deepEqual(lib.list().map((p) => p.id), ['faceless-script']);
});

test('Home ranking and the daily note: old breakout cards show their new title, and retired jobs are not counted', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gone-rank-'));
  fs.writeFileSync(path.join(dir, 'offers.json'), JSON.stringify({ offers: [{ id: 'o1', key: 'outlier:v1', type: 'outlier.found', state: 'open', title: 'Faceless Short from "Rain"', why: 'Breakout in rain: X, 5 views.', action: { kind: 'recipe', recipe: 'faceless-breakout', input: { outlier: 'v1' } }, createdAt: new Date().toISOString() }] }));
  const at = new Date().toISOString();
  const items = require('../needs-rank.cjs').collectWaiting({ dataDir: dir, jobs: [{ id: 'cinematics:1', kind: 'cinematics', status: 'error', title: 'C', updatedAt: at }, { id: 'clips:1', kind: 'clips', status: 'error', title: 'D', updatedAt: at }] });
  assert.deepEqual(items.map((i) => i.title), ['D'], 'breakouts are ideas, not waiting work');
  assert.deepEqual(require('../events-core.cjs').createEvents({ dataDir: dir }).list().map((o) => o.title), ['Breakout: "Rain"']);
});

test('an old project whose Faceless run stopped is not told to retry it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gone-pj-'));
  const pj = require('../projects-core.cjs').createProjects({ dataDir: dir });
  const p = pj.create({ title: 'Series', kind: 'faceless' }).project;
  for (const status of ['error', 'running']) {
    const f = path.join(dir, 'projects.json'); const doc = JSON.parse(fs.readFileSync(f, 'utf8'));
    doc.projects[0].jobs = [{ id: 'recipe:faceless-breakout:1', kind: 'recipe:faceless-breakout', status, title: 'x', at: new Date().toISOString() }];
    fs.writeFileSync(f, JSON.stringify(doc));
    const got = require('../projects-core.cjs').createProjects({ dataDir: dir }).get(p.id);
    assert.equal(got.jobs.length, 1, 'kept in the timeline'); assert.equal(got.next.page, 'home', status);
  }
});

test('page names the brain prompts teach are real pages', () => {
  const pages = Object.keys(JSON.parse(read('config/capabilities.json')).pages);
  const m = /tool that makes it \(([^)]*)\)/.exec(read('config/brain-modes.json'));
  assert.ok(m); assert.match(m[1], /studioiq for a script/); assert.ok(pages.includes('studioiq'));
});
