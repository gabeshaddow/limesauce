import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compactNumber, deltaText, percentChange, heatLevel, gaugeDash, monthGrid } from '../src/design/cards/viz.ts'

test('compactNumber: full under 10,000, compact above', () => {
  assert.equal(compactNumber(983), '983')
  assert.equal(compactNumber(4055), '4,055')
  assert.equal(compactNumber(33341), '33.3K')
  assert.equal(compactNumber(12000), '12K')
  assert.equal(compactNumber(4_200_000), '4.2M')
  assert.equal(compactNumber(NaN), '-')
})

test('deltaText: sign, period and tone follow direction and whether up is good', () => {
  assert.deepEqual(deltaText({ value: 28, period: 'last week' }), { text: '+28% from last week', tone: 'good', direction: 'up' })
  assert.equal(deltaText({ value: -3, period: 'last week' }).tone, 'bad')
  assert.equal(deltaText({ value: 2, unit: 'abs', period: 'last week', upIsGood: false }).tone, 'bad')
  assert.equal(deltaText({ value: 2, unit: 'abs', period: 'last week', upIsGood: false }).text, '+2 from last week')
  assert.equal(deltaText({ value: 0, period: 'yesterday' }).text, 'No change from yesterday')
})

test('percentChange refuses a zero or missing base instead of inventing a number', () => {
  assert.equal(percentChange(10, 0), null)
  assert.equal(percentChange(12, 10), 20)
})

test('heatLevel: zero is empty, top quarter is Best', () => {
  assert.equal(heatLevel(0, 10), 0)
  assert.equal(heatLevel(1, 10), 1)
  assert.equal(heatLevel(6, 10), 3)
  assert.equal(heatLevel(10, 10), 4)
  assert.equal(heatLevel(5, 0), 0)
})

test('gaugeDash clamps to 0..100', () => {
  const g = gaugeDash(150, 10)
  assert.equal(g.dash, g.circumference)
  assert.equal(gaugeDash(-5, 10).dash, 0)
})

test('monthGrid: 42 Monday-first cells, December 2026 starts on Tuesday', () => {
  const g = monthGrid(2026, 11)
  assert.equal(g.length, 42)
  assert.deepEqual(g[0], { iso: '2026-11-30', day: 30, inMonth: false })
  assert.deepEqual(g[1], { iso: '2026-12-01', day: 1, inMonth: true })
})
