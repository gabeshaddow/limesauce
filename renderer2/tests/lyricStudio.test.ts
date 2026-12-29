// Lyric videos page rules (lib/lyricStudio.ts): word edits on the timeline, undo, timeline maths,
// the words the page shows, tapping along, and the length of the video.
// Run: node --test tests/lyricStudio.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import {
  acceptsSong, countGuesses, countWords, emptyHistory, fitZoom, flatWords, fmtBytes, fmtClock, joinLine, jobOrder, keyZone, lengthOf, LENGTHS, linesToText,
  LYRIC_SONG_EVENT, matchLine, MIN_WORD, moveRange, moveWord, parseClock, peakColumns, progressLine, pushHistory, redo, removeWord, resultLine, roomFor, sendSongToLyrics, setWordText, shiftAll,
  shiftFrom, spanOf, splitLine, startWordAt, stepSel, stepZoom, stripBars, takeSong, tapLine, tickStep, trimWord, undo, visibleWords, wordAt, wordsInside, wordsLine, ZOOMS,
  type Line, type LyricJob,
} from '../src/lib/lyricStudio.ts'

const src = (rel: string) => fs.readFileSync(new URL('../src/' + rel, import.meta.url), 'utf8')
const root = (rel: string) => fs.readFileSync(new URL('../../' + rel, import.meta.url), 'utf8')
const near = (a: number, b: number, why = '') => assert.ok(Math.abs(a - b) < 1e-6, `${why} ${a} vs ${b}`)

const song = (): Line[] => [
  { words: [{ w: 'City', s: 1, e: 1.4 }, { w: 'lights', s: 1.5, e: 2 }, { w: 'burn', s: 2.2, e: 3 }] },
  { words: [{ w: 'We', s: 5, e: 5.2 }, { w: 'dance', s: 5.2, e: 6, g: true }] },
]
const ordered = (lines: Line[]) => { let last = 0; for (const { word } of flatWords(lines)) { assert.ok(word.s >= last - 1e-9, 'in order'); assert.ok(word.e - word.s >= MIN_WORD - 1e-9, 'long enough'); last = word.e } }

test('a word slides only as far as its neighbours let it, and keeps its length', () => {
  const a = song()
  assert.deepEqual(roomFor(a, 0, 1, 10), { min: 1.4, max: 2.2 })
  const b = moveWord(a, 0, 1, 0.1, 10)
  near(b[0].words[1].s, 1.6); near(b[0].words[1].e, 2.1)
  const c = moveWord(a, 0, 1, 5, 10)
  near(c[0].words[1].e, 2.2, 'stops at the next word'); near(c[0].words[1].s, 1.7)
  const d = moveWord(a, 0, 0, -5, 10)
  near(d[0].words[0].s, 0, 'stops at the start of the song'); near(d[0].words[0].e, 0.4)
  const e = moveWord(a, 1, 1, 9, 6.5)
  near(e[1].words[1].e, 6.5, 'stops at the end of the song')
  assert.equal(a[0].words[1].s, 1.5, 'the lines given are not changed')
  assert.equal(moveWord(a, 9, 9, 1, 10), a, 'a word that is not there changes nothing')
  ;[b, c, d, e].forEach(ordered)
})

test('an edge can be stretched, never past a neighbour and never to nothing', () => {
  const a = song()
  near(trimWord(a, 0, 1, 'end', 2.1, 10)[0].words[1].e, 2.1)
  near(trimWord(a, 0, 1, 'end', 9, 10)[0].words[1].e, 2.2)
  near(trimWord(a, 0, 1, 'end', 0, 10)[0].words[1].e, 1.5 + MIN_WORD)
  near(trimWord(a, 0, 1, 'start', 0, 10)[0].words[1].s, 1.4)
  near(trimWord(a, 0, 1, 'start', 9, 10)[0].words[1].s, 2 - MIN_WORD)
  assert.ok(!trimWord(a, 1, 1, 'end', 5.9, 10)[1].words[1].g, 'a word you place is no longer a guess')
})

test('a word can be started at the playhead; pushing moves every later word with it', () => {
  const a = song()
  const b = startWordAt(a, 0, 1, 1.45, 10)
  near(b[0].words[1].s, 1.45); ordered(b)
  const c = shiftFrom(a, 0, 2, 0.5, 10)
  near(c[0].words[2].s, 2.7); near(c[1].words[0].s, 5.5); near(c[1].words[1].e, 6.5)
  assert.equal(c[0].words[0].s, 1, 'earlier words stay')
  const d = shiftFrom(a, 0, 2, -9, 10)
  near(d[0].words[2].s, 2, 'cannot pass the word before'); ordered(d)
  const e = shiftAll(a, -9, 10)
  near(e[0].words[0].s, 0); near(e[1].words[1].e, 5); ordered(e)
  const f = shiftAll(a, 99, 8)
  near(f[1].words[1].e, 8, 'cannot pass the end of the song'); ordered(f)
  assert.deepEqual(shiftAll([], 1, 10), [])
})

test('spelling, deleting, new line and join line', () => {
  const a = song()
  assert.equal(setWordText(a, 0, 0, '  Town ')[0].words[0].w, 'Town')
  assert.equal(setWordText(a, 0, 0, '   '), a, 'an empty word changes nothing')
  const gone = removeWord(a, 1, 0)
  assert.equal(countWords(gone), 4)
  assert.equal(removeWord(removeWord(a, 1, 0), 1, 0).length, 1, 'a line with no words left goes away')
  const split = splitLine(a, 0, 2)
  assert.equal(split.length, 3); assert.equal(linesToText(split), 'City lights\nburn\nWe dance')
  assert.equal(splitLine(a, 0, 0), a, 'a line cannot be split before its first word')
  assert.equal(linesToText(joinLine(split, 0)), 'City lights burn\nWe dance')
  assert.equal(joinLine(a, 1), a, 'the last line has nothing to join')
  assert.equal(countGuesses(a), 1)
})

test('the word under the playhead, and stepping from word to word', () => {
  const a = song()
  assert.deepEqual(wordAt(a, 1.7), { li: 0, wi: 1 })
  assert.deepEqual(wordAt(a, 4), { li: 1, wi: 0 }, 'between words it is the next one')
  assert.deepEqual(stepSel(a, null, 1), { li: 0, wi: 0 })
  assert.deepEqual(stepSel(a, { li: 0, wi: 2 }, 1), { li: 1, wi: 0 })
  assert.deepEqual(stepSel(a, { li: 1, wi: 0 }, -1), { li: 0, wi: 2 })
  assert.deepEqual(stepSel(a, { li: 1, wi: 1 }, 1), { li: 1, wi: 1 }, 'stays on the last word')
  assert.equal(stepSel([], null, 1), null)
})

test('undo and redo', () => {
  let h = emptyHistory<number>()
  assert.equal(undo(h, 1), null)
  h = pushHistory(h, 1); h = pushHistory(h, 2)
  const u = undo(h, 3)!
  assert.equal(u.value, 2)
  const r = redo(u.h, u.value)!
  assert.equal(r.value, 3)
  assert.equal(redo(pushHistory(u.h, 2), 9), null, 'a new change clears redo')
  let big = emptyHistory<number>()
  for (let i = 0; i < 200; i++) big = pushHistory(big, i)
  assert.equal(big.past.length, 80, 'the list of steps is capped')
})

test('timeline maths: zoom steps, ruler steps, only the words on screen, and the outline columns', () => {
  assert.equal(stepZoom(120, 1), 180); assert.equal(stepZoom(120, -1), 80)
  assert.equal(stepZoom(ZOOMS[ZOOMS.length - 1], 1), ZOOMS[ZOOMS.length - 1]); assert.equal(stepZoom(ZOOMS[0], -1), ZOOMS[0])
  assert.equal(fitZoom(200, 1000), 8, 'a long song never goes under 8 pixels a second'); assert.equal(fitZoom(30, 1200), 40)
  assert.ok(tickStep(400) < tickStep(120) && tickStep(120) < tickStep(10), 'more zoom, finer ruler')
  for (const z of ZOOMS) assert.ok(tickStep(z) * z >= 40, 'ruler labels never crowd')
  assert.deepEqual(visibleWords(song(), 1.45, 2.1).map(x => x.word.w), ['lights'])
  assert.equal(visibleWords(song(), 3.1, 4.9).length, 0)
  const peaks = new Uint8Array(1000).fill(10); peaks[250] = 200
  const cols = peakColumns(peaks, 100, 2, 50, 100)
  assert.equal(cols.length, 100)
  near(cols[25], 200 / 255, 'the loudest sample in a column wins'); near(cols[0], 10 / 255)
})

test('clock and size words', () => {
  assert.equal(fmtClock(75), '1:15'); assert.equal(fmtClock(8.6, true), '0:08.60'); assert.equal(fmtClock(-3), '0:00')
  assert.equal(parseClock('1:15'), 75); assert.equal(parseClock('0:08.60'), 8.6); assert.equal(parseClock('12.5'), 12.5)
  assert.equal(parseClock('soon'), null); assert.equal(parseClock(''), null)
  assert.equal(fmtBytes(0), '0 B'); assert.match(fmtBytes(1603913), /^1\.[56] MB$/); assert.match(fmtBytes(481000), /KB$/)
  assert.ok(acceptsSong('a.MP3') && acceptsSong('clip.mp4') && !acceptsSong('notes.txt'))
})

test('the lines the page shows about words, progress and results are plain', () => {
  assert.match(wordsLine([]), /No words/)
  assert.match(wordsLine(song()), /5 words in 2 lines/)
  assert.match(wordsLine(song()), /1 .*guess/i)
  assert.match(matchLine({ how: 'match', matched: 26, total: 26 }), /All 26 words/)
  assert.match(matchLine({ how: 'match', matched: 20, total: 26 }), /20 of 26/)
  const job = (o: Partial<LyricJob>): LyricJob => ({ id: 'a', name: 'Song (karaoke, 9x16).mp4', status: 'running', percent: 42, styleLabel: 'Karaoke', aspect: '9:16', duration: 30, ...o } as LyricJob)
  assert.match(progressLine(job({ eta: 12 })), /42%/)
  assert.match(progressLine(job({ status: 'queued', percent: 0 })), /Waiting/i)
  assert.match(resultLine(job({ status: 'done', width: 1080, height: 1920, outDuration: 30, outFps: 30, outBytes: 1603913, seconds: 2.2 })), /1080 x 1920.*0:30.*MB.*2\.2 s/)
  assert.equal(resultLine(job({ status: 'failed', error: 'The song file is gone.' })), 'The song file is gone.')
  assert.match(resultLine(job({ status: 'cancelled' })), /Cancelled\. No file was left behind/)
  const order = jobOrder([job({ id: 'old', status: 'done', addedAt: '2026-12-01T10:00:00Z' }), job({ id: 'run', status: 'running', addedAt: '2026-12-01T09:00:00Z' }), job({ id: 'new', status: 'done', addedAt: '2026-12-02T10:00:00Z' })])
  assert.deepEqual(order.map(j => j.id), ['run', 'new', 'old'], 'what is being made comes first, then the newest')
  for (const line of [wordsLine(song()), matchLine({ how: 'spread', matched: 0, total: 5 }), progressLine(job({})), resultLine(job({ status: 'cancelled' }))]) assert.ok(!/[\u2014\u2013]/.test(line), 'no long dashes: ' + line)
})

test('a song handed over by Music is taken once', () => {
  const seen: string[] = []
  ;(globalThis as any).window = { dispatchEvent: (e: Event) => { seen.push(e.type); return true } }
  ;(globalThis as any).CustomEvent ??= class extends Event { detail: unknown; constructor(t: string, o?: { detail?: unknown }) { super(t); this.detail = o?.detail } }
  sendSongToLyrics({ musicFile: 'a.mp3', lyrics: 'la', instrumental: false })
  assert.deepEqual(seen, [LYRIC_SONG_EVENT])
  assert.deepEqual(takeSong(), { musicFile: 'a.mp3', lyrics: 'la', instrumental: false })
  assert.equal(takeSong(), null)
  delete (globalThis as any).window
})

test('tap along: a tapped line starts where it was tapped, and nothing ever overlaps', () => {
  const lines: Line[] = ['one two three', 'four five', 'six seven eight'].map((l, i) => ({ words: l.split(' ').map((w, k) => ({ w, s: i * 2 + k * 0.5, e: i * 2 + k * 0.5 + 0.4, g: true })) }))
  const before = JSON.stringify(lines)
  let out = tapLine(lines, 0, 5, 40)
  near(out[0].words[0].s, 5); ordered(out)
  assert.ok(out[1].words[0].s >= out[0].words[2].e, 'a line that is not tapped yet waits its turn')
  assert.ok(out[1].words.every(w => w.g) && out[0].words.every(w => !w.g), 'only the tapped line is no longer a guess')
  out = tapLine(out, 1, 7.5, 40)
  near(out[1].words[0].s, 7.5); near(out[0].words[0].s, 5, 'the line before keeps its start'); assert.ok(out[0].words[2].e <= 7.5); ordered(out)
  out = tapLine(out, 2, 7.6, 40)
  near(out[2].words[0].s, 7.6, 'a very quick tap still holds'); ordered(out)
  const end = tapLine(lines, 2, 39.99, 40)
  assert.ok(end[2].words[2].e <= 40); ordered(end)
  assert.equal(countWords(out), 8); assert.equal(JSON.stringify(lines), before, 'the lines given are not changed')
  assert.equal(tapLine(lines, 9, 1, 40), lines)
})

test('the length of the video: 15, 30, 60 seconds or the whole song, from any moment', () => {
  assert.deepEqual(LENGTHS.map(l => l.value), ['15', '30', '60', 'all'])
  assert.equal(lengthOf({ start: 0, end: 0 }, 180), 'all'); assert.equal(lengthOf({ start: 24, end: 54 }, 180), '30'); assert.equal(lengthOf({ start: 24, end: 50 }, 180), null)
  assert.equal(lengthOf({ start: 0, end: 180 }, 180), 'all')
  assert.deepEqual(spanOf({ start: 5, end: 0 }, 60), { start: 5, end: 60 })
  assert.deepEqual(moveRange({ start: 10, end: 40 }, 100, 120), { start: 90, end: 120 }, 'it stops at the end of the song and keeps its length')
  assert.deepEqual(moveRange({ start: 10, end: 40 }, -5, 120), { start: 0, end: 30 })
  assert.equal(wordsInside(song(), { start: 4, end: 10 }), 2); assert.equal(wordsInside(song(), { start: 7, end: 10 }), 0)
  const bars = stripBars(new Uint8Array(1000).fill(85), 50)
  assert.equal(bars.length, 50); near(bars[0], 0.5); assert.ok(stripBars(new Uint8Array(3).fill(255), 10).every(b => b >= 0 && b <= 1))
})

test('the page: song, template and make on one screen, plain words, nothing polled', () => {
  const files = ['views/Lyrics.tsx', 'components/LyricStudio.tsx', 'components/LyricGallery.tsx', 'components/LyricPreview.tsx', 'components/LyricLook.tsx', 'components/LyricWords.tsx', 'components/LyricVideos.tsx', 'components/LyricTimeline.tsx', 'lib/lyricStudio.ts', 'lib/lyricApi.ts']
  for (const name of files) {
    const copy = src(name).split('\n').filter(l => !l.trim().startsWith('//') && !l.trim().startsWith('*') && !l.trim().startsWith('/*')).join('\n')
    assert.ok(!/[\u2014\u2013]/.test(copy), name + ' has no long dashes')
    assert.ok(!/setInterval|usePoll/.test(copy), name + ' does not poll')
    assert.ok(!/CapCut|Opus Clip|Flowstage|HandBrake/i.test(copy), name + ' names no other product')
    assert.ok(!/>[^<{]*\b(libass|ffmpeg|x264|whisper)\b[^<{]*</i.test(copy), name + ' names no engine')
  }
  const page = src('views/Lyrics.tsx'), studio = src('components/LyricStudio.tsx'), gallery = src('components/LyricGallery.tsx')
  assert.match(page, /Lyric videos/); assert.ok(!/Quick reel|Batch/.test(page + studio), 'one page, no second maker beside it')
  for (const step of ['Song', 'Pick a template', 'Make video', 'Fix words', 'Change the look']) assert.ok((studio + src('components/LyricPreview.tsx')).includes(step), step)
  assert.match(gallery, /IntersectionObserver/, 'only the previews on screen play')
  assert.match(gallery, /[Rr]educe/, 'and none of them when motion is turned down')
  assert.match(studio, /onLyricChanged/, 'the export list is pushed to the page')
  assert.ok(!fs.existsSync(new URL('../src/components/LyricsReel.tsx', import.meta.url)))
  const ops = new Set(files.flatMap(f => [...src(f).matchAll(/api(?:<[^(]*>)?\('([a-zA-Z]+)'/g)].map(m => m[1])))
  assert.ok(ops.size >= 10, [...ops].join())
  for (const op of ops) assert.match(root('main.js'), new RegExp(`\\b${op}:`), `main.js answers "${op}"`)
  assert.match(root('preload.js'), /lyric: \(op, \.\.\.args\) => ipcRenderer\.invoke\('cc:lyric'/)
  const music = src('music/music-studio.tsx')
  assert.ok(!/LyricPromo/.test(music)); assert.match(music, /sendSongToLyrics\(/); assert.match(music, /#\/lyrics/)
  assert.ok(!/cc:hf:lyric/.test(root('hyperframes-ipc.cjs')), 'the promo channel is gone')
  assert.ok(fs.existsSync(new URL('../../lyrics-promo.cjs', import.meta.url)), 'the analysis module recipes use stays')
})

// ---------------------------------------------------------------- found in review

test('found in review: Space on a button presses the button and nothing else; keys in a text box belong to the box', () => {
  const el = (tagName: string, attrs: Record<string, string> = {}, isContentEditable = false) => ({ tagName, isContentEditable, getAttribute: (n: string) => attrs[n] ?? null })
  assert.equal(keyZone(el('BUTTON')), 'control')
  assert.equal(keyZone(el('A')), 'control')
  assert.equal(keyZone(el('DIV', { role: 'radio' })), 'control')
  assert.equal(keyZone(el('DIV', { role: 'switch' })), 'control')
  assert.equal(keyZone(el('INPUT', { type: 'range' })), 'control')
  assert.equal(keyZone(el('INPUT', { type: 'color' })), 'control')
  assert.equal(keyZone(el('INPUT')), 'typing')
  assert.equal(keyZone(el('TEXTAREA')), 'typing')
  assert.equal(keyZone(el('SELECT')), 'typing')
  assert.equal(keyZone(el('DIV', {}, true)), 'typing')
  assert.equal(keyZone(el('DIV')), 'free', 'the timeline and the page itself take the shortcuts')
  assert.equal(keyZone(null), 'free')
  const page = fs.readFileSync(new URL('../src/components/LyricWords.tsx', import.meta.url), 'utf8')
  assert.match(page, /e\.code === 'Space'\) \{ if \(zone === 'control'\) return/)
  assert.match(page, /e\.key === 'Tab' && ls\.length && sel && !!el\?\.closest\?\.\('\[data-lyric-timeline\]'\)/, 'Tab is only taken while a word is picked')
  assert.match(page, /else if \(sel\) setSel\(null\); else \{ audio\.current\?\.pause\(\); onLeave\(\)/, 'Escape lets go of the word first, then closes Fix words')
})


test('found in review: length and shape can be picked before the song, and an overtaken preview never leaves the page waiting', () => {
  const page = fs.readFileSync(new URL('../src/components/LyricStudio.tsx', import.meta.url), 'utf8')
  assert.match(page, /if \(!p \|\| !s\) \{ setFirst\(f => \(\{ \.\.\.f, length: id \}\)\); return \}/)
  assert.match(page, /else setFirst\(f => \(\{ \.\.\.f, aspect: v as AspectId \}\)\)/)
  for (const k of ['template', 'aspect', 'length']) assert.match(page, new RegExp('if \\(f\\.' + k + '\\)'), k + ' is used when the song opens')
  assert.match(page, /setClipBusy\(false\)\s+if \(r\?\.superseded\) return/)
})
