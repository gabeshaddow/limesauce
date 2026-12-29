// File shrinker page rules (lib/shrink.ts): the words and numbers the page shows, and the
// shape of the page itself. Run: node --test tests/shrink.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import {
  acceptsFile, baseName, clampTrim, estimateLine, factRows, fmtBitrate, fmtBytes, fmtLeft, fmtTime, fmtTook, heightChoices, mapQuality, parseTime, presetGroups,
  progressLine, qualityWord, queueOrder, resultLine, savedPct, trackLabel, withPreset, type ProbeFacts, type ShrinkOptions,
  canCompare, cropLine, dropIndex, skipLine, subLabel,
} from '../src/lib/shrink.ts'

const src = (rel: string) => fs.readFileSync(new URL('../src/' + rel, import.meta.url), 'utf8')
const root = (rel: string) => fs.readFileSync(new URL('../../' + rel, import.meta.url), 'utf8')

const PROBE: ProbeFacts = {
  kind: 'video', container: 'mov', containerLong: 'QuickTime / MOV', duration: 20, bitrate: 12334892, size: 30837230, subtitles: 0,
  video: { codec: 'h264', profile: 'High', width: 1920, height: 1080, fps: 30, bitrate: 12196967, pixFmt: 'yuv420p', hdr: false },
  audio: [{ index: 0, codec: 'aac', channels: 1, layout: 'mono', sampleRate: 44100, bitrate: 128864, language: null, title: null }],
}
const OPTS: ShrinkOptions = {
  preset: 'balanced',
  video: { codec: 'h264', encoder: 'software', mode: 'quality', quality: 24, targetMB: 25, kbps: 2500, twoPass: true, height: 0, fps: 0, speed: 'balanced', hdr: 'sdr' },
  audio: { codec: 'aac', kbps: 160, track: 'first', mixdown: 'source', normalize: false },
  filters: { crop: { mode: 'off', top: 0, bottom: 0, left: 0, right: 0 }, rotate: 0, flipH: false, flipV: false, deinterlace: false, denoise: 'off', sharpen: 'off' },
  subs: { mode: 'keep', track: 0 }, image: { preset: 'same-format', format: 'same', quality: 78, maxSide: 0, palette: false },
  trim: { start: 0, end: 0 }, output: { container: 'mp4', dir: '', name: '', skipBigger: true },
}

test('sizes, bitrates and times read plainly', () => {
  assert.equal(fmtBytes(10485760), '10.0 MB'); assert.equal(fmtBytes(30837230), '29.4 MB'); assert.equal(fmtBytes(500), '1 KB')
  assert.equal(fmtBytes(250 * 1024 * 1024), '250 MB'); assert.equal(fmtBytes(3 * 1024 * 1024 * 1024), '3.00 GB')
  assert.equal(fmtBytes(null), ''); assert.equal(fmtBytes(NaN), '')
  assert.equal(fmtBitrate(12334892), '12.3 Mbps'); assert.equal(fmtBitrate(2500000), '2.50 Mbps'); assert.equal(fmtBitrate(128864), '129 kbps'); assert.equal(fmtBitrate(0), '')
  assert.equal(fmtTime(7), '0:07'); assert.equal(fmtTime(65), '1:05'); assert.equal(fmtTime(3723), '1:02:03'); assert.equal(fmtTime(4.25, true), '0:04.3'); assert.equal(fmtTime(-1), '')
  assert.equal(fmtLeft(8), '8 s left'); assert.equal(fmtLeft(0), '1 s left'); assert.equal(fmtLeft(65), '1 min 5 s left'); assert.equal(fmtLeft(3725), '1 h 2 min left'); assert.equal(fmtLeft(null), '')
  assert.equal(parseTime('1:23.5'), 83.5); assert.equal(parseTime('83.5'), 83.5); assert.equal(parseTime('1:02:03'), 3723)
  for (const bad of ['', 'abc', '1:', '-4', '1:2:3:4', '1,5']) assert.equal(parseTime(bad), null, bad)
  assert.equal(baseName('C:\\a\\b\\clip.mp4'), 'clip.mp4'); assert.equal(baseName('/a/b.mov'), 'b.mov')
})

test('acceptsFile: video, audio and still pictures', () => {
  for (const f of ['a.mp4', 'A.MOV', 'x.mkv', 'x.webm', 'song.mp3', 'take.wav', 'x.flac', 'x.m2ts']) assert.ok(acceptsFile(f), f)
  for (const f of ['a.txt', 'x.gif', 'mp4', 'x.exe', 'x.zip']) assert.ok(!acceptsFile(f), f)
})

test('factRows: every row is a real probed fact, and a missing fact is left out', () => {
  const rows = factRows(PROBE, 30837230, 'test-1080p.mp4')
  assert.deepEqual(rows, [
    { label: 'File type', value: 'MP4' }, { label: 'Picture', value: 'H.264 · High' }, { label: 'Size on screen', value: '1920 x 1080' },
    { label: 'Frame rate', value: '30 fps' }, { label: 'Length', value: '0:20' }, { label: 'Bitrate', value: '12.3 Mbps' },
    { label: 'Sound', value: 'AAC · mono · 44.1 kHz · 129 kbps' }, { label: 'File size', value: '29.4 MB' },
  ])
  const bare = factRows({ ...PROBE, container: null, containerLong: null, bitrate: null, duration: null, video: { ...PROBE.video!, fps: null, profile: null }, audio: [] }, 1000, 'x')
  assert.deepEqual(bare.map(r => r.label), ['Picture', 'Size on screen', 'Sound', 'File size'], 'no frame rate, length or bitrate is invented')
  assert.equal(bare.find(r => r.label === 'Sound')!.value, 'None')
  const song = factRows({ ...PROBE, kind: 'audio', container: 'wav', video: null, audio: [{ ...PROBE.audio[0], codec: 'pcm_s16le', channels: 2 }, PROBE.audio[0]] }, 2646078, 'tone.wav')
  assert.equal(song[0].value, 'WAV'); assert.ok(!song.some(r => r.label === 'Picture')); assert.match(song.find(r => r.label === 'Sound')!.value, /^PCM 16 bit · stereo .* \(\+1 more\)$/)
  assert.equal(factRows({ ...PROBE, container: 'matroska' }, 1, 'a.mkv')[0].value, 'MKV'); assert.equal(factRows({ ...PROBE, container: 'avi' }, 1, 'a.divx')[0].value, 'DIVX (AVI)')
  assert.deepEqual(factRows(null, 0), [])
  assert.equal(trackLabel({ ...PROBE.audio[0], index: 1, language: 'eng', channels: 6, layout: '5.1' }), 'Track 2 · eng · AAC · 5.1')
})

test('heightChoices: nothing bigger than the picture already is', () => {
  const all = [0, 2160, 1440, 1080, 720, 480, 360]
  assert.deepEqual(heightChoices(all, PROBE).map(h => h.label), ['Same size (1080p)', '720p', '480p', '360p'])
  assert.deepEqual(heightChoices(all, { ...PROBE, video: { ...PROBE.video!, width: 1080, height: 1920 } }).map(h => h.value), [0, 720, 480, 360], 'a tall video is measured by its short side')
  assert.equal(heightChoices(all, null).length, 7)
})

test('quality slider: a place on the slider, in plain words', () => {
  const h264 = { min: 16, max: 34, def: 23 }, av1 = { min: 22, max: 48, def: 32 }
  assert.equal(mapQuality(16, h264, av1), 22); assert.equal(mapQuality(34, h264, av1), 48); assert.equal(mapQuality(25, h264, av1), 35)
  assert.equal(mapQuality(25, undefined, av1), 32); assert.equal(mapQuality(25, h264, undefined), 25)
  assert.deepEqual([18, 23, 27, 32].map(q => qualityWord(q, h264)), ['Near original', 'High', 'Medium', 'Small file'])
})

test('estimateLine: the size and where the number comes from', () => {
  const inB = 30837230
  assert.deepEqual(estimateLine({ ok: true, estimate: { bytes: 10485760, kind: 'limit' }, passes: 2 }, inB), { size: 'Under 10.0 MB', detail: '66% smaller or more · Two passes, checked after the run' })
  assert.match(estimateLine({ ok: true, estimate: { bytes: 10485760, kind: 'limit' }, passes: 1 }, 5000000)!.detail, /^The original is already under this limit · One pass/)
  assert.deepEqual(estimateLine({ ok: true, estimate: { bytes: 5383250, kind: 'bitrate' } }, inB), { size: 'About 5.1 MB', detail: '83% smaller · Worked out from the bitrate and the length' })
  assert.deepEqual(estimateLine({ ok: true, estimate: { bytes: 13368924, kind: 'sample' }, sampleSeconds: 9 }, inB), { size: 'About 12.7 MB', detail: '57% smaller · Estimated from a 9 second test encode of this file' })
  assert.match(estimateLine({ ok: true, estimate: { bytes: 40000000, kind: 'sample' }, sampleSeconds: 9 }, inB)!.detail, /^30% bigger than the original/)
  assert.equal(estimateLine({ ok: true, estimate: null }, inB), null, 'no number yet: no number shown')
  assert.equal(estimateLine({ ok: false, error: 'x', estimate: { bytes: 1, kind: 'limit' } }, inB), null)
  assert.equal(estimateLine(null, inB), null)
})

test('progressLine: only what ffmpeg reported', () => {
  assert.equal(progressLine({ percent: 42.7, fps: 118.4, eta: 12, pass: 1, passes: 2, attempt: 1 }), '42% · 118 fps · 12 s left · pass 1 of 2')
  assert.equal(progressLine({ percent: 0, fps: null, eta: null, pass: 1, passes: 1, attempt: 1 }), '0%', 'no speed yet, so none is shown')
  assert.equal(progressLine({ percent: 10, fps: 30, eta: 70, pass: 2, passes: 2, attempt: 2 }), '10% · 30 fps · 1 min 10 s left · pass 2 of 2 · try 2')
})

test('resultLine: before, after, saved, and the limit check when there was one', () => {
  assert.deepEqual(resultLine({ inBytes: 30837230, outBytes: 10212969, savedPct: 67, targetBytes: 10485760, underTarget: true }), { sizes: '29.4 MB to 9.7 MB', saved: '67% smaller', check: 'Under the 10.0 MB limit', tone: 'ok' })
  assert.deepEqual(resultLine({ inBytes: 30837230, outBytes: 13303061, savedPct: 57, targetBytes: null, underTarget: null }), { sizes: '29.4 MB to 12.7 MB', saved: '57% smaller', check: '', tone: 'ok' })
  const over = resultLine({ inBytes: 30837230, outBytes: 11000000, savedPct: 64, targetBytes: 10485760, underTarget: false })
  assert.equal(over.check, 'Over the 10.0 MB limit'); assert.equal(over.tone, 'warn', 'a miss is never shown as a win')
  const grew = resultLine({ inBytes: 1000000, outBytes: 1500000, savedPct: -50, grew: true })
  assert.equal(grew.saved, '50% bigger than the original'); assert.equal(grew.tone, 'warn')
  assert.equal(savedPct(500, 100), 80); assert.equal(savedPct(0, 100), 0); assert.equal(savedPct(340162849, 755967), 99)
  assert.equal(fmtTook(1.24), '1.2 s'); assert.equal(fmtTook(0), '0 s'); assert.equal(fmtTook(75), '1:15'); assert.equal(fmtTook(null), '')
})

test('queueOrder: running, then waiting in order, then finished newest first', () => {
  const j = (id: string, status: any) => ({ id, status })
  assert.deepEqual(queueOrder([j('a', 'done'), j('b', 'failed'), j('c', 'queued'), j('d', 'running'), j('e', 'queued'), j('f', 'cancelled')]).map(x => x.id), ['d', 'c', 'e', 'f', 'b', 'a'])
  assert.deepEqual(queueOrder([]), [])
})

test('presets: grouped in the order given; picking one keeps trim, folder and name', () => {
  const ps = [{ id: 'a', group: 'Quality', label: 'A', opts: {} }, { id: 'b', group: 'Size limit', label: 'B', opts: {} }, { id: 'c', group: 'Quality', label: 'C', opts: {} }, { id: 'd', label: 'D', opts: {} }]
  assert.deepEqual(presetGroups(ps).map(g => [g.group, g.items.map(i => i.id)]), [['Quality', ['a', 'c']], ['Size limit', ['b']], ['Other', ['d']]])
  const cur: ShrinkOptions = { ...OPTS, preset: '', video: { ...OPTS.video, quality: 30, height: 480 }, trim: { start: 2, end: 9 }, output: { container: 'mkv', dir: 'D:/x', name: 'mine', skipBigger: false } }
  const next = withPreset(cur, OPTS, { id: 'discord-10', label: 'Discord 10 MB', opts: { video: { mode: 'size', targetMB: 10 } as any, audio: { kbps: 96 } as any, output: { container: 'mp4' } as any } })
  assert.equal(next.preset, 'discord-10'); assert.equal(next.video.mode, 'size'); assert.equal(next.video.targetMB, 10)
  assert.equal(next.video.height, 0, 'a preset starts from the defaults, not from the last hand edit'); assert.equal(next.audio.kbps, 96)
  assert.deepEqual(next.trim, { start: 2, end: 9 }); assert.deepEqual(next.output, { container: 'mp4', dir: 'D:/x', name: 'mine', skipBigger: false }, '"keep the original" is the user\'s own too')
})

test('clampTrim: inside the clip, start before end, the full end means "to the end"', () => {
  assert.deepEqual(clampTrim(4, 12, 20, 'start'), { start: 4, end: 12 })
  assert.deepEqual(clampTrim(0, 20, 20, 'end'), { start: 0, end: 0 }, 'the whole file')
  assert.deepEqual(clampTrim(15, 12, 20, 'start'), { start: 11.9, end: 12 }, 'the start cannot pass the end')
  assert.deepEqual(clampTrim(4, 2, 20, 'end'), { start: 4, end: 4.1 }, 'the end cannot pass the start')
  assert.deepEqual(clampTrim(-5, 99, 20, 'start'), { start: 0, end: 0 })
  assert.deepEqual(clampTrim(3, 0, 20, 'start'), { start: 3, end: 0 }, 'no end set stays "to the end"')
})

test('the page: one channel to the main process, pushed updates, plain copy', () => {
  const page = src('components/FileShrinker.tsx')
  const lib = src('lib/shrink.ts')
  assert.doesNotMatch(page, /setInterval|shrinkMake|shrinkStatus|HandBrake/, 'no polling and none of the old one-shot calls')
  assert.match(page, /onShrinkChanged/); assert.match(page, /pathForFile/, 'dropped files give their real path')
  // Each action is looked for inside shrinkOps itself: one written into another tool's list is never reached.
  const ops = root('main.js').replace(/\r\n/g, '\n').split('const shrinkOps = {')[1].split('\n};')[0]
  for (const op of page.matchAll(/api\('(\w+)'/g)) assert.ok(ops.includes(`\n  ${op[1]}: `), 'shrinkOps answers ' + op[1])
  assert.match(root('preload.js'), /shrink: \(op, \.\.\.args\) => ipcRenderer\.invoke\('cc:shrink', op, \.\.\.args\)/)
  assert.match(root('main.js'), /hasOwnProperty\.call\(shrinkOps, op\)/, 'only the listed actions can be called')
  for (const part of ['data-shrink-source', 'data-shrink-facts', 'data-shrink-presets', 'data-shrink-settings', 'data-shrink-summary', 'data-shrink-queue', 'data-shrink-trim']) assert.ok(page.includes(part), part)
  for (const tab of ['Video', 'Audio', 'Filters', 'Trim', 'Output', 'Picture']) assert.ok(page.includes(`>${tab}</TabsTrigger>`), tab)
  for (const text of [page, lib]) { assert.doesNotMatch(text, /[\u2014\u2013]/, 'no dashes in copy'); assert.doesNotMatch(text, /\p{Extended_Pictographic}/u, 'no emoji') }
  assert.equal((page.match(/btn-accent/g) || []).length, 2, 'one primary action per state: Pick files when empty, Shrink when not')
})

// ---- found in review ----
test('the page lays itself out by its own width, because it sits beside the rail and the tool list', () => {
  const page = src('components/FileShrinker.tsx')
  // At the smallest window (980 px wide) the page has about 460 px. Window breakpoints still fired
  // there and pushed the settings off the right edge; container breakpoints cannot.
  assert.doesNotMatch(page, /[\s"'`](sm|md|lg|xl|2xl):[a-z[]/, 'no window breakpoints')
  assert.match(page, /className="@container space-y-4"[^>]*data-shrinker/)
  // Drop, Convert, done: presets on top, then the file and Convert, and everything else folded under Advanced.
  const at = (x: string) => page.indexOf(x)
  assert.ok(at('data-shrink-presets') < at('data-shrink-source') && at('data-shrink-source') < at('data-shrink-start') && at('data-shrink-start') < at('data-shrink-advanced') && at('data-shrink-advanced') < at('data-shrink-settings'))
  assert.match(page, /'Convert' : `Convert \$\{drafts\.length\} files`/)
  assert.match(page, /const \[advanced, setAdvanced\] = useState\(false\)/, 'Advanced starts closed')
  assert.match(page, /@2xl:grid-cols-\[minmax\(0,5fr\)_minmax\(0,6fr\)\]/, 'and the frame beside the facts the same way')
  assert.doesNotMatch(page, /outside program/, 'the footer says where it runs in plain words')
})

// ---- ship pass: filters, pictures, subtitles, skip, reorder ----
test('pictures, folders and the words for what was left alone', () => {
  for (const f of ['a.JPG', 'b.jpeg', 'c.png', 'd.webp', 'e.avif', 'f.tif']) assert.ok(acceptsFile(f), f)
  assert.equal(acceptsFile('g.gif'), false, 'a GIF is left to the GIF maker')
  const pic: ProbeFacts = { kind: 'image', container: 'png_pipe', containerLong: 'piped png sequence', duration: null, bitrate: null, size: 200000, subtitles: 0, audio: [],
    video: { codec: 'png', profile: null, width: 2400, height: 1600, fps: 25, bitrate: null, pixFmt: 'rgba', hdr: false } }
  assert.deepEqual(factRows(pic, 200000, 'shot.png'), [{ label: 'File type', value: 'PNG' }, { label: 'Size', value: '2400 x 1600' }, { label: 'See-through parts', value: 'Yes' }, { label: 'File size', value: '195 KB' }], 'no length, frame rate or sound for a picture')
  const hdr = factRows({ ...PROBE, video: { ...PROBE.video!, codec: 'hevc', hdr: true, hdrKind: 'pq', interlaced: true }, subs: [{ index: 0, codec: 'subrip', text: true, language: 'eng', title: null, forced: false }] }, 1, 'a.mkv')
  assert.equal(hdr.find(r => r.label === 'Picture')!.value, 'HEVC (H.265) · High · HDR10 · Interlaced')
  assert.equal(hdr.find(r => r.label === 'Subtitles')!.value, 'ENG · SRT')
  assert.equal(subLabel({ index: 1, codec: 'hdmv_pgs_subtitle', text: false, language: null, title: 'Director', forced: true }), 'Track 2 · Director · Picture subtitles · forced')
  assert.equal(skipLine({ skip: 'under', inBytes: 5577, targetBytes: 10485760, triedBytes: null }), 'Kept the original: it is already under the 10.0 MB limit (5 KB).')
  assert.equal(skipLine({ skip: 'bigger', inBytes: 5577, triedBytes: 5707, targetBytes: null }), 'Kept the original: the copy came out at 6 KB, not smaller than 5 KB. It was thrown away.')
  assert.deepEqual(estimateLine({ ok: true, estimate: { bytes: 132250, kind: 'exact' } }, 1686973), { size: '129 KB', detail: '92% smaller · The real size: the picture was made with these settings' })
})

test('crop words, queue drops and presets for pictures', () => {
  assert.equal(cropLine({ top: 140, bottom: 140, left: 0, right: 0 }), 'Cuts off 140 px top and bottom.')
  assert.equal(cropLine({ top: 100, bottom: 0, left: 50, right: 50 }), 'Cuts off 100 px at the top, 50 px left and right.')
  assert.equal(cropLine({ top: 0, bottom: 0, left: 0, right: 0 }), 'Nothing is cut off.')
  const jobs = [{ id: 'r', status: 'running' as const }, { id: 'a', status: 'queued' as const }, { id: 'd', status: 'done' as const }, { id: 'b', status: 'queued' as const }]
  assert.equal(dropIndex(jobs, 'b'), 1, 'places count waiting files only'); assert.equal(dropIndex(jobs, 'd'), -1)
  const filtered = { ...OPTS, filters: { ...OPTS.filters, denoise: 'light' as const }, subs: { mode: 'burn' as const, track: 1 } }
  const pic = withPreset(filtered, OPTS, { id: 'webp-small', kind: 'image', label: 'Small WebP', opts: { image: { format: 'webp', quality: 78 } as any } })
  assert.equal(pic.image.format, 'webp'); assert.equal(pic.image.preset, 'webp-small'); assert.equal(pic.preset, 'balanced', 'a picture preset leaves the video preset alone')
  assert.deepEqual(pic.video, OPTS.video); assert.equal(pic.filters.denoise, 'light')
  const vid = withPreset(pic, OPTS, { id: 'chat', label: 'Small for chat', opts: { video: { quality: 28 } as any } })
  assert.equal(vid.image.format, 'webp', 'and a video preset leaves the picture settings alone'); assert.deepEqual(vid.subs, { mode: 'burn', track: 1 })
})

test('the page: the new settings are all there and each one reaches the main process', () => {
  const page = src('components/FileShrinker.tsx')
  for (const part of ['data-shrink-filters', 'data-shrink-filter-still', 'data-shrink-picture', 'data-shrink-compare', 'data-shrink-skip', 'data-shrink-crop']) assert.ok(page.includes(part), part)
  for (const op of ['preview', 'detectCrop', 'compare', 'move', 'scan', 'pickInputFolder']) assert.ok(page.includes(`api('${op}'`), op)
  for (const label of ['Find black bars', 'Deinterlace', 'Remove noise', 'Sharpen', 'Burn in', 'Even out the loudness', 'Keep HDR', 'Keep the original when the copy would not be smaller', 'Pick a folder']) assert.ok(page.includes(label), label)
  assert.match(page, /draggable=\{queued\}/, 'only waiting rows can be dragged')
})

test('Compare is only offered when the copy has a picture: never for sound, nor for a video made into sound only', () => {
  const done = { status: 'done' as const, kind: 'video' as const, out: 'C:/o/a-small.mp4', outWidth: 1920 }
  assert.equal(canCompare(done), true)
  assert.equal(canCompare({ ...done, kind: 'image', out: 'C:/o/a-small.webp', outWidth: 800 }), true)
  assert.equal(canCompare({ ...done, out: 'C:/o/a-small.m4a', outWidth: null }), false, 'Audio only on a video: the copy has no picture')
  assert.equal(canCompare({ ...done, kind: 'audio', outWidth: null }), false)
  assert.equal(canCompare({ ...done, status: 'skipped' }), false)
  assert.equal(canCompare({ ...done, out: '' }), false)
})
