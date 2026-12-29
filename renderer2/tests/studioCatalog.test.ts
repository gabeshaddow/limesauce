// The Studio's model list: an empty or failed read says so (the page then shows what is missing) and is read again.
import test from 'node:test'
import assert from 'node:assert/strict'

const w = globalThis as unknown as { window: { cc?: unknown } }
w.window = {}
const catalog = await import('../src/figgsfield/core/models.ts')
const list = () => catalog.useModelList.getState()
const answer = (modelsCatalog: () => Promise<unknown>) => { w.window.cc = { modelsCatalog } }
const picture = { id: 'a', name: 'sample_photo_sd15.safetensors', compatible: true, action: 'generate' }

test('no bridge and a failed read are told apart from an empty list, and never reject', async () => {
  assert.deepEqual(await catalog.readModels(), [])
  assert.match(list().problem, /not available/)
  answer(async () => { throw new Error('disk is gone') })
  assert.deepEqual(await catalog.readModels(), [])
  assert.equal(list().problem, 'disk is gone')
})

test('no files, files that cannot run, then a model that arrives later', async () => {
  answer(async () => [])
  assert.deepEqual(await catalog.readModels(), [])
  assert.deepEqual([list().found, list().problem], [0, ''], 'the earlier failure is cleared')
  answer(async () => [{ ...picture, compatible: false }, { ...picture, id: 'vae', role: 'dependency' }])
  assert.deepEqual(await catalog.readModels(), [])
  assert.equal(list().found, 2)
  answer(async () => [picture])
  assert.deepEqual((await catalog.readModels()).map(m => m.id), ['a'])
  assert.equal(catalog.changeModel(), null, 'no Qwen-Image, so pictures cannot be changed by typing')
})

test('a fresh read shows a new model, and a failed one keeps the list that is there', async () => {
  const before = (await catalog.readModels())[0]
  answer(async () => [picture, { id: 'q', name: 'qwen_image_21_bf16.safetensors', compatible: true, action: 'generate', edits: true }, { id: 'old', name: 'qwen_image_fp8_e4m3fn.safetensors', compatible: true, action: 'generate' }])
  assert.equal((await catalog.readModels()).length, 1, 'read once')
  const after = await catalog.readModels(true)
  assert.equal(after.length, 3); assert.equal(after[0], before, 'an unchanged model stays the same object')
  assert.equal(catalog.changeModel()?.id, 'q')
  answer(async () => { throw new Error('busy') })
  assert.equal((await catalog.readModels(true)).length, 3)
})
