// Run: node --test tests/civitaiEffects.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { effectPreset, EFFECT_BASE, looksAdult } from '../src/lib/civitaiEffects.ts'

test('a downloaded H3 add-on becomes a runnable effect preset', () => {
  const p = effectPreset({ modelName: 'Dance Moves', versionId: 42, fileName: 'dance_h3.safetensors', trainedWords: ['dancing', ' ', 'groove'], creator: 'sam' })
  assert.equal(p.id, 'civitai-42')
  assert.equal(p.engine, 'h3')
  assert.equal(p.model, 'dance_h3.safetensors')
  assert.deepEqual(p.inputs, ['prompt'])
  assert.equal(p.defaultPrompt, 'dancing, groove, ')
  assert.match(p.description, /made by sam/)
  assert.equal(EFFECT_BASE, 'MiniMax H3')
})

test('falls back to the file name and an empty prompt', () => {
  const p = effectPreset({ modelName: '  ', versionId: 7, fileName: 'pov_cam.safetensors', trainedWords: [] })
  assert.equal(p.name, 'pov_cam')
  assert.equal(p.defaultPrompt, '')
  assert.doesNotMatch(p.description, /made by/)
})

test('adult add-ons are spotted by title, tag or trigger, and ordinary ones are kept', () => {
  const m = (name: string, tags: string[] = [], trainedWords: string[] = []) => ({ name, tags, versions: [{ trainedWords }] })
  for (const x of [m('InstaPic', ['photorealistic', 'porn']), m('Better NSFW motion'), m('Motion helper', [], ['deepthroat_v2'])]) assert.equal(looksAdult(x), true, x.name)
  for (const x of [m('Bullet Time', ['concept']), m('Minimax H3 Dance LoRA', ['dance']), m('Drone Shot', ['aerial', 'cinematic']), m('SSS Rank', ['sfw is possible']), m('Title sequence', ['analog', 'cocktail'])]) assert.equal(looksAdult(x), false, x.name)
})
