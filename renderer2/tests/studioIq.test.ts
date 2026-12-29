// Studio IQ view helpers. Run: node --test tests/studioIq.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fmtDur, fmtAge, sparkPoints, rankDelta, vphLabel, SIQ_TABS, LENGTH_BUCKETS, sentimentShares, embedCode, videoIdFrom, toSeconds, placeOwn, siqTabRows, siqLabel, monthlyInterest, perDay, levelWord, oppReasons, oppSure, oppChecked, subsSince } from '../src/lib/studioIq.ts'

test('tabs match the vidIQ-style layout, in order', () => {
  assert.deepEqual(siqTabRows('keywords', false).main.map(siqLabel), ['Search', 'My channel', 'Competitors', 'Ideas'])
  assert.equal(siqTabRows('keywords', true).rest.length, 9)
  assert.deepEqual(siqTabRows('coach', false).main.slice(-1), ['coach'], 'the open tab stays visible')
  assert.deepEqual(SIQ_TABS.map(t => t.label), ['Keywords', 'Ideas', 'Outliers', 'Trends', 'Competitors', 'My channels', 'Video SEO', 'Captions and titles', 'Rank tracker', 'Comments', 'Scripts', 'Coach', 'Tools'])
})

test('durations and ages read plainly', () => {
  assert.equal(fmtDur(3725), '1h 02m'); assert.equal(fmtDur(75), '1m 15s'); assert.equal(fmtDur(null), 'n/a')
  assert.equal(fmtAge(0.5), '12h'); assert.equal(fmtAge(10), '10d'); assert.equal(fmtAge(400), '13mo'); assert.equal(fmtAge(1000), '3y')
  assert.equal(LENGTH_BUCKETS[0]!.id, 'any')
})

test('rank change: lower position is better', () => {
  assert.deepEqual(rankDelta(3, 7), { text: 'up 4', tone: 'ok' })
  assert.deepEqual(rankDelta(9, 7), { text: 'down 2', tone: 'bad' })
  assert.deepEqual(rankDelta(null, 7), { text: 'dropped out', tone: 'bad' })
  assert.equal(rankDelta(null, null).text, 'not ranked')
})

test('sparkline needs two points; VPH label explains a missing value', () => {
  assert.equal(sparkPoints([5]), '')
  assert.equal(sparkPoints([0, 10], 100, 20), '0,19 100,1')
  const v: any = { vph: null, snaps: 1 }
  assert.equal(vphLabel(v), 'needs 2 snapshots')
  assert.equal(vphLabel({ ...v, vph: 12.5, snaps: 2 }), '12.5/h')
})

test('comment sentiment shares sum to 100 and mixed counts as neutral', () => {
  assert.deepEqual(sentimentShares({ positive: 6, neutral: 2, negative: 1, mixed: 1 }), { positive: 60, negative: 10, neutral: 30 })
  assert.deepEqual(sentimentShares(null), { positive: 0, neutral: 0, negative: 0 })
})

test('advanced embed: id from any link, start/end, autoplay forces mute, loop needs playlist, privacy host, errors in plain words', () => {
  assert.equal(videoIdFrom('https://youtu.be/4GiIl42JEjQ?t=3'), '4GiIl42JEjQ')
  assert.equal(videoIdFrom('https://www.youtube.com/shorts/NJ4bJ33ZxvY'), 'NJ4bJ33ZxvY')
  assert.equal(toSeconds('1:02:03'), 3723); assert.equal(toSeconds('x'), null)
  const e = embedCode({ video: 'https://www.youtube.com/watch?v=4GiIl42JEjQ', start: '1:00', end: '2:30', autoplay: true, loop: true, captions: true, ccLang: 'es' })
  assert.equal(e.ok, true)
  assert.equal(e.src, 'https://www.youtube-nocookie.com/embed/4GiIl42JEjQ?start=60&end=150&autoplay=1&mute=1&loop=1&playlist=4GiIl42JEjQ&cc_load_policy=1&cc_lang_pref=es&rel=0&playsinline=1')
  assert.match(e.html!, /aspect-ratio:16\/9/)
  assert.match(embedCode({ video: '4GiIl42JEjQ', responsive: false, privacy: false, width: 640 }).html!, /width="640" height="360" src="https:\/\/www.youtube.com\/embed/)
  assert.equal(embedCode({ video: '4GiIl42JEjQ', start: '2:00', end: '1:00' }).ok, false)
  assert.equal(embedCode({ video: 'nope' }).ok, false)
})

test('mock search page places your thumbnail once at the chosen slot', () => {
  const r = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  assert.deepEqual(placeOwn(r, { id: 'me' }, 2).map(x => x.id), ['a', 'me', 'b', 'c'])
  assert.deepEqual(placeOwn(r, { id: 'b' }, 1).map(x => x.id), ['b', 'a', 'c'])
  assert.deepEqual(placeOwn(r, { id: 'me' }, 99).map(x => x.id), ['a', 'b', 'c', 'me'])
  assert.equal(placeOwn(r, null, 1).length, 3)
})

test('Google Trends weeks become monthly averages, partial week left out; per-day labels', () => {
  const m = monthlyInterest([{ week: '2026-09-06', value: 10 }, { week: '2026-09-13', value: 20 }, { week: '2026-10-04', value: 50 }, { week: '2026-10-18', value: 99, partial: true }])
  assert.deepEqual(m, [{ month: '2026-09', value: 15 }, { month: '2026-10', value: 50 }])
  assert.equal(monthlyInterest([{ week: '2026-01-01', value: 1 }, { week: '2026-02-01', value: 2 }], 1).length, 1)
  assert.equal(perDay(0.8), '+0.8/day'); assert.equal(perDay(53744), '+53,744/day'); assert.equal(perDay(-2), '-2/day'); assert.equal(perDay(null), 'n/a')
})

test('plain words never turn a missing reading into a low one', () => {
  assert.deepEqual([null, undefined, NaN, 0, 44, 45, 69, 70, 100].map(v => levelWord(v as number)), ['Unknown', 'Unknown', 'Unknown', 'Low', 'Low', 'Medium', 'Medium', 'High', 'High'])
})

test('idea reasons say only what was measured, strongest first', () => {
  const part = (key: string, raw: number | string | null) => ({ key, label: key, raw, value: null, note: '' })
  const row = (small: string | null, stale: number | null, velocity: number | null, score: number | null = 60, dated = 10) => ({
    why: ['from the backend'],
    opportunity: { score, evidence: { dated }, reasons: ['not enough videos'], panel: [
      { key: 'demand', label: '', parts: [part('velocity', velocity)] }, { key: 'supplyGap', label: '', parts: [part('stale', stale)] }, { key: 'winnability', label: '', parts: [part('smallWins', small)] },
    ] },
  }) as any
  const all = oppReasons(row('5 of 10', 0.6, 2500))
  assert.equal(all.length, 3)
  assert.match(all[0]!, /^5 of the 10 channels/)
  assert.match(all[1]!, /^6 of the 10 videos we could date/)
  assert.match(all[2]!, /about 2,500 views a day, going by the 10 we could date/)
  const thin = oppReasons(row('2 of 10', 1, 3600, 72, 3))
  assert.match(thin[0]!, /^2 of the 10 channels/, 'three dated videos never lead when something better measured is there')
  assert.match(thin[1]!, /going by the 3 we could date/)
  assert.match(thin[2]!, /^We could only date 3 of these videos\. 3 of them are over 2 years old/)
  assert.deepEqual(oppReasons(row('2 of 2', 0.2, null)), ['from the backend'], 'too few channels and no reading give no made-up reason')
  assert.deepEqual(oppReasons(row(null, null, null, null)), ['not enough videos'], 'an unscored idea says why it has no score')
})

test('trust, age and growth in plain words keep the exact values', () => {
  assert.equal(oppSure({ confidence: 'medium', coverage: 80 } as any).tone, 'ok')
  assert.match(oppSure({ confidence: 'low', coverage: 55 } as any).help, /Confidence: low.*55%/)
  assert.equal(oppChecked({ ageHours: 0.5, stale: false }), 'Checked in the last hour')
  assert.equal(oppChecked({ ageHours: 240, stale: true }), 'Old data, checked 10 days ago')
  assert.equal(subsSince([{ at: 'a', subscribers: 5 }]), null)
  assert.deepEqual(subsSince([{ at: 'a', subscribers: null }, { at: 'b', subscribers: 100 }, { at: 'c', subscribers: 122 }]), { from: 100, to: 122, change: 22, since: 'b' })
})
