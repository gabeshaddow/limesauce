import test from 'node:test'
import assert from 'node:assert'
import { parseRelock, staysOpen, RELOCK_DEFAULT } from '../src/lib/knowledgeLock.ts'

test('relock settings parse safely with sane defaults', () => {
  assert.deepEqual(parseRelock(null), RELOCK_DEFAULT)
  assert.deepEqual(parseRelock('not json'), RELOCK_DEFAULT)
  assert.deepEqual(parseRelock('{"minutes":5,"onBlur":true}'), { minutes: 5, onBlur: true })
  assert.deepEqual(parseRelock('{"minutes":0}'), { minutes: 0, onBlur: RELOCK_DEFAULT.onBlur })
  assert.equal(parseRelock('{"minutes":-3}').minutes, RELOCK_DEFAULT.minutes)
  assert.equal(parseRelock('{"minutes":9999}').minutes, RELOCK_DEFAULT.minutes)
})

test('unlock once and it stays open, unless a relock was asked for in Settings', () => {
  assert.equal(staysOpen(RELOCK_DEFAULT), true)
  assert.equal(staysOpen({ minutes: 10, onBlur: false }), false)
  assert.equal(staysOpen({ minutes: 0, onBlur: true }), false)
})
