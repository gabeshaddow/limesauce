// The prompt bar's files: which ones a model really uses, what a press in the input window changes, and what its button says.
// Run: node --test tests/makeInputs.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { applyLabel, fillSlot, madeFiles, nextSlot, readInputs, wrongFile } from '../src/figgsfield/ui/make/inputRules.ts'
import type { InputSlot, PickedInput } from '../src/figgsfield/core/kinds.ts'
import type { RunRow } from '../src/figgsfield/core/runRows.ts'

const file = (id: string, role: InputSlot): PickedInput => ({ id, url: 'u:' + id, role })
const ids = (list: PickedInput[]) => list.map(f => f.id + ':' + f.role)
let made = 0
const newId = () => 'new' + ++made

test('files for a slot this model does not have are kept but not used, and no slot is overfilled', () => {
  const r = readInputs([file('a', 'start'), file('b', 'reference'), file('c', 'reference')], { reference: 1 })
  assert.deepEqual(ids(r.used), ['b:reference'])
  assert.deepEqual(ids(r.all), ['a:start', 'b:reference', 'c:reference'])
})

test('a model that needs a picture reads the newest one as its start', () => {
  assert.deepEqual(ids(readInputs([file('a', 'start'), file('b', 'reference')], { start: 1, end: 1 }, true).used), ['b:start'])
})

test('a slot is replaced as a whole: what stays keeps its record, other slots are left alone, a new file comes last', () => {
  const now = [file('a', 'reference'), file('s', 'start'), file('b', 'reference')]
  assert.deepEqual(ids(fillSlot(now, 'reference', ['u:b'], newId)), ['s:start', 'b:reference'])
  assert.deepEqual(ids(fillSlot(now, 'reference', ['u:b', 'u:a'], newId)), ['s:start', 'b:reference', 'a:reference'], 'the order of marking is the order used')
  assert.deepEqual(ids(fillSlot(now, 'reference', [], newId)), ['s:start'])
  const next = fillSlot([file('a', 'start'), file('b', 'reference')], 'start', ['u:z'], newId)
  assert.deepEqual(next.map(f => f.url), ['u:b', 'u:z'], 'last attached is last in the list')
  assert.deepEqual(fillSlot(now, 'reference', ['u:a', 'u:b'], newId), now)
})

test('the button says what it does', () => {
  assert.equal(applyLabel('start', [], []), 'Done')
  assert.equal(applyLabel('start', ['a'], ['a']), 'Done')
  assert.equal(applyLabel('start', [], ['a']), 'Add start frame')
  assert.equal(applyLabel('reference', [], ['a', 'b']), 'Add 2 references')
  assert.equal(applyLabel('start', ['a'], ['b']), 'Replace start frame')
  assert.equal(applyLabel('start', ['a'], []), 'Remove start frame')
  assert.equal(applyLabel('reference', ['a', 'b'], ['b', 'a']), 'Replace references')
})

test('after the start frame comes an empty end slot, else the window closes', () => {
  assert.equal(nextSlot('start', { start: 1, end: 1 }, []), 'end')
  assert.equal(nextSlot('start', { start: 1, end: 1 }, [file('e', 'end')]), null)
  assert.equal(nextSlot('start', { start: 1 }, []), null)
  assert.equal(nextSlot('reference', { start: 1, end: 1 }, []), null)
})

test('Generations offers every finished file of the right kind once', () => {
  const row = (o: Partial<RunRow>) => ({ kind: 'image', status: 'completed', urls: ['1'], prompt: 'a barn', modelLabel: 'M', ...o }) as RunRow
  assert.deepEqual(madeFiles([row({ urls: ['1', '2'] }), row({ urls: ['2'] }), row({ kind: 'video', urls: ['v'] }), row({ status: 'failed', urls: [] }), row({ urls: ['3'], prompt: ' ' })], 'image'),
    [{ url: '1', name: 'a barn' }, { url: '2', name: 'a barn' }, { url: '3', name: 'M' }])
})

test('a file of the wrong kind is said, one the system does not know is tried', () => {
  assert.equal(wrongFile('image/png', 'image'), ''); assert.equal(wrongFile('', 'video'), '')
  assert.match(wrongFile('video/mp4', 'image'), /not a picture/); assert.match(wrongFile('application/pdf', 'video'), /not a video/)
})

test('the bar never keeps Prompts from being pressed, and a window opened from it gives the focus back', () => {
  const bar = fs.readFileSync(new URL('../src/figgsfield/ui/make/MakeBar.tsx', import.meta.url), 'utf8')
  const at = bar.indexOf('data-studio-prompts'), button = bar.slice(bar.lastIndexOf('<button', at), bar.indexOf('</button>', at))
  assert.match(button, /onPrompts\(\)/); assert.match(button, />Prompts</); assert.doesNotMatch(button, /disabled/)
  for (const name of ['modelButton', 'styleButton', 'addButton']) assert.match(bar, new RegExp(`onClose=\\{\\(\\) => leave\\(${name}\\.current\\)\\}`))
})
