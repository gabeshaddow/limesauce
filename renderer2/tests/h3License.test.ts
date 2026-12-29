import test from 'node:test'
import assert from 'node:assert'
import { parseAccepted, H3_LICENSE_VERSION, H3_LICENSE_SUMMARY, H3_LICENSE_URL } from '../src/lib/h3License.ts'

test('H3 license acceptance: only a record for this license version counts', () => {
  assert.equal(parseAccepted(null), false)
  assert.equal(parseAccepted('not json'), false)
  assert.equal(parseAccepted(JSON.stringify({ version: '2025-01-01', at: '2026-12-07T00:00:00Z' })), false)
  assert.equal(parseAccepted(JSON.stringify({ version: H3_LICENSE_VERSION })), false)
  assert.equal(parseAccepted(JSON.stringify({ version: H3_LICENSE_VERSION, at: '2026-12-07T00:00:00Z' })), true)
})

test('H3 license summary names the excluded regions, links the full text, and has no em dashes', () => {
  const all = H3_LICENSE_SUMMARY.join(' ')
  for (const r of ['European Union', 'United Kingdom', 'South Korea', 'United States']) assert.ok(all.includes(r), r)
  assert.ok(!all.includes('—'))
  assert.match(H3_LICENSE_URL, /^https:\/\/huggingface\.co\/MiniMaxAI\/MiniMax-H3\//)
})
