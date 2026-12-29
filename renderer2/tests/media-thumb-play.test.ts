// Run: node --test tests/media-thumb-play.test.ts
// Pages stay mounted when you leave them (App keeps them alive with display: none). A preview told to play
// (Home's biggest card) must stop when its page is hidden or the window is minimized, as LazyVideo did.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'

const src = (f: string) => fs.readFileSync(new URL('../src/' + f, import.meta.url), 'utf8')
const code = (f: string) => src(f).split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')

test('MediaThumb plays only while its page and the window are showing', () => {
  const s = code('components/MediaThumb.tsx')
  assert.match(s, /import \{ useViewVisible \} from '\.\.\/lib\/visibility'/)
  const shown = s.match(/const (\w+) = useViewVisible\(\)/)
  assert.ok(shown, 'MediaThumb reads whether its page is the one showing')
  const want = s.match(/const wantPlay = ([^\n]+)/)
  assert.ok(want, 'one place decides whether to play')
  assert.ok(new RegExp(`&& ${shown![1]} &&`).test(want![1]), 'a hidden page never plays, even when told to (playing)')
})

test('Home hero still asks to play, through MediaThumb', () => {
  const s = code('components/HomeBento.tsx')
  assert.match(s, /<MediaThumb[^>]*kind="video"[^>]*playing/)
})
