import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { XPORT_DEMOS, demoFiles } from '../src/lib/xportDemo.ts'

test('both Pro cards have a song and a voiceover demo that starts with the original', () => {
  for (const card of ['voice', 'train']) {
    assert.deepEqual(XPORT_DEMOS[card].map(t => t.id), ['song', 'voiceover'])
    for (const t of XPORT_DEMOS[card]) { assert.equal(t.voices[0].id, 'original'); assert.ok(t.voices.length >= 4) }
  }
})

test('every demo clip is bundled', () => {
  const dir = path.join(import.meta.dirname, '..', 'src', 'xport-demo')
  for (const card of ['voice', 'train']) for (const f of demoFiles(card)) assert.ok(fs.statSync(path.join(dir, f)).size > 10000, f)
})
