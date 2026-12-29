// Library results list sort (lib/resultSort.ts). Run: node --test tests/resultSort.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sortResults, nextSort } from '../src/lib/resultSort.ts'

const r = (title: string, type: string, size: number, mtime: number, tool = '') => ({ title, type, size, mtime, source: { tool } })
const list = [r('clip 10', 'video', 50, 3, 'wan'), r('clip 2', 'image', 900, 1), r('Alpha', 'audio', 10, 2, 'ace')]

test('sortResults: name is natural and case-blind, size and date numeric', () => {
  assert.deepEqual(sortResults(list, 'name', 'asc').map(x => x.title), ['Alpha', 'clip 2', 'clip 10'])
  assert.deepEqual(sortResults(list, 'size', 'desc').map(x => x.size), [900, 50, 10])
  assert.deepEqual(sortResults(list, 'date', 'desc').map(x => x.mtime), [3, 2, 1])
  assert.deepEqual(list.map(x => x.title), ['clip 10', 'clip 2', 'Alpha'], 'input untouched')
})

test('sortResults: files with no model sort last either way', () => {
  assert.equal(sortResults(list, 'model', 'asc').at(-1)!.title, 'clip 2')
  assert.equal(sortResults(list, 'model', 'desc').at(-1)!.title, 'clip 2')
})

test('nextSort: same column flips, new column starts at its natural direction', () => {
  assert.deepEqual(nextSort({ key: 'date', dir: 'desc' }, 'date'), { key: 'date', dir: 'asc' })
  assert.deepEqual(nextSort({ key: 'date', dir: 'desc' }, 'name'), { key: 'name', dir: 'asc' })
  assert.deepEqual(nextSort({ key: 'name', dir: 'asc' }, 'size'), { key: 'size', dir: 'desc' })
})
