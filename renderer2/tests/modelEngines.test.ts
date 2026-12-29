import { homedir } from 'node:os'
// Engine grouping on the Models page: parts of one engine are one card.
// A short sample: engine files under the names their makers publish, and made-up add-ons. Nobody's installed list.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { groupEngines, engineFor, engineSentence, foundBy, MODEL_ENGINES } from '../src/lib/modelEngines.ts'

const NAMES: string[] = [
  'wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors',
  'wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors',
  'wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors',
  'wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors',
  'wan2.2_animate_14B_bf16.safetensors',
  'wan2.2_animate_14B_relight_lora_bf16.safetensors',
  'wan2.1_vace_14B_fp16.safetensors',
  'wan2.1_14B_SCAIL_2_fp16.safetensors',
  'minimax_h3_ref2va_pruned_int8_convrot.safetensors',
  'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
  'minimax_h3_video_vae_fp16.safetensors',
  'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
  'ltx-2.5-video-vae-conv-bf16.safetensors',
  'Sample Portrait Krea-2.safetensors',
  'Sample_Toon-ANIMA-v1.safetensors',
  'sample_letters_qwen21.safetensors',
  'qwen_image_vae.safetensors',
  'seedvr2_ema_7b_fp16.safetensors',
  'yue2_3b_int8_convrot.safetensors',
  'qwen3vl_4b_fp8_scaled.safetensors',
  'sam3.1_multiplex_fp16.safetensors',
  'umt5_xxl_fp8_e4m3fn_scaled.safetensors',
  'taesd_decoder.safetensors',
  'wan_2.1_vae.safetensors',
]
const files = NAMES.map((name, i) => ({ id: 'f' + i, name, bytes: 1, compatible: true }))

test('every sample file belongs to an engine, and one nobody knows stays loose', () => {
  const { loose } = groupEngines([...files, { id: 'x', name: 'something_else_v1.safetensors', bytes: 1 }], {})
  assert.deepEqual(loose.map(f => f.name), ['something_else_v1.safetensors'])
})

test('every name rule leads to its own engine, whatever stands around it and in any case', () => {
  for (const e of MODEL_ENGINES) for (const p of e.parts) assert.equal(engineFor(('My ' + p).toUpperCase() + (p.includes('.safetensors') ? '' : '_v1.gguf'))?.id, e.id, p)
})

test('Wan 2.2 image to video = high + low noise models + both lightx2v 4-step LoRAs, one card', () => {
  const card = groupEngines(files, {}).cards.find(c => c.engine.id === 'wan22-i2v')!
  assert.deepEqual(card.files.map(f => f.name).sort(), ['wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors', 'wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors', 'wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors', 'wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors'])
  assert.equal(engineSentence(card.engine), 'Turns a photo into a short moving clip. Used by Figgsfield.')
})

test('Wan 2.2 Animate = animate model + relight LoRA', () => {
  const card = groupEngines(files, {}).cards.find(c => c.engine.id === 'wan22-animate')!
  assert.deepEqual(card.files.map(f => f.name).sort(), ['wan2.2_animate_14B_bf16.safetensors', 'wan2.2_animate_14B_relight_lora_bf16.safetensors'])
})

test('anime LoRAs do not swallow Wan Animate; Krea and Anima split correctly', () => {
  assert.equal(engineFor('wan2.2_animate_14B_bf16.safetensors')?.id, 'wan22-animate')
  assert.equal(engineFor('Sample_Toon-ANIMA-v1.safetensors')?.id, 'anima')
  assert.equal(engineFor('Sample Portrait Krea-2.safetensors')?.id, 'krea2')
  assert.equal(engineFor('qwen3vl_4b_fp8_scaled.safetensors')?.id, 'vision')
  assert.equal(engineFor('qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors')?.id, 'h3')
})

test('the Qwen-Image 2.1 weights that make and change pictures are on its card', () => {
  assert.equal(engineFor('qwen_image_21_bf16.safetensors')?.id, 'qwen-image')
  assert.equal(engineFor('qwen_image_2.1_vae_bf16.safetensors')?.id, 'qwen-image')
})

test('fewer cards than files, every card has one plain sentence and no jargon wall', () => {
  const { cards } = groupEngines(files, {})
  assert.ok(cards.length <= MODEL_ENGINES.length && cards.length < files.length, `${cards.length} cards for ${files.length} files`)
  for (const e of MODEL_ENGINES) {
    assert.ok(e.makes.length < 140, e.id)
    assert.ok(!/—/.test(e.makes + e.label), 'no em dashes: ' + e.id)
  }
})

test('example slot only accepts local file URLs (never a vendor page example)', () => {
  const ex = { 'wan22-i2v': { url: 'file:///C:/x.mp4', type: 'video' as const }, yue2: { url: 'https://huggingface.co/x.png', type: 'image' as const } }
  const { cards } = groupEngines(files, ex)
  assert.equal(cards.find(c => c.engine.id === 'wan22-i2v')!.example?.url, 'file:///C:/x.mp4')
  assert.equal(cards.find(c => c.engine.id === 'yue2')!.example, null)
})

// Real examples.
import { parseExamples, mergeExamples, ENGINE_EXAMPLES, ENGINE_NOTES } from '../src/lib/engineExamples.ts'
import raw from '../../config/model-examples.json' with { type: 'json' }
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const localUrl = (u: string) => u.replace('{MODELS_ROOT}', homedir().split('\\').join('/') + '/models').replace('{HOME}', homedir().split('\\').join('/'))
test('config/model-examples.json holds only creator samples and honest notes, no personal renders', () => {
  const entries = (raw as { examples: Record<string, { source: string; url?: string; note?: string }> }).examples
  for (const [id, x] of Object.entries(entries)) {
    assert.ok(['creator', 'pending', 'none'].includes(x.source), id + ' is ' + x.source)
    if (x.source === 'creator') { assert.match(String(x.url), /^file:\/\/\//, id); assert.ok(ENGINE_EXAMPLES[id], 'parsed ' + id) }
    else { assert.ok(x.note && x.note.length < 160 && !/\u2014/.test(x.note), 'plain note ' + id); assert.equal(ENGINE_NOTES[id]?.kind, x.source) }
  }
})

const packModel = (process.env.APPDATA || '').replace(/\\/g, '/') + '/CommandCenter/personal/' + 'model-examples.json'
test('with the personal pack, every engine has media from this PC or a creator, or a note', { skip: !existsSync(packModel) && 'no personal pack here' }, () => {
  const pack = JSON.parse(readFileSync(packModel, 'utf8')).examples || {}
  const { examples, notes, urls } = mergeExamples(pack)
  for (const e of MODEL_ENGINES) {
    assert.ok(examples[e.id] || notes[e.id], 'nothing for ' + e.id)
    const x = examples[e.id]
    if (x && process.platform === 'win32' && existsSync('D:/ComfyUI_windows_portable')) assert.ok(existsSync(fileURLToPath(localUrl(String(x.url)))), 'file missing for ' + e.id)
  }
  assert.equal(urls.length, Object.keys(examples).length)
  assert.equal(mergeExamples({ krea2: { source: 'own', type: 'image', url: 'file:///C:/mine.png' } }).examples.krea2.source, 'own', 'the pack wins per engine')
})

test('parseExamples keeps labelled media and notes, drops malformed or vendor entries in the slot', () => {
  const { examples, notes } = parseExamples({
    a: { source: 'creator', type: 'image', url: 'file:///C:/c.jpg', prompt: 'p' },
    b: { source: 'own', type: 'gif', url: 'file:///C:/x.gif' },
    c: { source: 'none', note: 'Part of X, no output on its own.' },
    d: { source: 'pending' },
    v: { source: 'own', type: 'video', url: 'https://example.com/x.mp4' },
  })
  assert.deepEqual(Object.keys(examples).sort(), ['a', 'v'])
  assert.equal(examples.a.source, 'creator')
  assert.deepEqual(notes, { c: { kind: 'none', text: 'Part of X, no output on its own.' } })
  const { cards } = groupEngines(files, { yue2: examples.v }, { helpers: { kind: 'none', text: 'n' } })
  assert.equal(cards.find(c => c.engine.id === 'yue2')!.example, null)
  assert.equal(cards.find(c => c.engine.id === 'helpers')!.note?.text, 'n')
})

test('search finds a file by what its engine makes, also when the file name tells nothing', () => {
  const row = { name: 'sample_x9.safetensors', own: { engine: 'wan22-animate' } }, e = engineFor(row)
  assert.equal(e?.id, 'wan22-animate'); assert.equal(engineFor(row.name)?.id === e?.id, false)
  assert.ok(foundBy(row, e!.makes.slice(0, 20))); assert.ok(foundBy(row, 'SAMPLE_X9')); assert.ok(foundBy(row, ' ')); assert.ok(!foundBy(row, 'zebra'))
})
