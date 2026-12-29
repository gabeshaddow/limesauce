import assert from 'node:assert/strict'
import { test } from 'node:test'
import { weekStats, madeSeries, latestHero, creationHeat, calendarEvents, isMade } from '../src/lib/homeBento.ts'

const day = (date: string, o: Record<string, number | null> = {}) => ({ date, exists: true, yt_views: null, yt_subscribers: null, yt_top_video: null, yt_top_video_url: null, yt_top_video_views: null, posts_out: null, songs_made: null, renders_made: null, clips_made: null, money_moves: null, needs_me: null, agent_runs: null, ...o })
const dates = (n: number) => Array.from({ length: n }, (_, i) => `2026-11-${String(20 + i).padStart(2, '0')}`)

test('weekStats: deltas only when the week before has data', () => {
  const only7 = dates(7).map(d => day(d, { renders_made: 2, yt_views: 100 }))
  const s7 = weekStats(only7)
  assert.equal(s7.made.value, 14)
  assert.equal(s7.made.delta, null)
  const fourteen = [...dates(7).map(d => day(d.replace('11-2', '11-1'), { renders_made: 1, yt_views: 50 })), ...only7]
  const s14 = weekStats(fourteen)
  assert.equal(s14.made.delta?.value, 100)
  assert.equal(s14.views.value, 700)
})

test('weekStats: no reading stays null, never zero', () => {
  const s = weekStats(dates(7).map(d => day(d)))
  assert.equal(s.views.value, null)
  assert.equal(s.subscribers.value, null)
  assert.match(s.views.note, /No reading/)
})

test('weekStats: subscriber change is absolute against the first reading', () => {
  const s = weekStats(dates(7).map((d, i) => day(d, { yt_subscribers: 800 + i * 4 })))
  assert.equal(s.subscribers.value, 824)
  assert.deepEqual(s.subscribers.delta, { value: 24, unit: 'abs', period: '7 days ago' })
})

test('madeSeries labels weekdays and keeps a note for empty days', () => {
  const s = madeSeries([day('2026-12-07', { clips_made: 3 }), day('2026-12-08')])
  assert.equal(s[0].label, 'Mon')
  assert.equal(s[0].value, 3)
  assert.equal(s[1].detail, 'no record that day')
})

const asset = (o: Partial<{ type: string; origin: string; mtime: number }>) => ({ id: Math.random().toString(), file: 'x', url: 'u', type: 'video', origin: 'Clips', kind: '', title: 't', size: 1, mtime: 0, at: '', source: { tool: '', jobId: null }, parents: [], probe: null, transcript: null, scores: {}, published: [], tags: [], ...o }) as any

test('hero: newest made video, ignoring downloads', () => {
  const h = latestHero([asset({ origin: 'Downloads', mtime: 9 }), asset({ type: 'image', mtime: 8 }), asset({ mtime: 5 })])
  assert.equal(h?.mtime, 5)
  assert.equal(isMade(asset({ origin: 'Imports' })), false)
})

test('creationHeat buckets by weekday and 3-hour band within the window', () => {
  const now = new Date('2026-12-07T23:00:00').getTime()
  const mon14 = new Date('2026-12-07T14:30:00').getTime()
  const { values, total } = creationHeat([asset({ mtime: mon14 }), asset({ mtime: mon14, origin: 'Downloads' }), asset({ mtime: now - 70 * 86400000 })], now)
  assert.equal(total, 1)
  assert.equal(values[0][4], 1)
})

test('calendarEvents: enabled next runs and scheduled posts only, in time order', () => {
  const ev = calendarEvents(
    [{ id: 'a', name: 'Daily brief', enabled: true, nextRunAt: '2026-12-08T07:00:00' } as any, { id: 'b', name: 'Off', enabled: false, nextRunAt: '2026-12-08T06:00:00' } as any],
    // The real job summary from post-ipc.cjs: versions is a count.
    [{ title: 'Night Lights', versions: 2, scheduled: [{ at: '2026-12-08T06:30:00', platformLabel: 'YouTube' }] }, { title: 'Older', versions: 33 }] as any[],
  )
  assert.deepEqual(ev.map(e => [e.date, e.time, e.title]), [['2026-12-08', '06:30', 'Night Lights'], ['2026-12-08', '07:00', 'Daily brief']])
  assert.equal(ev[0].detail, 'YouTube')
})

test('madeBreakdown says what was made', async () => {
  const { madeBreakdown } = await import('../src/lib/homeBento.ts')
  const day = (songs: number | null, renders: number | null, clips: number | null) => ({ date: '2026-12-01', exists: true, songs_made: songs, renders_made: renders, clips_made: clips }) as any
  assert.equal(madeBreakdown([day(2, 8, 1), day(1, 0, 0)]), '3 songs, 8 images or videos, 1 clip')
  assert.equal(madeBreakdown([day(0, 0, 0)]), 'Nothing made in the last 7 days')
  assert.equal(madeBreakdown([day(null, null, null)]), 'No reading in the last 7 days')
})

test('weekMade counts this week by kind and keeps the newest pieces', async () => {
  const { weekMade } = await import('../src/lib/homeBento.ts')
  const NOW = Date.parse('2026-12-08T12:00:00Z'), day = 86400000
  const a = (id: string, type: string, ago: number, origin = 'Creative Studio') => ({ id, type, origin, mtime: NOW - ago * day, title: id }) as any
  const w = weekMade([a('v1', 'video', 1), a('i1', 'image', 2), a('i2', 'image', 0.5), a('s1', 'audio', 3), a('old', 'video', 9), a('dl', 'video', 1, 'Downloads')], NOW, 3)
  assert.equal(w.total, 4)
  assert.deepEqual(w.parts, ['1 video', '2 images', '1 song'])
  assert.deepEqual(w.recent.map(x => x.id), ['i2', 'v1', 'i1'])
})

test('Home reads what you made again each time it is shown, not only at start', async () => {
  const src = (await import('node:fs')).readFileSync(new URL('../src/components/HomeBento.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const block = src.slice(src.indexOf('useVisibleEffect(() => {'), src.indexOf('homeApi.ideas()'))
  assert.match(block, /assetsApi\.list\(/)
  assert.match(block, /homeApi\.days\(/)
})

test('the start tiles stay on Home for the first few things made', async () => {
  const { keepStart } = await import('../src/lib/homeBento.ts')
  assert.deepEqual([null, 0, 1, 5, 6, 900].map(n => keepStart(n == null ? null : new Array(n).fill(1))), [false, false, true, true, false, false])
})
