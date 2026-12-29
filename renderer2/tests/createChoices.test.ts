import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { CREATE_CHOICES, examplePath, examplesRoot } from '../src/lib/createChoices.ts'
import { QUICK_TOOLS, POST_TOOL } from '../src/lib/tools.ts'
import { DESTINATIONS } from '../src/lib/routeContract.ts'
import { resolveRoute } from '../src/lib/routes.ts'

const words = (s: string) => s.split(/\s+/).filter(Boolean).length

test('Create: every choice shows an example that ships with the app, in at most six words', () => {
  for (const c of CREATE_CHOICES) {
    assert.ok(fs.existsSync(new URL('../../config/' + c.example, import.meta.url)), c.example)
    assert.ok(words(c.hint) <= 6, c.id + ': ' + c.hint)
    assert.equal(resolveRoute(c.to, []).unknown, undefined, c.to)
  }
  assert.equal(new Set(CREATE_CHOICES.map(c => c.example)).size, CREATE_CHOICES.length)
  // Every page under Create has its card.
  for (const s of DESTINATIONS.find(d => d.id === 'create')!.sections) assert.ok(CREATE_CHOICES.some(c => c.id === s), s)
})
test('Create: the example folder comes from the starter prompts, on both kinds of path', () => {
  assert.equal(examplesRoot([{}, { preview: { path: 'C:\\app\\config\\starter-previews\\a.jpg' } }]), 'C:/app/config')
  assert.equal(examplesRoot([{ preview: { path: '/x/config/starter-previews/a.jpg' } }]), '/x/config')
  assert.equal(examplesRoot([]), ''); assert.equal(examplesRoot(null), '')
  assert.equal(examplePath('', 'lyric-previews/neon.mp4'), null, 'no picture is shown until the folder is known')
  assert.equal(examplePath('C:/app/config', 'lyric-previews/neon.mp4'), 'C:/app/config/lyric-previews/neon.mp4')
})
test('Tools: at most eight words on a card', () => {
  for (const t of [...QUICK_TOOLS, POST_TOOL]) assert.ok(words(t.hint) <= 8, t.id + ': ' + t.hint)
})
test('page title lines are short: at most ten words', () => {
  const dir = new URL('../src/', import.meta.url)
  // Pages where the longer line is a safety note or is written elsewhere.
  const skip = /FreeVideo\.tsx|ShotLibrary\.tsx|ScriptLibrary\.tsx/
  const long: string[] = []
  for (const f of fs.readdirSync(dir, { recursive: true }) as string[]) {
    if (!/\.tsx$/.test(f) || skip.test(f)) continue
    const s = fs.readFileSync(new URL(f.replace(/\\/g, '/'), dir), 'utf8')
    for (const m of s.matchAll(/(?:page-sub">|sub=")([^<"{]+)/g)) if (words(m[1]) > 10) long.push(f + ': ' + m[1])
  }
  assert.deepEqual(long, [])
})
const src = (p: string) => fs.readFileSync(new URL('../src/' + p, import.meta.url), 'utf8')
test('My stuff: one place at a time, and Anywhere really means anywhere', () => {
  const s = src('views/LibraryOutputs.tsx')
  assert.match(s, /setScope\(s\.id\); setOrigin\(''\)/)
  assert.match(s, /setOrigin\(origin === o \? '' : o\); setScope\('all'\)/)
  assert.match(s, /aria-pressed=\{!origin && scope === s\.id\}/)
})
test('Activity: a list that did not load never says nothing was made', () => {
  assert.match(src('components/ActivityList.tsx'), /ready && !error && jobs\.length === 0/)
})
test('the words on the page match what the code does', () => {
  // Only three sliders are dropped when More is closed; the plan, seed and brain still count.
  assert.match(src('music/music-studio.tsx'), /\.\.\.\(more \? \{ temperature, cfgScale, topP \} : \{\}\)/)
  assert.match(src('music/music-studio.tsx'), /These three count only while More is open/)
  // Picking your own notes folder adds a folder to it, so the page says so before the click.
  assert.match(src('components/VaultSetup.tsx'), /adds one folder/)
})
