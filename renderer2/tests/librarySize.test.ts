// Bug #20: rail, Home and Models describe the library from one source.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { summarizeLibrary, entriesForWorkspace, libraryLabel, shownLabel } from '../src/lib/librarySize.ts'

const G = 1024 ** 3
const cat = [
  { bytes: 100 * G },                          // no workspaces: Models page
  { bytes: 50 * G, workspaces: ['models', 'music'] },
  { bytes: 30 * G, workspaces: ['music'] },
]

test('one summary of the whole catalog', () => {
  const all = summarizeLibrary(cat)
  assert.deepEqual(all, { files: 3, bytes: 180 * G })
  assert.equal(libraryLabel(all), '3 files, 180 GB on this PC')
  assert.equal(libraryLabel(summarizeLibrary(null)), '0 files, 0 GB on this PC')
})

test('a page subset says it is a subset of the same library', () => {
  const all = summarizeLibrary(cat)
  const shown = summarizeLibrary(entriesForWorkspace(cat, 'models'))
  assert.equal(shownLabel(shown, all), '2 of 3 files shown (150 GB of 180 GB)')
  assert.equal(shownLabel(all, all), libraryLabel(all))
})

test('the rail and Models use the shared module, not their own sums; Home shows no library sum at all', async () => {
  const { readFileSync } = await import('node:fs')
  for (const f of ['components/shell/Rail.tsx', 'components/ModelsGrid.tsx']) {
    const src = readFileSync(new URL('../src/' + f, import.meta.url), 'utf8')
    assert.match(src, /lib\/librarySize/, f)
    assert.doesNotMatch(src, /GB local models|local entries|\} installed`/, f)
  }
  // Home hands its model search off to Library > Models (ship pass stage 3): no model grid, no size sum.
  const home = readFileSync(new URL('../src/views/Home.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(home, /GB local models|local entries|\} installed`|fmtGB|summarizeLibrary/)
})
