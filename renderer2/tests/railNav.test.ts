import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RAIL_NAV, activeRailEntry, subnavSections, shellSubnav } from '../src/lib/railNav.ts'
import { DESTINATIONS } from '../src/lib/routeContract.ts'

test('rail lists the section 6 tabs in order, nothing under More', () => {
  const main = RAIL_NAV.flatMap(g => g.entries.map(e => e.label))
  assert.deepEqual(main, ['Home', 'Create', 'Figgsfield', 'Music', 'Tools', 'Library', 'Models', 'Notes', 'YouTube', 'Activity'])
  assert.deepEqual(RAIL_NAV.map(g => g.label), ['Make', 'Your things', 'Grow', 'This PC'])
  assert.deepEqual(RAIL_NAV.find(g => g.id === 'make')!.entries.map(e => e.label), ['Home', 'Create', 'Figgsfield', 'Music', 'Tools'])
  assert.equal(RAIL_NAV.find(g => g.id === 'more'), undefined)
})

test('every contract destination has exactly one rail entry', () => {
  const ids = RAIL_NAV.flatMap(g => g.entries).filter(e => !e.section).map(e => e.id)
  assert.deepEqual(ids.sort(), DESTINATIONS.map(d => d.id).sort())
})

test('Projects is a Library pill and Library lights up; Post moved to Tools; YouTube shows its three jobs', () => {
  const sections = (id: string) => DESTINATIONS.find(d => d.id === id)!.sections
  assert.equal(activeRailEntry('library', 'projects'), 'library')
  assert.equal(activeRailEntry('tools', 'post'), 'tools')
  assert.deepEqual(shellSubnav('youtube', null, sections).items, [
    { key: 'next', to: 'youtube', label: 'What to make', active: true },
    { key: 'write', to: 'youtube?tab=scripts', label: 'Write it', active: false },
    { key: 'doing', to: 'youtube?tab=channels', label: 'How it is doing', active: false },
  ])
  // Every page lights up exactly one job.
  for (const s of sections('youtube')) assert.equal(shellSubnav('youtube', s, sections).items.filter(i => i.active).length, 1, s)
  const onProjects = shellSubnav('library', 'projects', sections)
  assert.equal(onProjects.owner, 'library')
  assert.deepEqual(onProjects.items.map(i => [i.key, i.active]), [['outputs', false], ['projects', true], ['kits', false]])
  assert.equal(onProjects.items[1].to, 'library?tab=projects')
  const onKits = shellSubnav('library', 'kits', sections)
  assert.deepEqual(onKits.items.map(i => [i.key, i.active]), [['outputs', false], ['projects', false], ['kits', true]])
  assert.deepEqual(shellSubnav('control', 'health', sections).items.map(i => i.key), ['activity', 'needs', 'schedule', 'health'])
})

test('Models and Knowledge are real Library sections and light up on their own', () => {
  const lib = DESTINATIONS.find(d => d.id === 'library')!
  for (const s of ['models', 'knowledge']) assert.ok(lib.sections.includes(s), s)
  assert.equal(activeRailEntry('library', 'models'), 'models')
  assert.equal(activeRailEntry('library', 'knowledge'), 'knowledge')
  assert.equal(activeRailEntry('library', 'outputs'), 'library')
  assert.equal(activeRailEntry('control', 'health'), 'control')
})

test('Library sub-nav drops the sections the rail already owns', () => {
  assert.deepEqual(subnavSections('library', ['outputs', 'models', 'knowledge', 'kits']), ['outputs', 'kits'])
  assert.deepEqual(subnavSections('control', ['activity', 'needs']), ['activity', 'needs'])
})
test('Music and Tools are destinations with their own rail entries; Create has neither', () => {
  const make = RAIL_NAV.find(g => g.id === 'make')!.entries
  for (const id of ['music', 'tools']) {
    const e = make.find(x => x.id === id)!
    assert.deepEqual({ to: e.to, destination: e.destination, section: e.section }, { to: id, destination: id, section: undefined }, id)
    assert.equal(activeRailEntry(id, null), id)
    assert.ok(DESTINATIONS.some(d => d.id === id), id + ' is a contract destination')
  }
  const create = DESTINATIONS.find(d => d.id === 'create')!
  assert.ok(!create.sections.includes('music') && !create.sections.includes('tools'))
  assert.equal(activeRailEntry('create', 'clips'), 'create')
  const sections = (id: string) => DESTINATIONS.find(d => d.id === id)!.sections
  assert.deepEqual(shellSubnav('create', null, sections).items.map(i => i.key), ['clips', 'editor', 'broll', 'upscale', 'lyrics'])
  assert.deepEqual(shellSubnav('tools', null, sections).items, [], 'Tools has no section pills; its own list picks the tool')
  assert.deepEqual(subnavSections('library', ['outputs', 'models', 'knowledge', 'kits']), ['outputs', 'kits'])
})
