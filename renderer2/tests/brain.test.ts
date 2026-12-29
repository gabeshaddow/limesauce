import assert from 'node:assert/strict'
import { test } from 'node:test'
import { citedNotes, citedStudioIq, isStudioIqPath, pathForNote, saveTitle, saveBody, primaryAnswer, BRAIN_FOLDER } from '../src/lib/brain.ts'

test('citations are parsed once each, aliases and headings stripped', () => {
  assert.deepEqual(citedNotes('See [[Lofi Lounge]] and [[xport-studio|Xport]] and [[Open Loops#Latest]] and [[Lofi Lounge]].'), ['Lofi Lounge', 'xport-studio', 'Open Loops'])
  assert.deepEqual(citedNotes('no links'), [])
})

test('cited names map back to context paths', () => {
  const src = ['2 Business/Lofi Lounge.md', '0 Home/Current Priorities.md']
  assert.equal(pathForNote('Lofi Lounge', src), '2 Business/Lofi Lounge.md')
  assert.equal(pathForNote('current priorities', src), '0 Home/Current Priorities.md')
  assert.equal(pathForNote('Missing', src), null)
})

test('save note goes to 3 Projects/Brain with brain + mode tags and a Related line', () => {
  const now = new Date(2026, 9, 16, 9, 5)
  const b = saveBody({ question: 'What should I sell next? #now', answer: 'Use [[Beat Lab and Xport Studio]].', mode: 'ideas', modeLabel: 'Ideas', provider: 'qwen', sources: ['2 Business/Beat Lab and Xport Studio.md'], now })
  assert.equal(b.folder, BRAIN_FOLDER)
  assert.deepEqual(b.tags, ['brain', 'ideas'])
  assert.equal(b.title, '2026-10-16 0905 Ideas - What should I sell next now')
  assert.match(b.content, /Related: \[\[Beat Lab and Xport Studio\]\]/)
  assert.match(b.content, /- 2 Business\/Beat Lab and Xport Studio\.md/)
  assert.equal(saveTitle('a/b:c', 'Ask', now), '2026-10-16 0905 Ask - a b c')
})

test('conversation continues with the chosen provider answer when it succeeded', () => {
  const a = [{ provider: 'qwen', ok: true, content: 'q' }, { provider: 'claude', ok: true, content: 'c' }]
  assert.equal(primaryAnswer(a, 'claude')!.content, 'c')
  assert.equal(primaryAnswer([{ provider: 'claude', ok: false }, { provider: 'qwen', ok: true, content: 'q' }], 'claude')!.content, 'q')
})

test('Studio IQ Coach citations: [Studio IQ: Section] parsed once each; Studio IQ context paths are not vault notes', () => {
  assert.deepEqual(citedStudioIq('Rain works [Studio IQ: Niche outliers], post Fri [Studio IQ: Best time to post] and [Studio IQ: Niche outliers]. See [[Open Loops]].'), ['Niche outliers', 'Best time to post'])
  assert.deepEqual(citedStudioIq('no tags [[Note]]'), [])
  assert.equal(isStudioIqPath('Studio IQ: Latest ideas'), true)
  assert.equal(isStudioIqPath('3 Projects/Studio IQ notes.md'), false)
})
