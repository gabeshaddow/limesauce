import test from 'node:test'
import assert from 'node:assert/strict'
import { foldLog, rowsFromLog } from '../src/figgsfield/core/engineLog.ts'
import { joinRows, originalOf } from '../src/figgsfield/core/runRows.ts'
import { hiddenRuns, setHidden } from '../src/figgsfield/core/runStore.ts'

const log = (jobId: string, over = {}) => ({ id: 'e-' + jobId, jobId, ts: 1000, modelId: 'm', modelName: 'Model', prompt: 'a barn', status: 'success', media: [{ url: 'http://127.0.0.1:8188/view?filename=' + jobId + '.png', type: 'image' }], ...over })
const art = () => ''
const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } }

test('everything the app ever made shows in the grid once, without sounds, failures or doubles', () => {
  const rows = rowsFromLog([log('a'), log('b', { ts: 3000, request: { aspectRatio: '9:16' } }), log('c', { status: 'error', media: [] }), log('d', { modelId: 'music-sfx' })], [], new Set(), art)
  assert.deepEqual(rows.map(r => r.requestId), ['a', 'b'])
  assert.equal(rows[1].ratio, '9 / 16')
  assert.deepEqual(joinRows(rows, []).map(r => r.requestId), ['b', 'a'], 'newest first')
  assert.equal(rowsFromLog([log('a'), log('b')], rows, new Set(), art).length, 0, 'already in the grid')
  assert.equal(rowsFromLog([log('z', { media: [{ url: rows[0].urls[0], type: 'image' }] })], rows, new Set(), art).length, 0, 'same file')
})

test('a changed picture keeps its shape and finds the one it was made from', () => {
  const [row] = rowsFromLog([log('b', { ratio: '1344 / 768', editOf: { id: 'local-a#0', filename: 'a.png', url: 'u' } })], [], new Set(), art)
  assert.deepEqual([row.ratio, row.meta, row.editOf], ['1344 / 768', 'Changed', { id: 'local-a#0', url: 'u' }])
  const [a] = rowsFromLog([log('local-a')], [], new Set(), art)
  assert.equal(originalOf([row, a], row.editOf)?.id, 'local-a#0')
  assert.equal(originalOf([{ ...a, id: 'local-a' }], row.editOf)?.id, 'local-a', 'the same run, stored by the page itself')
  assert.equal(originalOf([a], { id: 'local-a' })?.id, 'local-a#0')
  assert.equal(originalOf([row], row.editOf), null)
  assert.equal(originalOf([{ ...a, urls: [] }], row.editOf), null, 'nothing to show')
  assert.equal(originalOf([a], undefined), null)
})

test('a run taken off the grid stays off, and Undo brings it back', () => {
  const s = store() as never
  const [row] = rowsFromLog([log('a')], [], hiddenRuns(s), art)
  setHidden([row], true, s)
  assert.equal(rowsFromLog([log('a')], [], hiddenRuns(s), art).length, 0)
  setHidden([row], false, s)
  assert.equal(rowsFromLog([log('a')], [], hiddenRuns(s), art).length, 1)
})

test('a photo look keeps its name and its full words, also for a row saved before that', () => {
  const look = log('c', { prompt: 'Clay film', editOf: { id: '', filename: 'p.png', url: 'u' }, request: { prompt: 'Make it clay.', edit: { look: 'Clay film' } } })
  const [row] = rowsFromLog([look], [], new Set(), art)
  const want = { id: '', url: 'u', look: 'Clay film', words: 'Make it clay.' }
  assert.deepEqual(row.editOf, want)
  const old = { ...row, editOf: { id: '', url: 'u' } }
  const next = foldLog([old], [look], new Set(), art)
  assert.deepEqual(next[0].editOf, want)
  assert.equal(foldLog(next, [look], new Set(), art), next, 'reading again changes nothing')
})
