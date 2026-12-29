import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rankIdeas, rankScore, perfLine, historyLine, linkedLine, madeLine } from '../src/lib/ideaRank.ts'
import { makeItActions } from '../src/lib/ideaActions.ts'

const perf = (median: number) => ({ matches: 2, median, best: { id: 'v1', title: 'Rainy cabin', multiple: median, views: 1000 } })

test('thumbs still decide the tier; real performance and the ledger order ideas inside it', () => {
  const list = ['plain', 'beat median', 'did worse', 'dismissed', 'thumbs down', 'thumbs up']
  const votes: Record<string, number> = { 'thumbs down': -1, 'thumbs up': 1 }
  const signals: Record<string, any> = {
    'beat median': { perf: perf(3), history: null },
    'did worse': { perf: perf(0.4), history: null },
    dismissed: { perf: null, history: { first: '2026-10-16', last: '2026-10-17', seen: 2, status: 'dismissed' } },
    'thumbs down': { perf: perf(8), history: null },
  }
  const r = rankIdeas(list, { title: x => x, vote: t => votes[t] || 0, signal: t => signals[t] })
  assert.deepEqual(r, ['thumbs up', 'beat median', 'plain', 'did worse', 'dismissed', 'thumbs down'])
})

test('no signals keeps the original order', () => {
  const list = ['c', 'a', 'b']
  assert.deepEqual(rankIdeas(list, { title: x => x, vote: () => 0, signal: () => undefined }), list)
  assert.deepEqual(rankScore({}), { tier: 1, s: 0 })
})

test('plain-words lines for performance and ledger history', () => {
  assert.equal(perfLine(perf(2.1)), 'Your 2 videos like this: 2.1x your usual views')
  assert.equal(perfLine({ ...perf(1), matches: 1 }), 'Your 1 video like this: 1x your usual views')
  assert.equal(historyLine({ first: '2026-10-28 0927', last: '2026-12-07 0904', seen: 3, status: 'revisited' }), 'In the Idea Ledger since Oct 28, listed 3 times')
  assert.equal(historyLine({ first: '2026-10-16', last: '2026-10-17 2231', seen: 2, status: 'dismissed' }), 'Dismissed in the Idea Ledger on Oct 17')
  for (const s of [perfLine(perf(2)), historyLine({ first: '2026-10-28', last: '2026-10-28', seen: 1, status: 'new' })]) assert.doesNotMatch(s, /\u2014/)
})

test('Library ideas open the recipe launcher on the real file; music ideas get Make the song in Music', () => {
  const lib = makeItActions({ group: 'library', title: 'Release "Night Drive" with a lyric video', recipe: { id: 'release-song', input: { song: 'C:/out/MusicStudio_00001.mp3' } } })
  assert.deepEqual(lib, [{ label: 'Release it', recipe: { id: 'release-song', input: { song: 'C:/out/MusicStudio_00001.mp3' } } }])
  assert.equal(makeItActions({ group: 'library', title: 'x', recipe: { id: 'long-to-shorts', input: { video: 'v.mp4' } } })[0].label, 'Cut the Shorts')
  const m = makeItActions({ group: 'engine', title: 'Bandcamp store for the three Lofi Lounge albums' })
  assert.deepEqual(m.map(a => [a.to, a.page]), [['music', 'music'], ['agents', 'control?tab=schedule']])
  assert.equal(m[0].text, 'Bandcamp store for the three Lofi Lounge albums')
  assert.deepEqual(makeItActions({ group: 'engine', title: 'Gift guide page' }).map(a => a.to), ['agents'])
})

test('the video the owner linked to an idea ranks it instead of similar titles', () => {
  assert.ok(rankScore({ perf: perf(3), linked: 0.5 }).s < 0)
  assert.ok(rankScore({ perf: perf(0.5), linked: 3 }).s > 1)
  const list = ['A', 'B']
  const sig: Record<string, any> = { A: { perf: perf(2), history: null, link: { made: [], video: { id: 'x', title: 'A', views: 10, multiple: 0.4, missing: false }, choices: [] } }, B: { perf: perf(1.2), history: null } }
  assert.deepEqual(rankIdeas(list, { title: x => x, vote: () => 0, signal: t => sig[t] }), ['B', 'A'])
})

test('linked and made lines in plain words', () => {
  assert.equal(linkedLine({ id: 'x', title: 't', views: 12400, multiple: 2.1, missing: false }), 'Your video from this idea: 2.1x your usual views (12k views)')
  assert.match(linkedLine({ id: 'x', title: 't', views: null, multiple: null, missing: true }), /has not been read yet/)
  assert.equal(madeLine([{ kind: 'recipe', ref: 'j', label: 'Cut the Shorts', at: '2026-12-07T12:00:00' }, { kind: 'page', ref: 'music', label: 'x', at: '2026-12-06T12:00:00' }]), 'Made: Cut the Shorts, Dec 7, and 1 more')
})
