import test from 'node:test'
import assert from 'node:assert/strict'
import { eventLine, folderLine, toggleFolder, folderName, TOP } from '../src/lib/brainHub.ts'

test('folder choices read plainly and never let a new folder in by surprise', () => {
  assert.equal(folderLine(null, 4), 'All folders'); assert.equal(folderLine([], 4), 'Shared memory only'); assert.equal(folderLine(['a'], 4), '1 folder'); assert.equal(folderLine(['a', 'b'], 4), '2 of 4 folders')
  assert.deepEqual(toggleFolder(null, ['a', 'b'], 'a'), ['b']); assert.deepEqual(toggleFolder(['b'], ['a', 'b'], 'a'), ['b', 'a'])
  assert.equal(folderName(TOP), 'Notes outside any folder')
})
test('the history says who did what', () => {
  const e = { id: '1', at: 0, ai: 'claude', name: 'Claude' }
  assert.equal(eventLine({ ...e, op: 'search', what: 'boat', count: 1 }), 'Claude searched for "boat" and got 1 note')
  assert.equal(eventLine({ ...e, op: 'save', what: 'Trip' }), 'Claude saved "Trip"')
  assert.equal(eventLine({ ...e, op: 'read', what: 'Plan and 2 more' }), 'Claude read Plan and 2 more')
})
