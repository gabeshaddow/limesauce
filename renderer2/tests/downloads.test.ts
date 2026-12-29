// Downloader page rules (lib/downloads.ts, lib/sendFile.ts): the words and numbers the page shows,
// and the shape of the page itself. Run: node --test tests/downloads.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import {
  choiceLine, clipLine, defaultChoice, fmtSpeed, jobName, looksLikePlaylist, progressLine, queueSummary, siteOf, sizeLabel, splitJobs, splitLinks,
  tookLine, totalSize, versionNote,
} from '../src/lib/downloads.ts'
import { onFileSent, sendFileTo, takeSentFile } from '../src/lib/sendFile.ts'
import type { DlChoice, DownloadJob } from '../src/lib/api/downloads.ts'

const src = (rel: string) => fs.readFileSync(new URL('../src/' + rel, import.meta.url), 'utf8')
const root = (rel: string) => fs.readFileSync(new URL('../../' + rel, import.meta.url), 'utf8')

const C = (over: Partial<DlChoice>): DlChoice => ({ id: 'v1080', kind: 'video', label: '1080p', detail: 'MP4, H.264, 60 fps', height: 1080, bytes: 292480667, known: 'exact', parts: 2, ...over })
const J = (over: Partial<DownloadJob>): DownloadJob => ({
  id: 'd1', url: 'https://youtu.be/x', kind: 'video', choiceId: 'v1080', choiceLabel: '1080p', title: 'A video', channel: 'Chan', duration: 60, thumb: '', platform: 'YouTube',
  status: 'running', stage: 'Downloading', percent: 41.7, speed: 2.4 * 1048576, eta: 75, downloaded: 122000000, total: 292480667, file: null, bytes: null, error: null, errorCode: null,
  addedAt: 1, startedAt: 1000, finishedAt: null, ...over,
})

test('pasted text becomes links: one per line or split by spaces, each once, the same rule as the main process', async () => {
  const text = 'https://youtu.be/a\n  https://youtu.be/b, https://youtu.be/a\nnot-a-link <https://vimeo.com/1>'
  const r = splitLinks(text)
  assert.deepEqual(r.links, ['https://youtu.be/a', 'https://youtu.be/b', 'https://vimeo.com/1'])
  assert.deepEqual(r.bad, ['not-a-link'])
  const core = (await import('../../dl-core.cjs')).default
  assert.deepEqual(core.splitLinks(text), r, 'the page counts links exactly as the downloader will')
  assert.deepEqual(splitLinks('file:///c:/x --exec').links, [])
})

test('site names and the playlist switch', () => {
  assert.equal(siteOf('https://www.youtube.com/watch?v=1'), 'YouTube'); assert.equal(siteOf('https://x.com/a/status/1'), 'X'); assert.equal(siteOf('https://box.com/a'), '')
  assert.ok(looksLikePlaylist('https://www.youtube.com/watch?v=1&list=PL2')); assert.ok(looksLikePlaylist('https://www.youtube.com/playlist?list=PL2')); assert.ok(looksLikePlaylist('https://soundcloud.com/a/sets/b'))
  assert.ok(!looksLikePlaylist('https://www.youtube.com/watch?v=1'))
})

test('sizes are the real ones: exact, about, or nothing at all', () => {
  assert.equal(sizeLabel(C({})), '279 MB')
  assert.equal(sizeLabel(C({ bytes: 19446875, known: 'about' })), 'about 18.5 MB')
  assert.equal(sizeLabel(C({ bytes: null, known: null })), '', 'no number is made up')
  assert.equal(choiceLine(C({})), '1080p · MP4, H.264, 60 fps · 279 MB')
  assert.equal(choiceLine(C({ bytes: null })), '1080p · MP4, H.264, 60 fps')
  assert.deepEqual(totalSize([C({ bytes: 100 }), C({ bytes: 50, known: 'about' }), C({ bytes: null }), undefined]), { bytes: 150, known: 2, exact: false })
  assert.deepEqual(totalSize([C({ bytes: 100 })]), { bytes: 100, known: 1, exact: true })
})

test('the preselected quality: last used if offered, else 1080p, else the best', () => {
  const list = [C({ id: 'best', label: 'Best quality' }), C({ id: 'v1080' }), C({ id: 'mp3', kind: 'audio' })]
  assert.equal(defaultChoice(list, 'mp3'), 'mp3'); assert.equal(defaultChoice(list, 'v144'), 'v1080'); assert.equal(defaultChoice(list, null), 'v1080')
  assert.equal(defaultChoice([C({ id: 'best' }), C({ id: 'v720' })], null), 'best'); assert.equal(defaultChoice([], 'mp3'), '')
})

test('a running row shows percent, bytes, speed and time left, and only what is known', () => {
  assert.equal(fmtSpeed(2.4 * 1048576), '2.4 MB/s'); assert.equal(fmtSpeed(300 * 1024), '300 KB/s'); assert.equal(fmtSpeed(25 * 1048576), '25 MB/s'); assert.equal(fmtSpeed(0), ''); assert.equal(fmtSpeed(null), '')
  assert.equal(progressLine(J({})), '41% · 116 MB of 279 MB · 2.4 MB/s · 1 min 15 s left')
  assert.equal(progressLine(J({ total: null, percent: null, speed: null, eta: null })), '116 MB')
  assert.equal(progressLine(J({ downloaded: 0, total: null, percent: null, speed: null, eta: null })), 'Starting')
  assert.equal(progressLine(J({ stage: 'Joining picture and sound' })), 'Joining picture and sound')
  assert.equal(progressLine(J({ kind: 'images', count: 3 })), '3 pictures saved'); assert.equal(progressLine(J({ kind: 'images', count: 0 })), 'Looking for pictures')
  assert.equal(tookLine(J({ startedAt: 1000, finishedAt: 17200 })), 'took 16 s'); assert.equal(tookLine(J({ startedAt: 1000, finishedAt: 126000 })), 'took 2 min 5 s'); assert.equal(tookLine(J({})), '')
  assert.equal(clipLine({ start: 10, end: 20 }), '0:10 to 0:20'); assert.equal(clipLine({ start: 65, end: 0 }), '1:05 to the end'); assert.equal(clipLine(null), '')
})

test('queue and history: what runs is first, history is newest first', () => {
  const jobs = [J({ id: 'p', status: 'paused', addedAt: 1 }), J({ id: 'q2', status: 'queued', addedAt: 5 }), J({ id: 'r', status: 'running', addedAt: 9 }), J({ id: 'q1', status: 'queued', addedAt: 2 }),
    J({ id: 'old', status: 'done', finishedAt: 10 }), J({ id: 'new', status: 'failed', finishedAt: 20 }), J({ id: 'c', status: 'cancelled', finishedAt: 15 })]
  const { queue, history } = splitJobs(jobs)
  assert.deepEqual(queue.map(j => j.id), ['r', 'q1', 'q2', 'p'])
  assert.deepEqual(history.map(j => j.id), ['new', 'c', 'old'])
  assert.equal(queueSummary(queue), '1 downloading, 2 waiting, 1 paused'); assert.equal(queueSummary([J({ status: 'paused' })]), '1 paused')
  assert.equal(jobName(J({})), 'A video'); assert.equal(jobName(J({ title: '', file: 'C:\\d\\clip [id].mp4' })), 'clip [id].mp4'); assert.equal(jobName(J({ title: '', file: null })), 'https://youtu.be/x')
})

test('the age note only shows for an old downloader', () => {
  assert.equal(versionNote({ version: '2026.12.01', days: 18, old: false }), ''); assert.equal(versionNote(null), '')
  assert.match(versionNote({ version: '2026.08.19', days: 122, old: true }), /about 4 months old \(2026\.08\.19\)/)
})

test('a file sent to another tool waits until that tool asks, and is handed over once', () => {
  sendFileTo('gif', 'C:\\d\\a.mp4'); sendFileTo('gif', 'C:\\d\\b.mp4')
  assert.equal(takeSentFile('clips'), null)
  const got: string[] = []
  onFileSent('gif', f => got.push(f))
  assert.deepEqual(got, ['C:\\d\\b.mp4'], 'the newest file wins'); assert.equal(takeSentFile('gif'), null)
  sendFileTo('gif', ''); assert.equal(takeSentFile('gif'), null)
})

test('the page: looks a link up before anything is saved, nothing polls, the handoffs are wired', () => {
  const page = src('components/Downloader.tsx')
  assert.ok(/api\('info'/.test(page) && /api\('add'/.test(page), 'look-up and download are two separate clicks')
  assert.ok(!/setInterval|setTimeout\(/.test(page), 'the list is pushed from the main process, never polled')
  assert.ok(/onDlChanged/.test(page))
  for (const hook of ['data-dl-paste', 'data-dl-card', 'data-dl-quality', 'data-dl-options', 'data-dl-queue', 'data-dl-history', 'data-dl-send', 'data-dl-version']) assert.ok(page.includes(hook), hook)
  assert.ok(!/[\u2014\u2013]/.test(page.replace(/\/\/.*$/gm, '')), 'no long dashes in what people read')
  assert.ok(/never asks for a password/.test(page), 'the sign-in option says plainly that no password is asked for')
  // Found in review: an error that says "pick your browser under Sign-in" must come with that control on screen.
  assert.ok(/\(ready\.length > 0 \|\| needsSignIn\)/.test(page), 'the Sign-in picker shows when a look-up failed for want of a sign-in')
  assert.ok(/job\.status === 'failed' && job\.wantsSignIn &&[^\n]*\{signIn\}/.test(page), 'and on a failed download that wants one')
  assert.ok(/data-dl-missing/.test(page) && !/if \(state === 'missing'\) return/.test(page), 'with the program missing, what was saved before is still listed')
  assert.ok(!/\bPATH\b/.test(page), 'no developer words in the missing note')
  assert.ok(/<li className="flex flex-wrap items-center gap-3 px-4 py-3" data-dl-job/.test(page) && /min-w-\[11rem\] flex-1/.test(page), 'in a small window a row wraps its buttons, the name is never squeezed out')
  assert.ok(/clipOn \? <p[^>]*>Subtitles are only saved with the whole video/.test(page), 'a part of a video says it gets no subtitle file')
  assert.ok(/onFileSent\('gif'/.test(src('components/GifMaker.tsx')) && /onFileSent\('clips'/.test(src('components/Clipper.tsx')), 'the GIF maker and the Clipper take a file that is sent to them')
  assert.ok(/<Downloader \/>/.test(src('views/Tools.tsx')))
  const preload = root('preload.js'), main = root('main.js')
  assert.ok(/dl: \(op, \.\.\.args\) => ipcRenderer\.invoke\('cc:dl', op, \.\.\.args\)/.test(preload) && /ipcMain\.handle\('cc:dl',/.test(main))
  assert.ok(!/dlStart|dlList|cc:dl:start/.test(preload + main), 'the old one-shot download calls are gone')
})
