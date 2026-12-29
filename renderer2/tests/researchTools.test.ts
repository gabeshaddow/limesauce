import assert from 'node:assert/strict'
import { test } from 'node:test'
import { idsFromText, fmtSec, nicheFor, beatCoverage, waitTask, type Task } from '../src/lib/researchTools.ts'
import { SIQ_TABS, siqTabRows } from '../src/lib/studioIq.ts'

test('pasted links: any YouTube form, unique, capped at 10', () => {
  const t = 'https://www.youtube.com/watch?v=aaaaBBBB_01&t=3\nhttps://youtu.be/aaaaBBBB_02, aaaaBBBB_01 junk https://www.youtube.com/shorts/aaaaBBBB_03'
  assert.deepEqual(idsFromText(t), ['aaaaBBBB_01', 'aaaaBBBB_02', 'aaaaBBBB_03'])
  assert.equal(idsFromText(Array.from({ length: 14 }, (_, i) => 'abcdefghij' + String.fromCharCode(97 + i)).join(' ')).length, 10)
})

test('lengths read in plain words', () => {
  assert.equal(fmtSec(42), '42 s')
  assert.equal(fmtSec(125), '2 min 5 s')
  assert.equal(fmtSec(11401), '3 h 10 min')
  assert.equal(fmtSec(null), 'n/a')
})

test('Write a script picks the closest niche', () => {
  assert.equal(nicheFor({ name: 'Bedtime myths', make: 'The full story of Hades', ask: '' }), 'sleep stories')
  assert.equal(nicheFor({ name: 'Album deep dives', make: 'Every track explained', ask: '' }), 'album breakdown')
  assert.equal(nicheFor({ name: 'Rap beefs', make: '', ask: 'who won the beef' }), 'hip hop history')
  assert.equal(nicheFor({ name: 'Producer tricks', make: 'How the drums were made', ask: '' }), 'how songs were made')
})

test('beat coverage marks the source beats the script hit, in order', () => {
  const src = [{ part: 'hook', at: 0, summary: '' }, { part: 'setup', at: 10, summary: '' }, { part: 'proof', at: 40, summary: '' }, { part: 'cta', at: 95, summary: '' }]
  const cov = beatCoverage(src, [{ part: 'hook', narration: '', visual: '' }, { part: 'proof', narration: '', visual: '' }, { part: 'cta', narration: '', visual: '' }])
  assert.deepEqual(cov.map(c => c.hit), [true, false, true, true])
})

test('waitTask polls until the task stops and reports each step', async () => {
  const states: Task['status'][] = ['running', 'running', 'done']
  const steps: string[] = []
  const t = await waitTask(async (id) => ({ ok: true, task: { id, kind: 'k', title: 't', status: states.shift()!, step: 'step ' + states.length, result: { n: 1 }, error: null, at: '' } }), 'x', s => steps.push(s), 0, async () => {})
  assert.equal(t.status, 'done')
  assert.deepEqual(steps, ['step 2', 'step 1', 'step 0'])
  const lost = await waitTask(async () => ({ ok: false, error: 'gone' }), 'y')
  assert.equal(lost.status, 'error'); assert.equal(lost.error, 'gone')
})

test('Scripts is a Studio IQ tab behind More, so the four front tabs stay', () => {
  assert.ok(SIQ_TABS.some(t => t.id === 'scripts'))
  const rows = siqTabRows('keywords', false)
  assert.equal(rows.main.length, 4)
  assert.ok(siqTabRows('scripts', false).main.includes('scripts'), 'the active tab stays visible')
})
