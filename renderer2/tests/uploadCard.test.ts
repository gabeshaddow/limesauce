// The upload card on Schedule post and the thumbnail hand-off. Run: node --test tests/uploadCard.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { askThumbnailFor, clearThumbnailAsk, onThumbnailAsked } from '../src/lib/thumbFor.ts'

const src = (rel: string) => fs.readFileSync(new URL('../src/' + rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const card = src('components/UploadCard.tsx')

test('the card sends only from its two buttons', () => {
  assert.doesNotMatch(card, /post(<[^(]*>)?\('(drafts|approve)'/)
  const calls = [...card.matchAll(/send\('(drafts|approve)'\)/g)]
  assert.deepEqual(calls.map(m => m[1]), ['drafts', 'approve'])
  for (const m of calls) assert.match(card.slice(0, m.index), /onClick=\{\(\) => \{ void $/)
  assert.match(card, /await saving\.current\n    if \(unsaved\.current\.size\)/, 'the last typed text is saved before anything is sent')
})

test('the card has no lime button, no em dash and no emoji', () => {
  assert.doesNotMatch(card, /btn-accent|variant="primary"/)
  for (const f of ['components/UploadCard.tsx', 'lib/thumbFor.ts', 'lib/postApi.ts']) assert.doesNotMatch(src(f), /\u2014|\p{Extended_Pictographic}/u, f)
})

test('Schedule post has the card and a plain Make a YouTube upload button', () => {
  const page = src('views/Post.tsx')
  assert.match(page, /<UploadCard job=\{job\}/)
  assert.match(page, /className="btn" [^\n]*start\(true\)/)
})

test('Thumbnail maker only fills its form from the hand-off', () => {
  const t = src('components/ThumbnailMaker.tsx')
  const effect = t.split('\n').find(l => l.includes('useEffect(() => onThumbnailAsked'))!
  assert.ok(effect)
  assert.doesNotMatch(effect, /call\(|make\(/)
  assert.match(t, /\{forPost && <button[^\n]*Use for this upload/)
})

test('a waiting thumbnail request reaches a page that opens later, until it is cleared', () => {
  const x = { jobId: 'j', versionId: 'v', title: 'My video', file: 'C:/v.mp4' }
  const got: unknown[] = []
  askThumbnailFor(x)
  onThumbnailAsked(r => got.push(r))()
  assert.deepEqual(got, [x])
  clearThumbnailAsk()
  onThumbnailAsked(r => got.push(r))()
  assert.equal(got.length, 1)
})
