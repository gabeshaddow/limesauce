// Slice 4: the renderer-side contract consumer must resolve identically to the
// committed main-process registry (route-registry.cjs) on the same inputs.
// If the registry's semantics ever change, this test fails in the renderer
// suite before the shell drifts from the route contract.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { resolveContract, CONTRACT } from '../src/lib/routeContract.ts'

const registryModule = await import(new URL('../../route-registry.cjs', import.meta.url).href)
const registry = registryModule.default ?? registryModule
const workspaces = JSON.parse(fs.readFileSync(new URL('../../config/workspaces.json', import.meta.url), 'utf8'))

// The full input space the registry handles: every destination, every hidden
// alias, every declared section, legacy record ids, and the failure shapes.
const inputs = [
  'home', 'create', 'library', 'youtube', 'projects', 'control',
  'studio', 'clips', 'fireplace', 'upscale', 'editor', 'music', 'faceless',
  'studioiq', 'fleet', 'money', 'opportunities', 'memory', 'tools', 'models', 'kits',
  'higgsfield', 'creative-studio', 'mission', 'agents', 'activity', 'needs',
  'integrations', 'health', 'automations', 'schedule',
  'studio?tab=create', 'studio?tab=effects', 'studio?tab=shots',
  'studio?tab=assets', 'studio?tab=models', 'studio?tab=jobs', 'studio?tab=files', 'studio?tab=notes',
  'studio:assets', 'studio:jobs', 'studio:notes', 'studio:', 'studio',
  'studioiq?tab=keywords', 'studioiq?tab=rank', 'studioiq:outliers', 'studioiq',
  'control?tab=activity', 'control?tab=needs', 'control?tab=schedule', 'control?tab=health', 'control?tab=bogus',
  'library?tab=outputs', 'library?tab=projects', 'library?tab=post', 'post', 'library?tab=models', 'library?tab=knowledge', 'library?tab=bogus',
  'youtube?tab=channels', 'youtube?tab=trends', 'youtube?tab=bogus',
  'projects?tab=bogus', 'create:not-a-section',
  'tools?tool=gif', 'tools?tab=bogus', 'create?tab=tools', 'create?tab=music', 'create:tools', 'create:music', 'create?tab=clips', 'music?tab=bogus',
  'project:42', 'project:pr-1', 'project:', 'not-a-alias', 'totally/unknown', 'https://example.com/x', 'xport',
]

test('the renderer port resolves every registry input identically (destination, section, reason, known, record id)', () => {
  assert.equal(CONTRACT.version, registry.loadContract().version)
  for (const input of inputs) {
    const a = registry.resolveRoute(input, { workspaces })
    const b = resolveContract(input, workspaces)
    assert.equal(b.destination, a.destination, `destination for ${input}`)
    assert.equal(b.section, a.section, `section for ${input}`)
    assert.equal(b.reason, a.reason, `reason for ${input}`)
    assert.equal(b.known, a.known, `known for ${input}`)
    assert.equal(b.record?.id, a.record?.id, `record for ${input}`)
    assert.equal(b.record?.kind, a.record?.kind, `record kind for ${input}`)
  }
})

test('unknown and invalid input lands on a declared destination, never null', () => {
  // Truly unknown input lands on the declared fallback (home).
  for (const input of ['', '   ', '%zz', 'nope']) {
    const a = registry.resolveRoute(input, { workspaces })
    const b = resolveContract(input, workspaces)
    assert.equal(a.destination, 'home')
    assert.equal(b.destination, 'home')
    assert.equal(a.known, b.known)
    assert.equal(b.reason, a.reason)
  }
  // A known destination with an undeclared section opens the destination default,
  // not the fallback — the registry documents the reason either way.
  for (const input of ['create:nope', 'create:not-a-section']) {
    const a = registry.resolveRoute(input, { workspaces })
    const b = resolveContract(input, workspaces)
    assert.equal(a.destination, 'create')
    assert.equal(b.destination, a.destination)
    assert.equal(b.section, a.section)
    assert.equal(b.known, a.known)
    assert.equal(b.reason, a.reason)
  }
})

test('contract shape: exactly the eight destinations, one level of sections, no second tier', () => {
  assert.deepEqual(CONTRACT.destinations.map(d => d.id), ['home', 'create', 'higgsfield', 'music', 'tools', 'library', 'youtube', 'control'])
  assert.equal(CONTRACT.railMax, 8)
  for (const d of CONTRACT.destinations) {
    assert.equal(typeof d.label, 'string')
    assert.ok(Array.isArray(d.sections))
    for (const s of d.sections) {
      assert.equal(typeof s, 'string')
      assert.ok(!s.includes(':'), 'sections are one level: no nested ids')
    }
  }
  assert.ok(!('more' in CONTRACT))
})
