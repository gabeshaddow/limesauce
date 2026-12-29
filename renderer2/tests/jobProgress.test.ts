// Shared JobProgress helpers. Run: node --test tests/jobProgress.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { toMs, fmtElapsed, clampPct, pctFromText, barMode, waitLabel, phaseOf, BAR_AFTER_MS } from '../src/lib/jobProgress.ts'

test('elapsed reads like a clock, never negative', () => {
  assert.equal(fmtElapsed(0), '0 s')
  assert.equal(fmtElapsed(42_900), '42 s')
  assert.equal(fmtElapsed(4 * 60_000 + 12_000), '4 min 12 s')
  assert.equal(fmtElapsed(63 * 60_000), '1 h 03 min')
  assert.equal(fmtElapsed(-5000), '0 s')
})

test('timestamps: ISO, epoch ms, missing', () => {
  assert.equal(toMs('2026-10-18T10:00:00.000Z'), Date.UTC(2026, 9, 18, 10))
  assert.equal(toMs(1700000000000), 1700000000000)
  assert.equal(toMs(null), null)
  assert.equal(toMs(''), null)
  assert.equal(toMs('not a date'), null)
})

test('percent: clamped, parsed from log lines', () => {
  assert.equal(clampPct(46.4), 46)
  assert.equal(clampPct(140), 100)
  assert.equal(clampPct(-3), 0)
  assert.equal(clampPct(undefined), null)
  assert.equal(clampPct(NaN), null)
  assert.equal(pctFromText('Transcribing 62%'), 62)
  assert.equal(pctFromText('62.5 % done'), 63)
  assert.equal(pctFromText('Found 6 clips'), null)
})

test('the bar waits 10 s, then shows percent or an indeterminate bar', () => {
  assert.equal(barMode(BAR_AFTER_MS - 1, 50, 'running'), 'hidden')
  assert.equal(barMode(null, 50, 'running'), 'hidden')
  assert.equal(barMode(BAR_AFTER_MS, 50, 'running'), 'determinate')
  assert.equal(barMode(60_000, null, 'running'), 'indeterminate')
  assert.equal(barMode(60_000, 50, 'waiting-gpu'), 'hidden', 'waiting shows words, not a bar')
  assert.equal(barMode(60_000, null, 'queued'), 'hidden')
})

test('waiting words and status mapping', () => {
  assert.equal(waitLabel('waiting-gpu'), 'Waiting for GPU')
  assert.equal(waitLabel('queued', 2), 'Queue position 2')
  assert.equal(waitLabel('queued', null), 'Queued')
  assert.equal(waitLabel('paused'), 'Paused')
  assert.equal(waitLabel('running'), null)
  assert.equal(phaseOf('waiting-gpu'), 'waiting-gpu')
  assert.equal(phaseOf('waiting'), 'queued')
  assert.equal(phaseOf('queued'), 'queued')
  assert.equal(phaseOf('submitting'), 'starting')
  assert.equal(phaseOf('processing'), 'running')
  assert.equal(phaseOf(undefined), 'running')
})
