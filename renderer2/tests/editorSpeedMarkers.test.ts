// Editor speed changes and markers (Leftovers b).
// Run: node --test tests/editorSpeedMarkers.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { actionFor, addMarker, applyPatch, diff, itemEnd, itemLen, markersOf, nextMarker, removeMarker, renameMarker, setSpeed, splitItem, trimItem } from '../src/lib/editorTimeline.ts'

const base = () => ({ v: 2, id: 'p', name: 'T', ts: 0, width: 1080, height: 1920, fps: 30, items: [] as any[], texts: [] as any[], captions: { enabled: false, styleId: null, words: [] }, loudness: -14, preset: null }) as any
const two = () => ({ ...base(), items: [
  { id: 'a', track: 'v1', source: 'A', label: '', start: 0, inSec: 0, outSec: 4, volume: 1, muted: false, kf: { opacity: [{ t: 0, v: 1 }, { t: 4, v: 0 }] }, tin: null, takes: [] },
  { id: 'b', track: 'v1', source: 'B', label: '', start: 4, inSec: 0, outSec: 2, volume: 1, muted: false, kf: {}, tin: null, takes: [] },
  { id: 'm', track: 'a1', source: 'M', label: '', start: 4, inSec: 0, outSec: 2, volume: 1, muted: false, kf: {}, tin: null, takes: [] },
] })

test('setSpeed: 2x halves the length, stretches keyframes and ripples later items on the same lane only', () => {
  const p = setSpeed(two(), 'a', 2)
  const a = p.items.find((i: any) => i.id === 'a')
  assert.equal(a.speed, 2); assert.equal(itemLen(a), 2); assert.equal(itemEnd(a), 2)
  assert.deepEqual(a.kf.opacity.map((k: any) => k.t), [0, 2])
  assert.equal(p.items.find((i: any) => i.id === 'b').start, 2)
  assert.equal(p.items.find((i: any) => i.id === 'm').start, 4, 'the music lane does not move')
  const slow = setSpeed(two(), 'a', 0.25)
  assert.equal(itemEnd(slow.items[0]), 16); assert.equal(slow.items[1].start, 16)
  const back = setSpeed(p, 'a', 1)
  assert.equal('speed' in back.items[0], false); assert.equal(back.items[1].start, 4)
  assert.equal(setSpeed(two(), 'a', 99).items[0].speed, 4)
})

test('trim and split of a sped-up clip map timeline time to source time', () => {
  const p = setSpeed(two(), 'a', 2)
  const s = splitItem(p, 'a', 1)
  const [l, r] = s.project.items.filter((i: any) => i.source === 'A')
  assert.equal(l.outSec, 2); assert.equal(r.inSec, 2); assert.equal(r.start, 1); assert.equal(itemEnd(r), 2)
  const t = trimItem(p, 'a', 'out', 1.5)
  assert.equal(t.items[0].outSec, 3)
  const ti = trimItem(p, 'a', 'in', 0.5)
  assert.equal(ti.items[0].inSec, 1); assert.equal(ti.items[0].start, 0.5)
})

test('markers: M adds a named marker on the frame, no doubles, rename, remove, Shift+M jumps to the next', () => {
  assert.equal(actionFor({ key: 'm' }), 'marker')
  assert.equal(actionFor({ key: 'M', shiftKey: true }), 'nextMarker')
  let p = base()
  const a = addMarker(p, 2.01); p = a.project
  assert.deepEqual(markersOf(p).map(m => [m.t, m.name]), [[2, 'Marker 1']])
  assert.equal(addMarker(p, 2.005).project, p, 'same frame: no second marker')
  p = addMarker(p, 0.5).project
  assert.deepEqual(markersOf(p).map(m => m.t), [0.5, 2])
  p = renameMarker(p, a.id, 'Drop')
  assert.equal(markersOf(p)[1].name, 'Drop')
  assert.equal(nextMarker(p, 0.6)!.name, 'Drop')
  assert.equal(nextMarker(p, 3)!.t, 0.5, 'wraps to the first')
  // Markers are part of undo/redo.
  const d = diff(base(), p)!
  assert.ok(d.fwd.top && 'markers' in d.fwd.top)
  assert.deepEqual(applyPatch(p, d.back).markers, undefined)
  p = removeMarker(p, a.id)
  assert.equal(markersOf(p).length, 1)
})
