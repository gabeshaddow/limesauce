// Clips page rules (lib/clipper.ts) and the painter (lib/clipDraw.ts): the words and numbers the page shows, the
// trim that snaps while a handle moves, what was pasted, and the times around cut pauses, which must match the
// export (clip-core.cjs). Run: node --test tests/clipper.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import {
  acceptsVideo, allNeeds, waitingLine, asNeed, batchLine, boxFrom, clipOrder, covers, isPicked, lookLine, moveBox, roomy, sizeBox, dragFrame, dragTrim, dropOrder, excerpt, exportLabel, exportLine, exportOf, exportOrder, fixFind, fmtBytes, fmtClock, fmtLeft, fmtLength, lengthId, LENGTHS, NEED_LINE, stillNeeds,
  progressLine, rankLine, readPaste, sameFind, scoreRows, scoreTone, scoreWord, snapEdge, sourceLine, stageSteps, STAGES, timeAt, toggleId, transcriptLine, trimWindow, wordInside, ASPECT_SIZE,
  type Clip, type ClipEdit, type ClipExport, type MyLook, type Word,
} from '../src/lib/clipper.ts'
import { edgeAt, growAt, skipTo, toPlay, toSource, wipeShare } from '../src/lib/clipDraw.ts'

const require = createRequire(import.meta.url)
const core = require('../../clip-core.cjs')
const src = (rel: string) => fs.readFileSync(new URL('../src/' + rel, import.meta.url), 'utf8')
const root = (rel: string) => fs.readFileSync(new URL('../../' + rel, import.meta.url), 'utf8')

const EDIT: ClipEdit = { aspect: '9:16', reframe: 'center', cx: 0.5, cy: 0.5, zoom: 1, b: null, captions: 'pop', highlight: true, color: null, capSize: 'm', capY: null, title: '', showTitle: false, titleLook: 'white', titleFor: 'all', cut: false }
const RAW = 'So here is the thing, nobody tells you this. You only need one clear idea and a reason to keep watching until the very end. Why does it work?'.split(' ')
const TIMED = RAW.map((w, i) => ({ w, s: 10 + i * 0.4 + (i > 9 ? 1.2 : 0), e: 10 + i * 0.4 + 0.3 + (i > 9 ? 1.2 : 0) }))
const WORDS: Word[] = TIMED.map((w, i) => ({ ...w, i, in: core.edgeIn(TIMED, i), out: core.edgeOut(TIMED, i, 60) }))

test('times, lengths and sizes read plainly', () => {
  assert.equal(fmtClock(0), '0:00'); assert.equal(fmtClock(75), '1:15'); assert.equal(fmtClock(3723), '1:02:03')
  assert.equal(fmtClock(75.46, true), '1:15.4')
  assert.equal(fmtLength(1), '1 second'); assert.equal(fmtLength(45), '45 seconds'); assert.equal(fmtLength(200), '3 min 20 s'); assert.equal(fmtLength(120), '2 min'); assert.equal(fmtLength(4320), '1 h 12 min')
  assert.equal(fmtBytes(21537194), '20.5 MB'); assert.equal(fmtBytes(500), '1 KB'); assert.equal(fmtBytes(null), ''); assert.equal(fmtBytes(3 * 1024 ** 3), '3.00 GB')
  assert.equal(fmtLeft(12), 'about 12 s left'); assert.equal(fmtLeft(150), 'about 3 min left'); assert.equal(fmtLeft(null), '')
  assert.equal(acceptsVideo('C:/a/Talk.MP4'), true); assert.equal(acceptsVideo('song.mp3'), false); assert.equal(acceptsVideo(''), false)
  assert.equal(excerpt('a  b\nc'), 'a b c')
  const long = excerpt('word '.repeat(80), 50)
  assert.ok(long.length <= 53 && long.endsWith('...') && !long.endsWith(' ...'))
})

test('a score always comes with a word, and each part says where its number came from', () => {
  assert.deepEqual([scoreWord(80), scoreWord(60), scoreWord(45), scoreWord(20)], ['Strong', 'Good', 'Fair', 'Weak'])
  assert.deepEqual([scoreTone(80), scoreTone(45), scoreTone(20)], ['ok', 'warn', 'dim'])
  const base = { scores: { hook: 70, thought: 60, energy: 50 }, facts: { energy: { from: 'audio' as const } } }
  const model = scoreRows({ ...base, by: 'model' })
  assert.deepEqual(model.map(r => [r.label, r.value]), [['Hook', 70], ['Complete thought', 60], ['Energy', 50]])
  assert.match(model[0].source, /local model/); assert.match(model[2].source, /sound/)
  assert.match(scoreRows({ ...base, by: 'model', beforeTrim: true })[1].source, /before your trim/)
  const rules = scoreRows({ ...base, by: 'rules', facts: { energy: { from: 'pace' } } })
  assert.match(rules[0].source, /rules/); assert.ok(!/sound/.test(rules[2].source))
})

test('the page says who ranked the clips and what wrote the words down', () => {
  assert.equal(rankLine({ rank: null }), '')
  const m = rankLine({ rank: { by: 'model', label: 'Qwen 27B', why: '', read: 6, of: 6, seconds: 18 }, considered: 34 })
  assert.match(m, /^Ranked by the local model \(Qwen 27B\) out of 34 possible moments\. It read 6 of the best 6 in 18 s\./)
  const r = rankLine({ rank: { by: 'rules', label: 'LimeSauce rules', why: 'No local model is running, so the rules ranked the clips.' }, considered: 12 })
  assert.match(r, /^Ranked by LimeSauce rules out of 12 possible moments\. No local model is running/)
  const t = transcriptLine({ words: 2691, engine: 'whisperx', model: 'large-v3-turbo', device: 'cuda', language: 'en', fallback: false, pieces: 4, seconds: 95 })
  assert.equal(t, '2,691 words · WhisperX on the graphics card · English · written down in 1 min 35 s')
  assert.equal(transcriptLine(null), '')
  assert.match(transcriptLine({ words: 5, engine: 'fw-small', model: null, device: 'cpu', language: 'xx', fallback: true, pieces: 1, seconds: 0 }), /faster-whisper small on the processor · xx$/)
  assert.equal(sourceLine({ bytes: 1024 * 1024 * 300, probe: { duration: 1104, width: 1920, height: 1080, fps: 30, codec: 'h264', hasAudio: true, content: { x: 0, y: 140, w: 1920, h: 800 } } }), '18 min 24 s · 1920 x 1080 · 300 MB · black bars found and left out')
})

test('reading progress: the five stages in order, and one line for where it is', () => {
  assert.deepEqual(STAGES, core.STAGES)
  assert.deepEqual(stageSteps({ status: 'working', stageIndex: 2, link: 'https://x' }).map(s => s.state), ['done', 'done', 'now', 'todo', 'todo'])
  assert.deepEqual(stageSteps({ status: 'working', stageIndex: 2 }).map(s => s.label), STAGES.slice(1), 'a file on this PC has nothing to download')
  assert.ok(stageSteps({ status: 'ready', stageIndex: 4 }).every(s => s.state === 'done'))
  assert.ok(stageSteps({ status: 'queued', stageIndex: -1 }).every(s => s.state === 'todo'))
  assert.equal(progressLine({ status: 'working', stage: 'Writing down the words', percent: 46.4, detail: 'Part 2 of 4 done, 800 words so far', eta: 40 }), 'Writing down the words · 46% · Part 2 of 4 done, 800 words so far · about 40 s left')
  assert.equal(progressLine({ status: 'queued', stage: 'Waiting', percent: 0, detail: '' }), 'Waiting for the video before it')
})

const JOB: ClipExport = { id: 'e', projectId: 'p', clipId: 'c', sourceName: 'talk.mp4', title: 'A clip', start: 0, end: 27, edit: EDIT, status: 'done', percent: 100, poster: null, width: 1080, height: 1920, duration: 27.09, outBytes: 21537194, encoderLabel: 'NVIDIA NVENC', seconds: 3.3, out: 'C:/x/A clip 9x16.mp4' }
test('export rows: what is running, what is done, in a sensible order', () => {
  assert.equal(exportLine(JOB), '1080 x 1920 · 27 seconds · 20.5 MB · NVIDIA NVENC · took 3.3 s')
  assert.equal(exportLine({ ...JOB, status: 'running', percent: 30.9, fps: 211.4, eta: 5 }), '30% · 211 frames a second · about 5 s left · NVIDIA NVENC')
  assert.equal(exportLine({ ...JOB, status: 'queued' }), 'Waiting')
  assert.equal(exportLine({ ...JOB, status: 'failed' }), '')
  const list = [{ ...JOB, id: 'old' }, { ...JOB, id: 'new' }, { ...JOB, id: 'q1', status: 'queued' as const }, { ...JOB, id: 'run', status: 'running' as const }, { ...JOB, id: 'q2', status: 'queued' as const }]
  assert.deepEqual(exportOrder(list).map(e => e.id), ['run', 'q1', 'q2', 'new', 'old'])
  assert.deepEqual([exportLabel(0, 5), exportLabel(1, 5), exportLabel(3, 5), exportLabel(5, 5)], ['Pick clips to export', 'Export 1 clip', 'Export 3 clips', 'Export all 5 clips'])
})

test('find settings stay a real band inside the limits', () => {
  const lim = { minSeconds: core.LIMITS.minSeconds, maxSeconds: core.LIMITS.maxSeconds, count: core.LIMITS.count }
  assert.deepEqual(fixFind({ minSeconds: 20, maxSeconds: 60, count: 8 }, lim), { minSeconds: 20, maxSeconds: 60, count: 8 })
  const f = fixFind({ minSeconds: 50, maxSeconds: 20, count: 99 }, lim)
  assert.ok(f.maxSeconds >= f.minSeconds + 5); assert.equal(f.count, 30)
  const g = fixFind({ minSeconds: NaN, maxSeconds: 0, count: 0 }, lim)
  assert.ok(g.minSeconds >= 5 && g.maxSeconds >= g.minSeconds + 5 && g.count === 1)
  assert.equal(sameFind(f, { ...f }), true); assert.equal(sameFind(f, { ...f, count: 2 }), false)
})

test('the trim strip shows the clip with room to grow, and a pointer becomes a time', () => {
  assert.deepEqual(trimWindow(100, 130, 600), { from: 88, to: 142 })
  assert.deepEqual(trimWindow(2, 12, 15), { from: 0, to: 15 })
  assert.equal(trimWindow(100, 400, 1000).from, 70)
  assert.equal(timeAt(150, 100, 200, 10, 50), 20)
  assert.equal(timeAt(0, 100, 200, 10, 50), 10); assert.equal(timeAt(900, 100, 200, 10, 50), 50); assert.equal(timeAt(5, 0, 0, 10, 50), 10)
})

test('a dragged handle snaps to the same word edges the engine uses', () => {
  for (const t of [10.05, 12.3, 14.97, 15.6, 21.4]) {
    for (const kind of ['start', 'end'] as const) {
      const mine = snapEdge(t, WORDS, kind), theirs = core.snapTime(t, TIMED, kind, { duration: 60 })
      assert.deepEqual([mine.t, mine.snapped, mine.word], [theirs.t, theirs.snapped, theirs.word], `${kind} at ${t}`)
    }
  }
  assert.equal(snapEdge(40, WORDS, 'start').snapped, false)
  const a = dragTrim(12.31, 20, 'start', WORDS, 60)
  assert.equal(a.snapped, true); assert.ok(WORDS.some(w => w.in === a.start)); assert.equal(a.end, 20)
  const free = dragTrim(12.31, 20, 'start', WORDS, 60, [1, 600], false)
  assert.deepEqual([free.start, free.snapped], [12.31, false])
  assert.equal(dragTrim(19.8, 20, 'start', [], 60).start, 19, 'never shorter than a second')
  assert.equal(dragTrim(10, 10.2, 'end', [], 60).end, 11)
  assert.equal(dragTrim(10, 900, 'end', [], 60).end, 60, 'never past the end of the video')
  assert.equal(dragTrim(-5, 20, 'start', [], 60).start, 0)
  assert.equal(wordInside(WORDS[3], WORDS[2].in, WORDS[8].out), true)
  assert.equal(wordInside(WORDS[0], WORDS[2].in, WORDS[8].out), false)
})

test('picking clips and their order', () => {
  assert.deepEqual(toggleId(['a'], 'b'), ['a', 'b']); assert.deepEqual(toggleId(['a', 'b'], 'a'), ['b'])
  const mk = (id: string, score: number, start: number) => ({ id, score, start }) as Clip
  assert.deepEqual(clipOrder([mk('a', 50, 9), mk('b', 80, 5), mk('c', 50, 2)]).map(c => c.id), ['b', 'c', 'a'])
})

test('one press gets everything that is missing, not one tool after the other', () => {
  const s = (available: boolean, speech: boolean, links: boolean) => ({ available, speech: { ready: speech }, links: { ready: links } })
  assert.deepEqual(allNeeds('ffmpeg', s(false, false, false)), ['ffmpeg', 'speech'])
  assert.deepEqual(allNeeds('ytdlp', s(false, false, false)), ['ytdlp', 'ffmpeg', 'speech'])
  assert.equal(stillNeeds('speech', s(true, false, false)), true); assert.equal(stillNeeds('speech', s(true, true, false)), false, 'fetched since, so the page stops asking for it'); assert.equal(stillNeeds(null, null), false)
  assert.deepEqual(allNeeds('speech', s(true, false, false)), ['speech'], 'a file from this PC needs no link tool')
})

test('the start box takes a link, a file path, or says it is neither', () => {
  assert.deepEqual(readPaste(' https://youtu.be/abc?t=4 '), { kind: 'link', value: 'https://youtu.be/abc?t=4' })
  assert.deepEqual(readPaste('look at this https://example.com/v/1).'), { kind: 'link', value: 'https://example.com/v/1' })
  assert.deepEqual(readPaste('youtube.com/watch?v=1'), { kind: 'link', value: 'https://youtube.com/watch?v=1' })
  assert.deepEqual(readPaste('"C:\\Videos\\talk one.mp4"'), { kind: 'file', value: 'C:\\Videos\\talk one.mp4' })
  assert.equal(readPaste('hello there').kind, 'none'); assert.equal(readPaste('javascript:alert(1)').kind, 'none'); assert.equal(readPaste('').kind, 'none')
  for (const l of LENGTHS) { assert.equal(lengthId({ minSeconds: l.min, maxSeconds: l.max }), l.id); assert.ok(l.min >= core.LIMITS.minSeconds[0] && l.max <= core.LIMITS.maxSeconds[1], l.id) }
  assert.deepEqual([asNeed('speech'), asNeed('ytdlp'), asNeed('ffmpeg'), asNeed('link'), asNeed(undefined)], ['speech', 'ytdlp', 'ffmpeg', null, null])
})

test('playing time and the clip\'s own time go both ways around the cut pauses, and agree with the export', () => {
  const keep = [{ a: 0, b: 2 }, { a: 3, b: 5 }, { a: 8, b: 9 }]
  assert.deepEqual([0, 1.5, 2.5, 4.5].map(t => toSource(t, keep)), [0, 1.5, 3.5, 8.5])
  for (const t of [0.2, 1.9, 2.4, 3.7, 4.6]) { assert.ok(Math.abs(toPlay(toSource(t, keep), keep) - t) < 1e-9); }
  for (const t of [0.5, 2.5, 4, 8.7]) assert.ok(Math.abs(toPlay(t, keep) - core.afterCuts(t, keep)) < 1e-9, 'at ' + t)
  assert.deepEqual([1, 2.4, 4, 6, 8.5, 9.5].map(t => skipTo(t, keep)), [null, 3, null, 8, null, null])
  assert.equal(toPlay(4, null), 4); assert.equal(skipTo(4, null), null)
})
test('a moving frame is where the export puts it, and a growing word is the right size', () => {
  const p = { sx: 100, path: [{ t: 0, x: 100, d: 0 }, { t: 2, x: 300, d: 1 }, { t: 5, x: 50, d: 0 }] }
  assert.deepEqual([0, 1.9, 2.5, 3, 4.9, 5, 9].map(t => edgeAt(p, t)), [100, 100, 200, 300, 300, 50, 50])
  assert.equal(edgeAt({ sx: 7 }, 3), 7)
  assert.equal(growAt([[0, 0.8], [100, 1.1], [200, 1]], 50).toFixed(2), '0.95'); assert.equal(growAt([[0, 0.8], [100, 1]], 900), 1); assert.equal(growAt(undefined, 5), 1)
})
test('dragging a frame box moves its middle and never leaves the picture', () => {
  const part = { sw: 608, sh: 1080 }, src = { w: 1920, h: 1080 }
  assert.deepEqual(dragFrame({ cx: 0.5, cy: 0.5 }, part, src, 0.1, 0.3), { cx: 0.6, cy: 0.5 })
  assert.equal(dragFrame({ cx: 0.5, cy: 0.5 }, part, src, 5, 0).cx, 0.842)
  for (const k of Object.keys(ASPECT_SIZE) as (keyof typeof ASPECT_SIZE)[]) assert.deepEqual(ASPECT_SIZE[k], { w: core.ASPECTS[k].w, h: core.ASPECTS[k].h })
})
test('a clip shows as saved only while the saved file still looks like it', () => {
  const clip = { id: 'c', start: 0, end: 27, edit: EDIT }
  assert.equal(exportOf(clip, [JOB])?.id, 'e'); assert.equal(exportOf({ ...clip, end: 28 }, [JOB]), null); assert.equal(exportOf({ ...clip, edit: { ...EDIT, captions: 'lime' } }, [JOB]), null)
  assert.equal(exportOf(clip, [{ ...JOB, missing: true }]), null); assert.equal(exportOf(clip, [JOB, { ...JOB, id: 'r', status: 'running' }])?.id, 'r'); assert.equal(exportOf(clip, [{ ...JOB, status: 'failed' }])?.status, 'failed')
  assert.equal(exportOf({ ...clip, fixes: 1 }, [JOB]), null, 'a word was fixed after saving, so it is not saved any more'); assert.equal(exportOf({ ...clip, fixes: 1 }, [{ ...JOB, fixes: 1 }])?.id, 'e')
  assert.equal(batchLine([JOB], 'p'), null); assert.deepEqual(batchLine([{ ...JOB, status: 'running', percent: 40 }, { ...JOB, status: 'queued' }], 'p'), { left: 2, percent: 40, label: 'Saving, 2 clips to go' })
})
test('a drop of several files adds every video, the first one on screen', () => {
  assert.deepEqual(dropOrder(['C:/a.mp4', 'C:/b.png', 'C:/c.mov']), ['C:/c.mov', 'C:/a.mp4'])
  assert.deepEqual(dropOrder(['C:/notes.txt']), ['C:/notes.txt'], 'a single wrong file still gets its plain refusal')
  assert.equal(dropOrder(Array.from({ length: 30 }, (_, i) => `C:/v${i}.mp4`)).length, 12)
})

test('a box to remove something: drawn either way, moved and sized inside the picture, a click is no box', () => {
  assert.deepEqual(boxFrom(0.5, 0.4, 0.2, 0.1), { x1: 0.2, y1: 0.1, x2: 0.5, y2: 0.4 }); assert.deepEqual(boxFrom(0.9, 0.9, 1.4, 1.2), { x1: 0.9, y1: 0.9, x2: 1, y2: 1 }); assert.equal(boxFrom(0.5, 0.5, 0.505, 0.5), null)
  const b = { x1: 0.8, y1: 0.1, x2: 0.95, y2: 0.2 }
  assert.deepEqual(moveBox(b, 0.3, -0.3), { x1: 0.85, y1: 0, x2: 1, y2: 0.1 }, 'stops at the edge and keeps its size'); assert.deepEqual(sizeBox(b, 0.5, -0.5), { x1: 0.8, y1: 0.1, x2: 1, y2: 0.112 })
  assert.ok(covers([roomy(b)], b)); assert.ok(!covers([b], roomy({ ...b, x1: 0.5 })))
  // the middle of a wide box is filled from above and below, its left and right edge from the sides
  assert.ok(wipeShare(0.5, 0.5, 300, 60) > 0.8); assert.ok(wipeShare(0.001, 0.5, 300, 60) < 0.05); assert.equal(wipeShare(0.5, 0.5, 80, 80), 0.5)
})
test('a saved look says what it does, and is marked when it is the one picked', () => {
  const l: MyLook = { id: 'my:1', name: 'Mine', old: false, look: { aspect: '9:16', captions: 'yellow', highlight: true, color: null, capSize: 'l', capY: null, showTitle: true, titleLook: 'white', titleFor: 'all', cut: false, layout: 'stack' }, find: { minSeconds: 20, maxSeconds: 60, count: 8 } }
  const choices = { captions: [{ id: 'yellow', label: 'Yellow', hint: '', fill: '', hi: null, sample: null }], layouts: [{ id: 'stack', label: 'Two people', hint: '', sample: null }] } as any
  assert.equal(lookLine(l, choices), 'Yellow, big \u00B7 Two people \u00B7 Headline \u00B7 8 clips of 20 to 60 s'); assert.match(lookLine({ ...l, look: { ...l.look, captions: 'none', layout: 'auto' } }, choices), /^No words \u00B7 Headline/)
  assert.ok(isPicked(l, { ...l.look }, { ...l.find })); assert.ok(!isPicked(l, { ...l.look, cut: true }, l.find)); assert.ok(!isPicked(l, l.look, { ...l.find, maxSeconds: 30 }))
})
test('the page: one channel, pushed changes and no polling, real media only, plain words', () => {
  const files = ['components/Clipper.tsx', 'components/ClipperEditor.tsx', 'components/ClipStage.tsx', 'components/ClipLooks.tsx', 'components/OldClips.tsx', 'lib/clipper.ts', 'lib/clipDraw.ts', 'views/Clips.tsx', 'components/ClipMyLooks.tsx', 'components/ClipWipe.tsx'], all = files.map(src)
  files.forEach((f, i) => {
    const s = all[i]
    assert.ok(!/setInterval|setTimeout\(/.test(s), f + ': no timers, so nothing polls')
    assert.ok(!/[\u2014\u2013]/.test(s), f + ': no long dashes')
    assert.ok(!/\p{Extended_Pictographic}/u.test(s), f + ': no emoji')
    assert.ok(!/opus ?clip|capcut|flowstage|handbrake|openshorts/i.test(s), f + ': no other product names')
    for (const m of s.matchAll(/<(?:img|video)[^>]*?src=\{([^}]+)\}/g)) assert.match(m[1], /^(fileUrl\(|c\.fileUrl \|\| fileUrl\(|wanted && !bad \? src)/, m[0].slice(0, 80))
  })
  const [page, editor] = all, ui = page + editor + all[2] + all[8] + all[9]
  assert.match(page, /onClipperChanged/); assert.match(all[5], /cc\?\.clipper\?\.\(op, \.\.\.args\)/)
  const main = root('main.js'), block = main.slice(main.indexOf('const clipperOps'), main.indexOf("ipcMain.handle('cc:clipper'"))
  const ops = new Set([...ui.matchAll(/\bapi\('([a-zA-Z]+)'/g), ...page.matchAll(/act\('([a-zA-Z]+)'\)/g)].map(m => m[1]))
  assert.ok(ops.size >= 22, 'found the actions: ' + [...ops].join(' '))
  for (const op of ops) assert.match(block, new RegExp(`\\b${op}\\b\\s*[:(]`), 'main has ' + op)
  // one page, no switch between two ways of making clips; older clips are to look at and send on, never to change
  assert.doesNotMatch(all[7], /Segmented|LinkStudio/); assert.match(all[7], /<Clipper \/>\s*<OldClips \/>/)
  assert.doesNotMatch(all[4], /clipsJobs(Remove|Start|Recut|Restyle|Retry)/)
  assert.match(src('lib/sendFile.ts'), /'gif' \| 'clips' \| 'post'/); assert.match(src('views/Post.tsx'), /onFileSent\('post'/)
})
test('what is missing is one plain line and one button that asks for the setup window', () => {
  const page = src('components/Clipper.tsx')
  assert.match(page, /useWhenHelpersChange\(HELPER_IDS/, 'a helper that comes or goes is noticed while Clips is open')
  assert.match(page, /new CustomEvent\('ls:get-helpers', \{ detail: \{ need, back: 'clips' \} \}\)/)
  for (const l of Object.values(NEED_LINE)) { assert.ok(l.length < 90); assert.ok(!/ffmpeg|yt-dlp|whisper|python/i.test(l), l) }
})
test('every film on the page is in the app, small, and has a still for people who asked for less motion', () => {
  const dir = new URL('../../assets/clip-looks/', import.meta.url), has = (f: string) => fs.existsSync(new URL(f, dir))
  const LK = require('../../clip-looks.cjs')
  const want = [...Object.keys(LK.LOOKS), ...['face', 'fit', 'stack', 'cam', 'square'].map(l => 'layout-' + l), ...[...src('components/ClipLooks.tsx').matchAll(/\{ id: '([a-z-]+)', title/g)].map(m => 'do-' + m[1])]
  assert.equal(want.length, 21)
  for (const w of want) { assert.ok(has(w + '.mp4'), w); assert.ok(has(w + '.jpg'), w + ' still') }
  assert.ok(fs.readdirSync(dir).reduce((n, f) => n + fs.statSync(new URL(f, dir)).size, 0) < 8e6)
})

test('a video given before the helper is here is kept, and the page says so', () => {
  assert.equal(waitingLine([]), '')
  assert.equal(waitingLine(['C:\\v\\My talk.mp4']), 'My talk.mp4 is waiting. It is read as soon as the helper is here.')
  assert.match(waitingLine(['a.mp4', 'b.mp4']), /^2 videos are waiting/)
})
