// Studio styles: which style runs on which model, what "Get more styles" opens, and that a pick keeps the prompt.
// Run: node --test tests/studioStyles.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { addWord, civitaiStylesUrl, fitsOn, getStylesRoute, GET_PICTURES_ROUTE, moreWords, moveStyle, splitStyles, styleBaseFile, styleFields } from '../src/lib/studioStyles.ts'
import { presetSettingFields } from '../src/lib/modelPresets.ts'
import { resolveRoute, routeHash } from '../src/lib/routes.ts'
import type { View } from '../src/lib/railNav.ts'

const src = (rel: string) => fs.readFileSync(new URL('../src/' + rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const preset = (o: object) => ({ family: 'illustrious', kind: 'image', triggerWords: [], promptPrefix: '', style: null, steps: 20, cfg: 7, sampler: 'euler', scheduler: 'normal', ...o })
const model = (id: string, o: object = {}) => ({ id, label: id, surface: 'image' as const, file: id, settings: presetSettingFields(preset(o) as never, false) })
const style = (id: string, bases: string[], o: object = {}) => {
  const p = preset({ compatibleBases: bases, preferredBase: bases[0], ...o })
  return { id, label: id, surface: 'image' as const, file: id, isLora: true, settings: presetSettingFields(p as never, true), preset: p as never }
}
const slow = model('slow'), fast = model('fast', { steps: 8, cfg: 1, scheduler: 'sgm_uniform' }), other = model('other')
const ink = style('ink', ['slow', 'fast']), clay = style('clay', ['other'])

test('styles are split by the model in use, and one for another model names it', () => {
  const s = splitStyles([slow, ink, clay, { ...ink, id: 'v', surface: 'video' as const }], 'slow')
  assert.deepEqual([s.fits.map(m => m.id), s.others.map(m => m.id)], [['ink'], ['clay']])
  assert.equal(styleBaseFile(ink), 'slow')
  assert.equal(styleBaseFile(ink, { baseModel: 'fast' }), 'fast')
  assert.equal(styleBaseFile(ink, { baseModel: 'deleted' }), 'slow', 'a model that is gone is not named')
  assert.equal(styleBaseFile(slow), null)
  assert.equal(fitsOn(clay, 'slow'), false)
})

test('moving a style to a fast model takes that model\'s few steps, and moving back clears them', () => {
  const to = moveStyle(ink, slow, fast, slow)
  assert.deepEqual(to, { set: { baseModel: 'fast', steps: 8, cfg: 1, sampler: 'euler', scheduler: 'sgm_uniform' }, clear: [] })
  assert.equal(styleFields(ink, fast, slow).steps!.default, 8)
  const back = moveStyle(ink, fast, slow, slow)
  assert.deepEqual(back, { set: { baseModel: 'slow' }, clear: ['steps', 'cfg', 'sampler', 'scheduler'] })
  assert.deepEqual(moveStyle(ink, slow, other, slow), { set: { baseModel: 'other' }, clear: [] }, 'steps you picked stay between two normal models')
  assert.deepEqual(moveStyle(clay, other, other, other), { set: {}, clear: [] }, 'one possible model: nothing to save')
})

test('extra trigger words are offered, not forced, and go behind the first one', () => {
  const p = { promptPrefix: 'inkwash', triggerWords: ['inkwash', 'red hat', 'fog'] }
  assert.deepEqual(moreWords(p, 'inkwash, a fog bank'), ['red hat'])
  assert.equal(addWord('inkwash, a cat', 'inkwash', 'red hat'), 'inkwash, red hat, a cat')
  assert.equal(addWord('a cat', '', 'fog'), 'fog, a cat')
  assert.equal(addWord('', 'inkwash', 'fog'), 'fog, ')
})

test('Get more styles is one address with the model in it, both ways', () => {
  assert.equal(getStylesRoute('Krea 2'), 'models?get=styles&base=Krea%202')
  for (const v of [{ type: 'models', get: 'styles', base: 'SDXL 1.0' }, { type: 'models', get: 'styles' }, { type: 'models', get: 'pictures' }] as View[]) assert.deepEqual(resolveRoute(routeHash(v), []).view, v)
  assert.deepEqual(resolveRoute(getStylesRoute('NoobAI'), []).view, { type: 'models', get: 'styles', base: 'NoobAI' })
  assert.deepEqual(resolveRoute(GET_PICTURES_ROUTE, []).view, { type: 'models', get: 'pictures' })
  assert.equal(new URL(civitaiStylesUrl('SD 1.5')).searchParams.get('baseModels'), 'SD 1.5')
})

test('the composer has a Style button beside the model button, and the window has No style first and Get more styles twice', () => {
  const composer = src('figgsfield/ui/make/MakeBar.tsx')
  const row = composer.slice(composer.indexOf('<div className="fg-controls">'))
  assert.ok(row.indexOf('fg-model-button') < row.indexOf('data-style-button') && row.indexOf('data-style-button') < row.indexOf('dialNames.map('), 'model, style, then the settings')
  const win = src('figgsfield/ui/make/StylePicker.tsx')
  assert.ok(win.indexOf('data-style-none') < win.indexOf('mine.map('), 'No style is the first tile')
  assert.match(win, /data-get-styles>/); assert.match(win, /data-get-styles-tile/); assert.match(win, /data-open-civitai/); assert.match(win, /A style changes the look of your pictures/)
  assert.match(win, /detail: getStylesRoute\(base\.base\)/, 'opens the one Civitai browser, not a second one')
})

test('a style is never what the Studio starts on, and a new download is looked for before it is given up', () => {
  assert.match(src('figgsfield/core/models.ts'), /export function firstModel[\s\S]{0,400}?isLora/)
  assert.match(src('figgsfield/ui/useModelStart.ts'), /if \(openModel && !asked\(models\)\) models = await readModels\(true\)/)
  const hand = src('figgsfield/ui/useHandoffs.ts'), use = hand.slice(hand.indexOf('onHandoff(USE_MODEL'))
  assert.ok(hand.includes('onHandoff(USE_MODEL')); assert.match(use, /applyTrigger\(/); assert.doesNotMatch(use, /generate\(|startRun/)
})

test('previews in the Civitai browser show the whole picture', () => {
  const card = src('components/CivitaiBrowser.tsx')
  assert.match(card, /<img src=\{img\.thumb\} alt="" loading="lazy" className=\{`relative h-full w-full object-contain/)
})
