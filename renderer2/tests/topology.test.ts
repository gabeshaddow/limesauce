// Connection map layout (lib/topology.ts). Run: node --test tests/topology.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { layoutConnections, healthOf, shortName, mapSummary, leafDetail, linkPath } from '../src/lib/topology.ts'

const r = (id: string, status: any, extra: object = {}) => ({
  id, name: id, status, capabilities: [], lastVerified: null, configComplete: true, missing: [], error: null, repair: null, evidence: '', ...extra,
}) as any

test('groups services under This PC, Hermes and Other', () => {
  const m = layoutConnections([r('comfyui', 'connected'), r('hermes', 'connected'), r('discord', 'needs_auth'), r('newthing', 'error')])
  assert.deepEqual(m.hubs.map(h => h.id), ['pc', 'hermes', 'other'])
  assert.deepEqual(m.hubs[0].leaves.map(l => l.id), ['comfyui'])
  assert.deepEqual(m.hubs[1].leaves.map(l => l.id), ['discord'])
  assert.deepEqual(m.hubs[2].leaves.map(l => l.id), ['newthing'])
})

test('empty groups are left out, Hermes stays when its own record exists', () => {
  const m = layoutConnections([r('hermes', 'error')])
  assert.deepEqual(m.hubs.map(h => h.id), ['hermes'])
  assert.equal(m.hubs[0].health, 'bad')
})

test('This PC hub is up when any service under it is up', () => {
  const m = layoutConnections([r('comfyui', 'disconnected'), r('llama', 'connected')])
  assert.equal(m.hubs[0].health, 'ok')
})

test('leaves never overlap and the map fits them', () => {
  const recs = ['comfyui', 'llama', 'faceless', 'obsidian', 'postiz', 'xport', 'hermes', 'claude', 'openai', 'codex', 'discord', 'composio'].map(id => r(id, 'connected'))
  const m = layoutConnections(recs, { rowH: 26 })
  const ys = m.hubs.flatMap(h => h.leaves.map(l => l.y))
  for (let i = 1; i < ys.length; i++) assert.ok(ys[i] - ys[i - 1] >= 26)
  assert.ok(Math.max(...ys) < m.height)
  assert.ok(m.hubs.every(h => h.y > 0 && h.y < m.height))
})

test('counts, summary and words', () => {
  const m = layoutConnections([r('comfyui', 'connected'), r('discord', 'needs_auth'), r('xport', 'disconnected')])
  assert.equal(mapSummary(m), '1 of 3 connected, 1 needs a sign-in, 1 off.')
  assert.equal(mapSummary(layoutConnections([])), 'No connections reported yet.')
  assert.equal(healthOf('unknown'), 'idle')
  assert.equal(shortName({ id: 'x', name: 'Postiz (local)' }), 'Postiz')
  assert.equal(shortName({ id: 'codex', name: 'Codex (Hermes ChatGPT login)' }), 'Codex')
})

test('detail prefers the fix the person can do', () => {
  assert.equal(leafDetail(r('a', 'needs_auth', { repair: { kind: 'user-action', label: 'x', target: 'Do this.' } })), 'Do this.')
  assert.equal(leafDetail(r('a', 'error', { error: 'Broke.' })), 'Broke.')
  assert.equal(leafDetail(r('a', 'connected', { evidence: 'port open' })), 'port open')
  assert.match(linkPath(0, 10, 100, 50), /^M0 10 C50 10 50 50 100 50$/)
})

test('Discord that is set up but failing is not counted as off', () => {
  const m = layoutConnections([r('comfyui', 'connected'), r('discord', 'error', { setUp: true }), r('xport', 'disconnected')])
  assert.equal(m.hubs.flatMap(h => h.leaves).find(l => l.id === 'discord')!.health, 'fix')
  assert.equal(mapSummary(m), '1 of 3 connected, 1 set up but not working, 1 off.')
})
