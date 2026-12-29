// How new and how good a model is (src/lib/modelAge.ts, config/model-ages.json).
// Run: node --test tests/modelAge.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { ago, bestFirst, CHECKED_ON, FAMILIES, familyOf, modelAge, NO_DATE, ratingIsFresh, showsAge } from '../src/lib/modelAge.ts'

const NOW = Date.parse('2026-12-27T12:00:00Z')
const H3 = { family: 'minimax-h3', label: 'MiniMax H3' }
const fam = (name: string, base = '', modelFamily = 'image') => familyOf({ name, base, modelFamily })?.id ?? null

test('the facts file is complete and in plain words', () => {
  assert.match(CHECKED_ON, /^\d{4}-\d\d-\d\d$/)
  assert.equal(new Set(FAMILIES.map(f => f.id)).size, FAMILIES.length)
  const bases = FAMILIES.flatMap(f => f.bases)
  assert.equal(new Set(bases).size, bases.length, 'a base name belongs to one family')
  for (const f of FAMILIES) {
    assert.match(f.released, /^\d{4}-\d\d(-\d\d)?$/, f.id)
    assert.ok(['top', 'good', 'older', 'unknown'].includes(f.standing) && ['image', 'video'].includes(f.makes), f.id)
    assert.ok(f.sources.length && f.sources.every(s => s.startsWith('https://')), f.id)
    assert.ok(!f.within || FAMILIES.some(x => x.id === f.within), f.id)
    assert.doesNotMatch(f.why + (f.newer || ''), /[\u2013\u2014]|checkpoint|LoRA|open weights|leaderboard/i, f.id)
  }
})

test('the recorded base decides; a file name never overrules it', () => {
  assert.equal(fam('anything.safetensors', 'Krea 2 Turbo'), 'krea2')
  assert.equal(fam('anima_look.safetensors', 'Flux.1 D'), null, 'a base we do not know is no family, whatever the name says')
  assert.equal(fam('x.safetensors', 'Qwen'), null, 'could be any older Qwen')
  assert.equal(fam('x.safetensors', 'ZImageTurbo'), null)
  assert.equal(fam('x.safetensors', 'Pony V7'), null)
  assert.equal(fam('x.safetensors', 'LTXV2', 'video'), null)
  assert.equal(fam('x.safetensors', 'MiniMax H3', 'image'), null, 'a picture file is not a video model')
})

test('a special kind is told apart inside its own family only', () => {
  const wan = 'Wan Video 2.2 I2V-A14B'
  assert.equal(fam('wan2.2_animate_14B_bf16.safetensors', wan, 'video'), 'wan-2.2-animate')
  assert.equal(fam('wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors', wan, 'video'), 'wan-2.2')
  assert.equal(fam('animated_look.safetensors', wan, 'video'), 'wan-2.2')
  assert.equal(fam('wan2.1_vace_14B_fp16.safetensors', '', 'video'), 'wan-2.1-vace')
  assert.equal(fam('wan2.1_14B_SCAIL_2_fp16.safetensors', '', 'video'), 'scail-2')
  assert.equal(fam('vdn-minimax-h3', 'MiniMax H3', 'video'), 'vdn-minimax-h3')
})

test('with no base the name must be clear', () => {
  assert.equal(fam('qwen_image_21_bf16.safetensors'), 'qwen-image')
  assert.equal(fam('qwen_image_fp8.safetensors'), 'qwen-image-1')
  assert.equal(fam('qwen_image_edit_2509_fp8.safetensors'), null)
  assert.equal(fam('minimax_h3_image_bf16.safetensors'), null)
  assert.equal(fam('animals.safetensors'), null)
  assert.equal(fam('illustrious_sdxl_mix.safetensors'), null, 'two families fit, so none is named')
  assert.equal(fam('sample_photo_mix.safetensors'), null)
  assert.equal(familyOf({ name: 'qwen_image_21_vae.safetensors', role: 'dependency' }), null)
})

test('"there is a newer one" is only said about the model itself, and never names that same file', () => {
  const newer = (name: string, extra = {}) => modelAge({ name, base: 'Illustrious', modelFamily: 'image', action: 'generate', ...extra }, NOW).newer
  assert.equal(newer('somebodysMix_v9.safetensors', { publishedAt: '2026-12-01' }), '', 'a mix from this month is not old')
  assert.equal(newer('somebodysMix_v9.safetensors'), '', 'an unknown date proves nothing')
  assert.equal(newer('Illustrious-XL-v2.0.safetensors'), '')
  assert.match(modelAge({ name: 'qwen_image_21_bf16.safetensors', modelFamily: 'image' }, NOW).newer, /Turbo/)
})

test('every picture and video file gets an age line, and nothing else does', () => {
  assert.ok(showsAge({ name: 'krea2_realism_v3.5_int8.safetensors', modelFamily: 'unknown', action: 'generate' }))
  assert.ok(showsAge({ name: 'sample_photo_z.safetensors', modelFamily: 'unknown', kind: 'Checkpoint / base model' }))
  for (const m of [{ role: 'dependency' }, { role: 'workflow' }, { modelFamily: 'language', kind: 'Checkpoint' }, { modelFamily: 'music', action: 'load' }, {}]) assert.equal(showsAge({ name: 'x', ...m }), false)
})

test('the age is worked out from today', () => {
  assert.equal(ago('2026-10-20', NOW), '2 months ago')
  assert.equal(ago('2026-10-28', NOW), '1 month ago')
  assert.equal(ago('2026-12-10', NOW), '2 weeks ago')
  assert.equal(ago('2026-12-26', NOW), 'this week')
  assert.equal(ago('2025-12-27', NOW), 'a year ago')
  assert.equal(ago('2024-09', NOW), 'over 2 years ago')
  assert.equal(ago('2026-10-20', Date.parse('2027-03-21T00:00:00Z')), '5 months ago')
})

test('the model itself, a version built on it, and no date at all', () => {
  const q = modelAge({ name: 'qwen_image_21_bf16.safetensors', modelFamily: 'image' }, NOW)
  assert.deepEqual([q.line, q.tag, q.ratedFor, q.checked], ['Came out Sep 2026, 3 months ago', 'One of the best now', '', 'Checked Dec 2026'])
  // A copy of the model itself put on Civitai later is not a newer model.
  const copy = modelAge({ name: 'krea2_turbo_fp8_scaled.safetensors', base: 'Krea 2 Turbo', publishedAt: '2026-11-01T00:00:00Z' }, NOW)
  assert.match(copy.line, /^Came out Jun 2026/)
  const own = modelAge({ name: 'sample_photo_sd15.safetensors', base: 'SD 1.5', kind: 'Checkpoint / base model', publishedAt: '2024-01-04T10:00:00Z' }, NOW)
  assert.deepEqual([own.dateOf, own.line, own.tag, own.ratedFor], ['this', 'Came out Jan 2024, over 2 years ago', 'Older', 'Stable Diffusion 1.5'])
  assert.match(own.howNew, /This version came out .* built on Stable Diffusion 1\.5, from Oct 2022/)
  const built = modelAge({ name: 'sample_mix.safetensors', base: 'Krea 2', kind: 'Checkpoint / base model' }, NOW)
  assert.deepEqual([built.dateOf, built.line], ['family', 'Built on Krea 2 (Jun 2026, 6 months ago)'])
  assert.match(built.howNew, /We don't know when this version came out/)
  const none = modelAge({ name: 'mystery.safetensors', kind: 'Model' }, NOW)
  assert.deepEqual([none.line, none.howNew, none.tag, none.checked], [NO_DATE, NO_DATE, '', ''])
  assert.equal(modelAge({ name: 'mystery.safetensors', publishedAt: '2031-01-01' }, NOW).line, NO_DATE, 'a day that has not come yet is no date')
})

test('an anime model is only rated for anime', () => {
  assert.equal(modelAge({ name: 'mine.safetensors', base: 'Illustrious', kind: 'Checkpoint' }, NOW).tag, 'Still good for anime')
})

test('an add-on gets no rating of its own, and says how its model does', () => {
  const a = modelAge({ name: 'sample_pov_minimaxh3.safetensors', base: 'MiniMax H3', kind: 'LoRA', action: 'lora-load', runsOn: H3 }, NOW)
  assert.deepEqual([a.tag, a.standing, a.line], ['', 'unknown', 'Made for MiniMax H3 (Aug 2026, 4 months ago)'])
  assert.match(a.howGood, /no rating of its own\. The model it runs on, MiniMax H3, is one of the best now\./)
})

test('the rating is for the model that really runs', () => {
  const scail = modelAge({ name: 'wan2.1_14B_SCAIL_2_fp16.safetensors', modelFamily: 'video', action: 'load', runsOn: { family: 'wan-2.1-vace', label: 'Wan 2.1 VACE' } }, NOW)
  assert.deepEqual([scail.tag, scail.ratedFor], ['Older', 'Wan 2.1 VACE'])
  assert.match(scail.line, /Jun 2026/)
  assert.equal(modelAge({ name: 'vdn-minimax-h3', base: 'MiniMax H3', action: 'load' }, NOW).tag, '')
  assert.equal(modelAge({ name: 'vdn-minimax-h3', base: 'MiniMax H3', action: 'load', runsOn: H3 }, NOW).ratedFor, 'MiniMax H3')
})

test('a rating older than six months is hidden; the age stays', () => {
  const later = Date.parse('2027-07-15T00:00:00Z')
  assert.equal(ratingIsFresh(Date.parse('2027-06-27T10:00:00Z')), true)
  assert.equal(ratingIsFresh(later), false)
  const q = modelAge({ name: 'qwen_image_21_bf16.safetensors' }, later)
  assert.deepEqual([q.tag, q.checked, q.newer, q.line], ['', '', '', 'Came out Sep 2026, 9 months ago'])
  assert.match(q.howGood, /over 6 months old/)
})

test('best first, then the model itself, then newest; the rest keeps its place', () => {
  const c = (name: string, base: string, kind = 'Checkpoint', publishedAt?: string) => ({ name, age: modelAge({ name, base, kind, publishedAt }, NOW) })
  const order = bestFirst([c('mystery', ''), c('old', 'SD 1.5'), c('mix', 'MiniMax H3', 'Checkpoint', '2026-12-01'), c('minimax_h3_ref2va.safetensors', 'MiniMax H3'), c('kreaA', 'Krea 2'), c('kreaB', 'Krea 2')])
  assert.deepEqual(order.map(x => x.name), ['minimax_h3_ref2va.safetensors', 'mix', 'kreaA', 'kreaB', 'old', 'mystery'])
  assert.deepEqual(bestFirst([c('a', 'SD 1.5', 'LoRA'), c('b', 'MiniMax H3', 'LoRA'), c('d', 'SD 1.5', 'LoRA', '2026-11-01')]).map(x => x.name), ['d', 'a', 'b'])
  const plain = [{ name: 'x' }, { name: 'y' }]
  assert.deepEqual(bestFirst(plain), plain)
})

test('both windows explain model and style, always on screen', () => {
  const read = (f: string) => readFileSync(new URL(`../src/figgsfield/ui/make/${f}`, import.meta.url), 'utf8')
  for (const f of ['ModelPicker.tsx', 'StylePicker.tsx']) assert.match(read(f), /<ModelExplainer kind=/, f)
  assert.doesNotMatch(read('ModelPicker.tsx'), />Trigger|"Base model"[^,]*badge/)
})
