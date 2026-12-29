import assert from 'node:assert/strict'
import { test } from 'node:test'
import { filterAssets, originLabel, originsOf, assetLine, asPostSource, type Asset } from '../src/lib/assets.ts'

const A = (o: Partial<Asset>): Asset => ({ id: 'a_1', file: 'C:/x.mp4', url: 'file:///C:/x.mp4', type: 'video', origin: 'Clips', kind: 'clip', title: 'Big moment', size: 1, mtime: 1, at: '', source: { tool: 'Clips', jobId: 'j' }, parents: [], probe: null, transcript: null, scores: {}, published: [], tags: [], ...o })

test('picker filters by origin chip and every search word, origins in a fixed order', () => {
  const list = [A({ id: '1' }), A({ id: '2', origin: 'Music', type: 'audio', kind: 'song', title: 'MusicStudio 00006' }), A({ id: '3', origin: 'Recipes', title: 'Release a song review' })]
  assert.deepEqual(originsOf(list), ['Recipes', 'Clips', 'Music'])
  assert.deepEqual(filterAssets(list, { origin: 'Music' }).map(a => a.id), ['2'])
  assert.deepEqual(filterAssets(list, { q: 'big MOMENT' }).map(a => a.id), ['1'])
  assert.deepEqual(filterAssets(list, { q: 'song release' }).map(a => a.id), ['3'])
})

test('search finds a file by the origin name on screen and by its old stored name', () => {
  const list = [A({ id: '1', origin: 'Mission Control', title: 'Holiday' }), A({ id: '2', origin: 'NEXORA', title: 'Dance' }), A({ id: '3' })]
  assert.deepEqual(list.map(a => originLabel(a.origin)), ['LimeSauce', 'Character swap', 'Clips'])
  for (const [q, id] of [['limesauce', '1'], ['mission control', '1'], ['character swap', '2'], ['nexora', '2']]) assert.deepEqual(filterAssets(list, { q }).map(a => a.id), [id], q)
  assert.deepEqual(filterAssets(list, { origin: 'NEXORA' }).map(a => a.id), ['2'], 'the filter keeps the stored key')
})

test('tile line is plain: kind, length, size, score, posted', () => {
  assert.equal(assetLine(A({ probe: { duration: 83, width: 1080, height: 1920, fps: 30, vcodec: 'h264', acodec: 'aac', bitrate: 1 }, scores: { viral: 74 }, published: [{ account: 'g', platform: 'TikTok', at: null, ref: null }] })), 'clip · 1:23 · 1080x1920 · score 74 · posted')
  assert.equal(assetLine(A({ probe: { duration: 12.4, width: null, height: null, fps: null, vcodec: null, acodec: 'mp3', bitrate: 1 }, kind: 'song' })), 'song · 12 s')
})

test('an asset becomes a Post Studio source without re-picking the file', () => {
  const s = asPostSource(A({ scores: { viral: 80 }, hook: 'Wait' }))
  assert.deepEqual([s.id, s.kind, s.file, s.hook, s.score], ['asset:a_1', 'clip', 'C:/x.mp4', 'Wait', 80])
  assert.equal(asPostSource(A({ type: 'image', kind: 'still' })).kind, 'image')
})
