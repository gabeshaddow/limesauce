import test from 'node:test'
import assert from 'node:assert/strict'
import { columnsFor, rowsFor, rowSlice } from '../src/lib/virtualGrid.ts'
import { createPlaySlots, MAX_PLAYING } from '../src/lib/playSlots.ts'

test('columns match CSS auto-fill minmax', () => {
  assert.equal(columnsFor(0, 180, 12), 1)
  assert.equal(columnsFor(179, 180, 12), 1)
  assert.equal(columnsFor(372, 180, 12), 2) // 2*180 + 12
  assert.equal(columnsFor(371, 180, 12), 1)
  assert.equal(columnsFor(1200, 300, 16), 3)
})

test('rows and row slices cover every item once', () => {
  const items = Array.from({ length: 10 }, (_, i) => i)
  assert.equal(rowsFor(10, 3), 4)
  assert.equal(rowsFor(0, 3), 0)
  const seen = Array.from({ length: rowsFor(10, 3) }, (_, r) => rowSlice(items, r, 3)).flat()
  assert.deepEqual(seen, items)
})

test('at most three previews play; the oldest yields', () => {
  assert.equal(MAX_PLAYING, 3)
  const slots = createPlaySlots()
  const revoked: number[] = []
  const release = [1, 2, 3, 4].map(n => slots.acquire(() => revoked.push(n)))
  assert.deepEqual(revoked, [1])
  assert.equal(slots.playing(), 3)
  release[2]() // card 3 stops on its own
  assert.equal(slots.playing(), 2)
  slots.acquire(() => revoked.push(5))
  assert.deepEqual(revoked, [1])
  release[0]() // releasing a revoked slot is harmless
  assert.equal(slots.playing(), 3)
})
