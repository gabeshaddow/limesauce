// Studio Cancel helpers. Run: node --test tests/studioCancel.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newStudioJobId, cancelMessage, sortActive } from '../src/lib/studioCancel.ts'

test('job ids are unique and carry a safe prefix', () => {
  const a = newStudioJobId('Fireplace loop'), b = newStudioJobId('Fireplace loop')
  assert.match(a, /^fireplace-loop-[a-z0-9]+-[a-z0-9]+$/)
  assert.notEqual(a, b)
  assert.match(newStudioJobId(''), /^studio-/)
})

test('cancel results read as plain sentences', () => {
  assert.match(cancelMessage({ ok: true, state: 'removed' }), /taken out of the ComfyUI queue/)
  assert.match(cancelMessage({ ok: true, state: 'interrupted' }), /ComfyUI stopped it/)
  assert.match(cancelMessage({ ok: true, state: 'not-in-queue' }), /already finished/)
  assert.match(cancelMessage({ ok: false, error: 'ComfyUI is not answering' }), /^Could not cancel: ComfyUI is not answering\.$/)
  assert.match(cancelMessage(undefined), /Restart LimeSauce/)
  for (const s of ['removed', 'interrupted', 'before-queue', 'not-in-queue'] as const) assert.ok(!cancelMessage({ ok: true, state: s }).includes('\u2014'))
})

test('active jobs are newest first and the input is not mutated', () => {
  const list = [{ startedAt: 1 }, { startedAt: 3 }, { startedAt: 2 }]
  assert.deepEqual(sortActive(list).map(j => j.startedAt), [3, 2, 1])
  assert.deepEqual(list.map(j => j.startedAt), [1, 3, 2])
  assert.deepEqual(sortActive(null), [])
})
