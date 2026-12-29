import test from 'node:test'
import assert from 'node:assert/strict'
import { waitLine, startingLine, chatNote, repairTrayRuns } from '../src/lib/studioWait.ts'

test('wait line: queue position while queued, node and step while running, quiet runs said plainly', () => {
  const base = { node: null, nodeType: null, step: null, max: null, lastBeatAt: 1000, stallMs: 600000 }
  assert.equal(waitLine({ ...base, phase: 'queued', ahead: 9 }, 1000), 'Waiting in line: 9 ahead')
  assert.equal(waitLine({ ...base, phase: 'queued', ahead: 0 }, 1000), 'Next in line')
  assert.equal(waitLine({ phase: 'line' }), 'Waiting for its turn')
  assert.equal(waitLine({ phase: 'room' }), 'Waiting for the graphics card')
  assert.equal(startingLine([{ jobId: 'a', wait: { phase: 'room' } }], ['a']), 'Waiting for the graphics card')
  assert.equal(waitLine({ ...base, phase: 'running', ahead: 0, node: '3', nodeType: 'KSampler', step: 4, max: 8 }, 2000), 'Rendering, step 4 of 8')
  for (const [nodeType, words] of [['VAEDecode', 'Finishing up'], ['VHS_VideoCombine', 'Finishing up'], ['SaveVideo', 'Finishing up'], ['UNETLoader', 'Loading the model'], ['LoraLoaderModelOnly', 'Loading the model'], ['CLIPTextEncode', 'Reading the prompt'], ['SomeNewNode', 'Rendering']]) assert.equal(waitLine({ ...base, phase: 'running', ahead: 0, nodeType }, 2000), words)
  assert.match(waitLine({ ...base, phase: 'running', ahead: 0, nodeType: 'UNETLoader' }, 1000 + 6 * 60000)!, /No progress for 6 min \(stalled after 10 min\)/)
  assert.equal(waitLine(null), null)
})

test('the bar says what its own runs wait for, and only falls back to starting', () => {
  const at = { node: null, nodeType: null, step: null, max: null, lastBeatAt: 1000, stallMs: 600000 }
  const chat = { jobId: 'a', wait: { phase: 'chat' as const } }
  const queued = { jobId: 'b', wait: { ...at, phase: 'queued' as const, ahead: 2 } }
  const running = { jobId: 'c', wait: { ...at, phase: 'running' as const, ahead: 0, nodeType: 'KSampler', step: 1, max: 8 } }
  assert.equal(startingLine([queued, chat], ['a', 'b'], 1000), 'Waiting for the chat model to load')
  assert.equal(startingLine([queued, chat], ['b'], 1000), 'Waiting in line: 2 ahead', 'a run of another page is not this bar')
  assert.equal(startingLine([chat, running], ['a', 'c'], 1000), 'Rendering, step 1 of 8')
  assert.equal(startingLine([], ['a'], 1000, 'Working'), 'Working')
  assert.equal(startingLine([{ jobId: 'a', wait: null }], ['a']), 'Starting the render…')
  assert.equal(startingLine(null, ['a']), 'Starting the render…')
})

test('tray repair: a timed-out run flips to completed when the engine log found it finished', () => {
  const runs = [
    { id: 'a', modelId: 'm1', prompt: 'p', status: 'failed', error: 'Generation timed out after 15 minutes.', createdAt: 1000, urls: [], kind: 'image' as const },
    { id: 'b', modelId: 'm1', prompt: 'p', status: 'failed', error: 'ComfyUI rejected the workflow: 400', createdAt: 1000, urls: [], kind: 'image' as const },
  ]
  const engine = [{ modelId: 'm1', prompt: 'p', ts: 1500, status: 'success', media: [{ url: 'http://x/Studio_00159_.png' }], repaired: { at: 9 } }]
  const out = repairTrayRuns(runs, engine)
  assert.equal(out[0].status, 'completed'); assert.deepEqual(out[0].urls, ['http://x/Studio_00159_.png']); assert.equal(out[0].error, undefined)
  assert.equal(out[1].status, 'failed', 'a real ComfyUI failure stays failed')
  assert.equal(repairTrayRuns(runs, []), runs, 'no change keeps the same array')
})

test('a chat model on the graphics card is named, with a button only when it can be stopped', () => {
  assert.equal(waitLine({ phase: 'chat' }), 'Waiting for the chat model to load')
  assert.equal(chatNote('loading', 0)?.button, true)
  assert.equal(chatNote('loaded', 10), null)
  assert.equal(chatNote('loaded', 30)?.button, true)
  assert.equal(chatNote('first', 5)?.button, false)
  assert.equal(chatNote(null, 500), null)
  assert.equal(chatNote(undefined, 500), null)
})
