// Models page facts (Phase 4, fifth pass): last read, unused, disk by engine.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lastRead, isUnused, diskBreakdown, UNUSED_DAYS } from '../src/lib/modelEngines.ts'

const NOW = Date.parse('2026-12-07T12:00:00Z')
const daysAgo = (d: number) => new Date(NOW - d * 86400000).toISOString()

test('lastRead is the newest known time, null when none is known', () => {
  assert.equal(lastRead([]), null)
  assert.equal(lastRead([{}, { lastReadAt: 'nope' }]), null)
  assert.equal(lastRead([{ lastReadAt: daysAgo(90) }, { lastReadAt: daysAgo(3) }, {}]), Date.parse(daysAgo(3)))
})

test('isUnused only when every file is known and all are older than the window', () => {
  assert.equal(isUnused([], NOW), false)
  assert.equal(isUnused([{ lastReadAt: daysAgo(UNUSED_DAYS + 5) }], NOW), true)
  assert.equal(isUnused([{ lastReadAt: daysAgo(UNUSED_DAYS - 5) }], NOW), false)
  // One part read recently means the engine is in use.
  assert.equal(isUnused([{ lastReadAt: daysAgo(200) }, { lastReadAt: daysAgo(1) }], NOW), false)
  // An unknown time never counts as unused.
  assert.equal(isUnused([{ lastReadAt: daysAgo(200) }, {}], NOW), false)
})

test('diskBreakdown sorts largest first, drops empty engines, folds loose files into Other', () => {
  const rows = diskBreakdown(
    [{ engine: { id: 'a', label: 'A' }, bytes: 5 }, { engine: { id: 'b', label: 'B' }, bytes: 0 }, { engine: { id: 'c', label: 'C' }, bytes: 20 }],
    [{ bytes: 3 }, { bytes: 4 }],
  )
  assert.deepEqual(rows.map(r => [r.id, r.bytes]), [['c', 20], ['other', 7], ['a', 5]])
  assert.deepEqual(diskBreakdown([], []), [])
})
