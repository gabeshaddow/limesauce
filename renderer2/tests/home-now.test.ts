import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nowSummary, topGoals, trendBars, numbersStrip, orderByRank, type DayNumbers, type Ranked } from '../src/lib/home.ts'
import type { EngineJob } from '../src/lib/jobs.ts'

const J = (id: string, status: string, kind = 'recipe:x'): EngineJob => ({ id, kind, source: 'engine', title: id, status: status as EngineJob['status'], steps: [] })

test('Now line: running (not Post jobs), waiting incl. recipe reviews, suggestions', () => {
  const n = nowSummary([J('a', 'running'), J('b', 'waiting-gpu'), J('p', 'running', 'post'), J('c', 'error')], 2, 1)
  assert.equal(n.running.length, 2)
  assert.equal(n.label, '2 running, 3 jobs need you, 1 suggestion')
  assert.equal(nowSummary([], 0, 0).label, 'Nothing running')
})

test('goals waiting on the owner come first', () => {
  const g = topGoals([{ name: 'A', last: '', state: 'Working' }, { name: 'B', last: '', state: 'Waiting on Sam: OAuth client' }], 5)
  assert.equal(g[0].name, 'B')
})

// Upgrades 9 and 12: the Home numbers strip and Needs me in impact order.
const day = (date: string, o: Partial<DayNumbers> = {}): DayNumbers => ({ date, exists: true, yt_views: null, yt_subscribers: null, yt_top_video: null, yt_top_video_url: null, yt_top_video_views: null, posts_out: 0, songs_made: 0, renders_made: 0, clips_made: 0, money_moves: 0, needs_me: null, agent_runs: 0, ...o })

test('trend bars: relative to the week high, empty days stay empty', () => {
  assert.deepEqual(trendBars([null, 50, 100, 0]), [null, 50, 100, 4])
  assert.deepEqual(trendBars([null, null]), [null, null])
})

test('numbers strip: latest value, weekly totals and subscriber change from the day notes', () => {
  const days = [day('2026-10-18', { yt_subscribers: 803, songs_made: 2, renders_made: 4, clips_made: 3, money_moves: 2 }), day('2026-10-19', { yt_views: 640, yt_subscribers: 804, renders_made: 46, clips_made: 1, money_moves: 1 }), day('2026-10-24', { yt_views: 2607, yt_subscribers: 811, renders_made: 3, clips_made: 3, needs_me: 34 })]
  const s = numbersStrip(days)
  const by = Object.fromEntries(s.map(r => [r.key, r]))
  assert.equal(by.views.latest, 2607); assert.equal(by.views.note, '3,247 in 7 days')
  assert.equal(by.subs.note, '+8 in 7 days'); assert.equal(by.made.latest, 6); assert.equal(by.money, undefined, 'Money moves left Home with the Money page'); assert.equal(by.needs.latest, 34)
  assert.deepEqual(by.views.values, [null, 640, 2607])
})

test('Needs me order: ranked cards by rank, unranked keep their place after', () => {
  const r = (id: string, rank: number): Ranked => ({ id, rank, score: 100 - rank, reason: 'Moves: x, about 2 min', title: id, kind: 'offer' })
  const out = orderByRank([{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }], [r('c', 1), r('a', 2)])
  assert.deepEqual(out.map(x => x.id), ['c', 'a', 'b', 'd'])
  assert.equal(out[0].rankInfo?.reason, 'Moves: x, about 2 min'); assert.equal(out[2].rankInfo, undefined)
})
