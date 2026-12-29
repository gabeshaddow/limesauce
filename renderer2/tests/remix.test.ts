import test from 'node:test'
import assert from 'node:assert'
import { madeRows, remixPlan, pinLine, withPin, acceptedDials, type MadeWith } from '../src/lib/remix.ts'

const run: MadeWith = { ok: true, from: 'run', tool: 'create', modelId: 'abc', model: 'Juggernaut', prompt: 'a red apple', negative: 'blurry', seed: 42, steps: 12, cfg: 6, sampler: 'euler', scheduler: 'normal', composer: { aspectRatio: '4:3' } }

test('rows show only what was saved, in plain words', () => {
  const rows = Object.fromEntries(madeRows(run))
  assert.strictEqual(rows.Seed, '42')
  assert.strictEqual(rows.Sampler, 'euler / normal')
  assert.strictEqual(rows.Ratio, '4:3')
  assert.strictEqual(rows['Read from'], 'the saved run')
  assert.strictEqual(rows.Size, undefined)
  assert.deepStrictEqual(madeRows({ ok: true, from: null }), [])
})

test('a studio run remixes with its model, composer dials and every engine value', () => {
  const p = remixPlan(run)!
  assert.strictEqual(p.page, 'higgsfield')
  assert.strictEqual(p.text, 'a red apple')
  assert.deepStrictEqual(p.settings.engine, { seed: 42, negative: 'blurry', steps: 12, cfg: 6, sampler: 'euler', scheduler: 'normal' })
  assert.strictEqual(p.settings.modelId, 'abc')
})

test('a picture changed from words says what it came from, and has no Remix', () => {
  const m: MadeWith = { ...run, editOf: { id: 'local-a', filename: 'Studio_1.png' } }
  assert.strictEqual(Object.fromEntries(madeRows(m))['Changed from'], 'Studio_1.png')
  assert.strictEqual(remixPlan(m), null)
})

test('a bare PNG keeps only its seed and negative, for whichever model is picked', () => {
  const p = remixPlan({ ...run, from: 'png', modelId: null, checkpoint: 'x.safetensors' })!
  assert.deepStrictEqual(p.settings.engine, { seed: 42, negative: 'blurry' })
  assert.strictEqual(p.settings.modelId, null)
})

test('a song remixes into the Music Generator (YuE2)', () => {
  const p = remixPlan({ ok: true, from: 'run', tool: 'music', modelId: 'music-yue2', prompt: 'lo-fi', lyrics: 'hi', instrumental: false, seconds: 60, seed: 7 })!
  assert.strictEqual(p.page, 'music')
  assert.deepStrictEqual(p.settings, { lyrics: 'hi', instrumental: false, seconds: 60, seed: 7 })
})

test('the pin applies only to its model, or to any model when it came from a bare PNG', () => {
  const pin = { modelId: 'abc', label: '', engine: { seed: 42, steps: 12 } }
  assert.deepStrictEqual(withPin('abc', { steps: 20, aspectRatio: '1:1' }, pin), { steps: 12, aspectRatio: '1:1', seed: 42 })
  assert.deepStrictEqual(withPin('other', { steps: 20 }, pin), { steps: 20 })
  assert.deepStrictEqual(withPin('other', {}, { ...pin, modelId: null, engine: { seed: 1 } }), { seed: 1 })
  assert.strictEqual(pinLine(pin), 'seed 42, 12 steps')
})

test('only dials the composer accepts go in; an out-of-range saved value is left out', () => {
  const fields = { steps: { type: 'range', min: 4, max: 8 }, aspectRatio: { type: 'enum', values: ['1:1', '4:3'] }, hd: { type: 'boolean' } }
  assert.deepStrictEqual(acceptedDials(fields, { steps: 30, aspectRatio: '4:3', hd: true, seed: 5 }), { aspectRatio: '4:3', hd: true })
  assert.deepStrictEqual(acceptedDials(fields, null), {})
})

test('Best settings also drops the pinned look of that model, and keeps its seed', async () => {
  const { setRemixPin, getRemixPin, unpinLook, withPin } = await import('../src/lib/remix.ts')
  setRemixPin({ modelId: 'k', label: '', engine: { seed: 5, steps: 60, cfg: 12, sampler: 'x' } })
  unpinLook('other', ['steps']); assert.equal(getRemixPin()!.engine.steps, 60)
  unpinLook('k', ['steps', 'cfg', 'sampler', 'scheduler'])
  assert.deepEqual(withPin('k', { steps: 8, cfg: 1 }, getRemixPin()), { steps: 8, cfg: 1, seed: 5 })
  setRemixPin(null)
})

test('the Avoid words of a prompt are kept for its model, and the next prompt without any clears them', async () => {
  const { setRemixPin, getRemixPin, pinAvoid } = await import('../src/lib/remix.ts')
  setRemixPin({ modelId: 'k', label: 'K', engine: { seed: 5, negative: 'old' } })
  pinAvoid({ id: 'k', label: 'K' }, 'blur'); assert.deepEqual(getRemixPin()!.engine, { seed: 5, negative: 'blur' })
  pinAvoid({ id: 'k', label: 'K' }, ''); assert.deepEqual(getRemixPin()!.engine, { seed: 5 })
  setRemixPin(null)
})
