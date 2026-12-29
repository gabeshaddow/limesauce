// Music Generator helpers. Run: node --test tests/musicSong.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { addSongParts, hasSongParts, fmtLength, trackIsInstrumental, scoreFileName, planWords, PLAN_CHOICES } from '../src/lib/musicSong.ts'

test('empty lyrics get a full song layout', () => {
  const t = addSongParts('')
  assert.ok(t.startsWith('[Intro]'))
  for (const p of ['[Verse]', '[Chorus]', '[Bridge]', '[Outro]']) assert.ok(t.includes(p), p)
})

test('plain paragraphs get labelled, tagged lyrics stay as they are', () => {
  const t = addSongParts('line one\nline two\n\nhook here\nhook again\n\nsecond verse')
  assert.equal(t, '[Intro]\n\n[Verse]\nline one\nline two\n\n[Chorus]\nhook here\nhook again\n\n[Verse]\nsecond verse\n\n[Outro]\n')
  const tagged = '[Verse]\nabc\n'
  assert.equal(addSongParts(tagged), tagged)
  assert.ok(hasSongParts(tagged))
  assert.ok(!hasSongParts('no tags here'))
})

test('small labels', () => {
  assert.equal(fmtLength(150), '2:30')
  assert.equal(fmtLength(59.6), '1:00')
  assert.equal(scoreFileName('MusicStudio_00012_.mp3'), 'MusicStudio_00012_.abc')
  assert.equal(planWords('full'), 'melody and chords')
  assert.equal(PLAN_CHOICES.map((p) => p.id).join(','), 'full,melody,off')
})

test('instrumental tracks are known from settings or the old prompt tag', () => {
  assert.equal(trackIsInstrumental({ prompt: 'lofi [instrumental]' }), true)
  assert.equal(trackIsInstrumental({ prompt: 'lofi', settings: { instrumental: true } }), true)
  assert.equal(trackIsInstrumental({ prompt: 'lofi [instrumental]', settings: { instrumental: false } }), false)
  assert.equal(trackIsInstrumental(null), false)
})
