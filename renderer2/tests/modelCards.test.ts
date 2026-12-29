// Visual model picker derivation (Phase 5B).
// Run: node --test tests/modelCards.test.ts (node strips types natively)
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { deriveModelCard, groupBlocks, groupCards, matchesQuery, runsOnLine, sectionFor, describeCard, makesLine, previewCredit, previewFor } from '../src/lib/modelCards.ts'
import type { StudioModelCardRaw } from '../src/lib/api.ts'

function raw(p: Partial<StudioModelCardRaw> & { name: string }): StudioModelCardRaw {
  return { id: p.name, title: p.name, kind: 'LoRA', base: 'MiniMax H3', compatible: true, engine: 'h3', action: 'lora-load', usageHint: '', notes: '', civitaiSummary: '', tags: [], triggers: [], example: null, ...p }
}

test('sections: swap, motion, style, make video, make image', () => {
  const photo = deriveModelCard(raw({ name: 'wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors', engine: 'wan22-i2v', action: 'load' }))
  assert.deepEqual([photo.section, photo.give], ['Make video', 'start image + prompt (optional: end image)'])
  assert.equal(sectionFor(raw({ name: 'h3_character_swap_pro4500_1000.safetensors' })), 'Swap and replace')
  assert.equal(sectionFor(raw({ name: 'sample_faceswap_minimaxh3.safetensors' })), 'Swap and replace')
  assert.equal(sectionFor(raw({ name: 'wan2.2_animate_14B_bf16.safetensors', engine: 'wan22-animate', action: 'load' })), 'Swap and replace')
  assert.equal(sectionFor(raw({ name: 'sample_pov_minimaxh3.safetensors' })), 'Motion and camera add-ons')
  assert.equal(sectionFor(raw({ name: 'sample_motion_repair_minimaxh3.safetensors' })), 'Motion and camera add-ons')
  assert.equal(sectionFor(raw({ name: 'sample_retro_minimaxh3.safetensors' })), 'Style add-ons')
  assert.equal(sectionFor(raw({ name: 'sample_big_minimaxh3_int8.safetensors', action: 'load' })), 'Make video')
  assert.equal(sectionFor(raw({ name: 'sample_realistic.safetensors', engine: 'image', action: 'generate' })), 'Make image')
  assert.equal(sectionFor(raw({ name: 'sample_drama_krea2.safetensors', engine: 'image', action: 'lora' })), 'Style add-ons')
})

test('add-ons get a specific one-liner, not the generic video subtitle', () => {
  const c = deriveModelCard(raw({ name: 'sample_faceswap_minimaxh3.safetensors', triggers: ['Faceswap'] }))
  assert.match(c.description, /^Replaces a person in a video/)
  assert.doesNotMatch(c.description, /Video from a prompt, frames, references or clips/)
  assert.equal(c.badge, 'Add-on')
  assert.deepEqual(c.inputs.filter(i => i.required).map(i => i.name), ['source video', 'reference image', 'prompt'])
  const smpov = deriveModelCard(raw({ name: 'sample_pov_minimaxh3.safetensors', usageHint: "Include 'smpov' in your prompt.", triggers: ['smpov'], baseCkpt: 'sample_full_minimaxh3.safetensors' }))
  assert.match(smpov.description, /^Motion add-on for MiniMax H3/)
  const own = deriveModelCard(raw({ name: 'sample_pov_minimaxh3.safetensors', own: { label: 'Sample camera', line: 'Shoots from the viewer\'s own eyes.', section: 'Style add-ons' } }))
  assert.deepEqual([own.description, own.section], ['Shoots from the viewer\'s own eyes.', 'Style add-ons'], 'the words in the personal file win')
  assert.ok(smpov.tips.includes("Include 'smpov' in your prompt."))
  assert.ok(!smpov.tips.some(t => /sample_full/.test(t)), 'a video add-on does not run on the model it was matched with')
  const style = deriveModelCard(raw({ name: 'sample_retro_minimaxh3.safetensors', runsOn: { family: 'minimax-h3', label: 'MiniMax H3' } }))
  assert.deepEqual([style.badge, style.technical, style.addOn, runsOnLine(style.runsOn!, true)], ['Add-on', 'LoRA', true, 'Runs on MiniMax H3'])
  assert.match(runsOnLine({ family: 'wan-2.1-vace', label: 'Wan 2.1 VACE', notLoaded: true }, true), /not used yet/)
})

test('description falls back: notes, then a clean author summary, never chatter', () => {
  const s = 'Style add-ons'
  assert.equal(describeCard(raw({ name: 'x1.safetensors', notes: 'Soft painterly look. Trained long.' }), s), 'Soft painterly look.')
  assert.equal(describeCard(raw({ name: 'x2.safetensors', civitaiSummary: 'A Lora designed to show consistent garden gnomes in images.' }), s), 'A Lora designed to show consistent garden gnomes in images.')
  const junk = describeCard(raw({ name: 'x3.safetensors', civitaiSummary: 'Follow me on X/Twitter for exclusive content: https://x.com/me' }), s)
  assert.match(junk, /^Style add-on for MiniMax H3\./)
  assert.match(describeCard(raw({ name: 'x4.safetensors', civitaiSummary: '架空の女子アナです。サンプル動画のLoRA強度は1.0です。' }), s), /^Style add-on/)
})

test('preview: catalog image first, then newest real output, else null (never invented)', () => {
  assert.deepEqual(previewFor(raw({ name: 'a', previewUrl: 'http://x/a.png', previewType: 'image' })), { url: 'http://x/a.png', type: 'image', source: 'catalog' })
  const ex = { ts: 1, filename: 'Studio_1.mp4', type: 'video' as const, prompt: '', url: 'http://x/o.mp4' }
  assert.deepEqual(previewFor(raw({ name: 'b', example: ex })), { url: 'http://x/o.mp4', type: 'video', source: 'output' })
  assert.equal(previewFor(raw({ name: 'c', previewType: 'audio', previewUrl: 'http://x/a.mp3' })), null)
  assert.equal(previewFor(raw({ name: 'd' })), null)
})

test('image models: give/get and inputs', () => {
  const c = deriveModelCard(raw({ name: 'sample_realistic_sd15.safetensors', engine: 'image', action: 'generate', kind: 'Checkpoint / base model', base: 'SD 1.5' }))
  assert.deepEqual([c.badge, c.technical, c.addOn], ['Model', 'Base model', false])
  assert.equal(c.get, 'A still image (PNG)')
  assert.equal(c.give, 'prompt (optional: reference image)')
  assert.match(c.description, /still images/)
})

test('grouping keeps fixed section order; search covers title, description and tags', () => {
  const cards = [
    deriveModelCard(raw({ name: 'sample_retro_minimaxh3.safetensors', tags: ['retro'] })),
    deriveModelCard(raw({ name: 'sample_big_minimaxh3_int8.safetensors', action: 'load' })),
    deriveModelCard(raw({ name: 'h3_character_swap_pro4500_1000.safetensors' })),
  ]
  assert.deepEqual(groupCards(cards).map(g => g.section), ['Make video', 'Swap and replace', 'Style add-ons'])
  assert.deepEqual(groupBlocks(cards).map(b => [b.addOns, b.count, b.groups.map(g => g.section)]), [[false, 1, ['Make video']], [true, 2, ['Swap and replace', 'Style add-ons']]])
  assert.ok(matchesQuery(cards[0], 'lora'), 'the technical word still finds it')
  assert.ok(matchesQuery(cards[0], 'retro'))
  assert.ok(matchesQuery(cards[0], 'changes the look'))
  assert.ok(matchesQuery(cards[2], 'swap person'))
  assert.ok(!matchesQuery(cards[1], 'swap'))
  assert.ok(matchesQuery(cards[1], ''))
})

test('a picture says whose it is; only one with Civitai provenance is called the creator\'s', () => {
  const p = (attribution?: string, source: 'catalog' | 'output' = 'catalog') => ({ url: 'http://x/a.png', type: 'image' as const, source, attribution })
  assert.equal(previewCredit({ preview: null }), null)
  assert.equal(previewCredit({ preview: p(undefined, 'output') })?.from, 'own')
  assert.equal(previewCredit({ preview: p('Your render with this model') })?.from, 'own')
  assert.equal(previewCredit({ preview: p('Hugging Face model card image') })?.from, 'page')
  assert.equal(previewCredit({ preview: p('Civitai official model gallery'), previewProvenance: { sourceUrl: 'javascript:alert(1)' } as never })?.url, undefined)
})

test('a held back picture leaves the slot empty; a missing one may show your own result', () => {
  const example = { url: 'http://x/o.png', type: 'image' as const } as StudioModelCardRaw['example']
  assert.equal(previewFor(raw({ name: 'a', example, previewSource: 'Creator preview adult-only: over the setting' })), null)
  assert.equal(previewFor(raw({ name: 'a', example, previewSource: 'Creator preview unavailable: exact hash not checked' }))?.source, 'output')
})

test('a tile with no picture says what the model makes', () => {
  assert.equal(makesLine({ section: 'Make image', get: '' }), 'Makes pictures')
  assert.equal(makesLine({ section: 'Swap and replace', get: '' }), 'Swaps the person in a video')
})

test('the picker never crops a picture', async () => {
  const { readFileSync } = await import('node:fs')
  const css = readFileSync(new URL('../src/figgsfield/ui/make/pickers.css', import.meta.url), 'utf8')
  assert.match(css, /\.fg-mp-media \{\s*object-fit: contain;/)
})
