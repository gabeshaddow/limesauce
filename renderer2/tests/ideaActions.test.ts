import assert from 'node:assert/strict'
import { test } from 'node:test'
import { makeItActions } from '../src/lib/ideaActions.ts'

test('each idea kind opens the right tool, prefilled, and nothing starts by itself', () => {
  const f = makeItActions({ group: 'fireplace', title: 'Snowy cabin', angle: 'Winter search spike' })
  // The Fireplace maker was removed: fireplace ideas get the agent plan, like any other idea.
  assert.deepEqual(f.map(a => [a.to, a.page]), [['agents', 'control?tab=schedule']])
  assert.deepEqual(makeItActions({ group: 'faceless', title: 'How Blue in Green was made' }).map(a => a.to), ['scripts'])
  const r = makeItActions({ group: 'engine', title: 'Gift guide page', firstStep: 'write the outline' })[0]
  assert.equal(r.to, 'agents'); assert.equal(r.page, 'control?tab=schedule')
  assert.match(r.text, /Do not post, send or spend anything/)
  assert.match(r.text, /Idea: Gift guide page\nFirst step noted: write the outline/)
})
