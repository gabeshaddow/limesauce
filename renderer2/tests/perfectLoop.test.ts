// Perfect loop shared UI logic (Slice 11). Run: node --test tests/perfectLoop.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  loopPreviewCopies, seamBadge, seamBadgeLabel, clampMusicBarChoice,
  musicLoopReadout, tempoSource, musicCopyNote, loopReportRows, MUSIC_BAR_CHOICES,
} from '../src/lib/perfectLoop.ts'

test('loopPreviewCopies defaults to 3 ordered copies of the same file', () => {
  const c = loopPreviewCopies('/out/loop.mp4')
  assert.equal(c.length, 3)
  assert.deepEqual(c.map((x) => x.copy), [1, 2, 3])
  assert.ok(c.every((x) => x.file === '/out/loop.mp4'))
})

test('loopPreviewCopies clamps the copy count to 1..3', () => {
  assert.equal(loopPreviewCopies('f', 0).length, 1)
  assert.equal(loopPreviewCopies('f', 99).length, 3)
  assert.equal(loopPreviewCopies('f', 2).length, 2)
})

test('seamBadge reflects the verification summary', () => {
  assert.equal(
    seamBadge({ ok: true, file: 'x', verification: { summary: '3-copy join is SEAMLESS (max jump 5%).' } }),
    'verified',
  )
  assert.equal(seamBadge({ ok: true, file: 'x' }), 'looped')
  assert.equal(seamBadge({ ok: false, error: 'no' }), 'failed')
  assert.equal(seamBadge({ ok: true }), 'failed')
})

test('seamBadgeLabel text matches the spec', () => {
  assert.equal(seamBadgeLabel('verified'), 'Seam verified')
  assert.equal(seamBadgeLabel('failed'), 'Seam failed - check the 3-copy preview')
})

test('clampMusicBarChoice accepts only 4/8/16 (and 0 = auto)', () => {
  for (const b of MUSIC_BAR_CHOICES) assert.equal(clampMusicBarChoice(b), b)
  assert.equal(clampMusicBarChoice(0), 0)
  assert.equal(clampMusicBarChoice(7), 0)
  assert.equal(clampMusicBarChoice(-4), 0)
})

test('musicLoopReadout builds the inspector readout from the plan', () => {
  const r = musicLoopReadout({
    ok: true, kind: 'music',
    plan: { bars: 8, beats: 32, barMs: 1500, cutInMs: 120, cutOutMs: 9720, bpm: 100 },
    durationMs: 10000,
  })
  assert.equal(r.bars, 8)
  assert.equal(r.beats, 32)
  assert.equal(r.bpm, 100)
  assert.equal(r.loopPoints, '120ms -> 9720ms')
})

test('musicLoopReadout is empty for a result without a plan', () => {
  const r = musicLoopReadout({ ok: true, file: 'x', kind: 'music' })
  assert.equal(r.bars, undefined)
  assert.equal(r.loopPoints, undefined)
})

test('musicCopyNote is music-only and prefers the backend note', () => {
  assert.equal(musicCopyNote({ ok: true, kind: 'video', note: 'n' }), undefined)
  assert.equal(musicCopyNote({ ok: true, kind: 'music', note: '3-copy join is seamless.' }), '3-copy join is seamless.')
  assert.equal(musicCopyNote({ ok: true, kind: 'music', verification: { summary: 'fallback summary' } }), 'fallback summary')
})

test('loopReportRows carries duration, file and loop points', () => {
  const rows = loopReportRows({
    ok: true, file: '/a.mp4', durationMs: 8000, loopInMs: 100, loopOutMs: 7900,
    verification: { maxJumpRatio: 0.05, summary: 'ok', seamQuality: 'seamless' },
  })
  assert.ok(rows.some((r) => r.label === 'Duration' && r.value === '8.00 s'))
  assert.ok(rows.some((r) => r.label === 'File' && r.value === '/a.mp4'))
  assert.ok(rows.some((r) => r.label === 'Loop points' && r.value === '100ms - 7900ms'))
  assert.ok(rows.some((r) => r.label === 'Max jump ratio' && r.value === '0.05'))
})

test('loopReportRows shows bars/beats only for music', () => {
  const music = loopReportRows({ ok: true, kind: 'music', plan: { bars: 8, beats: 32, barMs: 1500, bpm: 100 } })
  assert.ok(music.some((r) => r.label === 'Bars' && r.value === '8'))
  const video = loopReportRows({ ok: true, kind: 'video', plan: { bars: 8 } })
  assert.ok(!video.some((r) => r.label === 'Bars'))
})

test('music says what the join check measured, and where the tempo came from', () => {
  assert.equal(seamBadgeLabel('verified', 'music'), 'No click at the join')
  assert.equal(seamBadgeLabel('looped', 'music'), 'Click at the join')
  assert.equal(tempoSource({ ok: true, plan: { bpm: 80, bpmFrom: 'beat' } }), 'found by the beat finder')
  assert.equal(tempoSource({ ok: true, plan: { bpm: 80, bpmFrom: 'typed' } }), 'you typed it')
  assert.equal(tempoSource({ ok: true }), undefined)
})
