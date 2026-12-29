// Activity tray + Needs me board helpers (lib/jobs.ts). Run: node --test tests/jobs.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { plainDetail, justFinished, buildBoard, waitsLine, traySummary, focusStep, jobWord, stepWord, elapsed, type EngineJob } from '../src/lib/jobs.ts'

const now = Date.parse('2026-10-18T20:00:00Z')
const step = (name: string, state: string, extra: object = {}) => ({ jobId: 'j', name, label: name[0].toUpperCase() + name.slice(1), idx: 0, state, ...extra }) as any
const job = (id: string, status: string, steps: any[], extra: object = {}): EngineJob => ({ id, kind: 'fireplace', source: 'adapter', title: 'Job ' + id, status: status as any, steps, updatedAt: '2026-10-18T19:00:00Z', page: 'fireplace', ...extra })

test('focus step: running first, else the failed one, else the last done', () => {
  assert.equal(focusStep(job('a', 'running', [step('stills', 'done'), step('loop', 'running')]))?.name, 'loop')
  assert.equal(focusStep(job('b', 'error', [step('stills', 'done'), step('seam', 'error'), step('render', 'pending')]))?.name, 'seam')
  assert.equal(focusStep(job('c', 'done', [step('stills', 'done'), step('audit', 'done')]))?.name, 'audit')
})

test('tray summary in plain words', () => {
  assert.equal(traySummary([]).label, 'Nothing running')
  const t = traySummary([job('a', 'running', []), job('b', 'error', []), job('c', 'done', [])])
  assert.deepEqual(t, { running: 1, waiting: 1, label: '1 running, 1 job needs you' })
  assert.equal(traySummary([job('b', 'error', []), job('d', 'paused', [])]).label, '2 jobs need you')
  assert.equal(traySummary([job('b', 'error', []), job('d', 'interrupted', [])]).label, '1 job needs you', 'closing the app is not work for a person')
  assert.equal(traySummary([job('d', 'interrupted', [])]).label, 'Nothing running')
  // A dismissed stopped job leaves the tray count and the Needs me board.
  const gone = job('e', 'error', [], { dismissed: true })
  assert.equal(traySummary([gone]).label, 'Nothing running')
  assert.equal(buildBoard({ jobs: [gone], now }).waiting.length, 0)
})

test('board: failed step waits for the owner with the step name and reason, and can retry from it', () => {
  const b = buildBoard({ now, jobs: [job('f', 'error', [step('stills', 'done'), step('seam', 'error', { detail: 'Seam check failed twice' })])] })
  assert.equal(b.waiting.length, 1)
  assert.equal(b.waiting[0].why, 'Failed at "Seam": Seam check failed twice')
  assert.equal(b.waiting[0].step, 'seam')
  assert.equal(b.waiting[0].jobId, 'f')
})

test('board merges approvals, Post drafts and failed crons; running work is Doing; old finished work drops off', () => {
  const b = buildBoard({
    now,
    jobs: [job('r', 'running', [step('loop', 'running', { detail: '40%' })]), job('d', 'done', [step('audit', 'done')]), job('old', 'done', [], { updatedAt: '2026-10-10T00:00:00Z' })],
    approvals: [{ id: 'a1', agent: 'researcher', text: 'Search the web for jazz playlists' }],
    postJobs: [{ id: 'p1', status: 'review', title: 'Cabin teaser' }, { id: 'p2', status: 'running', title: 'Clip 2' }],
    schedules: [{ id: 'cron:c1', title: 'friday-winddown', why: 'Scheduled job failed: ImportError: anthropic', jobIds: ['c1'] }],
  })
  assert.deepEqual(b.waiting.map(i => i.source).sort(), ['Agent', 'Post', 'Schedule'])
  assert.deepEqual(b.doing.map(i => i.id).sort(), ['job:r', 'post:p2'])
  assert.equal(b.doing.find(i => i.id === 'job:r')?.why, 'Loop: 40%')
  assert.deepEqual(b.done.map(i => i.id), ['job:d'])
  assert.deepEqual(b.backlog, [])
  assert.match(b.waiting.find(i => i.source === 'Schedule')!.why, /Scheduled job failed: ImportError/)
})

test('plain words, no raw codes', () => {
  assert.equal(jobWord('waiting-gpu').label, 'Waiting for GPU')
  assert.equal(jobWord('interrupted').label, 'Stopped when the app closed')
  assert.equal(stepWord('error').label, 'Failed')
  assert.equal(elapsed('2026-10-18T19:58:55Z', now), '1m 5s')
})

test('justFinished: only jobs that were active before and are done now', () => {
  const j = (id: string, status: string) => ({ id, status } as unknown as EngineJob)
  const prev = new Set(['a', 'b', 'c'])
  assert.deepEqual(justFinished(prev, [j('a', 'done'), j('b', 'running'), j('c', 'error'), j('d', 'done')]).map(x => x.id), ['a'])
  assert.equal(justFinished(new Set(), [j('a', 'done')]).length, 0)
})

test('breakouts sit under Backlog and never count as waiting; a stopped Post job does count', () => {
  const offer = (id: string, type: string) => ({ id, type, title: id, why: '', button: 'Go', source: 'x' })
  const b = buildBoard({ now, offers: [offer('b1', 'outlier.found'), offer('s1', 'song.created'), offer('b2', 'outlier.found')],
    jobs: [job('p', 'error', [], { kind: 'post' })], schedules: [{ id: 'cron:undelivered', title: '10 schedules ran', why: 'r', jobIds: ['x', 'y'] }] })
  assert.deepEqual(b.waiting.map(i => i.id).sort(), ['cron:undelivered', 'job:p', 'offer:s1'])
  assert.deepEqual(b.backlog.map(i => i.id).sort(), ['offer:b1', 'offer:b2'])
  assert.deepEqual(b.waiting.find(i => i.source === 'Schedule')!.scheduleIds, ['x', 'y'])
  assert.equal(waitsLine(1), '1 thing waits for you')
  assert.equal(waitsLine(3), '3 things wait for you')
})

test('a job that lost its helper program says so in plain words, any other reason stays', () => {
  for (const raw of ['fetch failed', 'TypeError: fetch failed', 'connect ECONNREFUSED 127.0.0.1:8190']) assert.match(plainDetail(raw), /was not running/)
  assert.equal(plainDetail('The file is too big.'), 'The file is too big.')
  assert.equal(plainDetail(null), '')
})
