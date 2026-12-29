// Post Studio view helpers. Run: node --test tests/post.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { byAccount, sendable, chars, toLocalInput, fromLocalInput, zoneNote, resultLine, uploadRows, uploadVersions, blocksDraft, blocksSchedule, JOB_WORDS, VERSION_WORDS } from '../src/lib/post.ts'

const v = (id: string, accountId: string, state: string, selected = true) => ({ id, accountId, account: accountId.toUpperCase(), state, selected }) as never

test('byAccount keeps the order and groups versions under their account', () => {
  const g = byAccount([v('a--tiktok', 'a', 'rendered'), v('b--x', 'b', 'rendered'), v('a--x', 'a', 'rendered')])
  assert.deepEqual(g.map(x => [x.accountId, x.versions.length]), [['a', 2], ['b', 1]])
})

test('sendable never includes scheduled, skipped or unselected versions', () => {
  const ids = sendable([v('1', 'a', 'rendered'), v('2', 'a', 'scheduled'), v('3', 'a', 'skipped'), v('4', 'a', 'draft'), v('5', 'a', 'rendered', false)])
  assert.deepEqual(ids, ['1', '4'])
})

test('chars counts emoji as one character like the platforms do', () => {
  assert.equal(chars('ok 🔥'), 4)
})

test('datetime-local round trip', () => {
  const iso = '2026-10-19T01:30:00.000Z'
  assert.equal(fromLocalInput(toLocalInput(iso)), iso)
  assert.equal(toLocalInput('nope'), '')
})

test('a half typed year is not a time yet, and the year always has four digits', () => {
  for (const t of ['0002-01-05T10:00', '0202-01-05T10:00', '']) assert.equal(fromLocalInput(t), null, t)
  assert.ok(fromLocalInput('2027-01-05T10:00'))
  const old = new Date(2027, 0, 5, 10, 0); old.setFullYear(2)
  assert.equal(toLocalInput(old.toISOString()), '0002-01-05T10:00')
})

test('zoneNote shows the time in the saved zone only when it is not the time on this PC', () => {
  const at = '2026-10-20T17:00:00.000Z', pc = Intl.DateTimeFormat().resolvedOptions().timeZone
  const zone = new Date(at).getTimezoneOffset() === -540 ? 'America/Los_Angeles' : 'Asia/Tokyo'
  assert.match(zoneNote(at, zone), new RegExp('2026.* in ' + zone + '$'))
  assert.equal(zoneNote(at, pc), '')
  assert.deepEqual([zoneNote(at), zoneNote(undefined, zone), zoneNote('nope', zone), zoneNote(at, 'Not/AZone')], ['', '', '', ''])
})

test('result lines are plain sentences, and a missing key says what to do', () => {
  assert.match(resultLine('approve', { ok: false, needsKey: true }), /Create your Postiz account and API key/)
  assert.equal(resultLine('drafts', { ok: true, results: [{ id: 'a', ok: true }, { id: 'b', ok: true }] }), '2 versions saved as drafts in Postiz.')
  assert.equal(resultLine('approve', { ok: false, results: [{ id: 'a', ok: true }, { id: 'b', ok: false, error: 'Connect X first.' }] }), '1 version scheduled in Postiz. 1 not sent: Connect X first.')
})

test('status words cover every state with a tone', () => {
  for (const k of ['queued', 'running', 'waiting-gpu', 'review', 'error', 'cancelled'] as const) assert.ok(JOB_WORDS[k].label && JOB_WORDS[k].tone)
  assert.equal(JOB_WORDS['waiting-gpu'].label, 'Waiting its turn')
  assert.equal(VERSION_WORDS.scheduled.label, 'Approved and scheduled')
})

const yt = (more: object = {}) => ({ id: 'a--youtube-long', platform: 'youtube-long', state: 'rendered', url: 'file:///v.mp4', probe: { w: 1920, h: 1080, duration: 124 }, title: 'How I mixed this vocal', caption: 'About it', schedule: { at: '2026-10-19T01:30:00Z', local: '', reason: '' }, ...more }) as never
const opts = { now: Date.parse('2026-10-19T01:00:00Z'), sourceFile: 'C:\\clips\\Final_Mix 2.mp4', postiz: { up: true, hasKey: true } }
const rowOf = (id: string, more: object = {}, o: object = {}) => uploadRows(yt(more), { ...opts, ...o }).find(r => r.id === id)!

test('upload checklist: a filled in video is ready, and tags or a thumbnail never block it', () => {
  const rows = uploadRows(yt(), opts)
  assert.deepEqual(rows.filter(r => r.state === 'missing'), [])
  assert.equal(rowOf('video').detail, '1920x1080, 2:04')
  assert.deepEqual([rowOf('tags').state, rowOf('thumbnail').state], ['optional', 'optional'])
  assert.deepEqual([blocksDraft(rows), blocksSchedule(rows)], [false, false])
  assert.equal(rowOf('tags', { tags: ['a', 'b'] }).detail, '2 tags')
  assert.equal(rowOf('thumbnail', { thumbnail: 'C:/t.jpg' }).detail, 'Picked')
  assert.equal(rowOf('thumbnail', { platform: 'youtube-shorts' }).detail, 'Shorts use a frame from the video')
})

test('upload checklist: every missing part says what to do', () => {
  assert.equal(rowOf('video', { state: 'planned' }).detail, 'Still being made')
  assert.equal(rowOf('title', { title: ' ' }).detail, 'Type a title')
  assert.match(rowOf('title', { title: 'a < b' }).detail, /does not take/)
  assert.equal(rowOf('title', { title: 'x'.repeat(101) }).detail, 'Over 100 characters')
  // A file is often named after its title, so that only asks for a look.
  const same = uploadRows(yt({ title: 'final mix 2' }), opts)
  assert.deepEqual([same.find(r => r.id === 'title')!.state, same.find(r => r.id === 'title')!.detail], ['check', 'This is the same as the file name'])
  assert.deepEqual([blocksDraft(same), blocksSchedule(same)], [false, false])
  assert.equal(rowOf('description', { caption: '' }).detail, 'Write a description')
  assert.equal(rowOf('postiz', {}, { postiz: { up: false, hasKey: true } }).detail, 'Postiz is not running')
  // Without a scheduler the person uploads by hand: neither the scheduler nor a time is missing.
  assert.deepEqual(uploadRows(yt(), { ...opts, postiz: { up: true, hasKey: false } }).filter(r => r.id === 'postiz' || r.id === 'time'), [])
})

test('upload checklist: the time must be 5 minutes away, and only scheduling needs it', () => {
  const at = (t: string) => ({ schedule: { at: t, local: '', reason: '' } })
  assert.equal(rowOf('time', at('2026-10-19T01:05:00Z')).state, 'ok')
  assert.equal(rowOf('time', { schedule: undefined }).state, 'missing')
  const rows = uploadRows(yt(at('2026-10-19T01:04:59Z')), opts)
  assert.deepEqual([blocksDraft(rows), blocksSchedule(rows)], [false, true])
  assert.equal(blocksDraft(uploadRows(yt({ title: '' }), opts)), true)
})

test('uploadVersions keeps only the YouTube versions', () => {
  assert.deepEqual(uploadVersions([yt(), { platform: 'tiktok' } as never, yt({ platform: 'youtube-shorts' })]).map(x => x.platform), ['youtube-long', 'youtube-shorts'])
})

test('a version on its way to Postiz cannot be sent again', () => {
  assert.deepEqual(sendable([yt({ selected: true }), yt({ id: 'b', selected: true, sending: true })]), ['a--youtube-long'])
})
