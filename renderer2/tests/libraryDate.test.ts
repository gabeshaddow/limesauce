// Library Outputs date filter: Today, Last 7 days, Last 30 days and Older, counted from local midnight.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inDateRange, filterOutputs } from '../src/lib/library.ts'

const now = new Date(2026, 11, 7, 15, 0, 0).getTime()
const at = (d: number, h = 12) => new Date(2026, 11, d, h).getTime()

test('date ranges count whole days from local midnight', () => {
  assert.equal(inDateRange(at(7, 0), 'today', now), true)
  assert.equal(inDateRange(at(6, 23), 'today', now), false)
  assert.equal(inDateRange(at(1, 0), '7d', now), true)
  assert.equal(inDateRange(new Date(2026, 10, 30, 23).getTime(), '7d', now), false)
  assert.equal(inDateRange(new Date(2026, 10, 8, 0).getTime(), '30d', now), true)
  assert.equal(inDateRange(new Date(2026, 10, 7, 23).getTime(), '30d', now), false)
  assert.equal(inDateRange(new Date(2026, 10, 7, 23).getTime(), 'older', now), true)
  assert.equal(inDateRange(at(7), 'any', now), true)
})

test('filterOutputs applies the date filter with the other filters', () => {
  const a = (id: string, mtime: number) => ({ id, title: id, type: 'video', origin: 'Clips', tags: [], mtime } as any)
  const list = [a('new', at(7)), a('week', at(3)), a('old', new Date(2026, 8, 1).getTime())]
  assert.deepEqual(filterOutputs(list, { date: 'today', now }).map(x => x.id), ['new'])
  assert.deepEqual(filterOutputs(list, { date: '7d', now }).map(x => x.id), ['new', 'week'])
  assert.deepEqual(filterOutputs(list, { date: 'older', now }).map(x => x.id), ['old'])
  assert.equal(filterOutputs(list, {}).length, 3)
})
