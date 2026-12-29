'use strict';
// Ship pass stage 2 (docs/v3/PRUNE.md, "Ship pass" Cut verdicts). Each check names something
// that was deleted because nothing used it, so it cannot quietly come back. Reads source only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const has = (rel) => fs.existsSync(path.join(ROOT, rel));
const code = (rel) => read(rel).split('\n').filter(l => !/^\s*(\/\/|\/?\*)/.test(l)).join('\n');

test('dead files and folders are gone', () => {
  for (const f of [
    'renderer2/src/components/LlmChat.tsx', 'renderer2/src/design/cards/Blooms.tsx', 'renderer2/src/lib/models.ts',
    'renderer2/src/higgsfield', 'renderer2/src/views/Higgsfield.css',
    'config/agent-roles.json', 'config/template-contract.schema.json', 'hermes-scripts', 'brag-output',
  ]) assert.equal(has(f), false, f);
  const css = read('renderer2/src/design/cards.css') + read('renderer2/src/design/tokens.css');
  assert.doesNotMatch(css, /\.bloom|--bloom-/);
  const panels = read('renderer2/src/components/panels.tsx');
  assert.doesNotMatch(panels, /AgentsPanel|AutomationPanel|BrainPanel/);
  assert.match(panels, /export function StatusStrip\(/, 'the status strip is the live part of that file');
});

test('bridges with no caller are gone from both sides', () => {
  const main = read('main.js'), preload = read('preload.js'), types = read('renderer2/src/lib/api/system.ts');
  assert.doesNotMatch(main, /cc:tasks:|cc:openDevTools|cc:preload:url|TASKS_FILE/);
  assert.doesNotMatch(preload, /tasksList|tasksAdd|tasksToggle|tasksRemove|preloadUrl|'herk'/);
  assert.doesNotMatch(types, /tasksList|tasksAdd|tasksToggle|tasksRemove|preloadUrl|toolsMd/);
  // The render bridge still allows exactly the operations that have a handler.
  const ops = /hf: \(op, \.\.\.args\) => \(\[([^\]]+)\]/.exec(preload)[1].replace(/['\s]/g, '').split(',');
  const handlers = read('hyperframes-ipc.cjs');
  for (const op of ops) assert.ok(handlers.includes(`ipcMain.handle('cc:hf:${op}'`), op);
  // Opening Obsidian and a models folder still works; the Xport launcher branch went with its palette entry.
  const open = main.slice(main.indexOf("ipcMain.handle('cc:open:app'"), main.indexOf("ipcMain.handle('cc:open:app'") + 600);
  assert.match(open, /id === 'obsidian'/);
  assert.doesNotMatch(open, /id === 'xport'/);
});

test('the palette has no Xport launcher, toolchain index or workspace folder actions', () => {
  const app = read('renderer2/src/App.tsx');
  assert.doesNotMatch(app, /Launch Xport Studio|Open toolchain index|toolsMd/);
  assert.doesNotMatch(app, /Open \$\{w\.label\} folder/);
  for (const kept of ["'Open Obsidian vault'", "'Open models folder'", "'Settings'"]) assert.ok(app.includes(kept), kept);
});

test('routes and records: no fireplace alias, no hidden fireplace or higgsfield record, no unused rail targets', () => {
  const contract = JSON.parse(read('config/route-aliases.json'));
  assert.equal('fireplace' in contract.aliases, false);
  assert.equal(contract.legacyRailIds.includes('fireplace'), false);
  const ws = JSON.parse(read('config/workspaces.json')).map(w => w.id);
  for (const id of ['fireplace', 'higgsfield', 'tools', 'faceless']) assert.equal(ws.includes(id), false, id);
  const rail = read('renderer2/src/lib/railNav.ts');
  assert.doesNotMatch(rail, /type: 'integrations'|type: 'automations'|studioSourceWorkspace|id === 'fireplace'/);
  // The old ids still open Control tabs.
  assert.match(rail, /id === 'integrations' \|\| id === 'health'/);
  assert.match(rail, /id === 'automations' \|\| id === 'schedule'/);
});

test('Figgsfield: no unreachable Files or Notes panel, no grid layout, no template launch chain', () => {
  const studio = read('renderer2/src/views/CreativeStudio.tsx');
  assert.doesNotMatch(studio, /StudioFiles|StudioNotes|launchTemplate|launchResult|FALLBACK_SOURCE|PROJECT_TOOLS|LocalTools/);
  for (const d of ['textvideo', 'effects', 'shots', 'jobs']) assert.ok(studio.includes(`disclosure === '${d}'`), d + ' still opens');
  const page = read('renderer2/src/figgsfield/ui/StudioPage.tsx');
  assert.doesNotMatch(page, /templateLaunch|onTemplateLaunched|templatePlane|GRID_LAYOUT|layout === /);
  assert.doesNotMatch(read('renderer2/src/figgsfield/ui/results/RunGrid.tsx'), /GRID_LAYOUT|GalleryLayoutContext/);
  const gallery = read('renderer2/src/components/TemplateGallery.tsx');
  assert.doesNotMatch(gallery, /onLaunch|launchFromPreflight|only=|onOpenComposer|launchResult/);
  assert.match(gallery, /taskFromPreflight/, 'task templates and recipes still open from the gallery');
});

test('YouTube: no hard-coded fireplace defaults and no More generators card', () => {
  const files = ['SearchMock', 'Keywords', 'Tools', 'Outliers', 'MyChannel'].map(f => 'renderer2/src/views/studio-iq/' + f + '.tsx').concat('renderer2/src/views/studio-iq/YtTools.tsx');
  for (const f of files) {
    const src = code(f);
    assert.doesNotMatch(src, /fireplace jazz|Fireplace jazz/, f);
    assert.doesNotMatch(src, /kind="fireplace"|kind === 'fireplace'|fireplace upload|fireplace videos/, f);
  }
  assert.doesNotMatch(read('renderer2/src/views/studio-iq/Tools.tsx'), /More generators/);
  // The ambience title formula stays for an owner whose niches are ambience ones. It is picked from their niches, not hard-coded.
  assert.match(read('renderer2/src/views/studio-iq/Tools.tsx'), /ambience=\{ambience\}/);
  assert.match(read('renderer2/src/views/studio-iq/YtTools.tsx'), /kind: ambience \? 'fireplace' : 'faceless'/);
  // The Fireplace idea group is the owner's own niche group: shown only when they have it.
  const ideas = read('renderer2/src/views/studio-iq/Ideas.tsx');
  assert.match(ideas, /const hasFire = niches\.some\(n => n\.group === 'fireplace'\) \|\| items\.some\(i => i\.group === 'fireplace'\)/);
  assert.match(ideas, /GROUPS\.filter\(\(\[g\]\) => g !== 'fireplace' \|\| hasFire\)/);
});

test('Credits: no credit for a cut tool card, and the idea credit for B-roll stays while B-roll does', () => {
  const credits = read('config/credits.json');
  assert.doesNotMatch(credits, /Motion graphics guide in Tools|matt-j-penny\/motion-graphics/, 'the Motion graphics card was cut in the ship pass');
  // Create > B-roll is live (stock-broll.cjs) and says where its idea came from, so that credit stays.
  assert.match(read('stock-broll.cjs'), /free-b-roll/);
  assert.match(credits, /"name": "free-b-roll"[^\n]*The idea for B-roll in Create/);
});

test('Templates: no template names the removed Fireplace maker as its example', () => {
  for (const f of ['config/templates.json', 'tests/fixtures/task-templates.json']) {
    const doc = JSON.parse(read(f));
    for (const t of doc.templates || []) for (const r of [].concat(t.example || [])) assert.notEqual(r.origin, 'Fireplace', (t.id || t.extends) + ' in ' + f);
  }
});
