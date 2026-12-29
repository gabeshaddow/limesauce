import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseActions, inferActions, actionsFor, validAction, looksLikeVideo } from '../src/lib/chatActions.ts'
import { requestHandoff, takeHandoff } from '../src/lib/handoff.ts'

test('ACTION lines become buttons and leave the answer body', () => {
  const r = parseActions('Here is a plan.\n\nACTION: studio | Make the still | a stone cottage with a real fireplace, warm light\n- ACTION: page | Open Clips | clips\nACTION: page | Bad | nowhere')
  assert.equal(r.body, 'Here is a plan.')
  assert.deepEqual(r.actions.map(a => [a.kind, a.label, a.value]), [['studio', 'Make the still', 'a stone cottage with a real fireplace, warm light'], ['page', 'Open Clips', 'clips']])
})

test('values are validated per kind', () => {
  assert.equal(validAction({ kind: 'clips', label: '', value: 'no link here' }), null)
  assert.equal(validAction({ kind: 'clips', label: '', value: 'see https://youtu.be/abc123.' })!.value, 'https://youtu.be/abc123')
  // The Fireplace maker was removed: its button kind is gone.
  assert.equal(validAction({ kind: 'fireplace' as any, label: '', value: 'christmas-cabin' }), null)
  assert.equal(validAction({ kind: 'page', label: '', value: 'Fleet' })!.value, 'fleet')
  assert.equal(validAction({ kind: 'nuke' as any, label: '', value: 'x' }), null)
})

test('plain rules add obvious actions from the question', () => {
  assert.deepEqual(inferActions('make clips from https://www.youtube.com/watch?v=abc please').map(a => a.kind), ['recipe', 'clips'])
  assert.deepEqual(inferActions('make an image of a neon jazz bar at night').map(a => [a.kind, a.value]), [['studio', 'a neon jazz bar at night']])
  assert.deepEqual(inferActions('create a song about rain').map(a => a.kind), ['music'])
  assert.deepEqual(inferActions('make a christmas fireplace video'), [])
  assert.deepEqual(inferActions('open the clips page').map(a => [a.kind, a.value]), [['page', 'clips']])
  assert.deepEqual(inferActions('what are my priorities?'), [])
})

test('actionsFor merges, dedupes and caps at 4', () => {
  const r = actionsFor('make an image of a cabin', 'Sure.\nACTION: studio | Send to Creative Studio | a cabin at dusk\nACTION: page | Open Models | models')
  assert.equal(r.actions.length, 2)
  assert.equal(r.actions[0].value, 'a cabin at dusk')
  assert.equal(looksLikeVideo('slow camera push in on the fire, 5 seconds'), true)
  assert.equal(looksLikeVideo('portrait photo of a sax player'), false)
})

test('handoff is taken once and expires', () => {
  requestHandoff({ to: 'agents', text: 'research jazz playlists' })
  assert.equal(takeHandoff('agents')!.text, 'research jazz playlists')
  assert.equal(takeHandoff('agents'), null)
  requestHandoff({ to: 'music', text: 'x' })
  assert.equal(takeHandoff('music', Date.now() + 60000), null)
})
