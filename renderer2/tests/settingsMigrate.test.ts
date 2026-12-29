import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dropOldDefaults } from '../src/figgsfield/core/dials.ts'

test('the old damaged start values go, and what a person picked stays', () => {
  assert.deepEqual(dropOldDefaults({ byModel: { a: { steps: 15, cfg: 2, sampler: 'euler' }, b: { steps: 15, cfg: 1 }, c: { steps: 20, cfg: 2 } } }),
    { byModel: { a: { sampler: 'euler' }, b: { steps: 15, cfg: 1 }, c: { steps: 20, cfg: 2 } } })
  assert.deepEqual(dropOldDefaults(null), { byModel: {} })
})
