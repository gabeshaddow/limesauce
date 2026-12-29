// Editor timeline model: ops, snapping, shortcuts and the command-pattern history.
// Run: node --test tests/editorTimeline.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  actionFor, addItem, addText, applyPatch, captionChunks, captionsFollow, setSpeed, splitText, trimTo, diff, emptyHistory, fmtTc, moveItem, nextShuttle, projectLength, record, redo,
  removeItem, rippleDelete, duplicateItem, keepOnly, setItem, setKeyframe, setText, setTransition, snap, snapFrame, snapMove, snapPoints, splitAt, splitItem, trimItem, undo, valueAt, removeKeyframe, moveText,
  type HistoryState,
} from '../src/lib/editorTimeline.ts'

const base = () => ({ v: 2, id: 'p', name: 'T', ts: 0, width: 1080, height: 1920, fps: 30, items: [] as any[], texts: [] as any[], captions: { enabled: false, styleId: null, words: [] }, loudness: -14, preset: null }) as any
const three = () => {
  let p = base()
  p = addItem(p, { id: 'a', source: 'A.mp4', inSec: 0, outSec: 10, label: 'a' })
  p = addItem(p, { id: 'b', source: 'B.mp4', inSec: 2, outSec: 12, label: 'b' })
  p = addItem(p, { id: 'c', source: 'C.mp4', inSec: 0, outSec: 10, label: 'c' })
  p = addItem(p, { id: 'm', track: 'a1', source: 'M.mp3', inSec: 0, outSec: 30, label: 'music' })
  return p
}

test('items append on their track; length is the picture length', () => {
  const p = three()
  assert.deepEqual(p.items.map((i: any) => [i.id, i.track, i.start]), [['a', 'v1', 0], ['b', 'v1', 10], ['c', 'v1', 20], ['m', 'a1', 0]])
  assert.equal(projectLength(p), 30)
})

test('split, trim, ripple delete, lift and moves between tracks', () => {
  let p = three()
  const s = splitItem(p, 'b', 14)
  p = s.project
  const L = p.items.find((i: any) => i.id === 'b'), R = p.items.find((i: any) => i.id === s.rightId)
  assert.deepEqual([L.start, L.inSec, L.outSec], [10, 2, 6]); assert.deepEqual([R.start, R.inSec, R.outSec], [14, 6, 12])
  p = trimItem(p, 'a', 'in', 2); const a = p.items.find((i: any) => i.id === 'a')
  assert.deepEqual([a.start, a.inSec, a.outSec], [2, 2, 10])
  p = trimItem(p, 'a', 'out', 8); assert.equal(p.items.find((i: any) => i.id === 'a').outSec, 8)
  const before = p.items.find((i: any) => i.id === 'c').start
  p = rippleDelete(p, 'b')
  assert.equal(p.items.find((i: any) => i.id === 'c').start, before - 4, 'later clip pulled left by the deleted length')
  assert.equal(p.items.find((i: any) => i.id === 'm').start, 0, 'other tracks untouched')
  p = removeItem(p, s.rightId!); assert.ok(!p.items.some((i: any) => i.id === s.rightId))
  p = moveItem(p, 'c', 3, 'v2'); assert.equal(p.items.find((i: any) => i.id === 'c').track, 'v2')
  p = moveItem(p, 'm', 1, 'v1'); assert.equal(p.items.find((i: any) => i.id === 'm').track, 'a1', 'music cannot go on a video track')
  p = splitAt(p, 5); assert.ok(p.items.filter((i: any) => i.source === 'M.mp3').length === 2, 'S splits everything under the playhead')
})

test('snapping to edges and the playhead; frame-accurate time', () => {
  const p = three()
  const pts = snapPoints(p, 7.5, 'b')
  assert.ok(pts.includes(10) && pts.includes(7.5) && pts.includes(20))
  assert.deepEqual(snap(9.93, pts, 0.1), { t: 10, to: 10 })
  assert.deepEqual(snap(9.5, pts, 0.1), { t: 9.5, to: null })
  assert.equal(snapMove(10.95, 9, pts, 0.1).start, 11, 'the tail edge snapped to 20')
  assert.equal(snapFrame(1.02, 30), 1.033); assert.equal(fmtTc(61.5, 30), '1:01.15')
})

test('keyframes, transitions and texts', () => {
  let p = three()
  p = setKeyframe(p, 'a', 'opacity', 0, 0); p = setKeyframe(p, 'a', 'opacity', 2, 1)
  const a = p.items.find((i: any) => i.id === 'a')
  assert.equal(valueAt(a, 'opacity', 1), 0.5); assert.equal(valueAt(a, 'scale', 1), 1)
  p = removeKeyframe(p, 'a', 'opacity', 0); assert.equal(p.items.find((i: any) => i.id === 'a').kf.opacity.length, 1)
  p = setTransition(p, 'b', { type: 'crossfade', dur: 0.5 }); assert.equal(p.items.find((i: any) => i.id === 'b').tin.type, 'crossfade')
  p = setTransition(p, 'm', { type: 'dip', dur: 1 }); assert.equal(p.items.find((i: any) => i.id === 'm').tin, null, 'transitions only on the video track')
  p = addText(p, { id: 't', text: 'Hi', startSec: 1, endSec: 3, x: 0.5, y: 0.8, size: 0.06, color: '#ffffff', box: false })
  p = moveText(p, 't', 5); assert.deepEqual([p.texts[0].startSec, p.texts[0].endSec], [5, 7])
})

test('20 undo/redo steps restore every state exactly (no corruption)', () => {
  let p = three(); let h: HistoryState = emptyHistory()
  const states = [JSON.stringify(p)]
  const ops: [string, (q: any) => any][] = [
    ['split', q => splitItem(q, 'b', 15).project], ['trim in', q => trimItem(q, 'a', 'in', 1)], ['trim out', q => trimItem(q, 'c', 'out', 27)],
    ['move', q => moveItem(q, 'c', 22)], ['to overlay', q => moveItem(q, 'a', 4, 'v2')], ['keyframe', q => setKeyframe(q, 'a', 'scale', 0, 0.5)],
    ['keyframe 2', q => setKeyframe(q, 'a', 'scale', 3, 1.2)], ['transition', q => setTransition(q, 'c', { type: 'slide', dur: 0.6 })],
    ['volume', q => setItem(q, 'm', { volume: 0.3 })], ['music kf', q => setKeyframe(q, 'm', 'volume', 0, 0)],
    ['add text', q => addText(q, { id: 'tx', text: 'Title', startSec: 0, endSec: 3, x: 0.5, y: 0.2, size: 0.07, color: '#ffffff', box: true })],
    ['edit text', q => setText(q, 'tx', { text: 'New title', color: '#ffe600' })], ['ripple', q => rippleDelete(q, 'b')],
    ['lift', q => removeItem(q, 'c')], ['add clip', q => addItem(q, { id: 'd', source: 'D.mp4', inSec: 0, outSec: 5 })],
    ['split all', q => splitAt(q, 2)], ['captions', q => ({ ...q, captions: { enabled: true, styleId: 'hormozi-education', words: [{ w: 'hi', s: 0.1, e: 0.4 }] } })],
    ['canvas', q => ({ ...q, width: 1920, height: 1080 })], ['rename', q => ({ ...q, name: 'Renamed' })], ['loudness', q => ({ ...q, loudness: -16 })],
  ]
  for (const [label, fn] of ops) { const next = fn(p); h = record(h, label, p, next); p = next; states.push(JSON.stringify(p)) }
  assert.equal(h.undo.length, 20)
  for (let i = 19; i >= 0; i--) { const r = undo(h, p)!; h = r.history; p = r.project; assert.equal(JSON.stringify(p), states[i], 'undo to state ' + i) }
  assert.equal(undo(h, p), null)
  for (let i = 1; i <= 20; i++) { const r = redo(h, p)!; h = r.history; p = r.project; assert.equal(JSON.stringify(p), states[i], 'redo to state ' + i) }
  // a new edit after undo clears the redo stack; history survives a JSON round trip (the autosave journal)
  const r = undo(h, p)!; const h2 = record(r.history, 'x', r.project, { ...r.project, name: 'Z' }); assert.equal(h2.redo.length, 0)
  const back = JSON.parse(JSON.stringify(h)) as HistoryState
  assert.equal(JSON.stringify(applyPatch(p, back.undo[back.undo.length - 1].back)), states[19])
  assert.equal(diff(p, p), null, 'no-op edits record nothing')
})

test('duplicate places a copy after the item and moves later items on that track', () => {
  const p = three()
  const d = duplicateItem(p, 'b')
  const copy = d.project.items.find((i: any) => i.id === d.copyId)
  assert.deepEqual([copy.start, copy.inSec, copy.outSec, copy.track], [20, 2, 12, 'v1'])
  assert.equal(d.project.items.find((i: any) => i.id === 'c').start, 30)
  assert.equal(d.project.items.find((i: any) => i.id === 'm').start, 0)
  assert.equal(actionFor({ key: 'd', ctrlKey: true }), 'duplicate')
})

test('shortcuts and J/K/L shuttle', () => {
  assert.equal(actionFor({ key: 'z', ctrlKey: true }), 'undo'); assert.equal(actionFor({ key: 'y', ctrlKey: true }), 'redo')
  assert.equal(actionFor({ key: 'Z', ctrlKey: true, shiftKey: true }), 'redo')
  assert.equal(actionFor({ key: 's' }), 'split'); assert.equal(actionFor({ key: 'Delete' }), 'ripple'); assert.equal(actionFor({ key: 'Delete', shiftKey: true }), 'lift')
  assert.equal(actionFor({ key: '+' }), 'zoomIn'); assert.equal(actionFor({ key: '-' }), 'zoomOut')
  assert.equal(actionFor({ key: 'j' }), 'shuttleBack'); assert.equal(actionFor({ key: 'k' }), 'stop'); assert.equal(actionFor({ key: 'l' }), 'shuttleFwd')
  assert.equal(nextShuttle(0, 1), 1); assert.equal(nextShuttle(1, 1), 2); assert.equal(nextShuttle(4, 1), 8); assert.equal(nextShuttle(8, 1), 8); assert.equal(nextShuttle(2, -1), -1)
  assert.deepEqual(captionChunks([{ w: 'a', s: 0, e: 0.2 }, { w: 'b', s: 0.3, e: 0.5 }, { w: 'c', s: 2, e: 2.2 }]).map(c => c.text), ['a b', 'c'])
})

test('keepOnly (Cut silences): kept parts play back to back, later items on the track close the gap, undo-safe', () => {
  const p = { ...base(), items: [
    { id: 'a', track: 'v1', source: 'a.mp4', start: 0, inSec: 0, outSec: 8, kf: { opacity: [{ t: 1, v: 0.5 }] } },
    { id: 'b', track: 'v1', source: 'b.mp4', start: 8, inSec: 0, outSec: 2 },
    { id: 'm', track: 'a1', source: 'm.mp3', start: 8, inSec: 0, outSec: 4 },
  ] }
  const r = keepOnly(p, 'a', [[0, 2.24], [3.8, 6.24], [9, 12]])
  assert.equal(r.pieces, 2)
  assert.equal(r.cutSec, 3.32)
  const v1 = r.project.items.filter((x: any) => x.track === 'v1')
  assert.deepEqual(v1.map((x: any) => [x.start, x.inSec, x.outSec]), [[0, 0, 2.24], [2.24, 3.8, 6.24], [4.68, 0, 2]])
  assert.equal(v1[0].id, 'a'); assert.deepEqual(v1[0].kf, {})
  assert.equal(r.project.items.find((x: any) => x.id === 'm').start, 8)
  assert.equal(p.items[0].outSec, 8)
  assert.equal(keepOnly(p, 'a', [[0, 8]]).pieces, 0)
  assert.equal(keepOnly(p, 'nope', [[0, 1]]).pieces, 0)
})

test('Fill covers the frame, Fit stays at 1', async () => {
  const { fillScale } = await import('../src/lib/editorTimeline.ts')
  assert.equal(fillScale({ width: 1920, height: 1080 }, { w: 1280, h: 720 }), 1)
  const s = fillScale({ width: 1080, height: 1920 }, { w: 1920, h: 1080 })
  // Shown whole, a wide clip is 1080 by 607.5 in a tall frame; filled it must reach 1920.
  assert.ok(607.5 * s >= 1920 && 607.5 * s < 1930, String(s))
})

// Captions are speech and titles sit on a picture: both used to stay where they were when a clip before them was cut out.
const spoken = () => {
  const p: any = { ...base(), items: [], texts: [{ id: 't1', text: 'Hi', startSec: 12, endSec: 14, x: 0.5, y: 0.5, size: 0.06, color: '#ffffff', box: false }] }
  const q = addItem(addItem(p, { id: 'a', source: 'C:/a.mp4', outSec: 10 }), { id: 'b', source: 'C:/b.mp4', outSec: 10 })
  return { ...q, captions: { enabled: true, styleId: null, words: [{ w: 'one', s: 2, e: 3 }, { w: 'two', s: 6, e: 7 }, { w: 'three', s: 12, e: 13 }] } } as any
}
test('captions follow the clip they were spoken in', () => {
  const p = spoken()
  const del = captionsFollow(p, rippleDelete(p, 'a'))
  assert.deepEqual(del.captions.words, [{ w: 'three', s: 2, e: 3 }], 'the words of the removed clip go, the rest moves with its clip')
  assert.equal(del.texts[0].startSec, 2, 'the title moves with the picture under it')
  const swap = captionsFollow(p, { ...p, items: p.items.map((i: any) => ({ ...i, start: i.id === 'a' ? 10 : 0 })) })
  assert.deepEqual(swap.captions.words.map((w: any) => [w.w, w.s]), [['three', 2], ['one', 12], ['two', 16]], 'clips the other way round')
  const cut = splitItem(p, 'a', 5)
  assert.deepEqual(captionsFollow(p, cut.project).captions.words, p.captions.words, 'a split moves nothing')
  const fast = captionsFollow(p, setSpeed(p, 'a', 2))
  assert.deepEqual(fast.captions.words[1], { w: 'two', s: 3, e: 3.5 })
  assert.equal(fast.captions.words[2].s, 7)
  const copy = captionsFollow(p, duplicateItem(p, 'a').project)
  assert.equal(copy.captions.words.filter((w: any) => w.w === 'one').length, 2, 'a copy says the words again')
  const take = { ...p, items: p.items.map((i: any) => (i.id === 'a' ? { ...i, source: 'C:/take2.mp4' } : i)) }
  assert.deepEqual(captionsFollow(p, take).captions.words, p.captions.words, 'a new take keeps the words')
  const mine = { ...p, captions: { ...p.captions, words: [] } }
  assert.equal(captionsFollow(p, mine), mine, 'changing the captions themselves is left alone')
  const u = undo(record(emptyHistory(), 'x', p, del), del)!
  assert.deepEqual(u.project.captions, p.captions)
})
test('a text can be split, and Q and W cut to the playhead', () => {
  const p = spoken()
  const s = splitText(p, 't1', 13)
  assert.deepEqual(s.texts!.map(x => [x.startSec, x.endSec]), [[12, 13], [13, 14]])
  assert.equal(splitText(p, 't1', 3), p)
  assert.equal(trimTo(p, { kind: 'item', id: 'a' }, 'in', 4).items[0].inSec, 4)
  assert.equal(trimTo(p, { kind: 'item', id: 'a' }, 'out', 4).items[0].outSec, 4)
  assert.equal(trimTo(p, { kind: 'item', id: 'a' }, 'out', 15), p, 'not on that clip: nothing happens')
  assert.equal(trimTo(p, { kind: 'text', id: 't1' }, 'out', 13).texts![0].endSec, 13)
})
