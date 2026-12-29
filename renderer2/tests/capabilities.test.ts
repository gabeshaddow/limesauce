import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CAPABILITIES, chatKinds, paletteCapabilities, needsApproval, PAGES } from '../src/lib/capabilities.ts'
import { validAction, defaultLabel, PAGE_IDS } from '../src/lib/chatActions.ts'

test('Home chat button kinds come from the registry and never include posting or uploading', () => {
  assert.deepEqual([...chatKinds()].sort(), ['agent', 'clips', 'music', 'page', 'recipe', 'studio'])
  for (const c of CAPABILITIES.filter(needsApproval)) assert.equal(c.chat, undefined, c.id)
  assert.equal(validAction({ kind: 'post' as any, label: '', value: 'x' }), null)
  assert.equal(defaultLabel({ kind: 'clips', label: '', value: 'https://youtu.be/a' }), 'Run Clips on this link')
})

test('page ids are the registry pages, and the palette lists registry tools that open a real page', () => {
  assert.deepEqual([...PAGE_IDS], Object.keys(PAGES))
  const p = paletteCapabilities()
  assert.ok(p.length >= 4)
  for (const e of p) assert.ok(PAGES[e.page], e.id)
  assert.ok(!p.some(e => e.id === 'post.schedule'))
})

test('recipe chat buttons: long-to-shorts needs a link, release-song stands alone, and a link + shorts question offers the recipe first', async () => {
  const { validAction: v, inferActions } = await import('../src/lib/chatActions.ts')
  assert.equal(v({ kind: 'recipe', label: '', value: 'long-to-shorts' }), null)
  assert.equal(v({ kind: 'recipe', label: '', value: 'long-to-shorts https://youtu.be/x.' })!.value, 'long-to-shorts https://youtu.be/x')
  assert.equal(v({ kind: 'recipe', label: '', value: 'release-song' })!.value, 'release-song')
  assert.equal(v({ kind: 'recipe', label: '', value: 'delete-everything' }), null)
  const a = inferActions('make shorts from https://youtu.be/abc')
  assert.deepEqual(a.slice(0, 2).map(x => x.kind), ['recipe', 'clips'])
  assert.equal(inferActions('release my new song')[0].value, 'release-song')
})
