import test from 'node:test'
import assert from 'node:assert/strict'
import { gb, pullLine, pullPercent, pulling, type PullJob } from '../src/lib/modelPull.ts'
const j = (o: Partial<PullJob>): PullJob => ({ name: 'a:1', label: 'A', status: 'downloading', done: 0, total: 0, error: '', ...o })
test('download words and numbers', () => {
  assert.deepEqual([gb(7.72e9), gb(17.7e9), gb(911e6)], ['7.7 GB', '18 GB', '0.9 GB'])
  assert.deepEqual([pullPercent(j({})), pullPercent(j({ done: 999, total: 1000 })), pullPercent(j({ done: 10, total: 10 })), pullPercent(j({ status: 'done' }))], [0, 99, 99, 100])
  assert.match(pullLine(j({ done: 5e9, total: 10e9 })), /^5 GB of 10 GB, 50%/)
  assert.match(pullLine(j({ status: 'stopped', done: 5e9 })), /Continue picks up/)
  assert.equal(pullLine(j({ status: 'error', error: 'x' })), 'x')
  assert.deepEqual([pulling(null), pulling(j({})), pulling(j({ status: 'done' }))], [false, true, false])
})
