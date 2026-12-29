// The Figgsfield page behind the screen (src/figgsfield/core): what people saved before still loads, runs reach the engine as they
// should, and the grid keeps its rows. Run: node --test tests/figgsfieldCore.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'

const PNG = 'data:image/png;base64,aGVsbG8='
const FILE = (n: number, end = 'png', port = 37840) => `http://127.0.0.1:${port}/output-${String(n).padStart(20, '0')}.${end}`

// ---- records as older versions wrote them, put in place before the page loads -------------------------
const disk = new Map<string, string>()
const text = { getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => void disk.set(k, v), removeItem: (k: string) => void disk.delete(k) }
const OLD = {
  'openhiggsfield.active.v2': { state: { surface: 'video', model: 'h3', batch: 3, seamlessLoop: true }, version: 0 },
  'openhiggsfield.settings.v1': { state: { byModel: { style: { steps: 15, cfg: 2, sampler: 'euler' }, h3: { aspectRatio: '9:16', duration: 10 } } }, version: 0 },
  'openhiggsfield.imagePrompt.v1': { state: { text: 'a red barn' }, version: 0 },
  'openhiggsfield.videoPrompt.v1': { state: { text: 'waves roll in' }, version: 0 },
  'openhiggsfield.imageMedia.v1': { state: { items: [{ id: 'a', url: FILE(1, 'png', 50123), role: 'reference' }] }, version: 0 },
  'openhiggsfield.videoMedia.v1': { state: { items: [{ id: 'b', url: PNG, role: 'start' }, { id: 'c', url: FILE(2, 'mp4'), role: 'video' }] }, version: 0 },
}
for (const [key, value] of Object.entries(OLD)) disk.set(key, JSON.stringify(value))
const bridge: Record<string, any> = {}
Object.assign(globalThis, { localStorage: text, window: { cc: bridge, dispatchEvent: () => true } })

const C = await import('../src/figgsfield/core/choices.ts')
const M = await import('../src/figgsfield/core/models.ts')
const D = await import('../src/figgsfield/core/dials.ts')
const L = await import('../src/figgsfield/core/labels.ts')
const A = await import('../src/figgsfield/core/attach.ts')
const S = await import('../src/figgsfield/core/shelf.ts')
const R = await import('../src/figgsfield/core/runs.ts')
const W = await import('../src/figgsfield/core/runRows.ts')
const K = await import('../src/figgsfield/core/runStore.ts')
const E = await import('../src/figgsfield/core/engineLog.ts')
const { requestFromPage } = await import('../src/figgsfield/core/request.ts')
const { toStudioModel } = await import('../src/figgsfield/core/modelRows.ts')
const { tileArt, GRAIN } = await import('../src/figgsfield/core/backdrop.ts')
const { mediaFileName, saveMedia } = await import('../src/figgsfield/core/saveMedia.ts')
const { timeLeft } = await import('../src/figgsfield/core/progress.ts')
const { createSnapshot, applySetup } = await import('../src/figgsfield/core/chatSetup.ts')
const { savedJson, pageBox } = await import('../src/figgsfield/core/storage.ts')
const { setRemixPin } = await import('../src/lib/remix.ts')
const words = (await import('../../config/studio-words.json', { with: { type: 'json' } })).default

const saved = (key: string) => JSON.parse(disk.get(key)!)
const row = (id: string, over: Record<string, unknown> = {}): any => ({ id, surface: 'image', kind: 'image', modelId: 'img', modelLabel: 'Krea', prompt: 'a barn', ratio: '4 / 3', meta: '', urls: [FILE(9)], status: 'completed', art: '', createdAt: 1000, ...over })
const box = (start: Record<string, unknown> = {}) => { const m = new Map(Object.entries(start)); return { m, read: async (k: string) => m.get(k), write: async (k: string, v: unknown) => void m.set(k, v) } }
const paper = (start: Record<string, unknown> = {}) => { const m = new Map(Object.entries(start).map(([k, v]) => [k, JSON.stringify(v)])); return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } }
const broken = { read: async () => { throw new Error('no') }, write: async () => { throw new Error('no') } }
const refusing = { getItem: () => { throw new Error('no') }, setItem: () => { throw new Error('full') } }

const ROWS = [
  { id: 'sty', name: 'style_lora.safetensors', base: 'Krea 2', compatible: true, action: 'lora', preset: { family: 'krea', triggerWords: [], promptPrefix: '', style: null, compatibleBases: ['krea2.safetensors', 'b.safetensors'] } },
  { id: 'img', name: 'krea2.safetensors', base: 'Krea 2', compatible: true, action: 'generate', preset: { family: 'krea', triggerWords: [], promptPrefix: '', style: null, steps: 8, cfg: 1 } },
  { id: 'edit', name: 'Qwen-Image-2.1', compatible: true, action: 'generate', edits: true },
  { id: 'h3', name: 'minimax_h3.safetensors', base: 'MiniMax H3', compatible: true, action: 'load' },
  { id: 'h3f', name: 'vdn-minimax-h3', base: 'MiniMax H3', compatible: true, action: 'load', frames: true },
  { id: 'photo', name: 'wan2.2_i2v.safetensors', compatible: true, action: 'load', needsPicture: true, frames: true },
]

test('choices saved by an older version load as they were', () => {
  const { surface, model, batch, seamlessLoop } = C.usePick.getState()
  assert.deepEqual({ surface, model, batch, seamlessLoop }, OLD['openhiggsfield.active.v2'].state)
  assert.equal(C.usePictureWords.getState().text, 'a red barn')
  assert.equal(C.useVideoWords.getState().text, 'waves roll in')
  assert.deepEqual(C.useVideoInputs.getState().items, OLD['openhiggsfield.videoMedia.v1'].state.items)
  assert.deepEqual(C.usePictureInputs.getState().items, [{ id: 'a', url: FILE(1), role: 'reference' }], 'the link has the port of this launch')
  assert.deepEqual(C.useDials.getState().byModel, { style: { sampler: 'euler' }, h3: { aspectRatio: '9:16', duration: 10 } }, 'only the old bad pair is gone')
  assert.deepEqual(saved('openhiggsfield.settings.v1'), { state: { byModel: C.useDials.getState().byModel }, version: 1 })
  for (const key of Object.keys(OLD).filter(k => !/settings|imageMedia/.test(k))) assert.deepEqual(saved(key), OLD[key as keyof typeof OLD], key + ' is not touched by loading')
})

test('attached files move to the media port of this launch as soon as it is known', async () => {
  const { setMediaPort, mediaPortNow } = await import('../src/lib/mediaUrl.ts')
  const before = mediaPortNow(), items = () => C.usePictureInputs.getState().items
  setMediaPort(39150)
  assert.equal(items()[0]!.url, FILE(1).replace(/:\d+\//, ':39150/'))
  assert.deepEqual(saved('openhiggsfield.imageMedia.v1').state.items, items(), 'and it is saved that way')
  setMediaPort(before)
  assert.equal(items()[0]!.url, FILE(1))
})

test('undo puts a file back in its place among the others of its run', () => {
  const file = (n: number) => ({ id: 'r#' + n, requestId: 'r', status: 'completed', createdAt: 5, urls: ['u'] }) as any
  assert.deepEqual(W.joinRows([file(0)], [file(1), file(2)]).map(r => r.id), ['r#0', 'r#1', 'r#2'])
  assert.deepEqual(W.joinRows([file(10)], [file(1), file(9)]).map(r => r.id), ['r#1', 'r#9', 'r#10'])
})

test('only the known fields are written, and never a blob link', () => {
  C.usePick.getState().setResults(2)
  assert.deepEqual(saved('openhiggsfield.active.v2'), { state: { surface: 'video', model: 'h3', batch: 2, seamlessLoop: true }, version: 0 })
  C.usePictureInputs.getState().attach({ id: 'x', url: 'blob:file:///1', role: 'reference' })
  assert.equal(C.usePictureInputs.getState().items.length, 2)
  assert.deepEqual(saved('openhiggsfield.imageMedia.v1'), { state: { items: [{ id: 'a', url: FILE(1), role: 'reference' }] }, version: 0 })
  C.usePictureInputs.getState().detach('x')
})

test('saved nonsense and a refusing browser count as nothing saved', async () => {
  const good = new Map(disk)
  const stores = [C.usePick, C.useDials, C.useVideoWords, C.useVideoInputs] as any[]
  const keep = stores.map(s => s.getState())
  const start = stores.map(s => s.getInitialState())
  stores.forEach((s, i) => s.setState(start[i], true))
  for (const bad of ['{', '"text"', '{"state":null,"version":0}', '{"state":{"surface":5,"batch":"x","model":{},"byModel":[1],"text":7,"items":{}},"version":0}', '{"state":{"byModel":"abc","items":[null,{"id":1}]},"version":1}']) {
    for (const s of stores) { disk.set(s.persist.getOptions().name, bad); await s.persist.rehydrate() }
    assert.deepEqual([C.usePick.getState().surface, C.usePick.getState().batch, C.usePick.getState().model, C.useVideoWords.getState().text], ['image', 1, '', ''], bad)
    assert.deepEqual([C.useDials.getState().byModel, C.useVideoInputs.getState().items], [{}, []], bad)
  }
  ;(globalThis as any).localStorage = refusing
  assert.equal(savedJson().getItem('x'), null)
  savedJson().setItem('x', { state: 1 }); savedJson().removeItem('x')
  ;(globalThis as any).localStorage = text
  stores.forEach((s, i) => s.setState(keep[i], true))
  for (const [k, v] of good) disk.set(k, v)
})

test('the model list: what goes wrong is said, and what is there stays', async () => {
  const state = M.useModelList.getState
  assert.deepEqual(await M.readModels(), [])
  assert.match(state().problem, /not available/)
  bridge.modelsCatalog = async () => { throw new Error('disk is gone') }
  await M.readModels()
  assert.equal(state().problem, 'disk is gone')
  bridge.modelsCatalog = async () => [{ name: 'a', bytes: 1 }]
  await M.readModels()
  assert.deepEqual([state().list.length, state().found, state().problem], [0, 1, ''])
  C.usePick.getState().pickModel('img')
  assert.equal(C.usePick.getState().model, 'h3', 'a model that is not in the list is not picked')
  bridge.modelsCatalog = async () => structuredClone(ROWS)
  const list = await M.readModels()
  assert.deepEqual(list.map(m => m.id), ROWS.map(r => r.id))
  assert.equal(await M.readModels(true), list, 'nothing changed, so it is the same list')
  bridge.modelsCatalog = async () => structuredClone(ROWS.map(r => (r.id === 'edit' ? { ...r, name: 'Qwen new' } : r)))
  await M.readModels(true)
  assert.notEqual(state().list, list)
  assert.equal(M.modelById('img'), list[1])
  bridge.modelsCatalog = async () => { throw new Error('disk is gone') }
  assert.equal((await M.readModels(true)).length, 6)
  assert.deepEqual([state().problem, state().found], ['disk is gone', 6])
  // An older read that comes in last must not undo the newer.
  let late!: (rows: unknown[]) => void
  bridge.modelsCatalog = () => new Promise(r => { late = r })
  const slow = M.readModels(true)
  bridge.modelsCatalog = async () => structuredClone(ROWS)
  await M.readModels(true)
  late([]); await slow
  assert.equal(state().list.length, 6)
  assert.equal(M.firstModel('image')!.id, 'img', 'never a style first')
  assert.equal(M.changeModel()!.id, 'edit')
})

test('a row of the app is offered only when the page can run it', () => {
  const as = (over: Record<string, unknown>) => toStudioModel({ id: 'x', name: 'wan.safetensors', compatible: true, action: 'load', ...over } as any)
  for (const no of [{ compatible: false }, { role: 'workflow' }, { role: 'dependency' }, { modelFamily: 'music' }, { action: 'other' }, { name: 'sample_wan_LTX.safetensors' }, { name: 'other.safetensors' }]) assert.equal(as(no), null, JSON.stringify(no))
  assert.deepEqual(as({})!.settings.duration, { type: 'range', min: 3, max: 8, default: 5 })
  assert.deepEqual(as({ needsPicture: true, frames: true })!.roles, { start: 1, end: 1 })
  assert.deepEqual(as({ needsPicture: true })!.settings.duration, { type: 'range', min: 3, max: 5, default: 5 })
  assert.deepEqual(as({ name: 'q', base: 'MiniMax H3', frames: true })!.roles, { start: 1, end: 1, reference: 1, video: 1 })
  assert.equal(as({ name: 'wan_h3' })!.settings.duration!.type === 'range' && (as({ name: 'wan_h3' })!.settings.duration as any).max, 15, 'both fit: it is H3')
  assert.ok(!('file' in as({})!) && !('base' in as({})!))
  const style = (preset: object) => as({ name: 'h3_style', action: 'lora-load', preset })!.settings.loraStrength
  assert.deepEqual(style({ loraStrength: 2, from: { loraStrength: 'lora preset' } }), { type: 'range', min: 0, max: 1.5, step: 0.05, default: 1.5 })
  assert.equal(style({ loraStrength: 1, from: { loraStrength: 'family' } }), undefined)
  const pic = M.modelById('sty')!
  assert.deepEqual([pic.roles, pic.file, pic.base, pic.isLora, Object.keys(pic.settings)], [{ reference: 1 }, 'style_lora.safetensors', 'Krea 2', true, ['aspectRatio', 'steps', 'cfg', 'sampler', 'scheduler', 'loraStrength', 'baseModel']])
})

test('picking: kind and model go together, and nothing new means the same state', () => {
  const pick = C.usePick.getState
  pick().pickModel('img')
  assert.deepEqual([pick().model, pick().surface], ['img', 'image'])
  const before = pick(); pick().pickModel('img'); pick().showKind('image'); pick().setResults(2); assert.equal(pick(), before)
  pick().showKind('video'); assert.deepEqual([pick().model, pick().surface], ['h3', 'video'])
  pick().setResults(9); assert.equal(pick().batch, 4); pick().setResults(0); assert.equal(pick().batch, 1); pick().setResults(NaN); assert.equal(pick().batch, 1)
  const dials = C.useDials.getState
  dials().keep('img', { steps: 9, cfg: 1 }); const same = dials(); dials().keep('img', { steps: 9 }); assert.equal(dials(), same)
  dials().forget('img', ['cfg']); assert.deepEqual(dials().byModel.img, { steps: 9 })
  C.usePictureInputs.getState().attach({ id: 'r2', url: PNG, role: 'reference' })
  C.setReferenceEverywhere(FILE(3))
  for (const kind of ['image', 'video'] as const) assert.deepEqual(C.inputsOf(kind).getState().items.filter(i => i.role === 'reference').map(i => i.url), [FILE(3)])
  assert.deepEqual(C.useVideoInputs.getState().items.map(i => i.role), ['start', 'video', 'reference'])
})

test('going to videos and back brings back the model you had, also after a restart', async () => {
  const pick = C.usePick.getState, now = () => [pick().model, pick().surface]
  pick().pickModel('edit'); pick().showKind('video'); pick().pickModel('h3f'); pick().showKind('image')
  assert.deepEqual(now(), ['edit', 'image'], 'not the first picture model')
  pick().showKind('video'); assert.deepEqual(now(), ['h3f', 'video'])
  pick().pickModel('sty'); pick().showKind('video'); assert.deepEqual(now(), ['h3f', 'video'], 'a pick that changes the kind counts too')
  pick().showKind('image'); assert.deepEqual(now(), ['sty', 'image'])
  assert.deepEqual(saved('openhiggsfield.active.v2').state.leftOn, { image: 'sty', video: 'h3f' })
  C.usePick.setState({ leftOn: {} }); disk.set('openhiggsfield.active.v2', JSON.stringify({ state: { surface: 'video', model: 'h3', leftOn: { image: 'edit', video: 7, junk: 'x' } }, version: 0 }))
  await C.usePick.persist.rehydrate()
  assert.deepEqual(pick().leftOn, { image: 'edit' }, 'only what can be a model id is read')
  pick().showKind('image'); assert.deepEqual(now(), ['edit', 'image'])
  C.usePick.setState({ leftOn: { video: 'deleted' } }); pick().showKind('video'); assert.deepEqual(now(), ['h3', 'video'], 'a model that is gone gives the first one')
  pick().pickModel('img')
})

test('settings: only values the model can run, and names that read well', () => {
  const img = M.modelById('img')!
  assert.deepEqual(D.dialValues(img, { aspectRatio: '7:1', steps: 500, sampler: 'lcm', junk: 1 }), { aspectRatio: '1:1', steps: 8, cfg: 1, sampler: 'lcm', scheduler: 'simple' })
  assert.deepEqual(D.dialValues(img, undefined).steps, 8)
  assert.deepEqual(['aspectRatio', 'cfg', 'steps', 'loraStrength', 'baseModel', 'clipType', 'seed'].map(D.dialName), ['Aspect ratio', 'CFG', 'Steps', 'LoRA strength', 'Base model', 'Clip Type', 'Seed'])
  assert.deepEqual([D.dialText('duration', 5), D.dialText('steps', 5), D.dialText('x', true), D.dialText('x', 'auto'), D.dialText('x', '2k'), D.dialText('x', 'png')], ['5s', '5', 'On', 'Auto', '2K', 'png'])
  assert.deepEqual(D.dialFacts({ duration: 5, from: {}, seed: null, x: undefined }), [['Duration', '5s']])
  assert.deepEqual(D.dialFacts(undefined), [])
  assert.match(D.dialHint('cfg', img.settings.cfg)!, /made for 1/)
  assert.equal(D.dialHint('seed'), null)
  assert.deepEqual(D.dropOldDefaults(null), { byModel: {} })
})

test('labels, slots and shapes', () => {
  assert.deepEqual(L.GRID_VIEWS.map(v => L.VIEW_NAME[v]), ['Image', 'Video', 'All', 'Favorites'])
  assert.deepEqual([L.slotWords('start', 1), L.slotWords('reference', 2), L.slotWords('video', 1), L.slotWords('video', 2)], ['start frame', 'references', 'video', 'clips'])
  assert.deepEqual(['img', 'h3', 'photo'].map(id => L.mainSlot(M.modelById(id)!)), ['reference', 'start', 'start'])
  assert.equal(L.modelLine(M.modelById('h3f')!), 'Makes videos. Takes a start frame, an end frame, a reference and a clip. 5 to 15 seconds.')
  assert.equal(L.modelLine(M.modelById('img')!), 'Makes pictures. Takes a reference.')
  assert.deepEqual([L.cssShape('16:9', 'x'), L.cssShape('16 / 9', 'x'), L.cssShape(undefined, 'x')], ['16 / 9', 'x', 'x'])
  assert.deepEqual(['1:1', '16:9', '1:9', 'auto', '0:0', undefined].map(L.shapeSides), [[10, 10], [13.5, 7.5], [4, 15], null, null, null])
})

test('an attached file goes to the engine as bytes or as its local link, and nothing else goes', () => {
  const file = (url: string, role: any = 'reference') => A.engineFile({ id: '1', url, role }) as any
  assert.equal(A.engineFile(undefined), null)
  assert.equal(file(PNG).dataBase64, 'aGVsbG8=')
  for (const [type, end] of [['image/png', 'png'], ['image/jpeg', 'jpg'], ['video/quicktime', 'mov'], ['video/mp4;codecs=avc1', 'mp4']]) assert.match(file(`data:${type};base64,aa`).name, new RegExp(`^studio-ref-\\d+\\.${end}$`))
  assert.deepEqual(file(FILE(1)), { url: FILE(1) })
  assert.deepEqual(file('http://localhost:8188/view?filename=a.png'), { url: 'http://localhost:8188/view?filename=a.png' })
  for (const url of ['blob:file:///1', 'https://example.com/a.png', 'http://127.0.0.1.example.com:80/a.png', 'data:image/png;base64,', 'data:text/plain,hi', '']) assert.throws(() => file(url), /^Error: The attached picture could not be read, so nothing was made/)
  assert.throws(() => file('blob:x', 'video'), /attached video/)
})

test('the shelf: older entries load, sound is left out, and one failing place does not matter', async () => {
  const entry = (id: string, createdAt: number, over = {}) => ({ id, url: FILE(+id, 'png', 50001), kind: 'image', name: id + '.png', createdAt, ...over })
  const a = box({ 'uploads.v1': [entry('1', 1), entry('2', 2, { kind: 'audio' }), entry('3', 3, { kind: 'odd', extra: 1 }), { id: 'x' }, null] })
  const t = paper({ 'openhiggsfield.uploads.v1': [entry('1', 5, { name: 'later' }), entry('4', 4, { kind: 'video' })] })
  assert.deepEqual((await S.loadShelf(a, t)).map(f => [f.id, f.name, f.kind]), [['1', 'later', 'image'], ['4', '4.png', 'video'], ['3', '3.png', 'image']])
  assert.deepEqual((await S.loadShelf(broken, t))[0], { id: '1', url: FILE(1), kind: 'image', name: 'later', createdAt: 5 })
  assert.deepEqual(await S.loadShelf(broken, refusing), [])
  const many = Array.from({ length: 50 }, (_, i) => entry(String(i), i)) as any[]
  await S.saveShelf(many, a, refusing); assert.equal((a.m.get('uploads.v1') as any[]).length, 40)
  await S.saveShelf(many, broken, t); assert.equal(JSON.parse(t.m.get('openhiggsfield.uploads.v1')!).length, 40)
  const again = S.putOnShelf(many, { ...many[3], id: 'new' })
  assert.deepEqual([again.length, again[0]!.id, again.filter(f => f.url === many[3].url).length], [40, 'new', 1])
  await assert.rejects(S.readPickedFile({ size: 210 * 1024 * 1024 } as File), /^Error: That file is 210 MB\. Files up to 150 MB can be used\.$/)
  await assert.rejects(S.readPickedFile({ size: 150 * 1024 * 1024 + 1 } as File), /is 151 MB/)
})

// ---- runs ---------------------------------------------------------------------------------------------
const sent: any[] = []
const answers: ((reply: any) => void)[] = []
const ok = (...files: [string, string][]) => ({ ok: true, record: { media: files.map(([url, type]) => ({ url, type })) } })
const tick = () => new Promise(r => setTimeout(r, 2))
/** The engine as a recorder. With `hold` it answers when the test says so. */
function engine(reply: any, hold = false) {
  sent.length = answers.length = 0
  bridge.studioGenerate = (p: any) => { sent.push(p); return hold ? new Promise(r => answers.push(r)) : typeof reply === 'function' ? reply() : Promise.resolve(reply) }
}
const ask = (modelId: string, inputs: any = {}, more = {}) => ({ modelId, words: 'a barn', inputs, dials: {}, ...more })
const put = (role: string, url: string) => [{ id: role, role, url }]
const run = async (...args: Parameters<typeof ask>) => R.waitForRun(await R.startRun(ask(...args)))

test('the page as it is becomes one request', () => {
  C.usePick.getState().pickModel('photo')
  C.useVideoInputs.setState({ items: [...put('start', FILE(1)), ...put('video', FILE(2, 'mp4')), ...put('reference', FILE(3))] as any })
  const video = requestFromPage()
  assert.deepEqual([video.words, video.inputs, video.dials], ['waves roll in', { start: [{ id: 'reference', role: 'start', url: FILE(3) }] }, { aspectRatio: '16:9', duration: 5 }])
  C.usePick.getState().pickModel('img')
  C.usePictureInputs.setState({ items: [...put('start', PNG), ...put('reference', FILE(1)), ...put('reference', FILE(2))] as any })
  assert.deepEqual(requestFromPage().inputs, { reference: put('reference', FILE(1)) })
  C.usePick.setState({ model: 'gone' })
  assert.throws(requestFromPage, /not here any more/)
  C.usePick.getState().pickModel('img')
})

test('what the engine is given', async () => {
  C.usePick.getState().setLoop(false)
  engine(ok([FILE(1), 'image'], [FILE(2), 'image'], [FILE(3), 'image']))
  const id = await R.startRun(ask('img', { reference: put('reference', PNG) }, { dials: { aspectRatio: '16:9', steps: 9, junk: 1 } }))
  assert.match(id, /^local-\d+-[a-z0-9]{6}$/)
  const result = await R.waitForRun(id)
  assert.equal(sent[0].image.dataBase64, 'aGVsbG8=')
  assert.deepEqual({ ...sent[0], image: 0 }, { id: 'img', prompt: 'a barn', image: 0, video: null, aspectRatio: '16:9', duration: undefined, jobId: id, settings: { steps: 9 } })
  const facts = W.factsFor(ask('img', {}, { dials: { aspectRatio: '16:9' } }), M.modelById('img')!, 77)
  assert.deepEqual(W.finishedRows(id, facts, result).map(r => [r.id, r.requestId, r.createdAt, r.ratio, r.urls]), [0, 1, 2].map(i => [`${id}#${i}`, id, 77, '16 / 9', [FILE(i + 1)]]))

  engine(ok([FILE(1, 'mp4'), 'video'], [FILE(2), 'image']))
  assert.deepEqual(await run('h3f', { start: put('start', PNG), end: put('end', FILE(2)) }), { status: 'completed', urls: [FILE(1, 'mp4')] })
  assert.deepEqual([sent[0].frames, sent[0].lastImage, sent[0].video], [true, { url: FILE(2) }, null])
  await run('h3f', { start: put('start', FILE(1)), reference: put('reference', FILE(2)), video: put('video', FILE(3, 'mp4')) })
  assert.deepEqual([sent[1].image, sent[1].video, 'frames' in sent[1], 'lastImage' in sent[1]], [{ url: FILE(2) }, { url: FILE(3, 'mp4') }, false, false])

  setRemixPin({ modelId: 'img', label: '', engine: { seed: 42 } })
  await run('img'); assert.deepEqual(sent[2].settings, { seed: 42 })
  await run('edit', { reference: put('reference', FILE(1)) }, { change: { of: 'r', ratio: '3 / 2', look: 'Clay' } })
  assert.deepEqual([sent[3].edit, sent[3].settings], [{ of: 'r', ratio: '3 / 2', look: 'Clay' }, {}])
  setRemixPin(null)
})

test('loop words go along with a video only, once, and never with an end frame', async () => {
  C.usePick.getState().setLoop(true)
  engine(ok([FILE(1), 'video']))
  await run('h3'); await run('img'); await run('h3f', { end: put('end', FILE(1)) }); await run('h3f', { start: put('start', FILE(1)) })
  assert.deepEqual(sent.map(p => p.prompt), [`a barn\n\n${words.seamlessLoop}`, 'a barn', 'a barn', `a barn\n\n${words.seamlessLoop}`])
  assert.equal(R.withSeamlessLoop(R.withSeamlessLoop(' ')), words.seamlessLoop)
  C.usePick.getState().setLoop(false)
})

test('how a run can end, in the words of whoever knows', async () => {
  const error = async (reply: any) => { engine(reply); const r = await run('img'); return r.status === 'failed' ? r.error : r.urls }
  assert.equal(await error({ ok: false, error: 'Out of memory at node 7: long story' }), 'Out of memory at node 7: long story')
  assert.equal(await error({ ok: false }), 'The picture maker stopped without saying why.')
  assert.equal(await error({ ok: true }), 'The picture maker stopped without saying why.')
  assert.equal(await error(ok()), 'The picture maker finished but gave no file back.')
  assert.equal(await error({ ok: false, cancelled: true, error: 'x' }), 'Cancelled.')
  assert.equal(await error(() => Promise.reject(new Error('pipe closed'))), 'pipe closed')
  assert.equal(await error(() => { throw 5 }), 'The picture maker stopped without saying why.')
  engine(ok()); assert.match((await run('img', { reference: put('reference', 'blob:x') }) as any).error, /attached picture could not be read/); assert.equal(sent.length, 0)
  delete bridge.studioGenerate
  assert.match((await run('img') as any).error, /not connected/)
  await assert.rejects(R.startRun(ask('gone')), /not here any more/)
})

test('videos go one at a time, with the loop and the pin of the moment of the press, and a cancelled one lets the next go', async () => {
  engine(null, true)
  bridge.studioCancel = async () => ({ ok: true, state: 'interrupted' })
  C.usePick.getState().setLoop(true)
  const [a, b, c, p] = [await R.startRun(ask('h3')), await R.startRun(ask('h3')), await R.startRun(ask('h3')), await R.startRun(ask('img'))]
  C.usePick.getState().setLoop(false)
  await tick()
  assert.deepEqual(sent.map(s => s.jobId).sort(), [a, p].sort(), 'the picture does not wait')
  assert.deepEqual([a, b, c].map(R.isInLine), [false, true, true])
  assert.deepEqual(await R.cancelRun(b), { ok: true, state: 'before-queue' })
  await tick(); assert.equal(sent.length, 2, 'the third waits for the first, not for the cancelled one')
  assert.deepEqual(await R.cancelRun(a), { ok: true, state: 'interrupted' })
  await tick()
  assert.equal(sent[2].jobId, c)
  assert.match(sent[2].prompt, /Seamless loop/)
  answers[sent.findIndex(s => s.jobId === a)]!(ok([FILE(1), 'video'])); await tick()
  assert.deepEqual(R.runResult(a), { status: 'failed', error: 'Cancelled.' }, 'a late answer changes nothing')
  answers[2]!(ok([FILE(2), 'video']))
  assert.equal((await R.waitForRun(c)).status, 'completed')
  assert.deepEqual(await R.cancelRun(c), { ok: true, state: 'not-in-queue' })
  answers[1]!({ ok: false }); await R.waitForRun(p)
  await tick(); engine(ok([FILE(1), 'video'])); assert.equal((await run('h3')).status, 'completed', 'the line is free again')
})

test('Cancel says what happened', async () => {
  engine(null, true)
  const id = await R.startRun(ask('img'))
  for (const [cancel, want] of [
    [undefined, { ok: false, error: 'Cancel is not available in this version of the app' }],
    [async () => ({ ok: false, error: 'busy' }), { ok: false, error: 'busy' }],
    [async () => undefined, { ok: false, error: 'no answer' }],
    [async () => { throw new Error('pipe closed') }, { ok: false, error: 'pipe closed' }],
  ] as const) {
    bridge.studioCancel = cancel
    assert.deepEqual(await R.cancelRun(id), want)
    assert.equal(R.runResult(id), null, 'it keeps running')
  }
  bridge.studioCancel = async () => ({ ok: false, error: 'That run is not running any more.' })
  assert.deepEqual(await R.cancelRun('from-the-chat'), { ok: true, state: 'not-in-queue' })
  assert.deepEqual(R.runResult('from-the-chat'), { status: 'failed', error: 'Cancelled.' })
  answers[0]!(ok([FILE(1), 'image']))
  assert.equal((await R.waitForRun(id)).status, 'completed', 'a Cancel that failed does not spoil the result')
})

test('waiting for a run of an earlier session, and giving up on it', async () => {
  assert.deepEqual([R.runResult('old'), R.isOwnRun('old')], [undefined, false])
  const stop = new AbortController()
  const two = [R.waitForRun('old'), R.waitForRun('old'), assert.rejects(R.waitForRun('old', stop.signal), { name: 'AbortError' })]
  stop.abort()
  R.adoptResult('old', { status: 'completed', urls: ['u'] }); R.adoptResult('old', { status: 'failed', error: 'x' })
  assert.deepEqual((await Promise.all(two)).slice(0, 2), Array(2).fill({ status: 'completed', urls: ['u'] }))
  assert.ok(R.isOwnRun('old'))
  await assert.rejects(R.waitForRun('old', stop.signal), { name: 'AbortError' })
})

// ---- rows ---------------------------------------------------------------------------------------------
test('rows from an older version load unchanged, from either place, with working links', async () => {
  const old = [
    row('local-3', { createdAt: 3, favorite: true, settings: { steps: 8 }, editOf: { id: 'local-1', look: 'Clay', words: 'Make it clay.' }, meta: 'Changed' }),
    row('local-2', { requestId: 'local-2', surface: 'video', kind: 'video', createdAt: 2, badge: '0:05', status: 'running', urls: [] }),
    row('local-1#0', { createdAt: 1, status: 'failed', error: 'No' }),
  ]
  assert.deepEqual(await K.loadRows(box({ 'history.v1': old }), paper()), old)
  assert.deepEqual(await K.loadRows(broken, paper({ 'openhiggsfield.history.v1': old })), old)
  assert.deepEqual((await K.loadRows(box({ 'history.v1': [row('a', { urls: [FILE(1, 'png', 50001)] })] }), refusing))[0]!.urls, [FILE(1)])
  const done = row('local-2', { requestId: 'local-2', createdAt: 2 })
  assert.deepEqual(await K.loadRows(box({ 'history.v1': [done] }), paper({ 'openhiggsfield.history.v1': old })), [old[0], done, old[2]], 'finished wins over running')
  assert.deepEqual(await K.loadRows(box({ 'history.v1': 'no list' }), paper()), [])
  const b = box(), t = paper()
  await K.saveRows([...old, { id: 1 } as any], b, refusing); await K.saveRows(old, broken, t)
  assert.deepEqual([b.m.get('history.v1'), JSON.parse(t.m.get('openhiggsfield.history.v1')!)], [old, old])
  assert.deepEqual(await pageBox().read('nothing'), undefined)
})

test('which records are rows', () => {
  assert.ok(W.isRunRow(row('a')))
  for (const bad of [{ prompt: 1 }, { surface: 'audio' }, { urls: 'x' }, { createdAt: '1' }, { status: 'queued' }, { status: 'running' }, { requestId: 4 }, { favorite: 1 }, { settings: 'x' }]) assert.ok(!W.isRunRow(row('a', bad)), JSON.stringify(bad))
  assert.ok(!W.isRunRow(null))
})

test('facts of a run, and back out of its row', () => {
  const video = W.factsFor(ask('h3', {}, { words: ' waves ', dials: { aspectRatio: '9:16', duration: 70 } }), M.modelById('h3')!, 5)
  assert.deepEqual([video.prompt, video.ratio, video.meta, video.badge, video.createdAt], ['waves', '9 / 16', '70s', '1:10', 5])
  const look = W.factsFor(ask('edit', { reference: put('reference', FILE(1)) }, { words: 'Make it clay.', change: { of: 'local-1', ratio: '640 / 480', look: 'Clay' } }), M.modelById('edit')!, 5)
  assert.deepEqual([look.prompt, look.ratio, look.meta, look.settings, look.editOf], ['Clay', '640 / 480', 'Changed', {}, { id: 'local-1', url: FILE(1), look: 'Clay', words: 'Make it clay.' }])
  for (const facts of [video, look]) assert.deepEqual(W.factsOf(W.runningRow('local-9', facts)), facts)
  assert.ok(W.isRunRow(W.runningRow('local-9', video)))
  const [none] = W.finishedRows('local-9', video, { status: 'completed', urls: [] })
  assert.deepEqual([none!.id, none!.status, none!.error], ['local-9', 'failed', 'The picture maker stopped without saying why.'])
})

test('trimming, settling, stepping and the age of a row', () => {
  const rows = [row('r', { status: 'running', requestId: 'r', createdAt: 9 }), row('a', { createdAt: 8 }), row('b', { createdAt: 7 }), row('f', { createdAt: 6, favorite: true })]
  assert.equal(W.trimRows(rows, 4), rows)
  assert.deepEqual(W.trimRows(rows, 1).map(r => r.id), ['r', 'a', 'f'])
  assert.equal(W.settleRow(rows, 'deleted', [row('deleted')]), rows)
  assert.equal(W.settleRow(rows, 'a', [row('a#0')]), rows, 'a finished one is left alone')
  assert.deepEqual(W.settleRow(rows, 'r', [row('r#0', { createdAt: 9 }), row('r#1', { createdAt: 9 })]).map(r => r.id), ['r#0', 'r#1', 'a', 'b', 'f'])
  assert.deepEqual(W.joinRows([row('a', { createdAt: 5, prompt: 'saved' })], [row('a', { createdAt: 5, prompt: 'live' })]).map(r => r.prompt), ['live'])
  assert.deepEqual([W.neighbour(rows, 'a', 1)?.id, W.neighbour(rows, 'f', 1), W.neighbour(rows, 'r', -1), W.neighbour(rows, 'x', 1)], ['b', null, null, null])
  const min = 60_000
  assert.deepEqual([-5, 0.9, 5.9, 200, 3000].map(m => W.agoText(0, m * min)), ['just now', 'just now', '5 min ago', '3 hr ago', '2 d ago'])
})

test('the log of the engine and the grid', async () => {
  const log = (jobId: string, over = {}): any => ({ id: 'e-' + jobId, jobId, ts: 1000, modelId: 'm', modelName: 'Model', prompt: 'a barn', status: 'success', media: [{ url: 'u-' + jobId, type: 'image' }], ...over })
  const none = new Set<string>(), art = () => '', own = () => false
  const rows = E.foldLog([], [log('a'), log('b', { ts: 3000, request: { aspectRatio: '9:16' } }), log('c', { status: 'error', media: [] }), log('d', { modelId: 'music-sfx' })], none, art)
  assert.deepEqual(rows.map(r => [r.requestId, r.ratio]), [['b', '9 / 16'], ['a', '4 / 3']])
  assert.equal(E.foldLog(rows, [log('a')], none, art), rows)
  assert.equal(E.foldLog([row('a', { status: 'failed', urls: [], error: 'x' })], [log('a')], none, art)[0]!.status, 'completed')
  const t = paper()
  K.setHidden([rows[1]!], true, t)
  assert.deepEqual([...K.hiddenRuns(t)], ['a'])
  assert.equal(E.rowsFromLog([log('a')], [], K.hiddenRuns(t), art).length, 0)
  K.setHidden([rows[1]!], false, t); assert.equal(K.hiddenRuns(t).size, 0)
  const live = E.foldActive([], [{ jobId: 'chat-1', modelId: 'h3', startedAt: 5, kind: 'video', ratio: '16:9', duration: 5 }, { jobId: 's', modelId: 'music-x', startedAt: 5, kind: 'audio' }], none, own, art)
  assert.deepEqual(live.map(r => [r.id, r.status, r.settings]), [['chat-1', 'running', { aspectRatio: '16:9', duration: 5 }]])
  assert.equal(E.foldActive(live, [{ jobId: 'chat-1', modelId: 'h3', startedAt: 5, kind: 'video' }], none, own, art), live)
  assert.deepEqual(E.settledRuns(live, [log('chat-1')], none, own).get('chat-1'), { status: 'completed', urls: ['u-chat-1'] })
  assert.equal(E.settledRuns(live, [], null, own).size, 0, 'nothing is called lost when the engine did not answer')
  assert.match((E.settledRuns(live, [], none, own).get('chat-1') as any).error, /closed before this run finished/)
  const order: string[] = []
  bridge.studioActive = async () => { order.push('active'); return [{ jobId: 'j' }] }
  bridge.studioHistory = async () => { order.push('log'); return [log('a', { media: [{ url: FILE(1, 'png', 50001), type: 'image' }] })] }
  const state = await E.readEngine()
  assert.deepEqual([order, [...state!.active!], state!.log[0]!.media[0]!.url], [['active', 'log'], ['j'], FILE(1)])
  delete bridge.studioActive; assert.equal((await E.readEngine())!.active, null)
  delete bridge.studioHistory; assert.equal(await E.readEngine(), null)
  assert.equal(W.originalOf([row('local-1#0')], { id: 'local-1' })?.id, 'local-1#0')
})

test('the chat reads the page and fills it in, and starts nothing', async () => {
  engine(ok())
  assert.equal(await applySetup({ kind: 'video', model: 'h3', prompt: 'rain', shape: '9:16', seconds: 99, loop: true }), null)
  assert.deepEqual(await createSnapshot(), { kind: 'video', model: 'h3', shape: '9:16', seconds: 10, loop: true, prompt: 'rain' })
  assert.match((await applySetup({ kind: 'image', model: 'gone' }))!, /not in the studio any more/)
  await applySetup({ kind: 'image', model: '', prompt: 'a lamp' })
  assert.deepEqual([C.usePick.getState().surface, C.usePictureWords.getState().text], ['image', 'a lamp'])
  assert.equal(sent.length, 0)
})

test('backgrounds, file names, saving and the time left', async () => {
  assert.equal(tileArt('image', 'local-1#0'), tileArt('image', 'local-1#0'))
  assert.equal(new Set(Array.from({ length: 60 }, (_, i) => tileArt('image', 'local-1#' + i))).size, 60)
  assert.ok(!/NaN|undefined/.test(tileArt('video', '')) && GRAIN.startsWith('url("data:image/svg+xml,') && !GRAIN.slice(5, -2).includes('"'))
  assert.equal(mediaFileName(row('a', { prompt: '  A red, Barn! ' }), 0), 'studio-a-red-barn-1.png')
  assert.equal(mediaFileName(row('a', { prompt: '日本', kind: 'video', urls: ['http://127.0.0.1:1/x.WEBM?a=b'] }), 1), 'studio-video-2.webm')
  assert.equal(mediaFileName(row('a', { prompt: 'x'.repeat(43) + ' yy', kind: 'video', urls: ['http://127.0.0.1:1/x'] }), 0), `studio-${'x'.repeat(24)}-yy-1.mp4`)
  bridge.studioFetchMedia = async () => ({ ok: false })
  assert.equal(await saveMedia('nonsense', 'a.png'), false)
  assert.deepEqual([null, 0, -1, NaN, Infinity, 0.2, 44.1, 59.5, 119.7, 130].map(timeLeft), [null, null, null, null, null, '~1s', '~45s', '~1m', '~2m', '~2m 10s'])
})
