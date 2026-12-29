import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildBoard } from '../src/lib/jobs.ts'
import { runOffer, sceneWords, type Offer } from '../src/lib/events.ts'
import { onHandoff } from '../src/lib/handoff.ts'

test('offers wait for the owner on the board with their button', () => {
  const b = buildBoard({ offers: [{ id: 'of1', title: 'Release "Rain"', why: 'New song', button: 'Release it', source: 'New song', createdAt: '2026-10-19T10:00:00Z' }], jobs: [{ id: 'post:p1', kind: 'post', source: 'adapter', title: 'Post: x', status: 'done', updatedAt: new Date().toISOString(), steps: [] }] })
  assert.equal(b.waiting.length, 1); assert.equal(b.waiting[0].offerId, 'of1'); assert.equal(b.waiting[0].button, 'Release it')
  assert.equal(b.done.length, 0, 'Post jobs are not listed twice')
})

test('runOffer opens the recipe launcher (never starts it) or copies a reply', async () => {
  const g = globalThis as any
  g.window = { cc: { events: async () => ({ ok: true }) } }
  const launched: unknown[] = []
  const o: Offer = { id: 'of1', key: 'k', type: 'song.created', title: 't', why: 'w', button: 'b', action: { kind: 'recipe', recipe: 'release-song', input: { song: 'C:/m/1.mp3' } }, createdAt: '', state: 'open' }
  assert.equal(await runOffer(o, { launch: (id, input) => { launched.push([id, input]) } }), 'Check the estimate, then press Start.')
  assert.deepEqual(launched, [['release-song', { song: 'C:/m/1.mp3' }]])
  let copied = ''
  const c: Offer = { ...o, action: { kind: 'copy', text: 'Link in bio.' } }
  assert.match(await runOffer(c, { copy: async (t) => { copied = t } }), /nothing was posted/)
  assert.equal(copied, 'Link in bio.')
  delete g.window
})

test('an agent request only opens the page; a results suggestion is applied by the click and nothing else', async () => {
  const g = globalThis as any
  g.window = { cc: { events: async () => ({ ok: true }) } }
  const opened: string[] = []
  const req: Offer = { id: 'of-a', key: 'agent:x', type: 'agent.request', title: 'A Hermes agent asks: schedule posts', why: 'Nothing was posted.', button: 'Open Post', action: { kind: 'page', page: 'post' }, createdAt: '', state: 'open' }
  const s1 = await runOffer(req, { open: (p) => opened.push(p) })
  assert.deepEqual(opened, ['post'])
  assert.match(s1, /Nothing was done for you/)
  const applied: string[] = []
  const cand: Offer = { id: 'of-f', key: 'feedback:c1', type: 'feedback.candidate', title: 'Fireplace length 6 hours', why: 'Your 6 hour videos got more views a day.', button: 'Use 6 hours', action: { kind: 'feedback', candidate: 'c1' }, createdAt: '', state: 'open' }
  assert.equal(await runOffer(cand, { apply: async (c) => { applied.push(c); return { ok: true, note: 'Fireplace video now defaults to 6 hours.' } } }), 'Fireplace video now defaults to 6 hours.')
  assert.deepEqual(applied, ['c1'])
  assert.equal(await runOffer(cand, { apply: async () => ({ ok: false, locked: true }) }), 'Unlock LimeSauce first.')
  delete g.window
})

test('an ambience breakout opens Make a video with the scene filled in, and starts nothing', async () => {
  const g = globalThis as any
  g.window = { cc: { events: async () => ({ ok: true }) }, dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {} }
  const opened: string[] = []
  const o: Offer = { id: 'of-v', key: 'outlier:v', type: 'outlier.found', title: 'Breakout', why: 'w', button: 'Make a video', action: { kind: 'page', page: 'studio?tab=textvideo', topic: 'Cozy Fireplace 🔥 10 Hours | Rain 4K', niche: 'fireplace jazz' }, createdAt: '', state: 'open' }
  const said = await runOffer(o, { open: (p) => opened.push(p) })
  assert.deepEqual(opened, ['studio?tab=textvideo']); assert.match(said, /press Make my video/)
  let got: any = null
  onHandoff('easyvideo', (h) => { got = h })()
  assert.equal(got.text, 'Cozy Fireplace, Rain')
  assert.equal(sceneWords('🔥'), '🔥', 'never empty')
  for (const [title, scene] of [['3 Hours of Cozy Fireplace', 'Cozy Fireplace'], ['Cozy Fireplace - 10 Hours', 'Cozy Fireplace'], ['10-Hour Fireplace', 'Fireplace'], ['Rain Sounds: 8 Hours', 'Rain Sounds'], ['Fireplace – 4K – Crackling', 'Fireplace, Crackling'], ['Rain for 10 Hours [4K]', 'Rain']]) assert.equal(sceneWords(title), scene)
  delete g.window
})

test('a breakout offer opens Scripts with the topic and niche waiting there, and starts nothing', async () => {
  const g = globalThis as any
  g.window = { cc: { events: async () => ({ ok: true }) }, dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {} }
  const opened: string[] = []
  const o: Offer = { id: 'of-b', key: 'outlier:x', type: 'outlier.found', title: 'Breakout: "Rain into drums"', why: 'w', button: 'Write a script', action: { kind: 'page', page: 'youtube?tab=scripts', topic: 'Rain into drums', niche: 'how songs were made' }, createdAt: '', state: 'open' }
  const said = await runOffer(o, { open: (p) => opened.push(p) })
  assert.deepEqual(opened, ['youtube?tab=scripts']); assert.match(said, /press Write script/)
  let got: any = null
  onHandoff('scripts', (h) => { got = h })()
  assert.equal(got.text, 'Rain into drums'); assert.equal(got.settings.niche, 'how songs were made')
  delete g.window
})
