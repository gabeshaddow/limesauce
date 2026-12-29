// Editor monitor + text track helpers. Run: node --test tests/editorLive.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { activeTexts, clipAt, newText, timelineLength } from '../src/lib/editorLive.ts'

const p = { clips: [{ id: 'a', source: 'a.mp4', inSec: 2, outSec: 6, label: 'a' }, { id: 'b', source: 'b.mp4', inSec: 0, outSec: 3, label: 'b' }] } as any

test('timeline length and the clip under the playhead', () => {
  assert.equal(timelineLength(p), 7)
  assert.deepEqual(clipAt(p, 1.5), { clip: p.clips[0], index: 0, start: 0, offset: 1.5 })
  const b = clipAt(p, 5)!
  assert.equal(b.index, 1); assert.equal(b.start, 4); assert.equal(b.offset, 1)
  assert.equal(clipAt(p, 99)!.index, 1, 'past the end holds the last frame')
  assert.equal(clipAt({ clips: [] } as any, 1), null)
})

test('active texts follow the export rule and removed or blank items never show', () => {
  const tx = [{ id: '1', text: 'Hi', startSec: 1, endSec: 3 }, { id: '2', text: '  ', startSec: 0, endSec: 9 }] as any
  assert.deepEqual(activeTexts(tx, 2).map((x: any) => x.id), ['1'])
  assert.deepEqual(activeTexts(tx, 3.5), [])
  assert.deepEqual(activeTexts(tx.filter((x: any) => x.id !== '1'), 2), [], 'a removed item is gone at once')
})

test('new text starts at the playhead for 3 s inside the timeline', () => {
  const n = newText(5.5, 7)
  assert.equal(n.startSec, 5.5); assert.equal(n.endSec, 7)
  assert.equal(newText(1, 7).endSec, 4)
})
