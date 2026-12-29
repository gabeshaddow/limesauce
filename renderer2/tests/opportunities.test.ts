// YouTube ranked opportunities: renderer helpers and the typed Create handoff. Run: node --test tests/opportunities.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { oppScoreText, oppValueText, oppFreshness, OPP_FORMATS, OPP_TIMEFRAMES } from '../src/lib/studioIq.ts'
import fs from 'node:fs'

test('missing scores and readings are Unscored/unknown, never 0', () => {
  assert.equal(oppScoreText({ score: null }), 'Unscored')
  assert.equal(oppScoreText(null), 'Unscored')
  assert.equal(oppScoreText({ score: 0 }), '0')
  assert.equal(oppScoreText({ score: 73 }), '73')
  assert.equal(oppValueText(null), 'unknown')
  assert.equal(oppValueText(Number.NaN), 'unknown')
  assert.equal(oppValueText(0), '0')
  assert.equal(oppValueText('2 of 11'), '2 of 11')
})

test('freshness wording flags stale data', () => {
  assert.equal(oppFreshness({ ageHours: 0.5, stale: false }), 'under an hour old')
  assert.equal(oppFreshness({ ageHours: 30, stale: false }), '30 h old')
  assert.equal(oppFreshness({ ageHours: 120, stale: true }), 'stale, 5 days old')
})

test('filters cover format and timeframe without inventing options', () => {
  assert.deepEqual(OPP_FORMATS.map(f => f.id), ['any', 'long', 'short'])
  assert.deepEqual(OPP_TIMEFRAMES.map(f => f.days), [0, 30, 90, 365])
})

test('Write the script opens Scripts with the title and niche filled in, and starts nothing', () => {
  const s = fs.readFileSync(new URL('../src/components/YouTubeOpportunities.tsx', import.meta.url), 'utf8')
  assert.match(s, /requestHandoff\(\{ to: 'scripts', text: t\.title, settings: \{ niche: [^}]+ \} \}\)/)
  assert.match(s, /detail: 'youtube\?tab=scripts'/)
  assert.match(s, /> Write the script</)
  assert.doesNotMatch(s, /Create this video/)
})

test('Scripts says what is missing when no video has a structure yet, instead of a dead button', () => {
  const s = fs.readFileSync(new URL('../src/components/ScriptLibrary.tsx', import.meta.url), 'utf8')
  assert.match(s, /lib && !chosen\?\.structure && <span[^\n]*data-needs-structure>First add one video and make its structure/)
})
