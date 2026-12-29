// Music: its tabs keep their own settings, and every screen is on the app's own look.
// Run: node --test tests/musicLook.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'

const src = (rel: string) => fs.readFileSync(new URL('../src/' + rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('ACE-Step and Sound effects each get a fresh form, so a 60 s song length never reaches the 30 s sound maker', () => {
  const hub = src('views/MusicHub.tsx')
  assert.match(hub, /<AudioMaker key=\{tab\} kind=/)
})

const files = ['views/MusicHub.tsx', 'music/music-studio.tsx', 'music/music.css', 'components/XportRoom.tsx', 'components/xport-room.css']

test('Music has no room of its own: no forced dark theme, no purple, no gradient text', () => {
  for (const f of files) {
    const t = src(f)
    assert.doesNotMatch(t, /color-scheme:\s*dark/, f + ' forces no dark theme')
    assert.doesNotMatch(t, /background-clip:\s*text|bg-clip-text|text-transparent/, f + ' has no gradient text')
    assert.doesNotMatch(t, /linear-gradient|radial-gradient/, f + ' paints no gradients')
    assert.doesNotMatch(t, /--xp-|xport-room"|xport-btn-grad|#(6366F1|A855F7|EC4899|8b7cf6|6d5ce8|0E0B16|C4B5FD|EDE9FE)\b/i, f + ' has no purple room tokens')
    assert.doesNotMatch(t, /@fontsource\/space-(mono|grotesk)\//, f + ' loads no fonts of its own')
  }
  // Colours in the Music styles come from the app tokens only.
  for (const f of ['music/music.css', 'components/xport-room.css']) {
    const raw = src(f).match(/#[0-9a-f]{3,8}\b|rgba?\(/gi) || []
    assert.deepEqual(raw, [], f + ' uses tokens, not raw colours')
  }
})

test('Every Music screen uses the shared title, buttons, inputs and tabs', () => {
  const hub = src('views/MusicHub.tsx'), studio = src('music/music-studio.tsx'), room = src('components/XportRoom.tsx')
  assert.match(room, /<h1 className="page-title">Music<\/h1>/)
  assert.match(room, /<p className="page-sub">/)
  assert.equal((hub.match(/className="page-title"/g) || []).length, 1, 'ACE-Step and Sound effects share one title line')
  assert.match(hub, /className="page-sub"/)
  assert.equal((studio.match(/btn btn-accent/g) || []).length, 1, 'one lime button on Songs')
  assert.equal((hub.match(/btn btn-accent/g) || []).length, 1, 'one lime button on ACE-Step and Sound effects')
  assert.equal((room.match(/btn-accent/g) || []).length, 0, 'the Xport cards and promo use plain buttons')
  assert.match(studio, /className="subnav-track self-start" role="group" aria-label="What to make"/)
  assert.match(studio, /className="input mus-input"/)
  assert.doesNotMatch(src('App.tsx'), /kept\.music && <div className="h-full bg-surface"/, 'Music sits on the page background like every page')
})

test('Music keeps its hooks: the error box, the More toggle, the lyric hand-off and the Xport promo stay', () => {
  const studio = src('music/music-studio.tsx')
  assert.match(studio, /className="mus-error" role="alert"/)
  assert.match(studio, /mus-more/)
  assert.match(studio, /data-lyric-handoff/)
  assert.match(studio, /<MusicHead \/>/)
  // Xport's tools, offer and logo have their own tab in Music, not the bottom of Songs.
  const hub = src('views/MusicHub.tsx'), xps = src('components/XportStudio.tsx')
  assert.match(hub, /id: 'xport', label: 'Xport Studio'/)
  assert.match(hub, /<XportStudio \/>/)
  assert.match(xps, /<XportTools /)
  assert.match(xps, /<XportPromoCard /)
  assert.doesNotMatch(studio, /<XportTools |<XportPromoCard /)
  assert.match(studio, /<XportTouch /)
  assert.match(studio, /<MediaThumb file=\{currentUrl\} kind="audio"/, 'the Now playing sound wave stays')
  assert.match(studio, /<MediaThumb file=\{track\.media\?\.\[0\]\?\.url\} kind="audio"/, 'each track keeps its sound wave')
})

test('ACE-Step and Sound effects carry a real page title and a subtitle short enough for one line', () => {
  const hub = src('views/MusicHub.tsx')
  assert.match(hub, /<h1 className="page-title">Sound effects<\/h1>/)
  assert.match(hub, /<\/header> : <MusicHead \/>\}\s*\{choice\}/, 'both song makers share one title, then the choice between them')
  const sub = hub.match(/<p className="page-sub">([^<]+)<\/p>/)
  assert.ok(sub, 'the subtitle was found')
  // .page-sub stops at 70ch; at 1440 x 900 a line past about 104 characters wraps to two.
  for (const s of [sub![1]]) assert.ok(s.length <= 104, s.length + ' characters: ' + s)
})

test("Xport's colours stay inside its own tab: every rule in xport-studio.css is under .xps", () => {
  const css = src('components/xport-studio.css').replace(/\/\*[\s\S]*?\*\//g, '')
  for (const sel of [...css.matchAll(/([^{}]+)\{/g)].map(m => m[1].trim())) assert.match(sel, /^(:root\[data-theme="light"\] )?\.xps/, sel)
})

test('A sound that waits its turn says so, and every made sound shows its shape', () => {
  const hub = src('views/MusicHub.tsx')
  assert.match(hub, /waitLine\(j\.wait\)/)
  assert.match(hub, /<MediaThumb file=\{m\.url\} kind="audio"/)
})
