// GIF maker page rules (lib/gif.ts): the trim range, the crop frame, and the words for sizes,
// progress and results. No window and no React.
import test from 'node:test'
import assert from 'node:assert/strict'
import { acceptsVideo, clampRange, cropBox, cropWidth, dragCrop, fmtBytes, fmtClock, limitLine, loopWord, outFacts, resultFacts, sizeLine, slideRange, stageLine, timeAt, whenWord, widthChoices, type GifSettings } from '../src/lib/gif.ts'

const S = { start: 0, seconds: 4, fps: 15, width: 480, speed: 1, loops: 0, boomerang: false, crop: { aspect: 'original', cx: 0.5, cy: 0.5 }, caption: { text: '', position: 'bottom', size: 'medium' }, dither: 'soft', colors: 256, format: 'gif', quality: 'medium', targetMB: 0 } as GifSettings

test('acceptsVideo: video files only', () => {
  assert.ok(acceptsVideo('C:/a/clip.MP4') && acceptsVideo('x.webm') && acceptsVideo('x.mkv'))
  assert.ok(!acceptsVideo('x.gif') && !acceptsVideo('x.mp3') && !acceptsVideo('notes.txt'))
})

test('fmtBytes and fmtClock', () => {
  assert.equal(fmtBytes(873284), '853 KB'); assert.equal(fmtBytes(7716013), '7.4 MB'); assert.equal(fmtBytes(200 * 1048576), '200 MB'); assert.equal(fmtBytes(NaN), '')
  assert.equal(fmtClock(7.46), '0:07.5'); assert.equal(fmtClock(65), '1:05.0'); assert.equal(fmtClock(-1), '')
})

test('clampRange: stays inside the file, never shorter than the least or longer than the most; the moved handle wins', () => {
  assert.deepEqual(clampRange(2, 6, 12, 'start'), { start: 2, end: 6 })
  assert.deepEqual(clampRange(5.95, 6, 12, 'start'), { start: 5.95, end: 6.15 }, 'the end is pushed along')
  assert.deepEqual(clampRange(2, 2.05, 12, 'end'), { start: 1.85, end: 2.05 }, 'the start is pulled back')
  assert.deepEqual(clampRange(11.95, 12, 12, 'start'), { start: 11.8, end: 12 })
  assert.deepEqual(clampRange(-4, 99, 12, 'end'), { start: 0, end: 12 })
  assert.deepEqual(clampRange(0, 100, 300, 'end', 0.2, 60), { start: 40, end: 100 }, 'at most a minute')
  assert.deepEqual(clampRange(10, 100, 300, 'start', 0.2, 60), { start: 10, end: 70 })
  assert.deepEqual(clampRange(0, 5, 0.1, 'end'), { start: 0, end: 0.1 }, 'a very short file is used whole')
})

test('slideRange and timeAt', () => {
  assert.deepEqual(slideRange(2, 6, 3, 12), { start: 5, end: 9 })
  assert.deepEqual(slideRange(2, 6, 99, 12), { start: 8, end: 12 })
  assert.deepEqual(slideRange(2, 6, -99, 12), { start: 0, end: 4 })
  assert.equal(timeAt(150, 100, 200, 12), 3); assert.equal(timeAt(0, 100, 200, 12), 0); assert.equal(timeAt(999, 100, 200, 12), 12); assert.equal(timeAt(5, 0, 0, 12), 0)
})

test('cropBox: the same shape the main process cuts, as percents, and which way it can slide', () => {
  assert.deepEqual(cropBox(1280, 720, 'original', 0.5, 0.5), { left: 0, top: 0, width: 100, height: 100, free: null })
  const sq = cropBox(1280, 720, '1:1', 0.5, 0.5)
  assert.deepEqual([sq.width, sq.height, sq.top, sq.free], [56.25, 100, 0, 'x']); assert.ok(Math.abs(sq.left - 21.875) < 1e-9)
  assert.equal(cropBox(1280, 720, '1:1', 1, 0.5).left, 43.75)
  const tall = cropBox(1080, 1920, '4:5', 0.5, 0)
  assert.deepEqual([tall.width, tall.top, tall.free], [100, 0, 'y']); assert.ok(Math.abs(tall.height - 70.3125) < 1e-9)
  assert.equal(cropBox(1280, 720, '16:9', 0.5, 0.5).free, null, 'already that shape')
})

test('dragCrop: a drag across the free room goes from one edge to the other, and stops there', () => {
  const sq = cropBox(1280, 720, '1:1', 0.5, 0.5)
  assert.deepEqual(dragCrop(sq, 0.5, 0.5, 43.75 / 2, 30), { cx: 1, cy: 0.5 })
  assert.deepEqual(dragCrop(sq, 0.5, 0.5, -99, 0), { cx: 0, cy: 0.5 })
  const tall = cropBox(1080, 1920, '4:5', 0.5, 0.5)
  assert.ok(dragCrop(tall, 0.5, 0.5, 50, 5).cy > 0.5); assert.equal(dragCrop(tall, 0.5, 0.5, 50, 5).cx, 0.5)
  assert.deepEqual(dragCrop(cropBox(1280, 720, 'original', 0.5, 0.5), 0.5, 0.5, 10, 10), { cx: 0.5, cy: 0.5 })
})

test('outFacts and loopWord', () => {
  assert.deepEqual(outFacts(S), { seconds: 4, frames: 60 })
  assert.deepEqual(outFacts({ ...S, seconds: 6, speed: 2, boomerang: true }), { seconds: 6, frames: 90 })
  assert.equal(loopWord(0), 'Loops forever'); assert.equal(loopWord(1), 'Plays once'); assert.equal(loopWord(3), 'Plays 3 times')
})

test('sizeLine: always an estimate, and plain about a limit', () => {
  assert.equal(sizeLine(null, false, 0), null)
  assert.equal(sizeLine({ ok: true }, true, 0)!.size, 'Working out the size')
  const est = { ok: true, estimate: { bytes: 21052650, whole: false }, fits: null }
  assert.deepEqual(sizeLine(est, false, 0), { size: 'About 20.1 MB', detail: 'An estimate from a short test of the real video.', tone: 'plain' })
  const over = sizeLine({ ...est, fits: false }, false, 8)!
  assert.equal(over.size, 'Under 8.0 MB'); assert.match(over.detail, /would be about 20\.1 MB, so it will be made smaller until the finished file is under 8\.0 MB/); assert.equal(over.tone, 'warn')
  const under = sizeLine({ ok: true, estimate: { bytes: 873284, whole: true }, fits: true }, false, 8)!
  assert.equal(under.tone, 'ok'); assert.match(under.detail, /^Under your 8\.0 MB limit as it is\. Worked out by making the whole part once\./)
  // A typed limit below the least is held at the least, and the line says the limit that is really used.
  assert.equal(sizeLine({ ...est, fits: false, targetBytes: 262144 }, false, 0.1)!.size, 'Under 256 KB')
})

test('stageLine: the two GIF passes by name, a second try said out loud', () => {
  assert.equal(stageLine({ stage: 'colors', percent: 0, attempt: 1, format: 'gif' }), 'Pass 1 of 2, picking the best colors')
  assert.equal(stageLine({ stage: 'drawing', percent: 43, attempt: 1, format: 'gif' }), 'Pass 2 of 2, drawing the frames, 43%')
  assert.equal(stageLine({ stage: 'drawing', percent: 10, attempt: 2, format: 'gif' }), 'Try 2: Pass 2 of 2, drawing the frames, 10%')
  assert.equal(stageLine({ stage: 'drawing', percent: 10, attempt: 1, format: 'mp4' }), 'Making the file, 10%')
  assert.equal(stageLine({ stage: 'weighing', percent: 0, attempt: 1, format: 'gif' }), 'Weighing a few test frames')
})

test('resultFacts and limitLine: the numbers of the finished file', () => {
  const r = { bytes: 7716013, width: 378, height: 212, frames: 200, seconds: 10, fps: 20, format: 'gif' as const, settings: S, took: 4.7 }
  assert.deepEqual(resultFacts(r).map(f => f.value), ['7.4 MB', '378 x 212', '10.0 s, 200 frames at 20 a second', 'GIF, loops forever', '4.7 s'])
  assert.equal(resultFacts({ ...r, format: 'mp4' })[3].value, 'MP4 loop')
  assert.equal(limitLine({ bytes: 7716013, targetBytes: 8 * 1048576, underTarget: true, note: 'Made at 378 px wide to fit.' }), '7.4 MB is under your 8.0 MB limit. Made at 378 px wide to fit.')
  assert.equal(limitLine({ bytes: 1, targetBytes: null, underTarget: null, note: '' }), '')
})

test('whenWord and widthChoices', () => {
  const now = new Date(2026, 11, 19, 15, 0)
  assert.equal(whenWord(new Date(2026, 11, 19, 9, 5).toISOString(), now), 'today 09:05')
  assert.equal(whenWord(new Date(2026, 11, 7, 9, 5).toISOString(), now), '7 Dec'); assert.equal(whenWord('nope', now), '')
  assert.deepEqual(widthChoices([240, 320, 480, 640, 720], null).map(w => w.value), [240, 320, 480, 640, 720])
  assert.deepEqual(widthChoices([240, 320, 480, 640, 720], 405), [{ value: 240, label: '240 px' }, { value: 320, label: '320 px' }, { value: 404, label: 'Full, 404 px' }])
  assert.deepEqual(widthChoices([240, 320], 200).map(w => w.value), [200])
})

test('cropWidth: the widest the result can be, the same even number the main process cuts', () => {
  // Each value was read from gif-core.cjs cropRect() for the same picture and shape.
  const cases: [number, number, Parameters<typeof cropWidth>[2], number][] = [
    [1280, 720, '9:16', 404], [1280, 720, '1:1', 720], [853, 480, 'original', 852], [720, 1280, '16:9', 720], [720, 1280, '4:5', 720], [1919, 1081, '4:3', 1440], [1280, 720, '16:9', 1280],
  ]
  for (const [w, h, a, want] of cases) assert.equal(cropWidth(w, h, a), want, `${w}x${h} ${a}`)
  // The width list follows it, with or without a plan.
  assert.deepEqual(widthChoices([240, 320, 480, 640, 720], cropWidth(1280, 720, '9:16')).map(x => x.label), ['240 px', '320 px', 'Full, 404 px'])
})
