import assert from 'node:assert/strict'
import { test } from 'node:test'
import { thumbKind, localPath, sourceLabel, emptyLabel, createThumbCache, motionStill, mediaRef, type ThumbResult } from '../src/lib/thumbs.ts'
import { fileUrl } from '../src/lib/fileUrl.ts'

test('thumbKind: the same lists as the main process', () => {
  assert.equal(thumbKind('C:/v/a.MP4'), 'video')
  assert.equal(thumbKind('C:/v/a.webm?x=1'), 'video')
  assert.equal(thumbKind('C:/p/a.jpeg'), 'image')
  assert.equal(thumbKind('C:/s/a.flac'), 'audio')
  assert.equal(thumbKind('C:/d/a.json'), 'other')
  assert.equal(thumbKind(null), 'other')
})

test('localPath: paths and file URLs, never a web link', () => {
  assert.equal(localPath('C:\\Users\\g\\a b.mp4'), 'C:\\Users\\g\\a b.mp4')
  assert.equal(localPath(fileUrl('C:\\Users\\g\\My Videos\\#1.png')), 'C:/Users/g/My Videos/#1.png')
  assert.equal(localPath('https://example.com/a.png'), null)
  assert.equal(localPath('http://127.0.0.1:37840/abc.png'), null)
  assert.equal(localPath(''), null)
  assert.equal(localPath('relative/a.png'), null)
})

test('labels: a sound wave says so; a missing file says so; nothing pretends', () => {
  assert.equal(sourceLabel('wave'), 'Sound wave')
  assert.equal(sourceLabel('frame'), '')
  assert.equal(sourceLabel('cover'), '')
  assert.equal(emptyLabel('video', 'The file is not there any more.'), 'File is missing')
  assert.equal(emptyLabel('other'), 'No preview for this kind of file')
  assert.equal(emptyLabel('audio', 'This sound file could not be read.'), 'No preview yet')
})

test('createThumbCache: one ask per file and width, kept for the session, failures kept too', async () => {
  const asked: string[] = []
  const get = async (f: string, o?: { width?: number }): Promise<ThumbResult> => { asked.push(f + '@' + o?.width); return f.includes('bad') ? { ok: false, file: null, error: 'x' } : { ok: true, kind: 'video', file: f + '.jpg', source: 'frame' } }
  const c = createThumbCache(get)
  const [a, b] = await Promise.all([c.get('C:/a.mp4', 320), c.get('C:/A.mp4', 320)])
  assert.equal(a.file, 'C:/a.mp4.jpg'); assert.equal(b, a, 'two cards for one file share one ask')
  await c.get('C:/a.mp4', 320); await c.get('C:/a.mp4', 160)
  await c.get('C:/bad.mp4'); await c.get('C:/bad.mp4')
  assert.deepEqual(asked, ['C:/a.mp4@320', 'C:/a.mp4@160', 'C:/bad.mp4@320'])
  assert.equal(c.peek('C:/a.mp4', 320)?.source, 'frame')
  c.forget('C:/a.mp4'); assert.equal(c.peek('C:/a.mp4', 320), undefined)
})

test('createThumbCache: a locked app is not remembered, and no bridge is an honest no', async () => {
  let n = 0
  const c = createThumbCache(async () => { n += 1; return { ok: false, locked: true } })
  await c.get('C:/a.png'); await c.get('C:/a.png')
  assert.equal(n, 2, 'asked again once unlocked')
  const none = await createThumbCache(undefined).get('C:/a.png')
  assert.equal(none.ok, false); assert.equal(none.file, null)
})

test('thumbRef: local files and this PC\'s own servers only', async () => {
  const { thumbRef } = await import('../src/lib/thumbs.ts')
  assert.deepEqual(thumbRef('C:\\a\\b.mp4'), { key: 'C:\\a\\b.mp4', play: '' })
  const media = 'http://127.0.0.1:37840/output-0123456789abcdef0123.mp4'
  assert.deepEqual(thumbRef(media), { key: media, play: media })
  const view = 'http://127.0.0.1:8188/view?filename=clip_00001.webm&subfolder=&type=output'
  assert.equal(thumbRef(view)?.key, view)
  assert.equal(thumbKind(view), 'video', 'a /view URL is read by its filename')
  assert.equal(thumbRef('https://cdn.example.com/a.jpg'), null)
})

test('jobMediaFile: the first media path in a finished job\'s result, nothing for a running one', async () => {
  const { jobMediaFile } = await import('../src/lib/jobs.ts')
  assert.equal(jobMediaFile({ status: 'done', result: { clips: [{ title: 'a', file: 'C:\\Videos\\Clips\\a.mp4' }], note: 'x.mp4' } }), 'C:\\Videos\\Clips\\a.mp4')
  assert.equal(jobMediaFile({ status: 'running', result: { file: 'C:/a.mp4' } }), null)
  assert.equal(jobMediaFile({ status: 'done', result: { out: 'C:/a.json', url: 'https://x/y.mp4' } }), null, 'a web link or a non-media file is not a picture')
  assert.equal(jobMediaFile({ status: 'done', result: null }), null)
})

test('motionStill: the app\'s own Reduced motion setting stops hover playback, not only the system one (found in review)', () => {
  const doc = (v: string | null) => ({ documentElement: { getAttribute: (n: string) => (n === 'data-motion' ? v : null) } })
  const mm = (m: boolean) => () => ({ matches: m })
  assert.equal(motionStill(doc('static'), mm(false)), true, 'app set to reduced motion, system not')
  assert.equal(motionStill(doc('full'), mm(true)), true, 'system set to reduced motion')
  assert.equal(motionStill(doc('full'), mm(false)), false)
  assert.equal(motionStill(undefined, undefined), false)
})

test('createThumbCache: a failed ask is asked again after a while, a good one never is (found in review)', async () => {
  let t = 1000, n = 0, ready = false
  const c = createThumbCache(async () => { n += 1; return ready ? { ok: true, kind: 'video', file: 'C:/cache/f.jpg', source: 'frame' } : { ok: false, kind: 'video', file: null, error: 'No frame could be read from this video.' } }, 2000, { failMs: 30000, now: () => t })
  assert.equal((await c.get('C:/out/new.mp4')).file, null, 'still being written')
  t += 5000
  assert.equal((await c.get('C:/out/new.mp4')).file, null)
  assert.equal(n, 1, 'a failure is kept for a short while')
  ready = true; t += 30001
  assert.equal(c.peek('C:/out/new.mp4'), undefined, 'the old failure is gone, so the card asks again')
  assert.equal((await c.get('C:/out/new.mp4')).file, 'C:/cache/f.jpg')
  t += 10 * 60 * 1000
  assert.equal((await c.get('C:/out/new.mp4')).file, 'C:/cache/f.jpg')
  assert.equal(n, 2, 'a real thumbnail is kept for the session')
})

test('mediaRef: a bare file name gives way to the real URL (found in review: Prompt library tiles were empty)', () => {
  // Creative Studio records keep only the name in `file`; the picture is on this PC's media server.
  assert.equal(mediaRef('Studio_00004_.png', 'http://127.0.0.1:37840/output-844400b4d7ea5090d351.png'), 'http://127.0.0.1:37840/output-844400b4d7ea5090d351.png')
  assert.equal(mediaRef('C:\\Users\\g\\Videos\\a.mp4', 'http://127.0.0.1:37840/a.mp4'), 'C:\\Users\\g\\Videos\\a.mp4', 'a real path comes first')
  assert.equal(mediaRef(undefined, 'blob:http://x/1'), 'blob:http://x/1')
  assert.equal(mediaRef('name.png', null), 'name.png', 'nothing better: the card shows its honest empty tile')
  assert.equal(mediaRef(null, ''), '')
})
