// Run: node --test tests/credits.test.ts
// The Credits window: search, filters, counts, and that it can be reached from Settings, the profile menu and Ctrl K.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { CREDIT_GROUPS, FILTERS, KIND_WORDS, countCredits, creditLine, filterCredits } from '../src/lib/credits.ts'

const src = (f: string) => fs.readFileSync(new URL('../src/' + f, import.meta.url), 'utf8')
const code = (f: string) => src(f).split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
const all = CREDIT_GROUPS.flatMap(g => g.items)

test('the window shows credits without the code signals the guard test reads', () => {
  assert.ok(all.length > 100)
  for (const c of all) assert.equal((c as unknown as { code?: unknown }).code, undefined, c.name)
})

test('search matches every word, in name, maker, licence or use', () => {
  const ff = filterCredits(CREDIT_GROUPS, 'ffmpeg', 'all').flatMap(g => g.items.map(c => c.name))
  assert.ok(ff.includes('FFmpeg') && ff.includes('x264'), 'FFmpeg and what is inside it')
  assert.deepEqual(filterCredits(CREDIT_GROUPS, 'whisperx bsd-2-clause', 'all').flatMap(g => g.items.map(c => c.name)), ['WhisperX'])
  assert.deepEqual(filterCredits(CREDIT_GROUPS, 'no such credit anywhere', 'all'), [])
})

test('filters: used, licence limits, ideas and look references', () => {
  const names = (f: Parameters<typeof filterCredits>[2]) => filterCredits(CREDIT_GROUPS, '', f).flatMap(g => g.items)
  assert.ok(names('uses').every(c => c.kind === 'uses'))
  assert.ok(names('limits').every(c => !!c.limits) && names('limits').some(c => c.name === 'YuE2'))
  assert.ok(names('reference').some(c => c.name === 'CapCut') && names('reference').every(c => c.kind === 'reference'))
  assert.deepEqual(FILTERS.map(f => f.id), ['all', 'uses', 'limits', 'inspired', 'reference'])
  assert.equal(KIND_WORDS.reference, 'Look and feel reference, no code or media used')
})

test('counts add up', () => {
  const n = countCredits()
  assert.equal(n.total, all.length)
  assert.equal(n.uses + n.ideas, n.total)
  assert.equal(n.limits, all.filter(c => c.limits).length)
})

test('the line under a name says who, the licence and the pinned version', () => {
  const c = all.find(x => x.name === 'yt-dlp')!
  assert.equal(creditLine(c), 'by yt-dlp contributors, Unlicense, version 2026.08.19')
})

test('the window can be reached from Settings, the profile menu and Ctrl K, and App mounts it once', () => {
  assert.match(code('components/SettingsSheet.tsx'), /<Credits \/>/)
  assert.match(code('components/Credits.tsx'), /onClick=\{\(\) => openCredits\(\)\}/)
  assert.match(code('components/ProfileMenu.tsx'), /label="Credits" onClick=\{\(\) => \{ setOpen\(false\); openCredits\(\) \}\}/)
  const app = code('App.tsx')
  assert.match(app, /label: 'Credits'[^\n]*run: \(\) => openCredits\(\)/)
  assert.equal(app.match(/<CreditsHost \/>/g)?.length, 1)
})

test('no em dash and no emoji in what the window shows', () => {
  for (const c of all) for (const v of [c.name, c.by, c.licence, c.use, c.limits || '']) {
    assert.doesNotMatch(v, /\u2014/, c.name)
    assert.doesNotMatch(v, /\p{Extended_Pictographic}/u, c.name)
  }
})

test('the search icon does not sit on the typed text: the left padding beats .input', () => {
  // .input (index.css, outside any layer) sets padding: 0 12px, which wins over a plain pl-8 utility, so the
  // icon covered the first letter (review shot proof/ship-pass/stage10-credits/review/search). It needs !pl-8.
  assert.match(src('index.css'), /^\.input \{[^}]*padding: 0 var\(--space-3\)/m)
  const input = code('components/Credits.tsx').match(/<input id=\{searchId\} className="([^"]+)"/)
  assert.ok(input, 'the search field is found')
  assert.match(input[1], /(^| )!pl-8( |$)/)
})
