import test from 'node:test'
import assert from 'node:assert'
import { keepPresent } from '../src/lib/exampleFiles.ts'
import { presentExample } from '../src/lib/engineExamples.ts'

test('examples: only those whose files are here, with this PC\'s URLs; nothing while checking', () => {
  const list = [{ id: 'a', url: 'file:///{MODELS_ROOT}/a.mp4', poster: 'file:///{MODELS_ROOT}/a.jpg' }, { id: 'b', url: 'file:///{HOME}/b.jpg' }]
  assert.deepEqual(keepPresent(list, null), [])
  assert.deepEqual(keepPresent(list, { 'file:///{MODELS_ROOT}/a.mp4': 'file:///M:/a.mp4' }), [{ id: 'a', url: 'file:///M:/a.mp4', poster: undefined }])
  const ex = { url: 'file:///{HOME}/b.jpg', type: 'image' as const, source: 'own' as const }
  assert.equal(presentExample(ex, null), undefined)
  assert.equal(presentExample(ex, {}), undefined)
  assert.equal(presentExample(ex, { 'file:///{HOME}/b.jpg': 'file:///H:/b.jpg' })?.url, 'file:///H:/b.jpg')
})
