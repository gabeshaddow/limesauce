// What a saved person does in the tools: movement in video prompts, colours on thumbnails, and the every-side button.
// Run: node --test tests/personTools.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { kitsApi, motionLine, sheetJobOf, sheetStopped, theirLook, withMotion } from '../src/lib/kits.ts'
import type { EngineJob } from '../src/lib/jobs.ts'

const require = createRequire(import.meta.url)
const job = (o: object) => ({ id: 'j', kind: 'kit:character-sheet', source: 'engine', title: 'Character sheet', status: 'running', steps: [], ...o }) as EngineJob

test('how they move: one line at the end of the video prompt, swapped with the person, gone with nobody', () => {
  assert.equal(motionLine('TODO: motion note'), ''); assert.equal(motionLine(undefined), '')
  const line = motionLine('Slow camera,\n no flashes')
  assert.equal(line, 'How it moves: Slow camera, no flashes')
  const one = withMotion('A singer walks', line)
  assert.equal(one, 'A singer walks\n' + line + '\n', 'what is typed next lands on its own line')
  assert.equal(withMotion(one, line, line), one, 'picking the same person twice adds it once')
  assert.equal(withMotion(one, motionLine('Fast cuts'), line), 'A singer walks\nHow it moves: Fast cuts\n')
  assert.equal(withMotion(one, '', line), 'A singer walks')
  assert.equal(withMotion('typed \n', ''), 'typed \n', 'nothing to take away: the words stay as typed')
  assert.equal(withMotion('typed \n', '', line), 'typed \n')
})

test('how they move: words somebody typed are never taken away', () => {
  const line = motionLine('Slow camera'), next = motionLine('Fast cuts'), typed = 'A girl dances on a beach at sunset'
  for (const text of [line + ' ' + typed, withMotion('', line) + typed, line + '\n\n' + typed]) {
    assert.equal(withMotion(text, '', line), typed)
    assert.equal(withMotion(text, next, line), typed + '\n' + next + '\n')
  }
  assert.equal(withMotion(`Before\n${line}\nAfter`, '', line), 'Before\nAfter')
  // A changed line is theirs now, and so is one they wrote themselves.
  for (const own of ['How it moves: Slow cameras on rails', 'How it moves: a drone shot']) {
    assert.equal(withMotion(own, '', line), own)
    assert.equal(withMotion(own, next, line), own + '\n' + next + '\n')
  }
})

test('a call that breaks comes back as a plain message, not as an error nobody sees', async () => {
  const g = globalThis as unknown as { window?: unknown }, had = g.window, log = console.error
  console.error = () => {}
  try {
    for (const kits of [async () => { throw new Error("Error invoking remote method 'cc:kits': Error: An object could not be cloned.") }, () => { throw new Error('gone') }]) {
      g.window = { cc: { kits } }
      for (const r of [await kitsApi.sheet('a'), await kitsApi.list(), await kitsApi.get('a')]) assert.deepEqual(r, { ok: false, error: 'LimeSauce could not do that. Try again.' })
    }
    g.window = { cc: { kits: async () => ({ ok: true, id: 'job-1' }) } }
    assert.equal((await kitsApi.sheet('a')).id, 'job-1')
  } finally { g.window = had; console.error = log }
})

test('the button shows the same colours the thumbnail is drawn with', () => {
  const main = require('../../thumb-maker.cjs').theirLook
  for (const c of [[{ hex: '#B5532F' }], [{ hex: '#fc0' }], [{ hex: '#777777' }], [{ hex: '#FF0000AA' }], [{ hex: '#111111' }, { hex: '#EEEEEE', use: 'background' }]]) {
    const a = theirLook(c), b = main(c); assert.deepEqual([a!.ink, a!.grad], [b.text, b.grad], JSON.stringify(c))
  }
  assert.equal(theirLook([]), null); assert.equal(main([]), null)
})

test('the every-side job: waits while it works, says why when it stops', () => {
  for (const status of ['queued', 'running', 'waiting-gpu']) assert.equal(sheetStopped(job({ status })), '')
  assert.match(sheetStopped(job({ status: 'cancelled' })), /You stopped it/)
  assert.match(sheetStopped(job({ status: 'interrupted' })), /LimeSauce closed/)
  assert.match(sheetStopped(undefined), /cannot find that job/)
  assert.match(sheetStopped(job({ status: 'done' })), /no new pictures/)
  const failed = (error: string) => sheetStopped(job({ status: 'error', error }))
  assert.match(failed('fetch failed'), /was not running/)
  assert.match(failed('The GPU stayed busy for 45 minutes (x). Skipped; nothing was cancelled.'), /graphics card was busy/)
  assert.match(failed('Add a face photo to the kit first.'), /face photo to the person first/)
  for (const raw of ['ComfyUI refused the Front panel: {"a":1}', 'Sheet layout failed: Traceback', '', "ENOENT: 'C:\\x\\y.png'"]) assert.equal(failed(raw), 'The pictures were not made. The drawing program could not finish them. Press the button to try again.')
})

test('a job still working from before is found again, only for the same person', () => {
  const jobs = [job({ id: 'old', status: 'error', input: { kitId: 'a' } }), job({ id: 'b', input: { kitId: 'b' } }), job({ id: 'a', input: { kitId: 'a' } })]
  assert.equal(sheetJobOf(jobs, 'a')?.id, 'a'); assert.equal(sheetJobOf(jobs, 'c'), undefined)
  const page = fs.readFileSync(new URL('../src/views/Kits.tsx', import.meta.url), 'utf8')
  assert.match(page, /if \(why\) \{ setTurning\(null\); setMsg\(why\) \}/, 'a stopped job turns the button on again')
})
