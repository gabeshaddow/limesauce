// Figgsfield, the page itself: what it says, which tiles are picked, who gets Escape, what a Remix may pin, and the
// start words that go with a model. Run: node --test tests/figgsfieldShell.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import path from 'node:path'
import { build } from 'esbuild'

const ui = path.join(import.meta.dirname, '../src/figgsfield/ui')
const saved = new Map<string, string>()
Object.assign(globalThis, {
  window: Object.assign(new EventTarget(), { cc: {} }),
  localStorage: { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v), removeItem: (k: string) => void saved.delete(k) },
})
const out = await build({
  stdin: { contents: `export { failureLine, unsavedLine } from './usePageRuns'; export { pickAfter } from './usePicks'; export { escapeTurn } from './popover'; export { remixEngine } from './useHandoffs'; export { swapStartWords } from './useModelStart'; export { viewAfter } from './ViewBar'; export { missingWords } from './NoModels'; export { removedWords } from './UndoBar'; export { usePictureWords, useVideoWords } from '../core/choices'`, resolveDir: ui, loader: 'ts' },
  bundle: true, write: false, format: 'esm', platform: 'browser', absWorkingDir: path.join(ui, '../../..'), jsx: 'automatic', logLevel: 'silent', loader: { '.css': 'empty' },
})
const m: any = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0]!.text).toString('base64'))

test('a failed run says what happened and what to do, once', () => {
  assert.equal(m.failureLine('Out of memory.'), 'Nothing was made. Out of memory. Change the prompt or the settings and try again.')
  assert.equal(m.failureLine('ComfyUI is off. Start it and try again.'), 'ComfyUI is off. Start it and try again.')
  assert.equal(m.failureLine('The attached picture is gone'), 'The attached picture is gone')
})

test('files that could not be saved: one, all, some', () => {
  assert.equal(m.unsavedLine(0, 3), '')
  assert.match(m.unsavedLine(1, 1), /^This file could not/); assert.match(m.unsavedLine(3, 3), /^None of these/); assert.match(m.unsavedLine(2, 5), /^2 of 5 files/)
})

test('a press picks or drops one tile, Shift only adds, from the last touched one', () => {
  const shown = ['a', 'b', 'c', 'd']
  assert.deepEqual(m.pickAfter(['a'], shown, 'a', 'c', false), ['a', 'c'])
  assert.deepEqual(m.pickAfter(['a', 'c'], shown, 'c', 'a', false), ['c'])
  assert.deepEqual(m.pickAfter(['a'], shown, 'a', 'c', true), ['a', 'b', 'c'])
  assert.deepEqual(m.pickAfter(['d'], shown, 'd', 'b', true), ['d', 'c', 'b'])
  assert.deepEqual(m.pickAfter(['b', 'c'], shown, 'b', 'c', true), ['b', 'c'])
  assert.deepEqual(m.pickAfter([], shown, 'gone', 'b', true), ['b'], 'the last touched tile left the grid')
})

test('Escape: a pop-up first, then Undo, then the selection', () => {
  assert.equal(m.escapeTurn(['picks', 'popover', 'undo']), 'popover')
  assert.equal(m.escapeTurn(['picks', 'undo']), 'undo'); assert.equal(m.escapeTurn(['picks']), 'picks'); assert.equal(m.escapeTurn([]), undefined)
})

test('a Remix pins only what this model can use', () => {
  const engine = { seed: 7, negative: 'blur', steps: 30, cfg: 6 }
  const model = (max: number) => ({ settings: { cfg: { type: 'range', min: 0, max, default: 1 } } })
  assert.deepEqual(m.remixEngine(engine, undefined), { seed: 7, negative: 'blur' })
  assert.deepEqual(m.remixEngine(engine, model(15)), engine)
  assert.deepEqual(m.remixEngine(engine, model(2)), { seed: 7, negative: 'blur', steps: 30 })
})

test('start words follow the model, and the rest of the prompt stays', () => {
  m.usePictureWords.getState().write('inkstyle, a red barn')
  m.swapStartWords('inkstyle', { surface: 'image', preset: { promptPrefix: 'claymation' } })
  assert.equal(m.usePictureWords.getState().text, 'claymation, a red barn')
  m.swapStartWords('claymation', { surface: 'image' })
  assert.equal(m.usePictureWords.getState().text, 'a red barn')
  assert.equal(m.useVideoWords.getState().text, '')
})

test('arrow keys go round the views', () => {
  assert.deepEqual(['ArrowRight', 'ArrowLeft', 'Home', 'End', 'a'].map(k => m.viewAfter('image', k)), ['video', 'favorites', 'image', 'favorites', null])
  assert.equal(m.viewAfter('favorites', 'ArrowRight'), 'image')
})

test('no models: the missing program comes before everything else', () => {
  assert.equal(m.missingWords(false, 4, 'disk is gone')[0], 'Make your first picture')
  assert.deepEqual(m.missingWords(true, 4, 'disk is gone'), ['The model list could not be read', 'disk is gone'])
  assert.equal(m.missingWords(true, 0, '')[0], 'No models on this PC yet')
  assert.match(m.missingWords(true, 1, '')[1], /1 model file, but it cannot/); assert.match(m.missingWords(true, 4, '')[1], /4 model files, but none/)
})

test('Undo says what went', () => {
  assert.equal(m.removedWords([{ prompt: ' a barn ', modelLabel: 'X' }]), 'Deleted “a barn”')
  assert.equal(m.removedWords([{ prompt: '', modelLabel: 'X' }]), 'Deleted X run'); assert.equal(m.removedWords([{}, {}, {}]), 'Deleted 3 runs')
})
