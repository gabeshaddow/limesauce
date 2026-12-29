// Media URL re-resolution. Run: node --test tests/mediaUrl.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { fixMediaUrl, fixMediaDeep, migrateStoredMedia, MEDIA_PORT_DEFAULT } from '../src/lib/mediaUrl.ts'

test('stale media-server ports move to the live port, by file identity', () => {
  assert.equal(fixMediaUrl('http://127.0.0.1:60800/output-452ed2e01d4a73b7dfc1.png', 37840), 'http://127.0.0.1:37840/output-452ed2e01d4a73b7dfc1.png')
  assert.equal(fixMediaUrl('http://localhost:51517/0123456789abcdef0123.jpg?x=1', 37841), 'http://127.0.0.1:37841/0123456789abcdef0123.jpg?x=1')
  assert.equal(fixMediaUrl('http://127.0.0.1:37840/output-452ed2e01d4a73b7dfc1.mp4', 37840), 'http://127.0.0.1:37840/output-452ed2e01d4a73b7dfc1.mp4')
  assert.equal(MEDIA_PORT_DEFAULT, 37840)
})

test('other servers and plain files are left alone', () => {
  for (const u of ['http://127.0.0.1:8188/view?filename=a.png&type=output', 'http://127.0.0.1:18744/videos/job/clip.mp4', 'file:///D:/ComfyUI/output/a.png', 'blob:abc', 'data:image/png;base64,AA', '']) assert.equal(fixMediaUrl(u, 37840), u)
})

test('paths under the old model library map to ~/models', () => {
  assert.equal(fixMediaUrl('file:///C:/Users/sam/OneDrive/Desktop/models/_model_browser/media/a_0.jpg'), 'file:///C:/Users/sam/models/_model_browser/media/a_0.jpg')
})

test('deep rewrite keeps identity when nothing changes and rewrites nested records', () => {
  const clean = { urls: ['file:///a.png'], n: 1 }
  assert.equal(fixMediaDeep(clean, 37840), clean)
  const rec = { state: { items: [{ id: 'x', url: 'http://127.0.0.1:60800/output-452ed2e01d4a73b7dfc1.png' }] }, version: 0 }
  const fixed = fixMediaDeep(rec, 37840)
  assert.notEqual(fixed, rec)
  assert.equal(fixed.state.items[0].url, 'http://127.0.0.1:37840/output-452ed2e01d4a73b7dfc1.png')
  assert.equal(rec.state.items[0].url, 'http://127.0.0.1:60800/output-452ed2e01d4a73b7dfc1.png', 'input not mutated')
})

test('saved localStorage records are migrated once and stay put', () => {
  const store = new Map<string, string>([
    ['openhiggsfield.history.v1', JSON.stringify([{ id: 'r', urls: ['http://127.0.0.1:60800/output-452ed2e01d4a73b7dfc1.png'] }])],
    ['openhiggsfield.videoMedia.v1', JSON.stringify({ state: { items: [] }, version: 0 })],
  ])
  const ls = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) } }
  assert.deepEqual(migrateStoredMedia(ls, 37840), ['openhiggsfield.history.v1'])
  assert.match(store.get('openhiggsfield.history.v1')!, /127\.0\.0\.1:37840\/output-/)
  assert.deepEqual(migrateStoredMedia(ls, 37840), [])
})
