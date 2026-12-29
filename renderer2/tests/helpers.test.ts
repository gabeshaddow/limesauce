// Get helpers, page side. Run: node --test tests/helpers.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { type HelperItem, type HelperJob, bytesFor, canRemove, carriesOn, cleanBack, cleanNeed, needFromError, sizeWords } from '../src/lib/helpers.ts'

const src = (f: string) => readFileSync(new URL('../src/' + f, import.meta.url), 'utf8')

test('the window takes only helpers it knows and a route inside the app', () => {
  assert.deepEqual(cleanNeed(['speech', 'ffmpeg', 'rm -rf', 'speech']), ['ffmpeg', 'speech'])
  assert.ok(!/^https?:/.test(cleanBack('https://example.com') || ''))
  assert.deepEqual(['clips', '/clips', '#/clips', 'tools?tool=gif', '#/', '', 'javascript:x', '//evil.example'].map(cleanBack), ['#/clips', '#/clips', '#/clips', '#/tools?tool=gif', '#/', '', '', ''])
  assert.match(sizeWords(111253802), /1\d\d MB/)
})

test('a stopped run never blocks another helper, and its half download can be deleted', () => {
  const job = { state: 'stopped', need: ['ffmpeg'] } as HelperJob
  assert.equal(carriesOn(job, ['speech']), false)
  assert.equal(carriesOn(job, ['ffmpeg', 'speech']), true)
  assert.equal(carriesOn({ ...job, state: 'done' }, ['ffmpeg']), false)
  assert.equal(carriesOn(null, ['ffmpeg']), false)
  const it = { fetched: false, half: 0 } as HelperItem
  assert.equal(canRemove(it), false); assert.equal(canRemove({ ...it, half: 5 }), true); assert.equal(canRemove({ ...it, engineHere: true }), true)
  assert.match(src('components/GetHelpers.tsx'), /onClick=\{\(\) => void start\(ids\)\} data-helpers-retry/)
})

test('after LimeSauce was closed half way, the button asks only for what is still missing', () => {
  const ff = { bytes: 111, half: 60, fetched: false } as HelperItem
  assert.equal(bytesFor(ff, 'small'), 51)
  const sp = { bytes: 8, half: 100, engineHere: true, engineHalf: 0, models: [{ id: 'small', bytes: 148, here: false, half: 100 }, { id: 'better', bytes: 574, here: false }] } as unknown as HelperItem
  assert.equal(bytesFor(sp, 'small'), 48); assert.equal(bytesFor(sp, 'better'), 574)
})

test('an error about a missing helper names the right one, and the words match the back end', () => {
  const said = readFileSync(new URL('../../helpers.cjs', import.meta.url), 'utf8')
  const lines = [...said.matchAll(/['"]([^'"]*Press Get helpers[^'"]*)['"]/g)].map(m => m[1])
  assert.ok(lines.length >= 3)
  assert.deepEqual([...new Set(lines.map(l => needFromError(l)![0]))].sort(), ['ffmpeg', 'speech', 'ytdlp'])
  assert.equal(needFromError('The file is not there any more.'), null)
})

test('every page that used to end in a dead end shows the button', () => {
  for (const f of ['FileShrinker', 'GifMaker', 'Downloader', 'LocalTools', 'EditorInspector', 'LyricStudio', 'SetupCheck', 'CaptionsAndTitles', 'ScriptLibrary']) assert.match(src(`components/${f}.tsx`), /<Helpers(Note|Button|ForError)/, f)
  assert.match(src('components/Clipper.tsx'), /<NeedLine need=/, 'Clips has its own line for it')
  assert.match(src('components/Clipper.tsx'), /CustomEvent\('ls:get-helpers'/)
  assert.match(src('components/WelcomeOverlay.tsx'), /Helpers|SetupCheck/)
  assert.match(src('App.tsx'), /<HelpersHost \/>/)
})
