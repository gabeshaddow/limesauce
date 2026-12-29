// Command palette grouping and keyboard helpers. Run: node --test tests/palette.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildSections, matchScore, pushRecent, wrapIndex, jumpGroup, itemId, loadRecent, RECENT_KEY } from '../src/lib/palette.ts'

const pages = [
  { label: 'Home', hint: 'search, chat, library' },
  { label: 'Clips', hint: 'long video to vertical clips' },
  { label: 'Fireplace Videos', hint: 'Lofi Lounge loops' },
  { label: 'Studio IQ', hint: 'keywords, outliers' },
  { label: 'Creative Studio', hint: 'local image and video' },
]
const actions = [
  { label: 'New play', hint: 'start a Money play' },
  { label: 'Studio jobs and history', hint: 'all runs incl. failed' },
  { label: 'Open Obsidian vault' },
]

test('no text: Pages then Actions, every item once', () => {
  const s = buildSections(pages, actions, [], '')
  assert.deepEqual(s.map(x => x.key), ['pages', 'actions'])
  assert.equal(s[0].items.length, 5)
  assert.equal(s[1].items.length, 3)
  assert.ok(s[0].items.every(i => i.kind === 'page'))
  assert.ok(s[1].items.every(i => i.kind === 'action'))
})

test('Recent comes first and is not repeated below', () => {
  const recent = ['action:New play', 'page:Clips', 'page:Gone page']
  const s = buildSections(pages, actions, recent, '')
  assert.deepEqual(s.map(x => x.key), ['recent', 'pages', 'actions'])
  assert.deepEqual(s[0].items.map(i => i.label), ['New play', 'Clips'], 'unknown ids are dropped, order kept')
  assert.ok(!s[1].items.some(i => i.label === 'Clips'))
  assert.ok(!s[2].items.some(i => i.label === 'New play'))
})

test('typing filters every section and ranks label starts first', () => {
  const s = buildSections(pages, actions, [], 'studio')
  assert.deepEqual(s.map(x => x.key), ['pages', 'actions'])
  assert.deepEqual(s[0].items.map(i => i.label), ['Studio IQ', 'Creative Studio'])
  assert.deepEqual(s[1].items.map(i => i.label), ['Studio jobs and history'])
  assert.deepEqual(buildSections(pages, actions, [], 'zzz'), [])
  const hint = buildSections(pages, actions, [], 'outliers')
  assert.deepEqual(hint.map(x => x.items.map(i => i.label)), [['Studio IQ']], 'hints are searchable')
  assert.equal(matchScore({ label: 'Fireplace Videos' }, 'fire vid'), 1 + 4 + 2, 'word start + both words in the label')
  assert.equal(matchScore({ label: 'Fireplace Videos' }, 'firep'), 1 + 6 + 1, 'label start wins')
  assert.equal(matchScore({ label: 'Clips' }, 'fire'), 0)
})

test('everyday words find the right place first', async () => {
  const { palettePlaces } = await import('../src/lib/palettePlaces.ts')
  const { toolPaletteEntries } = await import('../src/lib/tools.ts')
  const all = [...palettePlaces([]), ...toolPaletteEntries([])]
  const top = (word: string) => buildSections(all, [], [], word)[0]?.items.slice(0, 3).map(i => i.label) || []
  const want: Record<string, string> = { compress: 'Tools · File shrinker', resize: 'Make it sharper', lora: 'Models', style: 'Models', civitai: 'Models', subtitles: 'Clips', 'remove background': 'Tools · Thumbnail maker', template: 'Create', bigger: 'Make it sharper', tiktok: 'Clips', picture: 'Figgsfield', download: 'Tools · Downloader',
    // The names pages had before 2026-12-26 still find them.
    outputs: 'Library', kits: 'People', knowledge: 'Notes', upscale: 'Make it sharper', 'b-roll': 'Free clips and photos', control: 'Activity', 'needs me': 'Activity · Waiting for you', health: 'Activity · Is it working?', recipes: 'Create', 'my stuff': 'Library', client: 'People' }
  for (const [word, label] of Object.entries(want)) assert.ok(top(word).includes(label), word + ' should find ' + label + ', got ' + top(word).join(', '))
})

test('recent list: most recent first, unique, capped at 5', () => {
  let r: string[] = []
  for (const id of ['a', 'b', 'c', 'a', 'd', 'e', 'f']) r = pushRecent(r, id)
  assert.deepEqual(r, ['f', 'e', 'd', 'a', 'c'])
  assert.equal(itemId({ label: 'Clips', kind: 'page' }), 'page:Clips')
  assert.equal(itemId({ label: 'New play' }), 'action:New play')
  const store = { getItem: (k: string) => (k === RECENT_KEY ? JSON.stringify(['x', 2, 'y']) : null) }
  assert.deepEqual(loadRecent(store), ['x', 'y'])
  assert.deepEqual(loadRecent({ getItem: () => '{bad json' }), [])
  assert.deepEqual(loadRecent(null), [])
})

test('keyboard: arrows wrap, page keys jump between groups', () => {
  assert.equal(wrapIndex(0, -1, 5), 4)
  assert.equal(wrapIndex(4, 1, 5), 0)
  assert.equal(wrapIndex(2, 1, 5), 3)
  assert.equal(wrapIndex(0, 1, 0), 0)
  const starts = [0, 3, 8]
  assert.equal(jumpGroup(1, starts, 1), 3)
  assert.equal(jumpGroup(3, starts, 1), 8)
  assert.equal(jumpGroup(9, starts, 1), 0, 'wraps to the first group')
  assert.equal(jumpGroup(5, starts, -1), 3)
  assert.equal(jumpGroup(0, starts, -1), 8, 'wraps to the last group')
})

test('a whole sentence finds the place too', async () => {
  const { palettePlaces } = await import('../src/lib/palettePlaces.ts')
  const { toolPaletteEntries } = await import('../src/lib/tools.ts')
  const all = [...palettePlaces([]), ...toolPaletteEntries([])]
  const at = (q: string) => buildSections(all, [], [], q)
  const labels = (q: string) => at(q)[0]?.items.slice(0, 4).map(i => i.label) || []
  assert.ok(labels('make a lyric video').includes('Lyric videos'), labels('make a lyric video').join(', '))
  assert.ok(labels('How do I make a song?').includes('Music'), labels('How do I make a song?').join(', '))
  assert.ok(labels('where are my files').length > 0)
  assert.equal(at('make a lyric video')[0].key, 'pages')
  const near = at('cut my video shorter')
  assert.equal(near[0].key, 'close', 'a guess is called a guess, and asking stays first')
  assert.ok(near[0].items.some(i => ['Clips', 'Editor'].includes(i.label)), near[0].items.map(i => i.label).join(', '))
  assert.deepEqual(at('asdf qwer'), []); assert.deepEqual(at('the'), at('the')); assert.deepEqual(at('what is the weather like'), [])
})
