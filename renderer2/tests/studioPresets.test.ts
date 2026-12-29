// Effects tab helpers (Phase 5B).
// Run: node --test tests/studioPresets.test.ts (node strips types natively)
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'

import { blockedLabel, canUse, chosenFile, dataUrlToPayload, draftFromCreate, formInputs, groupPresets, lookInstruction, missingInputs, studioPictures } from '../src/lib/studioPresets.ts'
import type { StudioHistoryRecord, StudioModelCardRaw, StudioPreset } from '../src/lib/api.ts'

function preset(p: Partial<StudioPreset> & { id: string }): StudioPreset {
  return { name: p.id, category: 'Make video', description: 'd', engine: 'h3', model: 'm.safetensors', inputs: ['prompt'], settings: {}, status: 'live', modelId: 'abc', examplePath: null, exampleKind: null, exampleUrl: null, ...p }
}

test('canUse and blockedLabel: live needs a resolved id; blocked says why', () => {
  assert.equal(canUse(preset({ id: 'a' })), true)
  assert.equal(blockedLabel(preset({ id: 'a' })), null)
  assert.equal(canUse(preset({ id: 'b', modelId: undefined })), false)
  assert.equal(blockedLabel(preset({ id: 'c', status: 'blocked', modelId: undefined, needs: 'a realism model' })), 'Needs a realism model')
  assert.equal(blockedLabel(preset({ id: 'd', status: 'blocked', modelId: undefined, runsFrom: 'NEXORA', needs: 'x' })), 'Runs from NEXORA')
})

test('missingInputs and formInputs: only the needed uploads, prompt always editable', () => {
  const swap = preset({ id: 's', inputs: ['video', 'image'], optional: ['prompt'] })
  assert.deepEqual(missingInputs(swap, {}), ['video', 'image'])
  assert.deepEqual(missingInputs(swap, { video: true, image: true, prompt: '' }), [])
  assert.deepEqual(formInputs(swap), [{ input: 'video', required: true }, { input: 'image', required: true }, { input: 'prompt', required: false }])
  const pov = preset({ id: 'p', inputs: ['prompt'], optional: ['image'] })
  assert.deepEqual(missingInputs(pov, { prompt: '  ' }), ['prompt'])
  assert.deepEqual(formInputs(pov), [{ input: 'image', required: false }, { input: 'prompt', required: true }])
})

test('groupPresets keeps file order and puts My presets last', () => {
  const g = groupPresets([
    preset({ id: 'u', user: true, category: 'whatever' }),
    preset({ id: 'a', category: 'Swap and replace' }),
    preset({ id: 'b', category: 'Make video' }),
    preset({ id: 'c', category: 'Swap and replace' }),
  ])
  assert.deepEqual(g.map(x => x.category), ['Swap and replace', 'Make video', 'My presets'])
  assert.deepEqual(g[0].presets.map(p => p.id), ['a', 'c'])
})

test('draftFromCreate maps card inputs and keeps only aspect/duration', () => {
  const raw: StudioModelCardRaw = { id: 'x', name: 'sample_pov_minimaxh3.safetensors', title: 'Sample POV', kind: 'LoRA', base: 'MiniMax H3', compatible: true, engine: 'h3', action: 'lora-load', usageHint: '', notes: '', civitaiSummary: '', tags: [], triggers: ['smpov'], example: null }
  const d = draftFromCreate({ name: ' Night walk ', raw, prompt: 'smpov walk', settings: { aspectRatio: '9:16', duration: 10, batch: 3 } })
  assert.equal(d.name, 'Night walk')
  assert.equal(d.engine, 'h3')
  assert.equal(d.model, 'sample_pov_minimaxh3.safetensors')
  assert.deepEqual(d.inputs, ['prompt'])
  assert.deepEqual(d.optional.sort(), ['image', 'video'])
  assert.deepEqual(d.settings, { aspectRatio: '9:16', duration: 10 })
  const swap = draftFromCreate({ name: 'w', raw: { ...raw, name: 'wan2.2_animate_14B_bf16.safetensors', engine: 'wan22-animate', action: 'load' }, prompt: '', settings: {} })
  assert.deepEqual(swap.inputs.sort(), ['image', 'video'])
})

test('dataUrlToPayload strips the header and picks an extension', () => {
  assert.deepEqual(Object.keys(dataUrlToPayload('data:image/png;base64,QUJD', 'a.png')!), ['name', 'dataBase64'])
  assert.equal(dataUrlToPayload('data:video/mp4;base64,QUJD', 'a.mp4')!.dataBase64, 'QUJD')
  assert.match(dataUrlToPayload('data:video/mp4;base64,QUJD', 'a.mp4')!.name, /\.mp4$/)
  assert.equal(dataUrlToPayload('nope', 'a'), null)
})

test('lookInstruction: as written on its own, a title that cannot break the quotes, extra words last', () => {
  const p = preset({ id: 'l', look: true, instruction: 'A poster with "THE LAST LIGHT" on it. Keep the face.', titleText: 'THE LAST LIGHT' })
  assert.equal(lookInstruction(p), p.instruction)
  assert.equal(lookInstruction(p, { title: '  ', add: ' ' }), p.instruction)
  assert.equal(lookInstruction(p, { title: ' My "big"\n $& day ', add: ' Add rain. ' }), 'A poster with "My \'big\' $& day" on it. Keep the face. Add rain.')
  assert.equal(lookInstruction({ ...p, titleText: undefined }, { title: 'X' }), p.instruction)
})

test('chosenFile stops on an empty or unreadable file', async () => {
  const f = { name: 'me.png' }
  assert.equal((await chosenFile(f, async () => 'data:image/png;base64,QUJD')).dataBase64, 'QUJD')
  for (const read of [async () => 'data:', async () => 'data:image/png;base64,', async () => '', async () => { throw new Error('gone') }]) {
    await assert.rejects(chosenFile(f, read), /"me.png" is empty or could not be read, so nothing was made/)
  }
})

test('studioPictures: finished pictures only, with the id the Studio grid uses', () => {
  const row = (r: object) => ({ id: 'p1', ts: 1, modelId: 'q', modelName: 'q', prompt: 'A fox', usedImage: false, status: 'success', source: 'engine', media: [{ url: 'http://127.0.0.1:1/a.png', type: 'image', filename: 'a.png' }], ...r }) as StudioHistoryRecord
  const got = studioPictures([row({ jobId: 'local-a' }), row({ uiId: 'local-b#0' }), row({}), row({ status: 'error' }), row({ media: [] }),
    row({ media: [{ url: 'x', type: 'image', filename: 'v.mp4' }] }), row({ media: [{ url: 'x', type: 'image', filename: '', missing: true }] })])
  assert.deepEqual(got.map(g => g.of), ['local-a#0', 'local-b#0', 'p1#0'])
  assert.equal(studioPictures([row({}), row({})], 1).length, 1)
})

test('the Effects form reads files through chosenFile and offers Send to on the result', () => {
  const view = fs.readFileSync(new URL('../src/views/StudioEffects.tsx', import.meta.url), 'utf8')
  assert.ok(!view.includes('dataUrlToPayload'))
  assert.equal(view.split('await chosenFile(').length, 3)
  assert.ok(view.includes("<SendTo item={{ url: result.media[0].url, title: result.media[0].filename, origin: 'Figgsfield' }} />"))
  assert.ok(view.includes('Takes about 10 to 20 seconds once the model is loaded. The first one takes longer.'))
})

test('Effects: Cancel while the chosen file is still being read means nothing is sent; after that it goes to the engine', async () => {
  const { transform } = await import('esbuild')
  const view = fs.readFileSync(new URL('../src/views/StudioEffects.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const from = view.indexOf('  const cancel = async'), to = view.indexOf('\n  return (', from)
  assert.ok(from > 0 && to > from)
  // The form's own two functions, run with stand-ins for the page state around them.
  const { code } = await transform(view.slice(from, to) + '\nexport { cancel, submit }', { loader: 'tsx', format: 'cjs' })
  const run = async (cancelWhile: 'reading' | 'sent') => {
    const said: unknown[] = [], calls: string[] = []; let form: any
    const page: Record<string, unknown> = {
      jobRef: { current: null }, stageRef: { current: '' }, cancelling: false, prompt: '', title: '', files: { video: { name: 'a.mp4' } }, fromStudio: null,
      preset: preset({ id: 's', inputs: ['video'] }), formInputs, missingInputs, newStudioJobId: () => 'effect-1', cancelMessage: () => 'could not cancel', readAsDataUrl: null, lookInstruction,
      setBusy() {}, setResult() {}, setCancelling() {}, setError: (e: unknown) => said.push(e),
      chosenFile: async () => { if (cancelWhile === 'reading') await form.cancel(); return { name: 'a.mp4', dataBase64: 'AA' } },
      cc: () => ({
        studioCancel: async (id: string) => { calls.push('cancel ' + id); return { ok: true } },
        studioGenerate: async (p: { jobId: string }) => { calls.push('generate ' + p.jobId); if (cancelWhile === 'sent') await form.cancel(); return { ok: false, cancelled: true, error: 'Cancelled.' } },
      }),
    }
    const mod = { exports: {} as any }
    new Function('module', 'exports', ...Object.keys(page), code)(mod, mod.exports, ...Object.values(page))
    form = mod.exports
    await form.submit()
    return { calls, last: said.at(-1) }
  }
  assert.deepEqual(await run('reading'), { calls: [], last: 'Cancelled. Nothing was made.' })
  assert.deepEqual(await run('sent'), { calls: ['generate effect-1', 'cancel effect-1'], last: 'Cancelled. Nothing was made.' })
})
