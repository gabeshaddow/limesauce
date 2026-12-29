import assert from 'node:assert/strict'
import { test } from 'node:test'
import { jobNews, withMoodMotions, MOOD_MOTIONS, POKE_LINES } from '../src/lib/amikaMoods.ts'
import { resolveRoute } from '../src/lib/routes.ts'

const job = (id: string, status: string, extra: Record<string, unknown> = {}) => ({ id, kind: 'x', source: 'engine', title: 'Clip ' + id, status, steps: [], ...extra }) as any

test('first look stays quiet, then a finish is news', () => {
  const seen = new Map<string, string>()
  assert.equal(jobNews(seen, [job('a', 'running'), job('b', 'error')], true), null)
  const l = jobNews(seen, [job('a', 'done'), job('b', 'error')], false)
  assert.equal(l?.mood, 'proud'); assert.match(l!.text, /Clip a is done/); assert.equal(l?.action?.href, '#/outputs')
})

test('a failure beats a finish, a dismissed failure says nothing', () => {
  const seen = new Map([['a', 'running'], ['b', 'running']])
  const l = jobNews(seen, [job('a', 'done'), job('b', 'error', { error: 'GPU ran out of memory' })], false)
  assert.equal(l?.mood, 'sad'); assert.match(l!.text, /Clip b stopped\. GPU ran out of memory/)
  assert.equal(jobNews(new Map([['c', 'running']]), [job('c', 'error', { dismissed: true })], false), null)
})

test('a new or queued job starting is news, a repeat is not', () => {
  const seen = new Map([['q', 'queued']])
  assert.match(jobNews(seen, [job('q', 'running')], false)!.text, /Working on Clip q/)
  assert.equal(jobNews(seen, [job('q', 'running')], false), null)
})

test('mood groups are added without replacing her own', () => {
  const s = withMoodMotions({ FileReferences: { Moc: 'a.moc3', Motions: { Action: [{ File: 'Scene1.motion3.json' }] } } })
  assert.equal(s.FileReferences.Moc, 'a.moc3')
  assert.equal(s.FileReferences.Motions.Action.length, 1)
  assert.equal(s.FileReferences.Motions.Idle.length, MOOD_MOTIONS.idle.length)
  assert.equal(s.FileReferences.Motions.happy[0].File, 'happy1.motion3.json')
})

test('her lines are plain words: no em dashes, links go to real pages', () => {
  for (const l of POKE_LINES) {
    assert.ok(!l.text.includes('—'), l.text)
    // A real page: the route contract knows the link (it does not fall back to Home as unknown).
    if (l.action) assert.equal(resolveRoute(l.action.href, []).unknown, undefined, l.action.href)
  }
})
