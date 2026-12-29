// Live caption editor: edits, undo/redo, and parity with main's caption rules (viral-captions.cjs, live-captions.cjs).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import {
  chunkStarts, SAFE, safePosition, isProfane, maskAll, setWordText, toggleEmphasis, toggleMask, isMasked, splitAt, mergeWithNext, linesOf, nudgeWord, nudgeLine,
  findReplace, fontFamily, fontLabel, setStyle, applyPreset, wordAt, history, commit, undo, redo, pendingChanges, shownText, type CaptionTrack,
} from '../src/lib/liveCaptions.ts'

const require = createRequire(import.meta.url)
const caps = require('../../viral-captions.cjs')
const lc = require('../../live-captions.cjs')

const RAW = [['So', 0.1, 0.3], ['yeah', 0.35, 0.6], ['I', 0.65, 0.7], ['was', 0.75, 0.9], ['there.', 0.95, 1.3], ['Nobody', 2.0, 2.3], ['tells', 2.35, 2.6], ['you', 2.65, 2.8], ['this', 2.85, 3.0], ['shit,', 3.05, 3.4], ['honestly', 3.45, 3.9], ['Sam', 4.0, 4.3], ['made', 4.35, 4.6], ['$700K', 4.65, 5.2]]
  .map(([w, s, e]) => ({ w: w as string, s: s as number, e: e as number }))
const track = (): CaptionTrack => lc.makeTrack({ words: RAW, marks: [{ s: 4.65 }], C: { style: 'karaoke', wordsPerLine: 3, profanity: true, uppercase: true }, duration: 6 })

test('parity with main: chunking, safe zones, profanity', () => {
  for (const wpl of [1, 2, 3, 4, 6]) assert.deepEqual(chunkStarts(RAW, { wordsPerLine: wpl }), lc.autoLineStarts(RAW, { wordsPerLine: wpl }), 'words per line ' + wpl)
  for (const k of ['tiktok', 'reels', 'shorts'] as const) assert.deepEqual(SAFE[k], caps.SAFE[k])
  for (const w of ['shit,', 'Fucking', 'hello', 'Dickens', 'hoes']) assert.equal(isProfane(w), caps.maskWord(w) !== w, w)
  assert.equal(maskAll('Sam'), caps.maskAll('Sam'))
  for (const [p, pl, sz] of [[95, 'all', 0.055], [10, 'tiktok', 0.07], [62, 'reels', 0.046], [50, 'shorts', 0.06]] as const) assert.equal(safePosition(p, pl, sz, 2), caps.safePosition(p, pl, sz, 2))
})

test('fonts and wrap width: the page and the export agree, and older font names show a plain label', () => {
  for (const f of [...Object.keys(caps.FONTS), ...Object.keys(caps.OLD_FONT_NAMES), 'Anton', 'Montserrat ExtraBold']) {
    assert.equal(fontFamily(f), caps.fontFamily(f), f)
    assert.ok(!/brat|narrow-serif|magic/i.test(fontLabel(f)), f)
    for (const wrapWidth of [30, 50, 100, 200, 999]) { const c = { font: f, wordsPerLine: 8, wrapWidth }; assert.deepEqual(chunkStarts(RAW, c), lc.autoLineStarts(RAW, c), f + ' ' + wrapWidth) }
  }
  assert.equal(fontFamily(undefined), 'Anton'); assert.equal(fontLabel('Anton'), 'Anton')
})

test('word edits: text, emphasis, mask, all reach the ASS built in main', () => {
  let t = track()
  assert.equal(t.words[13].emph, true, 'engine marks become emphasis')
  t = setWordText(t, 11, 'SAMM')
  t = setWordText(t, 12, 'earned')
  t = toggleEmphasis(t, 6)
  assert.equal(isMasked(t, 9), true)
  t = toggleMask(t, 9)
  assert.equal(isMasked(t, 9), false); assert.equal(t.words[9].mask, false)
  t = toggleMask(t, 9)
  assert.equal(t.words[9].mask, null, 'back to the profanity default')
  t = toggleMask(t, 11)
  assert.equal(shownText(t, 11), 'S***')
  const ass = lc.assFor(t)
  assert.match(ass, /S\*\*\*/); assert.match(ass, /EARNED/); assert.match(ass, /\\fscx\d+\\fscy\d+}TELLS/)
  assert.equal(setWordText(t, 1, '   '), t, 'blank text is ignored')
})

test('split, merge, nudges keep order', () => {
  let t = track()
  const n0 = linesOf(t).length
  t = splitAt(t, 6)
  assert.equal(linesOf(t).length, n0 + 1)
  t = mergeWithNext(t, 5)
  assert.equal(linesOf(t).length, n0)
  const a = nudgeWord(t, 6, 's', -5)
  assert.ok(a.words[6].s > a.words[5].s, 'cannot pass the previous word')
  const b = nudgeWord(t, 6, 'e', 0.1)
  assert.equal(b.words[6].e, 2.7)
  const c = nudgeWord(t, 6, 'both', 0.2)
  assert.ok(c.words[6].s < c.words[7].s)
  const l = linesOf(t).find(x => x.start <= 6 && x.end > 6)!
  const d = nudgeLine(t, 6, 0.15)
  for (let k = l.start; k < l.end; k++) assert.equal(d.words[k].s, Math.round((t.words[k].s + 0.15) * 1000) / 1000)
  const e = nudgeLine(t, 6, 99)
  assert.ok(e.words[l.end - 1].s < e.words[l.end].s, 'a line stops before the next one')
  assert.doesNotThrow(() => lc.normalizeTrack(e))
})

test('find and replace, style, preset, history', () => {
  let t = track()
  const r = findReplace(t, 'sam', 'Sam Rivera')
  assert.equal(r.count, 1); assert.equal(r.track.words[11].w, 'Sam Rivera')
  assert.equal(findReplace(t, 'yo', 'x').count, 0, 'whole words only by default')
  assert.equal(findReplace(t, 'yo', 'x', { wholeWord: false }).count, 1)
  t = r.track
  const s = setStyle(t, { wordsPerLine: 1 })
  assert.equal(linesOf(s).length, s.words.length)
  const p = applyPreset(t, { id: 'x', name: 'X', captions: { style: 'phrase', wordsPerLine: 4 } })
  assert.equal(p.captions.style, 'phrase'); assert.equal(p.styleName, 'X')
  assert.equal(wordAt(t, 2.4), 6); assert.equal(wordAt(t, 0), -1)
  let h = history(track())
  h = commit(h, t); h = commit(h, s)
  assert.equal(h.present, s)
  h = undo(h); assert.equal(h.present, t)
  h = undo(h); h = redo(h); assert.equal(h.present, t)
  assert.deepEqual(pendingChanges(track(), s), ['1 word fixed', 'lines split or merged', 'style changed'])
})
