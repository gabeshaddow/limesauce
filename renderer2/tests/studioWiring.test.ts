// Studio: the prompt list, Save prompt and the Send to menu. What using a prompt changes is run for real;
// the rest checks the page is wired to the shared parts and starts nothing by itself.
// Run: node --test tests/studioWiring.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { studioPlan } from '../src/lib/promptLibrary.ts'
import { destsFor } from '../src/lib/sendTo.ts'

const src = (rel: string) => fs.readFileSync(new URL('../src/' + rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const studio = (f: string) => src('figgsfield/ui/' + f)

const dials = { aspectRatio: { type: 'enum', values: ['1:1', '16:9'] }, steps: { type: 'range', min: 1, max: 40 }, cfg: { type: 'range', min: 0, max: 10 } }
const MODELS = [
  { id: 'a', label: 'Model A', surface: 'image' as const, settings: dials },
  { id: 'b', label: 'Model B', surface: 'image' as const, settings: dials },
  { id: 'v', label: 'Model V', surface: 'video' as const, settings: { aspectRatio: { type: 'enum', values: ['16:9'] }, duration: { type: 'range', min: 3, max: 8 } } },
]
const settings = { aspectRatio: '16:9', steps: 30, cfg: 4, unknown: 1 }

test('a prompt picks its saved model and the settings that model takes', () => {
  const p = studioPlan({ kind: 'image', model: { id: 'b', name: 'Model B' }, settings }, MODELS, 'a')
  assert.equal(p.model?.id, 'b'); assert.equal(p.note, '')
  assert.deepEqual(p.settings, { aspectRatio: '16:9', steps: 30, cfg: 4 })
  assert.equal(studioPlan({ kind: 'image', model: { id: '', name: 'Model B' } }, MODELS, 'a').model?.id, 'b', 'an imported prompt can know only the name')
})

test('a saved model that is missing: one plain line, the current model stays, and its own steps are left alone', () => {
  const p = studioPlan({ kind: 'image', model: { id: 'gone', name: 'Old Flux' }, settings }, MODELS, 'b')
  assert.equal(p.model?.id, 'b')
  assert.deepEqual(p.settings, { aspectRatio: '16:9' })
  assert.equal(p.note, 'Old Flux is not on this PC or not ready, so your current model stays.')
})

test('a prompt of the other kind: the current model cannot stay, so the line names the one that is picked', () => {
  const gone = studioPlan({ kind: 'video', model: { id: 'gone', name: 'Old Wan' }, settings: { duration: 20 } }, MODELS, 'a')
  assert.equal(gone.model?.id, 'v'); assert.deepEqual(gone.settings, {}, 'a length the model cannot make is left out')
  assert.match(gone.note, /Model V is picked\. Model V cannot make 20 seconds, so the length was not changed\.$/)
  assert.deepEqual(studioPlan({ kind: 'video', settings: { duration: 5 } }, MODELS, 'a'), { model: MODELS[2], settings: { duration: 5 }, negative: '', note: '' })
  const none = studioPlan({ kind: 'video' }, MODELS.slice(0, 2), 'a')
  assert.equal(none.model, null); assert.match(none.note, /no video model .* not filled in/)
})

test('using a prompt never starts a run, and the button opens the list even with an empty prompt box', () => {
  const app = studio('StudioPage.tsx')
  const use = app.slice(app.indexOf('const usePrompt ='), app.indexOf('const openPrompts ='))
  assert.match(use, /studioPlan\(picked, /)
  assert.doesNotMatch(use, /generate\(|startRun|onGenerate/)
  assert.match(app, /<PromptPicker kind=\{kind\} open=\{promptsOpen\} onClose=\{closePrompts\} onUse=\{usePrompt\} \/>/)
  const composer = studio('make/MakeBar.tsx')
  const at = composer.indexOf('data-studio-prompts')
  const button = composer.slice(composer.lastIndexOf('<button', at), composer.indexOf('</button>', at))
  assert.match(button, /onPrompts\(\)/); assert.match(button, />Prompts</); assert.doesNotMatch(button, /disabled/)
})

test('Viewer, tiles and Remove text offer the shared Send to menu; Upscale stays one click and closes the viewer', () => {
  const viewer = studio('results/RunViewer.tsx')
  assert.match(viewer, /savePromptFromRun\(row\)/)
  assert.match(viewer, /<SendTo key=\{row\.id\} className=\{buttonClass\("small"\)\} item=\{file\} \/>/)
  assert.match(viewer, /sendMedia\("upscale", file\)[\s\S]{0,160}if \(r\.ok\) leave\(onClose\)/)
  assert.match(studio('results/RunTile.tsx'), /\{url && \(?\s*<SendTo\s+iconOnly/)
  assert.match(studio('results/RemoveText.tsx'), /<SendTo className=\{buttonClass\("small"\)\} item=\{\{ type: 'image', file: result\.out/)
  const url = 'http://127.0.0.1:8188/view?filename=a.png&type=output'
  assert.ok(destsFor({ type: 'image', url }).some(d => d.id === 'upscale'))
})

test('a starter keeps to the kind of model it is written for, or says that none is ready', () => {
  const H3 = { ...MODELS[2], id: 'h', label: 'MiniMax H3' }, WAN = { ...MODELS[2], id: 'w', label: 'Wan 2.2' }
  const p = { kind: 'video' as const, model: { id: '', name: 'MiniMax H3' }, settings: { duration: 5 } }
  assert.deepEqual([studioPlan(p, [WAN, H3], 'w').model?.id, studioPlan(p, [WAN, H3], 'w').note], ['h', ''])
  const other = { ...H3, id: 'h2', label: 'My H3 model' }
  assert.equal(studioPlan(p, [H3, other], 'h2').model?.id, 'h2', 'a picked model of that kind stays')
  const tuned = { ...H3, id: 'e', label: 'MiniMax H3 · Someone\'s mix', roles: {} }, frames = { ...H3, id: 'f', label: 'MiniMax H3 · FL2VA', roles: { end: 1 } }, fast = { ...frames, id: 'o', label: 'OpenVDN / MiniMax H3' }
  assert.deepEqual([[tuned, frames, fast], [tuned, frames], [tuned]].map(l => studioPlan(p, l, '').model?.id), ['o', 'f', 'e'], 'the maker\'s own model first')
  const none = studioPlan(p, [WAN], 'w')
  assert.equal(none.model?.id, 'w'); assert.match(none.note, /written for MiniMax H3, which is not on this PC or not ready, so your current model stays/)
})

test('Avoid words go along where the model takes them, and otherwise it says so', () => {
  const fast = { ...MODELS[1], preset: { negative: null } }
  assert.deepEqual([studioPlan({ kind: 'image', negative: ' blur ' }, MODELS, 'a').negative, studioPlan({ kind: 'image', negative: ' blur ' }, MODELS, 'a').note], ['blur', ''])
  for (const [kind, list, id] of [['image', [fast], 'b'], ['video', MODELS, 'v']] as const) {
    const r = studioPlan({ kind, negative: 'blur' }, list, id)
    assert.equal(r.negative, ''); assert.match(r.note, /does not take Avoid words/)
  }
})

test('a run you cancelled yourself is not shown as a failure', () => {
  const runs = studio('usePageRuns.ts')
  assert.match(runs, /const failed = records\.find\(\(r\) => r\.status === "failed" && r\.error !== CANCELLED\)/)
  assert.match(runs, /if \(page\.asked\.has\(runId\) && failed\)/, 'and never for a run an earlier session left open')
  assert.match(src('figgsfield/core/runRows.ts'), /CANCELLED = "Cancelled\."/)
  const tile = studio('results/RunTile.tsx')
  assert.match(tile, /cancelled = row\.error === CANCELLED/)
  assert.match(tile, /\{cancelled \? "Cancelled" : `\$\{row\.modelLabel\} could not finish this one`\}/)
  assert.match(tile, /\{!cancelled && row\.error && <p className="fg-fail-why"/)
})
