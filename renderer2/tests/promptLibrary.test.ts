// Prompt library page rules (lib/promptLibrary.ts): kinds, search and filters, tags, fill-in names,
// where a prompt can be sent, keyboard moves and the words the page shows. No window and no React.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import {
  countLine, currentVersion, fillVariables, filterPrompts, hasFilter, importLine, keepSelection, kindOf, moveIndex, own, parseTags, rowFacts, runsLine,
  tagCounts, textPieces, titleFrom, unfilled, useTargets, variablesOf, whenWord, DEFAULT_TARGET, KIND_LABEL, USE_TARGETS,
  blanksOf, cardPicture, gridMove, MAX_PROMPT, pickerList, runToPrompt, savePromptFromRun, settingsLine, starterCopy, starterPrompt, targetForModel, type Starter,
  isBuiltIn, kindCounts, openingTab, starterGroups, surprisePick,
} from '../src/lib/promptLibrary.ts'

const main = createRequire(import.meta.url)('../../prompt-library.cjs')
const src = (rel: string) => fs.readFileSync(new URL('../src/' + rel, import.meta.url), 'utf8')

const P = (id: string, o: any = {}) => ({ id, title: o.title ?? id, target: o.target ?? 'chat', feature: o.feature ?? null, evaluator: null, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: o.updatedAt ?? '2026-12-01T00:00:00.000Z',
  current: o.current ?? 1, tags: o.tags ?? [], favorite: !!o.favorite, versions: o.versions ?? [{ v: 1, text: o.text ?? id + ' text', negative: o.negative, source: 'typed', date: '2026-12-01T00:00:00.000Z', approved: true, score: null }] })
const LIST = [
  P('neon', { title: 'Neon street', target: 'image-sdxl', text: 'a neon street at night, rain', tags: ['City', 'night'], favorite: true, updatedAt: '2026-12-10T00:00:00.000Z' }),
  P('drone', { title: 'Drone pull back', target: 'video-wan', text: 'slow drone pull back over a city at dawn', tags: ['city'], updatedAt: '2026-12-12T00:00:00.000Z' }),
  P('lofi', { title: 'Lofi rain', target: 'music', text: 'lofi piano, soft rain, 70 bpm', tags: ['calm'], updatedAt: '2026-12-11T00:00:00.000Z' }),
  P('caption', { title: 'Clips caption', target: 'caption', text: 'Write fresh copy for this clip', feature: 'Clips copy', updatedAt: '2026-12-05T00:00:00.000Z' }),
]

test('kindOf, the tag rules and the fill-in names match the main process store', () => {
  for (const t of ['image-sdxl', 'IMAGE-flux', 'video-h3', 'music', 'chat', 'yt-title', 'caption', 'agent', '', null]) assert.equal(kindOf(t as any), main.kindOf(t), String(t))
  for (const tags of [[' Portrait ', '#portrait', 'night  city', ''], 'a, b ,a,  c', Array.from({ length: 40 }, (_, i) => 't' + i), ['x'.repeat(90)], undefined]) assert.deepEqual(parseTags(tags as any), main.cleanTags(tags))
  for (const text of ['A {subject} in {place}, {Subject} again. Return {"title": 1} and {} and {9lives}.', 'none', '{a}{b} {a b-c_d}', '', '[a: one, two: three] [A] [subject] [0:5] [x](y) ["q"] [café: tea]']) {
    assert.deepEqual(variablesOf(text), main.variablesOf(text))
    assert.equal(fillVariables(text, { subject: 'fox', a: 'x', 'a b-c_d': 'y' }), main.fillVariables(text, { subject: 'fox', a: 'x', 'a b-c_d': 'y' }))
  }
  assert.deepEqual(Object.keys(KIND_LABEL), [...main.KINDS])
  for (const k of main.KINDS) assert.equal(kindOf(DEFAULT_TARGET[k as keyof typeof DEFAULT_TARGET]), k)
})

test('currentVersion: the one in use, else the newest', () => {
  const p = P('x', { current: 2, versions: [{ v: 1, text: 'a' }, { v: 2, text: 'b' }, { v: 3, text: 'c' }] })
  assert.equal(currentVersion(p as any)!.text, 'b')
  assert.equal(currentVersion({ ...p, current: null } as any)!.text, 'c')
  assert.equal(currentVersion({ current: 1, versions: [] }), undefined)
})

test('fill-in names: blanks stay, the pieces mark names and filled values', () => {
  const t = 'portrait of {subject}, {light} light'
  assert.deepEqual(variablesOf(t), ['subject', 'light'])
  assert.equal(fillVariables(t, { subject: 'an old sailor' }), 'portrait of an old sailor, {light} light')
  assert.deepEqual(unfilled(t, { subject: 'an old sailor', light: ' ' }), ['light'])
  assert.deepEqual(unfilled(t, { subject: 'a', light: 'b' }), [])
  assert.deepEqual(textPieces(t, { subject: 'an old sailor' }), [
    { text: 'portrait of ' }, { text: 'an old sailor', name: 'subject', filled: true }, { text: ', ' }, { text: '{light}', name: 'light', filled: false }, { text: ' light' },
  ])
  assert.deepEqual(textPieces('plain words'), [{ text: 'plain words' }])
  assert.deepEqual(textPieces(''), [])
  assert.equal(textPieces(t, { subject: 'x', light: 'y' }).map(p => p.text).join(''), fillVariables(t, { subject: 'x', light: 'y' }))
})

test('tagCounts: every tag once whatever its case, most used first', () => {
  assert.deepEqual(tagCounts(LIST as any), [{ tag: 'City', count: 2 }, { tag: 'calm', count: 1 }, { tag: 'night', count: 1 }])
  assert.deepEqual(tagCounts([]), [])
})

test('filterPrompts: no filter lists everything, newest change first', () => {
  assert.deepEqual(filterPrompts(LIST as any).map(p => p.id), ['drone', 'lofi', 'neon', 'caption'])
  assert.equal(hasFilter({}), false); assert.equal(hasFilter({ q: '  ', kind: 'all', tag: null, favorites: false }), false)
  for (const f of [{ q: 'a' }, { kind: 'image' as const }, { tag: 'x' }, { favorites: true }]) assert.equal(hasFilter(f), true)
})

test('filterPrompts: every word must match somewhere; a name match ranks first', () => {
  assert.deepEqual(filterPrompts(LIST as any, { q: 'city' }).map(p => p.id), ['drone', 'neon'])
  assert.deepEqual(filterPrompts(LIST as any, { q: 'RAIN' }).map(p => p.id), ['lofi', 'neon'], 'in the name beats in the text')
  assert.deepEqual(filterPrompts(LIST as any, { q: 'city night' }).map(p => p.id), ['neon'])
  assert.deepEqual(filterPrompts(LIST as any, { q: 'clips copy' }).map(p => p.id), ['caption'], 'the feature that uses it is searched')
  assert.deepEqual(filterPrompts(LIST as any, { q: 'music' }).map(p => p.id), ['lofi'], 'the kind is searched')
  assert.deepEqual(filterPrompts(LIST as any, { q: 'zebra' }), [])
  const withNeg = [P('n', { text: 'a cat', negative: 'watermark' })]
  assert.equal(filterPrompts(withNeg as any, { q: 'watermark' }).length, 1)
})

test('filterPrompts: kind, tag and favourites narrow together', () => {
  assert.deepEqual(filterPrompts(LIST as any, { kind: 'image' }).map(p => p.id), ['neon'])
  assert.deepEqual(filterPrompts(LIST as any, { kind: 'text' }).map(p => p.id), ['caption'])
  assert.deepEqual(filterPrompts(LIST as any, { tag: 'CITY' }).map(p => p.id), ['drone', 'neon'])
  assert.deepEqual(filterPrompts(LIST as any, { tag: 'city', kind: 'video' }).map(p => p.id), ['drone'])
  assert.deepEqual(filterPrompts(LIST as any, { favorites: true }).map(p => p.id), ['neon'])
  assert.deepEqual(filterPrompts(LIST as any, { favorites: true, kind: 'music' }), [])
})

test('filterPrompts stays quick on a big library', () => {
  const big = Array.from({ length: 5000 }, (_, i) => P('p' + i, { title: 'Prompt ' + i, text: 'a long prompt about thing ' + i + ' in a quiet place at dusk, 35mm, soft light', tags: ['t' + (i % 20)], target: i % 2 ? 'image-sdxl' : 'video-wan' }))
  const t0 = performance.now()
  const hit = filterPrompts(big as any, { q: 'quiet 4999', kind: 'image' })
  const ms = performance.now() - t0
  assert.deepEqual(hit.map(p => p.id), ['p4999'])
  assert.ok(ms < 250, 'took ' + ms.toFixed(1) + ' ms')
})

test('arrow keys: stay inside the list, start at an end when nothing is picked', () => {
  assert.equal(moveIndex(0, 1, 3), 1); assert.equal(moveIndex(2, 1, 3), 2); assert.equal(moveIndex(0, -1, 3), 0)
  assert.equal(moveIndex(-1, 1, 3), 0); assert.equal(moveIndex(-1, -1, 3), 2); assert.equal(moveIndex(0, 1, 0), -1)
  assert.equal(moveIndex(1, 99, 5), 4); assert.equal(moveIndex(3, -99, 5), 0)
})

test('keepSelection: the same prompt if it is still shown, else the row that took its place', () => {
  assert.equal(keepSelection(['a', 'b', 'c'], 'b'), 'b')
  assert.equal(keepSelection(['a', 'c'], 'b', 1), 'c')
  assert.equal(keepSelection(['a'], 'b', 5), 'a')
  assert.equal(keepSelection(['a', 'b'], null), 'a')
  assert.equal(keepSelection([], 'a'), null)
})

test('useTargets: the natural place first, and only pages that take a prompt', () => {
  assert.deepEqual(useTargets('image').map(t => t.id), ['higgsfield-image', 'higgsfield-video'])
  assert.equal(useTargets('video')[0].id, 'higgsfield-video')
  assert.deepEqual(useTargets('music').map(t => t.id), ['music'])
  assert.deepEqual(useTargets('text').map(t => t.id), ['higgsfield-image', 'higgsfield-video', 'music'])
  assert.ok(!Object.keys(USE_TARGETS).includes('brain'), 'nothing that sends to a model on its own')
  for (const t of Object.values(USE_TARGETS)) { assert.ok(t.label && t.hint); assert.ok(!/[\u2014\u2013]/.test(t.label + t.hint)) }
})

test('whenWord: today with the time, yesterday, a date, and the year when it is another year', () => {
  const now = new Date(2026, 11, 19, 15, 0, 0)
  assert.equal(whenWord(new Date(2026, 11, 19, 9, 5).toISOString(), now), 'today 09:05')
  assert.equal(whenWord(new Date(2026, 11, 18, 23, 59).toISOString(), now), 'yesterday')
  assert.equal(whenWord(new Date(2026, 10, 3, 12).toISOString(), now), '3 Nov')
  assert.equal(whenWord(new Date(2025, 0, 7, 12).toISOString(), now), '7 Jan 2025')
  assert.equal(whenWord('not a date', now), '')
})

test('the words the page shows', () => {
  assert.equal(countLine(0, 0, false), 'No prompts yet')
  assert.equal(countLine(1, 1, false), '1 prompt'); assert.equal(countLine(1234, 1234, false), '1,234 prompts')
  assert.equal(countLine(3, 40, true), '3 of 40 prompts')
  assert.equal(importLine({ added: 2, updated: 1, skipped: 3, invalid: 1 }), '2 prompts added, 1 prompt gained new versions or tags, 3 already here, 1 entry could not be read.')
  assert.equal(importLine({ added: 1 }), '1 prompt added.'); assert.equal(importLine({ skipped: 4 }), '4 already here.')
  assert.equal(importLine({}), 'That file had no prompts in it.')
  assert.equal(runsLine(0, 0), ''); assert.equal(runsLine(1, 1), 'Made with this prompt: 1 run.')
  assert.equal(runsLine(9, 4), 'Made with this prompt: 9 runs, newest 4 shown.')
  assert.equal(runsLine(2, 0), 'Made with this prompt: 2 runs. The files are no longer on this PC.')
  const now = new Date(2026, 11, 19, 15)
  assert.match(rowFacts(LIST[3] as any, now), /^Text · Built in · \d+ Dec$/)
  assert.match(rowFacts(P('v', { target: 'image-flux', current: 2, versions: [{ v: 1, text: 'a' }, { v: 2, text: 'b' }] }) as any, now), /^Image · v2 of 2 · /)
  assert.equal(titleFrom('  short   one '), 'short one')
  assert.equal(titleFrom('A microphone stands alone on a stand in the center of the frame. The background is dark.'), 'A microphone stands alone on a stand in the')
  assert.equal(titleFrom(''), '')
})

test('the page: no em dashes or emoji in its copy, no timers, and one library in Tools', () => {
  const page = src('components/PromptLibrary.tsx') + src('components/PromptDetails.tsx') + src('components/PromptPicker.tsx') + src('lib/promptLibrary.ts')
  assert.ok(!/[\u2014\u2013]/.test(page), 'no em or en dashes')
  assert.ok(!/\p{Extended_Pictographic}/u.test(page.replace(/[\u00a9\u00ae\u2122]/g, '')), 'no emoji')
  assert.ok(!/setInterval|usePoll|useTicker/.test(src('components/PromptLibrary.tsx') + src('components/PromptDetails.tsx')), 'nothing polls while the page sits idle')
  assert.match(src('views/Tools.tsx'), /<PromptLibrary /)
  assert.ok(!/PromptLibrary/.test(src('views/Home.tsx')), 'Home only links to it')
})

// ---- found in review ----
test('a fill-in name or a prompt called "constructor" reads as empty until something is typed', () => {
  const t = 'A {constructor} holding a {toString} and a {valueOf}'
  assert.deepEqual(unfilled(t, {}), ['constructor', 'toString', 'valueOf'])
  assert.deepEqual(unfilled(t, { constructor: 'builder' } as Record<string, string>), ['toString', 'valueOf'])
  assert.equal(fillVariables(t, {}), t)
  assert.deepEqual(textPieces(t, {}).filter(p => p.name).map(p => p.filled), [false, false, false])
  // the page looks up a prompt's pictures and typed values by its id, and "constructor" is a possible id
  assert.equal(own({} as Record<string, string>, 'constructor'), undefined)
  assert.equal(own({ constructor: 'x' } as Record<string, string>, 'constructor'), 'x')
  assert.equal(own(null, 'a'), undefined)
  assert.equal(own({ a: 1 }, 'a'), 1)
})

// ---- blanks with defaults, cards, starters and saving a run ----
const STARTERS: Starter[] = JSON.parse(fs.readFileSync(new URL('../../config/prompt-starters.json', import.meta.url), 'utf8')).starters

test('a blank with a default shows and uses it; one without stays and is named', () => {
  const t = 'A [subject: red fox] in [place], [subject]'
  assert.deepEqual(blanksOf(t), main.blanksOf(t)); assert.equal(MAX_PROMPT, main.MAX_TEXT)
  assert.deepEqual(unfilled(t, {}), ['place'])
  assert.deepEqual(textPieces(t, {}).filter(p => p.name), [{ text: 'red fox', name: 'subject', filled: false, auto: true }, { text: '[place]', name: 'place', filled: false }, { text: 'red fox', name: 'subject', filled: false, auto: true }])
  assert.equal(fillVariables(t, { subject: '  ', place: 'snow' }), 'A red fox in snow, red fox')
})

test('pickerList: pictures and videos only, favourites first; starters fit the same list', () => {
  assert.deepEqual(pickerList(LIST as any).map(p => p.id), ['neon', 'drone'])
  assert.deepEqual(pickerList(LIST as any, { kind: 'video' }).map(p => p.id), ['drone'])
  const st = STARTERS.map(starterPrompt)
  assert.deepEqual(pickerList(st).length, 14); assert.deepEqual(pickerList(st, { q: 'opening shot' }).map(p => p.id), ['starter:aerial-reveal'])
  const lib = main.createLibrary({ dataDir: fs.mkdtempSync((process.env.TEMP || '/tmp') + '/plib-ts-') })
  const r = lib.save(starterCopy(STARTERS[0])); assert.equal(r.ok, true); assert.equal(r.prompt.versions[0].text, STARTERS[0].text)
})

test('cardPicture: its own picture, else the newest real run, else nothing', () => {
  const runs = { items: [{ url: 'http://127.0.0.1:1/x.png', type: 'image' as const, file: 'x.png' }] }
  assert.deepEqual(cardPicture({ preview: { type: 'video', file: 'a.mp4', path: 'D:/o/a.mp4' } }, runs), { file: 'D:/o/a.mp4', url: '', type: 'video' })
  assert.equal(cardPicture({ preview: { type: 'video', file: 'a.mp4', missing: true } }, runs)!.file, 'x.png')
  assert.equal(cardPicture({}, undefined), null)
  assert.equal(settingsLine({ aspectRatio: '16:9', duration: 5, steps: 8, cfg: 4, sampler: 'euler', seamlessLoop: true }), '16:9, 5 s, 8 steps, guidance 4, sampler euler, seamless loop on')
})

test('gridMove: arrows follow the cards on screen, across two groups', () => {
  const at = (left: number, top: number) => ({ left, top })
  const g = [at(0, 0), at(100, 0), at(200, 0), at(0, 100), at(0, 300), at(100, 300)]
  assert.equal(gridMove(g, 0, 'ArrowRight'), 1); assert.equal(gridMove(g, 0, 'ArrowLeft'), -1); assert.equal(gridMove(g, 5, 'ArrowRight'), -1)
  assert.equal(gridMove(g, 2, 'ArrowDown'), 3); assert.equal(gridMove(g, 3, 'ArrowDown'), 4); assert.equal(gridMove(g, 5, 'ArrowUp'), 3); assert.equal(gridMove(g, 1, 'ArrowUp'), -1)
  assert.equal(gridMove([], -1, 'ArrowDown'), -1)
})

test('savePromptFromRun: sends the run as it was, says what happened, and never throws', async () => {
  const run = { id: 'job#1', prompt: 'a lighthouse in fog', kind: 'video' as const, modelId: 'x/h3.safetensors', modelLabel: 'MiniMax H3', settings: { duration: 5 }, ratio: '16 / 9', urls: ['http://127.0.0.1:5/output-a.mp4'] }
  assert.deepEqual(runToPrompt(run), { title: 'a lighthouse in fog', target: 'video-h3', text: 'a lighthouse in fog', source: 'run', fromRun: 'job', settings: { duration: 5, aspectRatio: '16:9' }, model: { id: 'x/h3.safetensors', name: 'MiniMax H3' }, preview: { url: 'http://127.0.0.1:5/output-a.mp4', type: 'video' } })
  assert.equal(targetForModel('image', 'Qwen Image'), 'image-qwen'); assert.equal(targetForModel('video', 'Wan 2.2'), 'video-wan')
  const calls: unknown[][] = []
  const lib = (answer: any) => async (...a: unknown[]) => { calls.push(a); if (answer instanceof Error) throw answer; return answer }
  assert.equal((await savePromptFromRun(run, lib({ ok: true, created: true, prompt: {} }))).message, 'Prompt saved.')
  assert.deepEqual(calls.map(c => c[0]), ['save'], 'one save and nothing else')
  assert.equal((await savePromptFromRun(run, lib({ ok: true, existed: true }))).existed, true)
  assert.match((await savePromptFromRun(run, lib({ ok: true, pictureMissing: true }))).message, /could not be found/)
  assert.deepEqual([(await savePromptFromRun(run, lib({ locked: true }))).ok, (await savePromptFromRun(run, lib(new Error('gone')))).ok, (await savePromptFromRun({ ...run, prompt: ' ' }, lib({}))).ok, (await savePromptFromRun(run, undefined)).ok], [false, false, false, false])
})

test('the picker: Escape goes back, then clears, then closes; it never generates', () => {
  const p = src('components/PromptPicker.tsx')
  assert.match(p, /onEscapeKeyDown=\{e => \{ if \(step\) \{ e\.preventDefault\(\); back\(\) \} else if \(q\)/)
  assert.ok(!/studioGenerate|submitGeneration|\bgenerate\(/.test(p))
  // A prompt without a picture is a card of its own words, never an empty grey box.
  assert.match(p, /data-pl-textcard/); assert.doesNotMatch(p, /No preview yet/)
  assert.match(src('components/PromptLibrary.tsx'), /<PromptCard /)
})

test('the page opens on a tab that has something in it, and the app\'s own rules are never counted as yours', () => {
  assert.deepEqual([openingTab(0, null), openingTab(0, 'mine'), openingTab(3, null), openingTab(3, 'starters'), openingTab(3, 'mine'), openingTab(3, 'junk')], ['starters', 'starters', 'mine', 'starters', 'mine', 'mine'])
  const { seeds } = createRequire(import.meta.url)('../../prompt-ipc.cjs')
  for (const s of seeds()) assert.equal(isBuiltIn(s), true, s.id)
  assert.equal(isBuiltIn(LIST[0] as any), false)
  const page = src('components/PromptLibrary.tsx')
  assert.match(page, /openingTab\(list\.filter\(p => !isBuiltIn\(p\)\)\.length, lastTab\(\)\)/)
  assert.match(page, /try \{ return localStorage\.getItem\(TAB_KEY\) \} catch/); assert.match(page, /try \{ localStorage\.setItem\(TAB_KEY, t\) \} catch/)
})

test('coming back to the page reads the list again: a prompt can be saved on another page while this one stays alive', () => {
  assert.match(src('components/PromptLibrary.tsx'), /if \(wasAway\.current && !away\) void load\(\)/)
})

test('pills: only groups and kinds that are there, in a steady order, and the counts add up', () => {
  const st = STARTERS.map(starterPrompt)
  const g = starterGroups(st)
  assert.deepEqual(g.map(x => x.group), ['Pictures', 'Loops', 'From a photo', 'People talking', 'Camera moves', 'Styles'])
  assert.equal(g.reduce((n, x) => n + x.count, 0), st.length)
  for (const x of g) assert.equal(filterPrompts(st, { tag: x.group }).length, x.count, x.group)
  assert.deepEqual(starterGroups(st.filter(p => p.starter!.group === 'Styles')).map(x => x.group), ['Styles'])
  assert.equal(starterGroups([...st, starterPrompt({ ...STARTERS[0], id: 'new', group: 'Brand new' })]).at(-1)!.group, 'Brand new')
  assert.deepEqual(kindCounts(LIST as any), [{ kind: 'image', count: 1 }, { kind: 'video', count: 1 }, { kind: 'music', count: 1 }, { kind: 'text', count: 1 }])
  assert.deepEqual(kindCounts([LIST[2]] as any), [{ kind: 'music', count: 1 }]); assert.deepEqual(kindCounts([]), [])
})

test('Surprise me: always a card that is shown, and a different one when there is another', () => {
  for (const r of [0, 0.3, 0.6, 0.999, 1]) { const id = surprisePick(['a', 'b', 'c'], 'b', () => r); assert.ok(id === 'a' || id === 'c') }
  assert.equal(surprisePick(['a'], 'a'), 'a'); assert.equal(surprisePick([], 'a'), null)
})

test('the page keeps its keys, its list and its way out of the sheet', () => {
  const page = src('components/PromptLibrary.tsx'), details = src('components/PromptDetails.tsx')
  assert.match(page, /role="listbox"/); assert.match(page, /role="option" aria-selected=\{on\}/); assert.match(page, /aria-activedescendant/); assert.match(page, /useVirtualizer\(/)
  assert.match(page, /e\.key === 'Enter' && !e\.nativeEvent\.isComposing\) \{ e\.preventDefault\(\); void copy\(current\) \}/)
  assert.match(page, /onCloseAutoFocus=/, 'the cursor goes back to the cards')
  for (const a of ['data-pl-search', 'data-pl-surprise', 'data-pl-new', 'data-pl-import', 'data-pl-export', 'data-pl-prev', 'data-pl-next', 'data-pl-star', 'data-pl-undo', 'data-pl-empty', 'data-pl-save']) assert.ok(page.includes(a), a)
  for (const a of ['data-pl-use=', 'data-pl-copy', 'data-pl-save-copy', 'data-pl-edit', 'data-pl-duplicate', 'data-pl-delete', 'data-pl-versions', 'data-pl-tune', 'data-pl-tags', 'data-pl-facts', 'data-pl-preview', 'data-pl-picture']) assert.ok(details.includes(a), a)
})

test('plain brackets: the page and the main process agree', () => {
  const words = 'a [cat:dog:0.5] by [Shot 1: a wide view], [Camera: slow push in]'
  for (const w of [words, { text: words, source: 'run' }, { text: words, source: 'manual' }, { text: words, source: 'manual', plain: true }]) {
    assert.deepEqual(blanksOf(w), main.blanksOf(w)); assert.equal(fillVariables(w, {}), main.fillVariables(w, {}))
    assert.equal(textPieces(w, {}).map(p => p.text).join(''), fillVariables(w, {}))
  }
  assert.deepEqual(blanksOf(words), [{ name: 'Camera', value: 'slow push in' }])
})

test('the words of a change are not saved as a prompt of their own', async () => {
  let asked = 0
  const r = await savePromptFromRun({ id: 'a', prompt: 'remove the hat', kind: 'image', modelId: 'q', modelLabel: 'Qwen', editOf: { id: 'b' } } as never, async () => { asked++; return { ok: true } as never })
  assert.equal(r.ok, false); assert.match(r.message, /mean nothing without it/); assert.equal(asked, 0)
})
