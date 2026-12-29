// The prompt builder: every pick is real, and picks become one clean prompt. Run: node --test tests/taste.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { aboutPerson, cleanPicks, itemsFor, keepDraft, openDraft, searchTaste, stepsFor, TASTE, TASTE_STARTS, TASTE_STEPS, tasteItem, tastePrompt } from '../src/figgsfield/core/taste.ts'

const pictures = path.join(import.meta.dirname, '../public/taste')

test('every look has a step, words and its own picture or colors, and no picture is left over', () => {
  assert.equal(new Set(TASTE.map(i => i.id)).size, TASTE.length)
  const used = new Set<string>()
  for (const i of TASTE) {
    assert.ok(TASTE_STEPS[i.step], i.id); assert.ok(i.title && i.text && i.group, i.id)
    assert.ok(!/https?:|[\u2013\u2014]/.test(i.title + i.text), i.id)
    if (i.colors) { assert.ok(!i.img && i.colors.length > 2 && i.colors.every(c => /^[0-9a-f]{6}$/i.test(c)), i.id); continue }
    assert.ok(fs.statSync(path.join(pictures, i.img!)).size > 500, i.id); used.add(i.img!)
  }
  const there = ['art', 'shots'].flatMap(d => fs.readdirSync(path.join(pictures, d)).map(f => `${d}/${f}`))
  assert.deepEqual(there.filter(f => !used.has(f)), [])
})

test('ready looks point at real picks, each in its own step', () => {
  for (const s of TASTE_STARTS) { assert.ok(tasteItem(s.cover)?.img, s.name); assert.deepEqual(cleanPicks(s.picks), s.picks, s.name) }
})

test('a picture is never offered camera moves or pace, and a start picture leaves only those', () => {
  assert.ok(!stepsFor('image').includes('move') && !stepsFor('image').includes('tempo'))
  assert.ok(itemsFor('image', stepsFor('image')).every(i => !i.motion))
  assert.deepEqual(stepsFor('video', true), ['move', 'tempo'])
})

test('a picture prompt: the idea, the frame, the light, the look', () => {
  const picks = { style: 'art-001', size: 'shot-006', light: 'shot-170', move: 'shot-093' }
  const p = tastePrompt({ kind: 'image', idea: 'a woman reads', picks })
  assert.match(p, /^A woman reads\. Medium shot\. The frame runs from just above the head to the waist\. Window light\. .* Graphite\. Silver hatching/)
  assert.ok(!/Dolly|\.\.|undefined/.test(p))
  assert.match(tastePrompt({ kind: 'image', idea: 'a red teapot', picks }), /The subject is large/)
  assert.match(tastePrompt({ kind: 'image', idea: 'a fox and his friends', picks }), /The subject is large/)
})

test('film colors are words, without the film or the codes', () => {
  const film = TASTE.find(i => i.colors)!
  const p = tastePrompt({ kind: 'image', idea: 'a car', picks: { color: film.id } })
  assert.ok(p.includes(film.text)); assert.ok(!p.includes(film.title) && !p.includes('#') && !p.includes(film.colors![0]!))
})

test('a video prompt is plain sentences, with headings only when asked for', () => {
  const ask = { kind: 'video' as const, idea: 'A fox runs.', picks: { move: 'shot-093', style: 'art-001' } }
  assert.match(tastePrompt(ask), /^A fox runs\. Camera: .* Style: Graphite\./); assert.ok(!tastePrompt(ask).includes('['))
  const h = tastePrompt({ ...ask, headings: true })
  assert.match(h, /^A fox runs\.\n\n\[SHOT\]\nCamera: /); assert.match(h, /\[STYLE\]\nStyle: Graphite/); assert.match(h, /\[LIMITS\]\n1\. One continuous take/)
  assert.ok(!/one continuous take/i.test(tastePrompt({ ...ask, headings: true, picks: { tempo: 'shot-327' } })), 'quick cuts are not one take')
  assert.equal(tastePrompt({ ...ask, headings: true, picks: { tempo: 'shot-329' } }).match(/no cuts/g)!.length, 1)
  assert.ok(!/cuts?\b/.test(tastePrompt({ ...ask, headings: true, picks: { tempo: 'shot-326' } }).replace('with no cuts', '')), 'calm does not talk about cuts')
  assert.ok(!/\d+:\d+|\d-second/.test(h), 'length and shape are settings, not words')
  const s = tastePrompt({ ...ask, startPicture: true })
  assert.ok(s.includes('Camera:') && !s.includes('Graphite'))
})

test('nothing in, nothing out, and an idea alone stays as it is', () => {
  assert.equal(tastePrompt({ kind: 'image', idea: ' ', picks: {} }), ''); assert.equal(tastePrompt({ kind: 'video', idea: 'A fox runs.', picks: {}, headings: true }), 'A fox runs.')
})

test('every look gives a clean prompt', () => {
  for (const i of TASTE) {
    const p = tastePrompt({ kind: 'video', idea: 'a man walks', picks: { [i.step]: i.id } })
    assert.ok(p.length > 14 && !/undefined|\.\.|\s{2}| \./.test(p), `${i.id}: ${p}`)
  }
})

test('search finds a look by plain words, names first', () => {
  const all = itemsFor('video', stepsFor('video'))
  assert.ok(searchTaste(all, 'zoom').length > 3); assert.match(searchTaste(all, 'watercolor')[0]!.title, /watercolor/i); assert.deepEqual(searchTaste(all, 'zzzz'), [])
})

test('the frame fits who the idea is about', () => {
  for (const s of ['a barista pours coffee', 'a cowboy', 'a woman walks her dog', 'a man on a horse', 'a businessman', 'she waits', 'a couple dances', 'two policewomen talk']) assert.ok(aboutPerson(s), s)
  for (const s of ['a fox and his friends', 'a model train', 'a king size bed', 'a baby elephant', 'a dog runs to a man', 'a red teapot', 'a specimen in a jar', 'a snowman', 'a mother bear and her cub', '']) assert.ok(!aboutPerson(s), s)
})

const memory = () => { const box = new Map<string, string>(); return { box, getItem: (k: string) => box.get(k) ?? null, setItem: (k: string, v: string) => void box.set(k, v) } }

test('picks that were never used come back, however the window was closed', () => {
  const text = memory(), picks = { style: 'art-001', light: 'shot-170' }
  keepDraft('image', { idea: 'a cat naps', picks, built: '', builtIdea: '' }, 'a cat', text)
  const same = openDraft('image', 'a cat', text); assert.equal(same.idea, 'a cat naps'); assert.deepEqual(same.picks, picks)
  const other = openDraft('image', 'a dog\nruns', text); assert.equal(other.idea, 'a dog runs'); assert.deepEqual(other.picks, picks)
  assert.deepEqual(openDraft('video', '', text), { idea: '', picks: {}, built: '', builtIdea: '' })
})

test('a used prompt opens as its idea and picks, also after a change by hand, and nothing is said twice', () => {
  for (const headings of [false, true]) {
    const text = memory(), picks = { style: 'art-001', light: 'shot-170', move: 'shot-093' }, built = tastePrompt({ kind: 'video', idea: 'a cat naps', picks, headings })
    keepDraft('video', { idea: 'a cat naps', picks, built, builtIdea: 'a cat naps' }, built, text)
    const open = (words: string) => openDraft('video', words, text)
    assert.deepEqual(open(built), { idea: 'a cat naps', picks, built, builtIdea: 'a cat naps' })
    const changed: [string, RegExp][] = [[built + ' at dusk', /^a cat naps\. at dusk$/], ['trigger, ' + built, /^trigger, A cat naps\.$/], [built.replace('cat', 'big cat'), /^A big cat naps\.$/], [built.replace('Graphite', 'Pencil'), /^a cat naps\. Pencil$/]]
    for (const [words, idea] of changed) {
      const d = open(words); assert.match(d.idea, idea); assert.deepEqual(d.picks, picks)
      assert.equal(tastePrompt({ kind: 'video', idea: d.idea, picks: d.picks, headings }).match(/Window light/g)!.length, 1)
    }
    assert.deepEqual(open('a dog').picks, {}); assert.equal(open('a dog').idea, 'a dog'); assert.deepEqual(open('').picks, {})
  }
})

test('broken or old notes are no trouble', () => {
  const text = memory(); text.box.set('figgsfield.taste.image', '{broken'); assert.equal(openDraft('image', 'x', text).idea, 'x')
  text.box.set('figgsfield.taste.image', 'null'); assert.equal(openDraft('image', 'x', text).idea, 'x')
  assert.deepEqual(cleanPicks({ style: 'shot-001', color: 5, light: 'gone' }), {})
})
