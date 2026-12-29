// docs/redesign/PLAN.md slice 2: versioned route/task alias contract.
//
// Verifies the route registry (route-registry.cjs + config/route-aliases.json):
// every one of the 17 old rail destinations and the hidden aliases resolve to
// the primary destinations (nine since Music and Tools got their own pages),
// the railMax and one-level selector
// constraints are enforced at the registry level, and unknown routes resolve
// to a recoverable state instead of a dead end. Pure unit tests — no
// backends, no Electron, no user data.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const registry = require('../route-registry.cjs');
const contract = require('../config/route-aliases.json');

// Ship pass (2026-12-18): Music and Tools are destinations of their own, and Projects is a Library section and Schedule post a Tools one (2026-12-22), so eight primaries.
const PRIMARY = ['home', 'create', 'higgsfield', 'music', 'tools', 'library', 'youtube', 'control'];

// The old-to-new map from PLAN.md (docs/redesign/PLAN.md, "Old-to-new map").
const EXPECTED = {
  home: { destination: 'home', section: null },
  projects: { destination: 'library', section: 'projects' },
  studio: { destination: 'higgsfield', section: null },
  clips: { destination: 'create', section: 'clips' },
  upscale: { destination: 'create', section: 'upscale' },
  editor: { destination: 'create', section: 'editor' },
  post: { destination: 'tools', section: 'post' },
  studioiq: { destination: 'youtube', section: null },
  fleet: { destination: 'control', section: null },
  money: { destination: 'library', section: 'projects' },
  opportunities: { destination: 'library', section: 'projects' },
  memory: { destination: 'library', section: 'knowledge' },
  tools: { destination: 'tools', section: null }, // its own page since the ship pass
  models: { destination: 'library', section: 'models' },
  kits: { destination: 'library', section: 'kits' },
  music: { destination: 'music', section: null }, // its own page since the ship pass
  faceless: { destination: 'create', section: null }, // the page is gone; the old link opens Create
};

test('shipped contract is versioned, valid, and exactly the eight primaries', () => {
  assert.ok(Number.isInteger(contract.version) && contract.version >= 1, 'version must be a positive integer');
  const v = registry.validateContract(contract);
  assert.deepEqual(v.ok, true, v.errors.join('; '));
  registry.assertContract();
  assert.equal(contract.railMax, 8);
  assert.deepEqual(contract.destinations.map(d => d.id), PRIMARY);
  assert.equal(contract.legacyRailIds.length, 17);
});

test('all 17 legacy rail destinations resolve to the primaries', () => {
  for (const id of contract.legacyRailIds) {
    const r = registry.resolveRoute(id);
    assert.equal(r.destination, EXPECTED[id].destination, `${id} -> destination`);
    assert.equal(r.section, EXPECTED[id].section, `${id} -> section`);
    assert.equal(r.known, true, `${id} must be a known route`);
    assert.equal(r.fallback, false, `${id} must not fall back`);
    assert.ok(PRIMARY.includes(r.destination), `${id} must land on a primary`);
  }
});

test('the primary destination ids resolve to themselves', () => {
  for (const id of PRIMARY) {
    const r = registry.resolveRoute(id);
    assert.equal(r.destination, id, id);
    assert.equal(r.known, true, id);
    assert.equal(r.fallback, false, id);
  }
});

test('higgsfield and creative-studio resolve to the Figgsfield destination; mission stays hidden', () => {
  const hf = registry.resolveRoute('higgsfield');
  assert.deepEqual(hf, {
    destination: 'higgsfield',
    section: null,
    record: null,
    alias: 'higgsfield',
    known: true,
    fallback: false,
    reason: null,
  });
  assert.equal(registry.resolveRoute('creative-studio').destination, 'higgsfield');
  assert.equal(registry.resolveRoute('creative-studio').section, null);
  assert.equal(registry.resolveRoute('mission').destination, 'home');
  assert.equal(registry.resolveRoute('mission').known, true);

  // Its generic workspace page is gone; the Xport tools are on Music.
  const xport = registry.resolveRoute('xport');
  assert.equal(xport.destination, 'music');
  assert.equal(xport.record, null);
  assert.equal(xport.known, true);
  assert.equal(xport.fallback, false);
});

test('studio legacy tabs follow the old-to-new map (path and legacy hash forms)', () => {
  const cases = {
    create: ['higgsfield', null],
    assets: ['library', 'outputs'],
    effects: ['higgsfield', null],
    shots: ['higgsfield', null],
    jobs: ['higgsfield', null],
    models: ['library', 'models'],
    files: ['library', 'knowledge'],
    notes: ['library', 'knowledge'],
  };
  for (const [tab, [dest, section]] of Object.entries(cases)) {
    const a = registry.resolveRoute('studio:' + tab);
    assert.equal(a.destination, dest, `studio:${tab} -> destination`);
    assert.equal(a.section, section, `studio:${tab} -> section`);
    const b = registry.resolveRoute('#/studio?tab=' + tab);
    assert.equal(b.destination, dest, `#/studio?tab=${tab} -> destination`);
    assert.equal(b.section, section, `#/studio?tab=${tab} -> section`);
  }
});

test('studioiq legacy tabs map to youtube with one-level research sections', () => {
  const cases = {
    keywords: ['youtube', null],
    ideas: ['youtube', 'ideas'],
    outliers: ['youtube', 'outliers'],
    trends: ['youtube', 'trends'],
    competitors: ['youtube', 'competitors'],
    channels: ['youtube', 'channels'],
    seo: ['youtube', 'seo'],
    rank: ['youtube', 'rank'],
    comments: ['youtube', 'comments'],
    scripts: ['youtube', 'scripts'],
    coach: ['youtube', 'coach'],
    tools: ['youtube', 'helpers'],
    captions: ['youtube', 'captions'],
  };
  for (const [tab, [dest, section]] of Object.entries(cases)) {
    const r = registry.resolveRoute('studioiq:' + tab);
    assert.equal(r.destination, dest, `studioiq:${tab} -> destination`);
    assert.equal(r.section, section, `studioiq:${tab} -> section`);
  }
});

test('fleet/agents sub-aliases keep their Control sections', () => {
  const cases = {
    agents: ['control', null],
    activity: ['control', 'activity'],
    needs: ['control', 'needs'],
    integrations: ['control', 'health'],
    health: ['control', 'health'],
    automations: ['control', 'schedule'],
    schedule: ['control', 'schedule'],
  };
  for (const [id, [dest, section]] of Object.entries(cases)) {
    const r = registry.resolveRoute(id);
    assert.equal(r.destination, dest, id);
    assert.equal(r.section, section, id);
    assert.equal(r.known, true, id);
  }
});

test('project:ID record routes keep working', () => {
  const r = registry.resolveRoute('project:42');
  assert.equal(r.destination, 'library');
  assert.deepEqual(r.record, { kind: 'project', id: '42' });
  assert.equal(r.known, true);
  assert.equal(r.fallback, false);
});

test('unknown routes resolve to a recoverable state, never a dead end', () => {
  for (const input of ['nope', '', undefined, '   ', 'weird:route:x', '#/', '#/ghost']) {
    const r = registry.resolveRoute(input);
    assert.ok(r, `resolution for ${JSON.stringify(input)} must exist`);
    assert.ok(PRIMARY.includes(r.destination), `recoverable destination for ${JSON.stringify(input)}: ${r.destination}`);
    assert.equal(r.fallback, true, `fallback for ${JSON.stringify(input)}`);
    assert.ok(r.reason, `reason for ${JSON.stringify(input)}`);
  }
});

test('known routes with malformed sections stay recoverable, never dead ends', () => {
  const cases = {
    'create:a:b': { destination: 'create', section: null },
    'studio:zzz': { destination: 'higgsfield', section: null },
    'library:xyz': { destination: 'library', section: null },
    'youtube:deep:nested': { destination: 'youtube', section: null },
  };
  for (const [input, want] of Object.entries(cases)) {
    const r = registry.resolveRoute(input);
    assert.equal(r.destination, want.destination, `${input} -> destination`);
    assert.equal(r.section, want.section, `${input} -> section (rejected sections drop to the default)`);
    assert.equal(r.known, true, input);
    assert.equal(r.fallback, false, input);
    assert.ok(r.reason, `reason for ${input}`);
  }
  const trailing = registry.resolveRoute('studio:');
  assert.equal(trailing.destination, 'higgsfield', 'trailing colon opens the default');
  assert.equal(trailing.section, null);
  assert.equal(trailing.known, true);
  const r2 = registry.resolveRoute('create:not-a-section');
  assert.equal(r2.destination, 'create');
  assert.equal(r2.section, null);
  assert.ok(r2.reason);
});

test('Tools and Music left Create: no Create section, and the old Create links land on their pages', () => {
  const create = contract.destinations.find(d => d.id === 'create');
  assert.deepEqual(create.sections, ['clips', 'editor', 'broll', 'upscale', 'lyrics']);
  for (const id of ['tools', 'music']) {
    assert.deepEqual(contract.destinations.find(d => d.id === id).sections, id === 'tools' ? ['post'] : [], id + ' sections');
    for (const link of ['#/' + id, id, 'create?tab=' + id, '#/create?tab=' + id, 'create:' + id]) {
      const r = registry.resolveRoute(link);
      assert.equal(r.destination, id, link);
      assert.equal(r.section, null, link);
      assert.equal(r.known, true, link);
      assert.equal(r.fallback, false, link);
    }
  }
  // The open tool is a view-level param the registry does not own: the link still lands on Tools.
  assert.equal(registry.resolveRoute('#/tools?tool=gif').destination, 'tools');
  assert.equal(registry.resolveRoute('#/tools?tool=gif').reason, null);
});

test('registry rejects more primary destinations than railMax', () => {
  const bad = structuredClone(contract);
  bad.destinations.push({ id: 'extra', label: 'Extra', hint: '', sections: [] });
  const v = registry.validateContract(bad);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some(e => e.includes('primary maximum')), v.errors.join('; '));
  assert.throws(() => registry.assertContract(bad), /primary maximum/);
});

test('registry rejects nested or malformed section selectors', () => {
  const nested = structuredClone(contract);
  nested.destinations.find(d => d.id === 'library').sections.push({ id: 'outputs', children: ['a', 'b'] });
  assert.ok(registry.validateContract(nested).errors.some(e => e.includes('one level only')), 'object section must fail');

  const colonSection = structuredClone(contract);
  colonSection.destinations.find(d => d.id === 'youtube').sections.push('deep:nested');
  assert.ok(registry.validateContract(colonSection).errors.some(e => e.includes('nested')), 'colon section must fail');

  const dup = structuredClone(contract);
  dup.destinations.find(d => d.id === 'library').sections.push('projects');
  assert.ok(registry.validateContract(dup).errors.some(e => e.includes('duplicate section')), 'duplicate section must fail');
});

test('registry rejects aliases that break the contract', () => {
  const missingDest = structuredClone(contract);
  missingDest.aliases.clips = { destination: 'nowhere', section: null };
  assert.ok(
    registry.validateContract(missingDest).errors.some(e => e.includes('not one of the')),
    'undeclared destination must fail'
  );

  const badSection = structuredClone(contract);
  badSection.aliases.clips = { destination: 'create', section: 'not-declared' };
  assert.ok(
    registry.validateContract(badSection).errors.some(e => e.includes('not declared')),
    'undeclared section must fail'
  );

  const missingLegacy = structuredClone(contract);
  delete missingLegacy.aliases.music;
  assert.ok(
    registry.validateContract(missingLegacy).errors.some(e => e.includes('music')),
    'a legacy rail id without an alias must fail'
  );

  const badFallback = structuredClone(contract);
  badFallback.fallback = { destination: 'ghost' };
  assert.ok(
    registry.validateContract(badFallback).errors.some(e => e.includes('fallback')),
    'missing fallback destination must fail'
  );
});

test('resolution degrades to a landing page even against a broken contract', () => {
  const bad = structuredClone(contract);
  delete bad.fallback;
  registry.validateContract(bad); // errors recorded; resolution must still be safe
  const r = registry.resolveWithContract(bad, 'definitely-not-a-route');
  assert.ok(PRIMARY.includes(r.destination), 'must still land on a declared destination');
  assert.equal(r.fallback, true);
});

test('sections stay one level per destination in the shipped data', () => {
  for (const d of contract.destinations) {
    for (const s of d.sections) {
      assert.equal(typeof s, 'string', `${d.id}: section is a flat string`);
      assert.ok(!s.includes(':'), `${d.id}: section "${s}" is one level only`);
    }
    assert.equal(new Set(d.sections).size, d.sections.length, `${d.id}: no duplicate sections`);
  }
});

test('the fireplace link is gone with the Fireplace maker: it is an unknown route with a recoverable landing', () => {
  assert.equal(contract.legacyRailIds.includes('fireplace'), false);
  assert.equal('fireplace' in contract.aliases, false);
  const r = registry.resolveRoute('fireplace');
  assert.equal(r.known, false);
  assert.equal(r.fallback, true);
  assert.equal(r.destination, 'home');
});

test('places: every section has one name in the contract, and a bad place is a contract error', () => {
  const c = registry.loadContract();
  for (const d of c.destinations) for (const s of d.sections) assert.ok(c.places[s] && c.places[s].label, s);
  const bad = (edit) => { const x = JSON.parse(JSON.stringify(c)); edit(x); return registry.validateContract(x).errors.join('\n'); };
  assert.match(bad((x) => { delete x.places.trends; }), /section "trends" has no label in places/);
  assert.match(bad((x) => { x.places.nowhere = { label: 'Nowhere' }; }), /place "nowhere" is not a destination, a section or an alias/);
  assert.match(bad((x) => { x.places.history.of = 'nope'; }), /"of" must name a declared destination/);
  // In-view places resolve through the same contract: Figgsfield > History.
  assert.equal(registry.resolveRoute(c.places.history.route).destination, 'higgsfield');
});
