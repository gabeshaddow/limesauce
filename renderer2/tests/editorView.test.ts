// Editor page helpers (ship pass): where a dropped file lands, which frames a clip shows, the ruler,
// the export choices and the words on the page. All pure, no DOM.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import {
  EXPORT_SHAPES, KEY_HELP, LANE_H, LANE_HINT, laneHeight, TEXT_STYLES, TRANSITION_CHOICES, ZOOM_MAX, ZOOM_MIN, addToBin, baseName, binFiles, clampZoom, dropPlace, exportFacts, fmtBytes, fmtClock,
  followScroll, itemLine, laneFor, mediaKind, monitorSize, nearestFrame, placeFile, presetId, rulerLabel, rulerStep, savedWord, shapeOf, sortDropped, startsAtZero, stem, stripTiles, textStyleOf, tileWidth, tookWord,
  transitionLabel, transitionNote, usesOf, whenWord, wrapText, zoomToFit,
} from '../src/lib/editorView.ts'
import { TRACKS, actionFor, emptyHistory, freeStart, isStill, itemEnd, moveItemFree, record, redo, setFades, trimItemFree, undo, FADE_MAX } from '../src/lib/editorTimeline.ts'

const require = createRequire(import.meta.url)
const G = require('../../editor-graph.cjs')
const P = (items: any[] = [], extra: any = {}): any => ({ id: 'p', name: 'p', width: 1080, height: 1920, fps: 30, items, texts: [], ...extra })
const IT = (o: any): any => ({ id: 'a', track: 'v1', source: 'C:/m/a.mp4', label: 'a', start: 0, inSec: 0, outSec: 4, volume: 1, muted: false, kf: {}, tin: null, takes: [], ...o })

test('files: what the editor takes, and the names it shows', () => {
  assert.equal(mediaKind('C:\\v\\a.MP4'), 'video'); assert.equal(mediaKind('a.webm'), 'video')
  assert.equal(mediaKind('song.mp3'), 'audio'); assert.equal(mediaKind('voice.WAV'), 'audio')
  assert.equal(mediaKind('notes.txt'), null); assert.equal(mediaKind('pic.png'), 'image'); assert.equal(mediaKind('a.JPG'), 'image'); assert.equal(mediaKind(''), null)
  assert.equal(baseName('C:\\v\\my clip.mp4'), 'my clip.mp4'); assert.equal(stem('C:/v/my.clip.mp4'), 'my.clip')
})

test('lanes: the page and the render agree, and every lane has a height and a plain hint', () => {
  assert.deepEqual(TRACKS.map(t => [t.id, t.kind]).sort(), G.TRACKS.map((t: any) => [t.id, t.kind]).sort(), 'the same lanes as the render')
  assert.deepEqual(TRACKS.map(t => t.name), ['Overlay', 'Video', 'Text', 'Captions', 'Music', 'Sound'], 'top to bottom on the page')
  for (const t of TRACKS) { assert.ok(LANE_H[t.id] >= 24, t.id); assert.ok(LANE_HINT[t.id], t.id); assert.ok(!/[—–]/.test(LANE_HINT[t.id])) }
  assert.ok(LANE_H.v1 > LANE_H.v2 && LANE_H.v1 > LANE_H.a1, 'the Video lane is the tallest')
})

test('a dropped file lands on the lane under the pointer when that lane can hold it', () => {
  assert.equal(laneFor('video', 'v2'), 'v2'); assert.equal(laneFor('video', 'v1'), 'v1')
  assert.equal(laneFor('video', 'a1'), 'v1', 'a video dropped on Music goes to Video')
  assert.equal(laneFor('video', 't1'), 'v1'); assert.equal(laneFor('video', null), 'v1')
  assert.equal(laneFor('audio', 'a2'), 'a2'); assert.equal(laneFor('audio', 'v1'), 'a1'); assert.equal(laneFor('audio', null), 'a1')
})

test('a drop snaps to frames, and to the end of a clip when snapping is on', () => {
  const p = P([IT({ id: 'a', start: 0, outSec: 4 })])
  const info = { file: 'C:/m/b.mp4', duration: 3, video: true, audio: true }
  const near = dropPlace(p, info, 'v1', 4.12, 40, 0, true)
  assert.deepEqual(near, { track: 'v1', start: 4, len: 3, to: 4 }, 'within 10 px of the end of the first clip')
  const far = dropPlace(p, info, 'v1', 6.011, 40, 0, true)
  assert.equal(far.start, 6); assert.equal(far.to, null)
  const off = dropPlace(p, info, 'v1', 4.12, 40, 0, false)
  assert.equal(off.start, 4.133, 'frame steps only'); assert.equal(off.to, null)
  assert.equal(dropPlace(P([]), info, 'v1', -2, 40, 0, true).start, 0)
  assert.equal(dropPlace(p, info, 'v1', -2, 40, 0, true).start, 4, 'never on top of the clip that is already there')
  assert.equal(dropPlace(p, { ...info, video: false }, 'v2', 1, 40, 0, false).track, 'a1')
  // The end of the dragged clip snaps too: a 3 s clip dropped at 0.9 ends at the 4 s edge.
  const p2 = P([IT({ id: 'a', start: 4, outSec: 4 })])
  assert.equal(dropPlace(p2, info, 'v2', 0.9, 40, 99, true).start, 1)
})

test('placing a file: at a spot on a lane, or at the end; the bin keeps each file once', () => {
  const p = P([IT({ id: 'a', start: 0, outSec: 4 })])
  const video = { file: 'C:/m/b.mp4', duration: 2.5, video: true, audio: false }
  const end = placeFile(p, video)
  const b = end.project.items.find((i: any) => i.id === end.id)
  assert.equal(b.track, 'v1'); assert.equal(b.start, 4, 'a click puts it after the last clip'); assert.equal(b.outSec, 2.5); assert.equal(b.hasAudio, false); assert.equal(b.label, 'b')
  const at = placeFile(p, video, { track: 'v2', start: 1.25 })
  const c = at.project.items.find((i: any) => i.id === at.id)
  assert.equal(c.track, 'v2'); assert.equal(c.start, 1.25)
  const snd = placeFile(p, { file: 'C:/m/s.mp3', duration: 9, video: false, audio: true })
  assert.equal(snd.project.items.find((i: any) => i.id === snd.id).track, 'a1')
  assert.equal(p.items.length, 1, 'the project passed in is not changed')

  const withBin = addToBin(p, ['C:/m/b.mp4', 'C:/m/b.mp4', 'C:/m/readme.txt', 'C:/m/s.mp3'])
  assert.deepEqual(withBin.bin, ['C:/m/b.mp4', 'C:/m/s.mp3'])
  assert.equal(addToBin(withBin, ['C:/m/b.mp4']), withBin, 'nothing new: the same object, so no undo step')
  assert.deepEqual(binFiles(withBin), ['C:/m/b.mp4', 'C:/m/s.mp3', 'C:/m/a.mp4'], 'files on the timeline are in the bin too')
  assert.equal(usesOf(withBin, 'C:/m/a.mp4'), 1); assert.equal(usesOf(withBin, 'C:/m/s.mp3'), 0)
})

test('the strip on a clip: the frame nearest each tile, only the part on screen, speed counted', () => {
  const frames = G.thumbTimes(10, 5).map((t: number) => ({ t, file: `f${t}.jpg` })) // 1 3 5 7 9
  assert.equal(nearestFrame(frames, 0)!.t, 1); assert.equal(nearestFrame(frames, 4.2)!.t, 5); assert.equal(nearestFrame(frames, 99)!.t, 9); assert.equal(nearestFrame([], 1), null)
  assert.equal(tileWidth(56, 1920, 1080), 100); assert.equal(tileWidth(56, 1080, 1920), 32); assert.equal(tileWidth(56, 0, 0), 100); assert.equal(tileWidth(20, 100, 1000), 24)
  // A 10 s clip at 40 px a second is 400 px: four 100 px tiles, mid points at 1.25, 3.75, 6.25, 8.75 s.
  const all = stripTiles({ frames, inSec: 0, speed: 1, pps: 40, width: 400, tileW: 100, from: 0, to: 400 })
  assert.deepEqual(all.map(t => [t.x, t.file]), [[0, 'f1.jpg'], [100, 'f3.jpg'], [200, 'f7.jpg'], [300, 'f9.jpg']])
  // Trimmed to start 4 s in, and played twice as fast: 3 s of timeline walks 6 s of the file.
  const fast = stripTiles({ frames, inSec: 4, speed: 2, pps: 40, width: 120, tileW: 60, from: 0, to: 120 })
  assert.deepEqual(fast.map(t => t.t), [5.5, 8.5]); assert.deepEqual(fast.map(t => t.file), ['f5.jpg', 'f9.jpg'])
  // Only the tiles on screen are made: a 4000 px clip seen through a 300 px window.
  const seen = stripTiles({ frames, inSec: 0, speed: 1, pps: 400, width: 4000, tileW: 100, from: 1000, to: 1300 })
  assert.deepEqual(seen.map(t => t.x), [1000, 1100, 1200, 1300])
  assert.deepEqual(stripTiles({ frames: [], inSec: 0, speed: 1, pps: 40, width: 400, tileW: 100, from: 0, to: 400 }), [])
  assert.deepEqual(stripTiles({ frames, inSec: 0, speed: 1, pps: 40, width: 0, tileW: 100, from: 0, to: 0 }), [])
})

test('zoom, ruler and scroll', () => {
  assert.equal(clampZoom(1), ZOOM_MIN); assert.equal(clampZoom(9999), ZOOM_MAX); assert.equal(clampZoom(NaN), 40)
  const z = zoomToFit(60, 1224)
  assert.ok(60 * z <= 1200 && 60 * z > 1100, 'a minute fits the lane with a little room: ' + z)
  assert.equal(zoomToFit(100000, 800), ZOOM_MIN); assert.equal(zoomToFit(0.2, 800), ZOOM_MAX)
  assert.equal(rulerStep(600), 0.25); assert.equal(rulerStep(80), 1); assert.equal(rulerStep(40), 2); assert.equal(rulerStep(8), 10); assert.equal(rulerStep(0.01), 1200)
  for (const pps of [6, 20, 40, 150, 600]) assert.ok(rulerStep(pps) * pps >= 70, 'labels do not crowd at ' + pps)
  assert.equal(rulerLabel(0, 1), '0s'); assert.equal(rulerLabel(42, 2), '42s'); assert.equal(rulerLabel(75, 5), '1:15'); assert.equal(rulerLabel(600, 60), '10:00')
  assert.equal(rulerLabel(1.5, 0.5), '1.5s'); assert.equal(rulerLabel(0.25, 0.25), '0.25s'); assert.equal(rulerLabel(61.5, 0.5), '1:01.5')
  assert.equal(followScroll(500, 0, 1000), 0, 'on screen: stay'); assert.equal(followScroll(980, 0, 1000), 900, 'near the right edge: page on')
  assert.equal(followScroll(100, 400, 1000), 60, 'left of the screen: come back'); assert.equal(followScroll(10, 400, 1000), 0); assert.equal(followScroll(5, 3, 0), 3)
  assert.deepEqual(monitorSize(800, 500, 1080, 1920), { width: 281, height: 500 }); assert.deepEqual(monitorSize(800, 500, 1920, 1080), { width: 800, height: 450 })
  assert.deepEqual(monitorSize(0, 500, 1080, 1920), { width: 0, height: 0 })
})

test('text styles and transitions only use what the render draws', () => {
  assert.deepEqual(TEXT_STYLES.map(s => s.label), ['Title', 'Middle', 'Lower third', 'Subtitle'])
  for (const s of TEXT_STYLES) {
    assert.equal(textStyleOf(s.patch), s.id)
    // Inside what the sliders (and the render) allow, so a preset is never cut down on save.
    assert.ok(s.patch.x >= 0.05 && s.patch.x <= 0.95 && s.patch.y >= 0.05 && s.patch.y <= 0.95 && s.patch.size >= 0.03 && s.patch.size <= 0.2, s.id)
  }
  assert.equal(textStyleOf({ x: 0.31, y: 0.5, size: 0.085, box: false }), null, 'moved by hand: no preset is lit')
  assert.deepEqual(TRANSITION_CHOICES.map(c => c.label), ['Cut', 'Fade', 'Cross dissolve', 'Slide'])
  for (const c of TRANSITION_CHOICES) if (c.id) assert.ok(G.TRANSITIONS.includes(c.id), c.id + ' is a transition the render knows')
  assert.equal(transitionLabel('crossfade'), 'Cross dissolve'); assert.equal(transitionLabel(null), 'Cut'); assert.equal(transitionLabel('dip'), 'Fade')
  const p = P([IT({ id: 'a', start: 0, outSec: 4 }), IT({ id: 'b', start: 4 }), IT({ id: 'c', start: 20 }), IT({ id: 'o', track: 'v2', start: 0 })])
  assert.equal(transitionNote(p, p.items[1]), '', 'a touches the start of b')
  assert.match(transitionNote(p, p.items[0]), /from black/); assert.match(transitionNote(p, p.items[2]), /from black/)
  assert.match(transitionNote(p, p.items[3]), /Video lane/)
})

test('fades: set from the inspector, never longer than the clip, gone at zero', () => {
  const p = P([IT({ id: 'a', outSec: 4 })])
  const a = (q: any) => q.items[0]
  assert.equal(a(setFades(p, 'a', { fadeIn: 1.25 })).fadeIn, 1.25)
  const both = setFades(setFades(p, 'a', { fadeIn: 3 }), 'a', { fadeOut: 3 })
  assert.equal(a(both).fadeIn, 3); assert.equal(a(both).fadeOut, 1, 'the fade out takes what is left of 4 s')
  assert.equal(a(setFades(p, 'a', { fadeIn: 99 })).fadeIn, 4); assert.equal(a(setFades(P([IT({ id: 'a', outSec: 60 })]), 'a', { fadeIn: 99 })).fadeIn, FADE_MAX)
  const cleared = setFades(both, 'a', { fadeIn: 0 })
  assert.ok(!('fadeIn' in a(cleared))); assert.equal(a(cleared).fadeOut, 1)
  assert.equal(a(setFades(p, 'a', { fadeIn: -3 })).fadeIn, undefined)
  // The render reads the same numbers.
  assert.deepEqual(G.fadesOf(G.cleanItem(a(both), 0)), { in: 3, out: 1 })
  assert.equal(itemEnd(a(both)), 4, 'a fade never moves a clip')
})

test('keys: split on S and on Ctrl+B, and the help lists the keys that work', () => {
  assert.equal(actionFor({ key: 's' }), 'split'); assert.equal(actionFor({ key: 'b', ctrlKey: true }), 'split'); assert.equal(actionFor({ key: 'B', metaKey: true }), 'split')
  assert.equal(actionFor({ key: 'b' }), null, 'B alone does nothing')
  assert.equal(actionFor({ key: ' ' }), 'playPause'); assert.equal(actionFor({ key: 'j' }), 'shuttleBack'); assert.equal(actionFor({ key: 'k' }), 'stop'); assert.equal(actionFor({ key: 'l' }), 'shuttleFwd')
  assert.equal(actionFor({ key: 'Delete' }), 'ripple'); assert.equal(actionFor({ key: 'Delete', shiftKey: true }), 'lift')
  assert.equal(actionFor({ key: 'z', ctrlKey: true }), 'undo'); assert.equal(actionFor({ key: 'y', ctrlKey: true }), 'redo')
  assert.equal(actionFor({ key: 'ArrowLeft' }), 'frameBack'); assert.equal(actionFor({ key: 'ArrowRight' }), 'frameFwd')
  const keys = KEY_HELP.map(k => k[0]).join(' ')
  for (const k of ['Space', 'J', 'K', 'L', 'Ctrl+B', 'Delete', 'Ctrl+Z', 'Ctrl+Y', 'Left', 'Right']) assert.ok(keys.includes(k), k + ' is in the help')
})

test('export: three shapes whose ids are real presets, and facts read from the file', () => {
  assert.deepEqual(EXPORT_SHAPES.map(s => s.ratio), ['9:16', '1:1', '16:9'])
  for (const s of EXPORT_SHAPES) for (const big of [false, true]) {
    const pr = G.PRESETS[presetId(s.id, big)]
    assert.ok(pr, presetId(s.id, big) + ' is a preset the render knows')
    assert.equal(pr.width * s.h, pr.height * s.w, 'and it has that shape')
  }
  assert.equal(G.PRESETS[presetId('9x16', false)].width, 1080); assert.equal(G.PRESETS[presetId('9x16', false)].height, 1920)
  assert.equal(shapeOf(1080, 1920), '9x16'); assert.equal(shapeOf(1080, 1080), '1x1'); assert.equal(shapeOf(1920, 1080), '16x9')
  assert.equal(fmtBytes(4769202), '4.5 MB'); assert.equal(fmtBytes(21988552), '21.0 MB'); assert.equal(fmtBytes(337598), '330 KB'); assert.equal(fmtBytes(2.5 * 1024 ** 3), '2.50 GB'); assert.equal(fmtBytes(12), '12 B')
  assert.equal(fmtClock(14), '0:14'); assert.equal(fmtClock(125.9), '2:05'); assert.equal(fmtClock(-1), '0:00')
  assert.equal(exportFacts({ outW: 1080, outH: 1920, outFps: 30, duration: 14, bytes: 4769202 }), '1080 x 1920 · 30 frames a second · 0:14 · 4.5 MB')
  assert.equal(exportFacts({ outW: 1920, outH: 1080, outFps: 0, duration: 3, bytes: 0 }), '1920 x 1080 · 0:03')
  const now = 1_000_000_000
  assert.equal(whenWord(now - 5000, now), 'just now'); assert.equal(whenWord(now - 5 * 60000, now), '5 min ago'); assert.equal(whenWord(now - 3 * 3600000, now), '3 h ago')
  assert.equal(whenWord(now - 30 * 3600000, now), 'yesterday'); assert.equal(whenWord(now - 4 * 86400000, now), '4 days ago')
  assert.equal(tookWord(1850), 'made in 1.9 s'); assert.equal(tookWord(42000), 'made in 42 s'); assert.equal(tookWord(125000), 'made in 2 min 5 s'); assert.equal(tookWord(0), '')
})

test('small words', () => {
  assert.equal(savedWord('saved'), 'Saved'); assert.equal(savedWord('saving'), 'Saving'); assert.equal(savedWord('error'), 'Not saved')
  assert.equal(itemLine(IT({ inSec: 1, outSec: 5, speed: 2 }), 30), '2.00 s on the timeline, at 2x · from 1.00 to 5.00 s of the file · 60 frames')
  assert.equal(itemLine(IT({ inSec: 0, outSec: 4 }), 30), '4.00 s on the timeline · from 0.00 to 4.00 s of the file · 120 frames')
})

test('the Editor page: plain words, no long dashes, design sizes only, nothing asked again and again', () => {
  const files = ['views/Editor.tsx', 'components/EditorTimeline.tsx', 'components/EditorMediaBin.tsx', 'components/EditorInspector.tsx', 'components/EditorLive.tsx', 'components/EditorExport.tsx', 'lib/editorView.ts']
  for (const f of files) {
    const src = readFileSync(new URL('../src/' + f, import.meta.url), 'utf8')
    const code = src.split('\n').filter(l => !l.trim().startsWith('//')).join('\n')
    assert.ok(!/[—–]/.test(code), f + ': no long dashes in the words on the page')
    assert.ok(!/text-\[\d/.test(code), f + ': type sizes come from the design tokens')
    assert.ok(!/\b(emerald|sky|amber|fuchsia|rose|violet|indigo|teal|cyan|purple|pink)-\d/.test(code), f + ': colours come from the design tokens')
    assert.ok(!/\busePoll\b|setInterval\([^)]*editorList/.test(code), f + ': no polling')
    assert.ok(!/Whisper|LUFS|ffmpeg|CapCut|Opus|HandBrake|Flowstage/.test(code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '')), f + ': no engine or other product names on the page')
  }
  // The only timers in the editor run while something is playing or being saved.
  const live = readFileSync(new URL('../src/components/EditorLive.tsx', import.meta.url), 'utf8')
  assert.equal((live.match(/setInterval\(/g) || []).length, 1, 'one interval: the J step, only while going back')
  assert.match(live, /if \(shuttle >= 0\) return\s+const id = setInterval/)
})

// Found in review: a long title ran off both sides of the exported picture.
test('text wraps between words to fit the picture, the same on the page and in the export', () => {
  const long = 'A title that is quite long so it has to wrap on the picture'
  assert.equal(wrapText(long, 1080, 1920, 0.06), 'A title that is quite\nlong so it has to wrap\non the picture')
  assert.equal(wrapText('Short', 1080, 1920, 0.06), 'Short')
  assert.equal(wrapText('one\ntwo  three', 1920, 1080, 0.06), 'one\ntwo three', 'a typed line break is kept')
  assert.ok(wrapText(long, 1920, 1080, 0.06).split('\n').length < wrapText(long, 1080, 1920, 0.06).split('\n').length, 'a wider picture needs fewer lines')
  assert.equal(wrapText('Supercalifragilisticexpialidocious', 1080, 1920, 0.2), 'Supercalifragilisticexpialidocious', 'one long word is never cut')
  const G = createRequire(import.meta.url)('../../editor-graph.cjs')
  for (const [W, H, size] of [[1080, 1920, 0.06], [1920, 1080, 0.06], [1080, 1080, 0.12], [3840, 2160, 0.03]] as const) assert.equal(wrapText(long, W, H, size), G.wrapText(long, { W, H, size }), `${W}x${H} at ${size}`)
})

// Found in review: a clip dragged onto another clip of its lane sat on top of it.
test('one clip at a time on a lane: a move lands in the nearest free spot and a trim stops at its neighbour', () => {
  const p = P([IT({ id: 'a', start: 0, outSec: 9 }), IT({ id: 'b', start: 9, outSec: 4 }), IT({ id: 'c', start: 13, outSec: 3 }), IT({ id: 'o', track: 'v2', start: 3, outSec: 3 }), IT({ id: 'm', track: 'a1', start: 0, outSec: 18 })])
  const at = (q: any, id: string) => q.items.find((i: any) => i.id === id).start
  const clash = (q: any) => q.items.some((x: any) => q.items.some((y: any) => x !== y && x.track === y.track && x.start < itemEnd(y) - 0.001 && itemEnd(x) > y.start + 0.001))
  // b (4 s) dropped in the middle of a: there is no room before a, so it goes to the nearest free spot.
  const m1 = moveItemFree(p, 'b', 4); assert.ok(!clash(m1), 'no clip sits on another'); assert.equal(at(m1, 'b'), 9, 'the nearest free spot is right after a (c is not moved)')
  // A free spot is kept exactly; so is a move to another lane that is empty there.
  assert.equal(at(moveItemFree(p, 'c', 20), 'c'), 20)
  assert.equal(at(moveItemFree(p, 'b', 7, 'v2'), 'b'), 7); assert.equal(moveItemFree(p, 'b', 7, 'v2').items.find((i: any) => i.id === 'b').track, 'v2')
  // Onto the overlay clip's lane, on top of it: pushed to its nearest edge.
  const m2 = moveItemFree(p, 'b', 4, 'v2'); assert.ok(!clash(m2)); assert.equal(at(m2, 'b'), 6)
  // With a gap that fits, the clip goes into the gap side that is nearest.
  const gap = P([IT({ id: 'a', start: 0, outSec: 2 }), IT({ id: 'b', start: 10, outSec: 2 }), IT({ id: 'x', start: 20, outSec: 3 })])
  assert.equal(at(moveItemFree(gap, 'x', 1), 'x'), 2); assert.equal(at(moveItemFree(gap, 'x', 9), 'x'), 7, 'just before b'); assert.equal(at(moveItemFree(gap, 'x', 11.5), 'x'), 12, 'just after b')
  assert.equal(freeStart(gap, 'v1', -3, 1), 2, 'never before zero, never on a')
  assert.equal(freeStart(gap, 'a1', 5, 100), 5, 'an empty lane is free anywhere')
  // Trim: the out edge of a stops at b, the in edge of c stops at the end of b; a free edge trims as before.
  const t1 = trimItemFree(P([IT({ id: 'a', start: 0, outSec: 4, srcDur: 20 }), IT({ id: 'b', start: 6, outSec: 4 })]), 'a', 'out', 15)
  assert.equal(itemEnd(t1.items[0]), 6); assert.ok(!clash(t1))
  const t2 = trimItemFree(P([IT({ id: 'a', start: 0, outSec: 4 }), IT({ id: 'b', start: 6, inSec: 5, outSec: 9, srcDur: 20 })]), 'b', 'in', 1)
  assert.equal(t2.items[1].start, 4); assert.equal(t2.items[1].inSec, 3); assert.ok(!clash(t2))
  assert.equal(itemEnd(trimItemFree(P([IT({ id: 'a', start: 0, outSec: 4, srcDur: 20 })]), 'a', 'out', 15).items[0]), 15)
  // Dropping a file from the bin, and placing files one after another, follow the same rule.
  const d = dropPlace(p, { file: 'C:/m/n.mp4', duration: 5, video: true, audio: true }, 'v1', 4, 40, 0, false); assert.equal(d.track, 'v1'); assert.equal(d.start, 16, 'after the last clip: no gap of 5 s is nearer')
  const placed = placeFile(p, { file: 'C:/m/n.mp4', duration: 5, video: true, audio: true }, { track: 'v1', start: 4 }); assert.ok(!clash(placed.project))
})

// Found in review: at 1100 x 700 the monitor shrank to 25 x 45 pixels.
test('the workspace keeps a usable monitor on a small window: the top row has a least height and the page scrolls', () => {
  const src = readFileSync(new URL('../src/views/Editor.tsx', import.meta.url), 'utf8')
  assert.match(src, /overflow-y-auto[^"]*" data-testid="editor-workspace"/)
  assert.match(src, /grid min-h-\[320px\] flex-1 grid-cols-\[200px_minmax\(0,1fr\)_240px\][^"]*xl:grid-cols-\[252px_minmax\(0,1fr\)_300px\]/)
  assert.match(readFileSync(new URL('../src/components/EditorMediaBin.tsx', import.meta.url), 'utf8'), /flex shrink-0 flex-wrap items-center/, 'the bin header wraps instead of spilling out')
  // A clip whose file has no sound shows no volume or mute.
  assert.match(readFileSync(new URL('../src/components/EditorInspector.tsx', import.meta.url), 'utf8'), /it\.hasAudio === false && !isAudio \?[\s\S]{0,160}This file has no sound\./)
})

test('bringing a file into the bin is a real step: it shows, it can be undone and redone', () => {
  const before = P([])
  const after = addToBin(before, ['C:/m/b.mp4'])
  const h = record(emptyHistory(), 'Import a file', before, after)
  assert.equal(h.undo.length, 1, 'the step is on the undo list, so the page keeps it')
  const u = undo(h, after)!
  assert.deepEqual(u.project.bin, [])
  assert.deepEqual(redo(u.history, u.project)!.project.bin, ['C:/m/b.mp4'])
  // An old project has no bin at all: that is the same as an empty one, never a stray step.
  assert.equal(record(emptyHistory(), 'x', P([]), P([], { bin: [] })).undo.length, 0)
  // A drop on the timeline adds to the bin and the lane in one step, and Undo takes both back.
  const placed = placeFile(addToBin(before, ['C:/m/b.mp4']), { file: 'C:/m/b.mp4', duration: 3, video: true, audio: true })
  const back = undo(record(emptyHistory(), 'Add clip', before, placed.project), placed.project)!.project
  assert.deepEqual([back.items.length, back.bin], [0, []])
})

test('the first clip starts at 0, so no video opens on a black gap', () => {
  const info = { file: 'C:/m/a.mp4', duration: 8, video: true, audio: true }
  assert.equal(startsAtZero(P([]), 'v1'), true)
  assert.equal(startsAtZero(P([IT({})]), 'v1'), false)
  assert.equal(startsAtZero(P([]), 'v2'), false, 'a small window on top may start where you drop it')
  assert.equal(dropPlace(P([]), info, 'v1', 1.5, 40, 0, true).start, 0)
  assert.equal(placeFile(P([]), info, { track: 'v1', start: 1.5 }).project.items[0].start, 0)
  assert.equal(placeFile(P([IT({})]), info, { track: 'v1', start: 6 }).project.items[1].start, 6)
})

test('pictures work: 4 seconds to start with, and either edge pulls out as far as you like', () => {
  const r = placeFile(P([]), { file: 'C:/m/pic.png', duration: 4, video: true, audio: false }, { track: 'v1', start: 0 })
  const it = r.project.items[0]
  assert.equal(it.srcDur, null); assert.equal(it.outSec, 4); assert.equal(it.hasAudio, false)
  assert.equal(itemEnd(trimItemFree(r.project, it.id, 'out', 12).items[0]), 12)
  const later = P([{ ...it, start: 5 }])
  const left = trimItemFree(later, it.id, 'in', 2).items[0]
  assert.deepEqual([left.start, left.inSec, itemEnd(left)], [2, 0, 9])
  for (const f of ['a.png', 'b.jpg', 'c.JPEG', 'd.webp', 'e.gif', 'f.mp4', 'g.txt']) assert.equal(isStill(f), G.isStill(f), f + ': the page and the render agree')
})

test('files the editor cannot use are named, never dropped without a word', () => {
  assert.deepEqual(sortDropped(['C:/a.mp4', 'C:/a.mp4']), { good: ['C:/a.mp4'], note: '' })
  const one = sortDropped(['C:/a.png', 'C:/notes.txt'])
  assert.deepEqual(one.good, ['C:/a.png']); assert.match(one.note, /^notes\.txt does not work here/)
  assert.match(sortDropped(['a.txt', 'b.zip']).note, /^2 files do not work here/)
})

test('files can be dropped on the start page of the editor, and refused ones are named there too', () => {
  const page = readFileSync(new URL('../src/views/Editor.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const home = page.slice(page.indexOf('data-testid="editor-home"'), page.indexOf('Your projects</h2>'))
  assert.match(home, /onDrop=\{dropStart\}/)
  assert.match(page, /const dropStart = async[\s\S]{0,500}newFromFiles\(good\)[\s\S]{0,120}if \(refused\) setErr/)
})

test('empty lanes are thin, and grow when something lands on them', () => {
  const p: any = { items: [], texts: [], captions: { words: [] } }
  assert.equal(laneHeight(p, 'v1'), LANE_H.v1)
  for (const id of ['v2', 't1', 'c1', 'a1', 'a2']) assert.ok(laneHeight(p, id) < LANE_H[id], id)
  assert.equal(laneHeight({ ...p, items: [{ track: 'a1' }], texts: [{}], captions: { words: [{}] } } as any, 'a1'), LANE_H.a1)
})
