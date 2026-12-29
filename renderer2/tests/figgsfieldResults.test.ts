// Figgsfield results: how the grid lies, what the selection bar says, and what a cancelled or failed tile shows.
// Run: node --test tests/figgsfieldResults.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { clock, gridShape, pickText, shapeSize, shortPrompt } from '../src/figgsfield/ui/results/resultText.ts'

const src = (f: string) => fs.readFileSync(new URL('../src/figgsfield/ui/results/' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('the grid has 4, 3, 2 or 1 columns by its own width, and tiles stay 4:3', () => {
  assert.deepEqual([1200, 820, 819, 640, 639, 420, 419].map(w => gridShape(w).columns), [4, 4, 3, 3, 2, 2, 1])
  assert.equal(gridShape(1216).tileHeight, (1216 - 48) / 4 * 0.75)
  assert.equal(gridShape(1216).tight, false)
  assert.equal(gridShape(900).tight, true, 'four tiles of 213 px have no room for big buttons')
  assert.deepEqual(gridShape(0), { columns: 1, tileHeight: 240, tight: false }, 'no width yet')
})

test('names, clocks and shapes', () => {
  assert.equal(shortPrompt('  a red barn '), 'a red barn')
  assert.equal(shortPrompt('x'.repeat(48)), 'x'.repeat(48))
  assert.equal(shortPrompt('x'.repeat(49)), 'x'.repeat(48) + '…')
  assert.deepEqual([-3, 0, 9.9, 65, 3600].map(clock), ['0:00', '0:00', '0:09', '1:05', '60:00'])
  assert.deepEqual(shapeSize('16 / 9'), { width: 16, height: 9 })
  assert.equal(shapeSize('auto'), null)
  assert.equal(shapeSize('4 / 0'), null)
})

test('the selection bar says how many files there are to download, and what the heart will do', () => {
  const file = { urls: ['a'] }, kept = { urls: ['a'], favorite: true }, none = { urls: [] }
  assert.equal(pickText([file], null).download, 'Download')
  assert.equal(pickText([file, file, none], null).download, 'Download 2 of 3')
  assert.equal(pickText([none], null).download, 'No files to save')
  assert.equal(pickText([file, file, file], { done: 0, total: 3 }).download, 'Saving 1 of 3')
  assert.equal(pickText([file, file, file], { done: 2, total: 3 }).download, 'Saving 3 of 3')
  assert.equal(pickText([file, file, file], { done: 3, total: 3 }).download, 'Saved to Downloads')
  assert.equal(pickText([file, kept, file], null).favorite, 'Save 3 runs to favorites')
  assert.equal(pickText([kept, kept, kept], null).favorite, 'Remove 3 runs from favorites')
  assert.equal(pickText([file], null).remove, 'Delete 1 run')
})

test('a cancelled run is no failure, and nothing in the results starts a run by itself', () => {
  assert.match(src('RunTile.tsx'), /row\.error === CANCELLED/)
  assert.match(src('RunTile.tsx'), /\{!cancelled && row\.error && <p className="fg-fail-why"/)
  assert.match(src('RunTile.tsx'), /\{url && <SendTo iconOnly/, 'Send to only when there is a file')
  for (const f of ['RunGrid.tsx', 'RunTile.tsx', 'RunViewer.tsx', 'PickBar.tsx', 'WaitingTile.tsx', 'ChangePicture.tsx']) assert.doesNotMatch(src(f), /startRun|studioGenerate/, f)
})
