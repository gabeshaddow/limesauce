// Model presets in Create. Run: node --test tests/modelPresets.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { applyTrigger, aspectFor, presetSettingFields, styleConflict, type ModelPresetSummary } from '../src/lib/modelPresets.ts'

const paint: ModelPresetSummary = {
  family: 'krea2', kind: 'image', triggerWords: ['samplepaint, paint style'], promptPrefix: 'samplepaint, paint style', style: 'anime',
  sampler: 'euler', scheduler: 'simple', steps: 8, cfg: 1, loraStrength: 0.9, width: 1024, height: 1536, aspect: 0.67,
  compatibleBases: ['sample_mix_krea2_int8.safetensors', 'sample_base_krea2_fp8.safetensors'], preferredBase: 'sample_mix_krea2_int8.safetensors',
}

test('trigger words lead the prompt and swap with the model', () => {
  const a = applyTrigger('a German Shepherd in a misty forest', '', paint.promptPrefix)
  assert.equal(a, 'samplepaint, paint style, a German Shepherd in a misty forest')
  const b = applyTrigger(a, paint.promptPrefix, '@sampleink')
  assert.equal(b, '@sampleink, a German Shepherd in a misty forest')
  assert.equal(applyTrigger('', '', '@sampleink'), '@sampleink, ')
  // An edited trigger is left alone (only untouched words are removed).
  assert.equal(applyTrigger('samplepaint a dog', paint.promptPrefix, ''), 'samplepaint a dog')
})

test('photo words on an illustration model are flagged, and the reverse', () => {
  const w = styleConflict('A photorealistic close-up, 85mm lens, cinematic', 'anime')
  assert.ok(w)
  assert.deepEqual(w!.words.sort(), ['85mm', 'lens', 'photorealistic'].sort())
  assert.equal(styleConflict('a painted German Shepherd, soft brush strokes', 'anime'), null)
  assert.ok(styleConflict('anime girl with headphones', 'photo'))
  assert.equal(styleConflict('anything', null), null)
})

test('settings rail defaults come from the preset and stay editable', () => {
  const f = presetSettingFields(paint, true)
  assert.equal(f.steps!.default, 8)
  assert.equal(f.cfg!.default, 1)
  assert.equal(f.sampler!.default, 'euler')
  assert.equal(f.scheduler!.default, 'simple')
  assert.equal(f.loraStrength!.default, 0.9)
  assert.equal(f.baseModel!.default, paint.preferredBase)
  assert.deepEqual((f.baseModel as { values: readonly string[] }).values, paint.compatibleBases)
  assert.equal(presetSettingFields({ ...paint, kind: 'video' }, true).steps, undefined)
  assert.equal(presetSettingFields(paint, false).loraStrength, undefined)
  assert.equal(aspectFor(paint, ['1:1', '2:3', '16:9'], '1:1'), '2:3')
  assert.equal(aspectFor({ ...paint, aspect: null, width: null, height: null }, ['1:1', '2:3'], '1:1'), '1:1')
})

test('fast models: guidance stops at 2, a saved 15 falls back to 1, and Best settings sees changes', async () => {
  const { presetSettingFields, changedLook } = await import('../src/lib/modelPresets.ts')
  const { acceptedDials } = await import('../src/lib/remix.ts')
  const fast = presetSettingFields({ sampler: 'euler', scheduler: 'simple', steps: 8, cfg: 1 } as never, false)
  assert.equal((fast.cfg as { max: number }).max, 2)
  assert.deepEqual(acceptedDials(fast as never, { steps: 15, cfg: 15 }), { steps: 15 })
  assert.deepEqual(changedLook(fast as never, { steps: 15, cfg: 1, sampler: 'euler', scheduler: 'simple' }), ['steps'])
  assert.equal((presetSettingFields({ steps: 30, cfg: 5 } as never, false).cfg as { max: number }).max, 15)
})
