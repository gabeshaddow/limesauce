// Rail composition + alias routing (Phase 3 Figgsfield consolidation).
// Run: node --test tests/rail.test.ts (node strips types natively)
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PRIMARY_DESTINATIONS, RAIL_NAV, resolveRailTarget, RAIL_MAX } from '../src/lib/railNav.ts'
import type { Workspace } from '../src/lib/api.ts'

// The primaries come from the route contract alone: workspace records never add a rail button.
const primaryIds = () => PRIMARY_DESTINATIONS.map(p => p.id)
const railIds = () => RAIL_NAV.flatMap(g => g.entries.map(e => e.id))

const WS: Workspace[] = [
  { id: 'music', label: 'Music Generator', color: '#7c5cff', folder: 'C:/m' },
  { id: 'higgsfield', label: 'Higgsfield FREE', color: '#d29922', folder: 'C:/h', hidden: true, pins: [{ name: 'a', url: 'https://a' }] },
  { id: 'mission', label: 'Mission', color: '#000' },
  { id: 'models', label: 'Models', color: '#58a6ff', folder: 'C:/models' },
]

test('hidden and mission workspaces get no rail button of their own', () => {
  const ids = primaryIds()
  // The 'higgsfield' primary is the contract destination (the Figgsfield tab),
  // not the hidden 'higgsfield' workspace record.
  assert.equal(ids.filter(id => id === 'higgsfield').length, 1, 'one higgsfield primary, from the contract')
  assert.ok(!ids.includes('mission'))
  assert.deepEqual(ids, ['home', 'create', 'higgsfield', 'music', 'tools', 'library', 'youtube', 'control'])
  assert.ok(!railIds().includes('mission'))
})

test('knowledge remains a contextual task, not an eighth primary', () => {
  assert.ok(!primaryIds().includes('memory'))
  assert.deepEqual(resolveRailTarget('memory', WS), { type: 'memory' })
})

test('Figgsfield is a primary rail tab and opens the studio view', () => {
  assert.deepEqual(resolveRailTarget('higgsfield', WS), { type: 'studio' })
  assert.deepEqual(resolveRailTarget('studio', WS), { type: 'studio' })
  assert.ok(RAIL_NAV.flatMap(g => g.entries).some(e => e.id === 'higgsfield' && e.label === 'Figgsfield'), 'the Figgsfield tab is in the rail')
})

test('models route remains available when config lacks a models workspace', () => {
  assert.ok(!primaryIds().includes('models'), 'Models is a Library section, not a primary')
  assert.deepEqual(resolveRailTarget('models', []), { type: 'models' })
})

test("'higgsfield' alias routes to the studio view; studio id still works", () => {
  assert.deepEqual(resolveRailTarget('higgsfield', WS), { type: 'studio' })
  assert.deepEqual(resolveRailTarget('creative-studio', WS), { type: 'studio' })
  assert.deepEqual(resolveRailTarget('studio', WS), { type: 'studio' })
})

test('other ids keep their old targets; unknown id resolves to null', () => {
  assert.deepEqual(resolveRailTarget('home', WS), { type: 'home' })
  assert.deepEqual(resolveRailTarget('models', WS), { type: 'models' })
  assert.deepEqual(resolveRailTarget('music', WS), { type: 'music' })
  assert.deepEqual(resolveRailTarget('tools', WS), { type: 'tools' }, 'Tools is its own page, with or without a workspace record')
  assert.deepEqual(resolveRailTarget('tools', []), { type: 'tools' })
  assert.deepEqual(resolveRailTarget('fleet', WS), { type: 'fleet' })
  assert.deepEqual(resolveRailTarget('memory', WS), { type: 'memory' })
  assert.deepEqual(resolveRailTarget('integrations', WS), { type: 'fleet', tab: 'health' })
  assert.deepEqual(resolveRailTarget('automations', WS), { type: 'fleet', tab: 'schedule' })
  assert.deepEqual(resolveRailTarget('opportunities', WS), { type: 'projects' })
  assert.deepEqual(resolveRailTarget('kits', WS), { type: 'kits' })
  assert.deepEqual(resolveRailTarget('clips', WS), { type: 'clips' })
  assert.deepEqual(resolveRailTarget('upscale', WS), { type: 'upscale' })
  assert.deepEqual(resolveRailTarget('editor', WS), { type: 'editor' }, 'the Editor has its own page again')
  assert.deepEqual(resolveRailTarget('post', WS), { type: 'post' })
  assert.deepEqual(resolveRailTarget('mission', WS), { type: 'mission' })
  assert.equal(resolveRailTarget('nope', WS), null)
})

test('a workspace record has no page of its own; the old Faceless and Cinematics ids open Create', () => {
  const ws: Workspace[] = [...WS, { id: 'secret', label: 'Secret', color: '#111', hidden: true }]
  assert.ok(!primaryIds().includes('secret') && !railIds().includes('secret'))
  assert.equal(resolveRailTarget('secret', ws), null)
  for (const id of ['faceless', 'cinematics']) assert.deepEqual(resolveRailTarget(id, ws), { type: 'create' }, id)
  assert.deepEqual(resolveRailTarget('xport', ws), { type: 'music', tab: 'xport' }, 'old Xport links open Xport Studio on Music')
})

test('eight primary destinations, no More; every primary once', () => {
  const full: Workspace[] = [
    { id: 'music', label: 'Music Generator', color: '#000' },
    { id: 'money', label: 'Money', color: '#000' },
    { id: 'higgsfield', label: 'Higgsfield FREE', color: '#000', hidden: true },
    { id: 'models', label: 'Models', color: '#000' },
    { id: 'tools', label: 'Tools', color: '#000' },
  ]
  const ids = primaryIds()
  assert.deepEqual(ids, ['home', 'create', 'higgsfield', 'music', 'tools', 'library', 'youtube', 'control'])
  assert.equal(new Set(ids).size, 8)
  assert.ok(ids.length <= RAIL_MAX, `${ids.length} primaries`)
  assert.equal(RAIL_MAX, 8)
  // The rail shows every primary once.
  for (const id of ids) assert.equal(railIds().filter(r => r === id).length, 1, id)
  // An old "tools" workspace record never shadows the Tools page.
  assert.deepEqual(resolveRailTarget('tools', full), { type: 'tools' })
  // Projects lives in Library; its links stay.
  assert.deepEqual(resolveRailTarget('projects', full), { type: 'projects' })
  assert.deepEqual(resolveRailTarget('project:pr-1', full), { type: 'projects', id: 'pr-1' })
})

test('a new workspace record never expands the rail', () => {
  assert.equal(primaryIds().length, 8)
  assert.ok(!railIds().includes('podcast'))
  assert.equal(resolveRailTarget('podcast', [{ id: 'podcast', label: 'Podcast', color: '#000' }]), null)
})

test('YouTube primary and legacy Studio IQ both route to its existing page', () => {
  assert.ok(PRIMARY_DESTINATIONS.some(p => p.id === 'youtube' && p.label === 'YouTube'))
  assert.deepEqual(resolveRailTarget('youtube', WS), { type: 'studioiq' })
  assert.deepEqual(resolveRailTarget('studioiq', WS), { type: 'studioiq' })
})
