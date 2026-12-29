// Studio runs: attachments reach the engine, results made elsewhere show up, and tiles left by an earlier session settle.
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import * as E from '../src/figgsfield/core/engineLog.ts'
import { settleRow } from '../src/figgsfield/core/runRows.ts'
import type { RunRow } from '../src/figgsfield/core/runRows.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const PNG = 'data:image/png;base64,aGVsbG8='
const LINK = 'http://127.0.0.1:37840/output-0123456789abcdef0123.png'
const CLIP = 'http://127.0.0.1:37840/output-0123456789abcdef0124.mp4'

/** The real runs module (the one Generate calls), with the engine bridge replaced by a recorder. */
const sent: any[] = []
const mod = (async () => {
  ;(globalThis as any).window = { dispatchEvent: () => true, cc: {
    modelsCatalog: async () => [
      { id: 'vid', name: 'minimax_h3.safetensors', base: 'MiniMax H3', compatible: true, action: 'load' },
      { id: 'h3f', name: 'vdn-minimax-h3', base: 'MiniMax H3', compatible: true, action: 'load', frames: true },
      { id: 'img', name: 'krea2.safetensors', base: 'Krea 2', compatible: true, action: 'generate' },
    ],
    studioGenerate: async (p: any) => { sent.push(p); return { ok: true, record: { media: [{ url: LINK, type: 'image' }] } } },
  } }
  const r = await build({ stdin: { contents: `export * from './runs'; export { readModels } from './models'; export { usePick } from './choices'; export { setRemixPin } from '../../lib/remix'`, resolveDir: path.join(here, '../src/figgsfield/core'), loader: 'ts' }, bundle: true, write: false, format: 'esm', platform: 'browser', logLevel: 'silent' })
  const m = await import('data:text/javascript;base64,' + Buffer.from(r.outputFiles[0].text).toString('base64'))
  await m.readModels()
  return m
})()
async function run(model: string, media: Record<string, { id: string; url: string; role: string }[]>) {
  const m = await mod
  sent.length = 0
  const requestId = await m.startRun({ modelId: model, words: 'a barn', inputs: media, dials: {} })
  for (let i = 0; i < 100 && m.runResult(requestId) === null; i++) await new Promise(r => setTimeout(r, 5))
  return { payload: sent[0], outcome: m.runResult(requestId) }
}
const item = (role: string, url: string) => [{ id: role, role, url }]

test('a picture and a clip picked from Generations reach the engine, as start frame, reference and video', async () => {
  for (const role of ['reference', 'start']) {
    const { payload, outcome } = await run('vid', { [role]: item(role, LINK), video: item('video', CLIP) })
    assert.deepEqual(payload.image, { url: LINK }, role)
    assert.deepEqual(payload.video, { url: CLIP })
    assert.equal(outcome.status, 'completed')
  }
  assert.deepEqual((await run('img', { reference: item('reference', LINK) })).payload.image, { url: LINK })
  assert.equal((await run('img', { reference: item('reference', PNG) })).payload.image.dataBase64, 'aGVsbG8=', 'an upload still goes as its bytes')
  assert.equal((await run('img', {})).payload.image, null)
})

test('an attachment that cannot be read stops the run with a plain message', async () => {
  for (const url of ['blob:file:///gone', 'https://example.com/a.png', 'data:image/png;base64,']) {
    const { payload, outcome } = await run('vid', { reference: item('reference', url) })
    assert.equal(payload, undefined, 'nothing was sent for ' + url)
    assert.equal(outcome.status, 'failed')
    assert.match(outcome.error, /attached picture could not be read, so nothing was made/)
  }
  assert.match((await run('vid', { video: item('video', 'blob:x') })).outcome.error, /attached video could not be read/)
})

test('with a start frame and a reference, the note names the one that is sent', async () => {
  const { pictureNote } = await import('../src/figgsfield/core/attach.ts')
  const both = [...item('start', PNG), ...item('reference', LINK)] as never[]
  assert.match(pictureNote(both, ['start', 'reference', 'video'])!, /reference will be used, the start frame will not/)
  assert.deepEqual((await run('vid', { start: item('start', PNG), reference: item('reference', LINK) })).payload.image, { url: LINK })
  assert.equal(pictureNote(both, ['reference']), null, 'a start frame this model does not take is not shown, so there is no note')
  assert.equal(pictureNote(item('start', PNG) as never[], ['start', 'reference']), null)
})

test('on a model that takes frames, the start and end frame are sent as exact frames', async () => {
  const start = item('start', PNG), end = item('end', LINK), reference = item('reference', LINK), video = item('video', CLIP)
  const both = (await run('h3f', { start, end })).payload
  assert.equal(both.frames, true)
  assert.equal(both.image.dataBase64, 'aGVsbG8=')
  assert.deepEqual([both.lastImage, both.video], [{ url: LINK }, null])
  const alone = (await run('h3f', { start })).payload
  assert.deepEqual([alone.frames, alone.image.dataBase64, alone.lastImage], [true, 'aGVsbG8=', null])
  const last = (await run('h3f', { end })).payload
  assert.deepEqual([last.frames, last.image, last.lastImage], [true, null, { url: LINK }])
  const all = (await run('h3f', { end, reference, video })).payload
  assert.deepEqual([all.frames, all.image, all.lastImage, all.video], [true, null, { url: LINK }, null])
  assert.match((await run('h3f', { start, end: item('end', 'blob:x') })).outcome.error, /attached picture could not be read/)
})

test('a start frame next to a reference or a clip, and models without frames, send what they always sent', async () => {
  const start = item('start', LINK)
  for (const [model, media] of [['h3f', { start, reference: item('reference', LINK) }], ['h3f', { start, video: item('video', CLIP) }], ['h3f', {}], ['vid', { start }]] as const) {
    const { payload } = await run(model, media)
    assert.equal('frames' in payload || 'lastImage' in payload, false, model + ' ' + Object.keys(media))
    assert.deepEqual(payload.image, 'start' in media ? { url: LINK } : null)
  }
})

test('a model that needs a picture says so until a start picture is there', async () => {
  const { fitSlots, startPictureNote } = await import('../src/figgsfield/core/attach.ts')
  const ref = item('reference', LINK) as never[], start = item('start', CLIP) as never[]
  assert.deepEqual(fitSlots(ref, true).map(i => [i.role, i.url]), [['start', LINK]], 'a picture sent from another page is the start')
  for (const [list, url] of [[[...ref, ...start], CLIP], [[...start, ...ref], LINK], [[...start, ...item('end', 'e') as never[], ...ref], LINK]] as const) assert.deepEqual(fitSlots(list as never[], true).filter(i => i.role !== 'end').map(i => [i.role, i.url]), [['start', url]], 'the newest is used')
  assert.equal(fitSlots(ref, undefined), ref)
  const none = () => false
  assert.match(startPictureNote(true, none)!, /Add a start picture first/)
  assert.match(startPictureNote(true, r => r === 'end')!, /Add a start picture first/)
  assert.equal(startPictureNote(true, r => r === 'start'), null)
  assert.equal(startPictureNote(undefined, none), null)
})

test('the words above the prompt say what the frames do', async () => {
  const { framesHint, pictureNote } = await import('../src/figgsfield/core/attach.ts')
  const roles = ['start', 'end', 'reference', 'video'] as const
  const of = (...r: string[]) => r.flatMap(x => item(x, LINK)) as never[]
  assert.match(framesHint(of('start', 'end'), roles)!, /opens on the start frame and finishes on the end frame/)
  assert.match(framesHint(of('end'), roles)!, /^The video finishes on the end frame/)
  assert.match(framesHint(of('start'), roles)!, /Add an end frame/)
  assert.match(framesHint(of('end'), roles, true)!, /Seamless loop is not used/)
  for (const set of [[], ['reference'], ['start', 'video'], ['end', 'video']]) assert.equal(framesHint(of(...set), roles), null, set.join())
  assert.equal(framesHint(of('start', 'end'), ['start', 'reference', 'video']), null)
  assert.match(pictureNote(of('end', 'reference'), roles)!, /only the start and end frames are used/)
  assert.match(pictureNote(of('end', 'video'), roles)!, /only the start and end frames are used/)
})

test('the seamless loop text stays out of a run with an end frame', async () => {
  const m = await mod
  m.usePick.getState().setLoop(true)
  try {
    assert.match((await run('h3f', { start: item('start', LINK) })).payload.prompt, /Seamless loop/)
    assert.equal((await run('h3f', { end: item('end', LINK) })).payload.prompt, 'a barn')
  } finally { m.usePick.getState().setLoop(false) }
})

const art = () => ''
const row = (id: string, over = {}): RunRow => ({ id, requestId: id.split('#')[0], surface: 'image', modelId: 'm', modelLabel: 'M', prompt: 'p-' + id, ratio: '1 / 1', meta: '', kind: 'image', urls: [], status: 'completed', art: '', createdAt: 1000, ...over })
const log = (jobId: string, over = {}): E.LoggedRun => ({ id: 'e-' + jobId, jobId, ts: 2000, modelId: 'm', modelName: 'M', prompt: 'x', status: 'success', media: [{ url: 'http://x/' + jobId + '.png', type: 'image' }], ...over })

test('reading the log again adds new results once, keeps favourites and leaves deleted runs out', () => {
  const rows = [row('mine', { favorite: true, urls: ['http://x/mine.png'] }), row('busy', { status: 'running' })]
  const engine = [log('mine'), log('busy'), log('chat', { ts: 3000 }), log('gone')]
  const once = E.foldLog(rows, engine, new Set(['gone']), art)
  assert.deepEqual(once.map(r => r.requestId).sort(), ['busy', 'chat', 'mine'])
  assert.equal(once.find(r => r.requestId === 'mine')!.favorite, true)
  assert.equal(once.find(r => r.requestId === 'busy')!.status, 'running', 'a run of this session is settled by its own watch')
  assert.equal(E.foldLog(once, engine, new Set(['gone']), art), once, 'reading again changes nothing')
})

test('a run called failed that finished after all gets its result, on one tile', () => {
  const out = E.foldLog([row('a#0', { status: 'failed', error: 'x' }), row('a#1', { status: 'failed', error: 'x' }), row('b', { status: 'failed', error: 'Cancelled.' })], [log('a'), log('b', { status: 'error', media: [] })], new Set(), art)
  assert.deepEqual(out.map(r => [r.id, r.status, r.urls.length]), [['a#0', 'completed', 1], ['b', 'failed', 0]])
})

test('tiles left on Rendering follow the engine record', () => {
  const rows = ['done', 'clip', 'bad', 'going', 'queue', 'lost', 'own'].map(id => row(id, { status: 'running' }))
  const engine = [log('done'), log('clip', { media: [{ url: 'http://x/c.mp4', type: 'video' }] }), log('bad', { status: 'error', error: 'Out of memory', media: [] }), log('going', { status: 'running', media: [] }), log('own')]
  const own = (id: string) => id === 'own'
  const out = E.settledRuns(rows, engine, new Set(['queue']), own)
  assert.deepEqual(out.get('done'), { status: 'completed', urls: ['http://x/done.png'] })
  assert.deepEqual(out.get('clip'), { status: 'completed', urls: ['http://x/c.mp4'] })
  assert.deepEqual(out.get('bad'), { status: 'failed', error: 'Out of memory' })
  assert.equal((out.get('lost') as any).status, 'failed')
  for (const id of ['going', 'queue', 'own']) assert.equal(out.has(id), false, id + ' keeps waiting')
  assert.equal(E.settledRuns(rows, engine, null, own).has('lost'), false, 'not called lost while the engine cannot be asked')
})

test('an adopted outcome ends the wait, and never replaces one of this session', async () => {
  const m = await mod
  m.adoptResult('old', { status: 'completed', urls: [LINK] })
  assert.equal(m.runResult('old').status, 'completed')
  m.adoptResult('old', { status: 'failed', error: 'x' })
  assert.equal(m.runResult('old').status, 'completed')
})

test('a video in line is made with the loop choice and the Remix values it was pressed with', async () => {
  const m = await mod
  const go = async (change: () => void) => {
    sent.length = 0
    const plane = { modelId: 'vid', words: 'a barn', inputs: {}, dials: {} }
    const ids = [await m.startRun(plane), await m.startRun(plane)]
    change()
    for (let i = 0; i < 200 && ids.some(id => m.runResult(id) === null); i++) await new Promise(r => setTimeout(r, 5))
    return sent.slice()
  }
  try {
    m.usePick.getState().setLoop(false); m.setRemixPin(null)
    const plain = await go(() => { m.usePick.getState().setLoop(true); m.setRemixPin({ modelId: 'vid', label: 'x', engine: { seed: 7 } }) })
    assert.deepEqual(plain.map(p => [p.prompt, p.settings.seed]), [['a barn', undefined], ['a barn', undefined]])
    const pinned = await go(() => { m.usePick.getState().setLoop(false); m.setRemixPin(null) })
    assert.equal(pinned.length, 2)
    for (const p of pinned) { assert.match(p.prompt, /Seamless loop/); assert.equal(p.settings.seed, 7) }
  } finally { m.usePick.getState().setLoop(false); m.setRemixPin(null) }
})

const job = (jobId: string, over = {}): E.ActiveJob => ({ jobId, modelId: 'h3', modelTitle: 'MiniMax H3', prompt: 'rain '.repeat(200), kind: 'video', ratio: '9:16', duration: 10, startedAt: 5000, ...over })
const none = () => false

test('work started outside the grid gets a running tile at once, with its whole prompt and dials', () => {
  const out = E.foldActive([row('old')], [job('chat-1'), job('chat-2', { kind: 'image', ratio: null, duration: null })], new Set(), none, art)
  assert.deepEqual(out.map(r => r.id).sort(), ['chat-1', 'chat-2', 'old'])
  const tile = out.find(r => r.id === 'chat-1')!
  assert.deepEqual([tile.status, tile.requestId, tile.surface, tile.kind, tile.modelId, tile.modelLabel, tile.ratio, tile.createdAt], ['running', 'chat-1', 'video', 'video', 'h3', 'MiniMax H3', '9 / 16', 5000])
  assert.equal(tile.prompt, 'rain '.repeat(200)); assert.deepEqual(tile.settings, { aspectRatio: '9:16', duration: 10 })
  assert.equal(E.foldActive(out, [job('chat-1'), job('chat-2')], new Set(), none, art), out, 'asked again, nothing changes')
})

test('no tile for sound, for runs taken off by hand, for own runs, or for one the log already brought in', () => {
  const rows = [row('done'), row('mine#0', { requestId: 'mine', status: 'running' })]
  const jobs = [job('song', { modelId: 'music-yue2', kind: 'audio' }), job('odd', { modelId: 'music-x' }), job('what', { kind: null }), job('gone'), job('own'), job('done'), job('mine')]
  assert.equal(E.foldActive(rows, jobs, new Set(['gone']), id => id === 'own', art), rows)
})

test('a tile from the running list settles into its media, Cancelled or failed, on the same tile', () => {
  const rows = E.foldActive([], [job('ok'), job('stop'), job('bad')], new Set(), none, art)
  const engine = [log('ok', { media: [{ url: 'http://x/ok.mp4', type: 'video' }] }), log('stop', { status: 'error', error: 'Cancelled.', media: [] }), log('bad', { status: 'error', error: 'Out of memory', media: [] })]
  assert.equal(E.settledRuns(rows, [], new Set(['ok', 'stop', 'bad']), none).size, 0, 'still going')
  const out = E.settledRuns(rows, engine, new Set(), none)
  assert.deepEqual([out.get('ok'), out.get('stop'), out.get('bad')], [{ status: 'completed', urls: ['http://x/ok.mp4'] }, { status: 'failed', error: 'Cancelled.' }, { status: 'failed', error: 'Out of memory' }])
  assert.equal(E.foldLog(rows, engine, new Set(), art).length, 3, 'the finished record does not add a second tile')
})

test('a tile from the running list keeps what the run was made with once the log has it', async () => {
  const terminal = (r: RunRow): RunRow => ({ ...r, status: 'completed', urls: ['http://x/v.mp4'] })
  const engine = [log('effect-1', { settings: { steps: 30, seed: 7, loraStrength: 0.6 }, request: { aspectRatio: '1:1' }, media: [{ url: 'http://x/v.mp4', type: 'video' }] })]
  const [tile] = E.foldActive([], [job('effect-1', { ratio: null, duration: 5 })], new Set(), none, art)
  for (const rows of [[tile], settleRow([tile], 'effect-1', [terminal(tile)])]) {
    const once = E.foldLog(rows, engine, new Set(), art)
    assert.deepEqual(once.map(r => [r.settings, r.ratio]), [[{ steps: 30, seed: 7, loraStrength: 0.6, duration: 5 }, '1 / 1']])
    assert.equal(E.foldLog(once, engine, new Set(), art), once, 'reading again changes nothing')
  }
  const own = [row('local-1', { settings: { steps: 8 } })]
  assert.equal(E.foldLog(own, [log('local-1', { settings: { steps: 30, seed: 1 } })], new Set(), art), own, 'the page keeps its own runs as they are')
})

test('a tile that appears while the log is being read is not called lost', () => {
  const src = readFileSync(path.join(here, '../src/figgsfield/ui/usePageRuns.ts'), 'utf8')
  const refresh = src.slice(src.indexOf('const refresh = useCallback'), src.indexOf('}, []);', src.indexOf('const refresh = useCallback')))
  assert.ok(refresh.indexOf('const before = live.current') > 0 && refresh.indexOf('const before = live.current') < refresh.indexOf('await readEngine()')); assert.match(refresh, /settle\(before, engine\)/)
  assert.match(src, /const settle = \(waiting[\s\S]{0,160}settledRuns\(waiting, /, 'and settle looks at nothing but those')
})

test('a half filled Effects form stays when the chat brings the grid to the front', () => {
  const src = readFileSync(path.join(here, '../src/views/CreativeStudio.tsx'), 'utf8')
  assert.match(src, /\(effectsOpened \|\| disclosure === 'effects'\) && .*display: disclosure === 'effects' \? undefined : 'none'.*<StudioEffects \/>/)
})

test('a changed picture started elsewhere learns from the log what it was changed from', () => {
  const rows = E.foldActive([], [job('look', { kind: 'image', ratio: '640 / 480', prompt: 'long words' })], new Set(), none, art)
  assert.equal(rows[0].ratio, '640 / 480'); assert.equal(rows[0].settings, undefined)
  const [r] = E.foldLog(rows, [log('look', { status: 'running', media: [], prompt: 'Film', editOf: { id: 'a', url: 'u' }, request: { prompt: 'long words', edit: { look: 'Film' } } })], new Set(), art)
  assert.deepEqual([r.prompt, r.editOf], ['Film', { id: 'a', url: 'u', look: 'Film', words: 'long words' }])
})

test('the chat gets what the page is set to, and can fill the page in without starting anything', async () => {
  const r = await build({ stdin: { contents: `export * from './chatSetup'; export { useVideoWords } from './choices'; export { toStudioModel } from './modelRows'`, resolveDir: path.join(here, '../src/figgsfield/core'), loader: 'ts' }, bundle: true, write: false, format: 'esm', platform: 'browser', logLevel: 'silent' })
  await mod
  const m = await import('data:text/javascript;base64,' + Buffer.from(r.outputFiles[0].text).toString('base64'))
  const wan = m.toStudioModel({ id: 'w', name: 'wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors', base: 'Wan 2.2', compatible: true, action: 'load', frames: true, needsPicture: true })
  assert.deepEqual([wan.label, wan.roles, wan.needsPicture, wan.settings.duration], ['Wan 2.2 photo to video', { start: 1, end: 1 }, true, { type: 'range', min: 3, max: 5, default: 5 }])
  sent.length = 0
  assert.equal(await m.createSnapshot(), null, 'no model picked yet')
  assert.equal(await m.applySetup({ kind: 'video', model: 'vid', prompt: 'fog', shape: '9:16', seconds: 10, loop: true }), null)
  assert.deepEqual(await m.createSnapshot(), { kind: 'video', model: 'vid', shape: '9:16', seconds: 10, loop: true, prompt: 'fog' })
  assert.equal(await m.applySetup({ kind: 'video', model: 'vid', seconds: 99 }), null)
  assert.deepEqual(await m.createSnapshot(), { kind: 'video', model: 'vid', shape: '9:16', seconds: 10, loop: true, prompt: 'fog' }, 'only what is given changes, and never to a length the model cannot make')
  assert.match(await m.applySetup({ kind: 'image', model: 'gone', prompt: 'x' }), /not in the studio any more/)
  await m.applySetup({ kind: 'image', model: 'img', prompt: 'cat' })
  const s = await m.createSnapshot(); assert.deepEqual([s.kind, s.loop, s.prompt], ['image', false, 'cat']); assert.equal(m.useVideoWords.getState().text, 'fog')
  assert.equal(sent.length, 0)
})
