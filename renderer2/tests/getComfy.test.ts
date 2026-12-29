// Get ComfyUI, page side: one component in three places, plain lines, one bar. Run: node --test tests/getComfy.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { comfyButton, comfyLine, comfyPercent, ofWords, type ComfyJob, type ComfyPlan } from '../src/lib/getComfy.ts'

const src = (p: string) => readFileSync(new URL('../src/' + p, import.meta.url), 'utf8')
const job = (more: Partial<ComfyJob> = {}): ComfyJob => ({ state: 'running', step: 'download', got: 1.2e9, total: 1970315900, percent: 0, speed: null, left: null, error: '', fix: null, ...more })

test('each step has a short plain line, and the bar only goes up', () => {
  assert.equal(comfyLine(job()), 'Getting it (1.2 of 2 GB)')
  assert.equal(comfyLine(job({ left: 200 })), 'Getting it (1.2 of 2 GB), about 3 minutes left')
  assert.deepEqual((['check', 'unpack', 'try'] as const).map(step => comfyLine(job({ step }))), ['Checking it', 'Unpacking', 'Trying it out'])
  assert.equal(comfyLine(job({ state: 'done', step: '' })), 'Ready')
  assert.equal(ofWords(3e6, 90e6), '3 of 90 MB')
  const bar = [job({ got: 0 }), job(), job({ got: 1970315900 }), job({ step: 'check' }), job({ step: 'unpack' }), job({ step: 'unpack', percent: 99 }), job({ step: 'try' }), job({ state: 'done' })].map(comfyPercent)
  assert.deepEqual(bar, [...bar].sort((a, b) => a - b)); assert.equal(bar[0], 0); assert.equal(bar.at(-1), 100)
})

test('the button names the size that still has to come', () => {
  const p = { bytes: 1970315900, half: 0 } as ComfyPlan
  assert.equal(comfyButton(p), 'Get ComfyUI (2 GB)'); assert.equal(comfyButton({ ...p, half: 1e9 }), 'Carry on (970 MB left)'); assert.equal(comfyButton({ ...p, half: p.bytes }), 'Finish setting it up')
  // Every failure says "press Try again", so that is what the button is called.
  assert.equal(comfyButton(p, true), 'Try again (2 GB)'); assert.equal(comfyButton({ ...p, half: 1e9 }, true), 'Try again (970 MB left)'); assert.equal(comfyButton({ ...p, half: p.bytes }, true), 'Try again')
})

test('the setup window, Figgsfield and the Music notice use the one component', () => {
  assert.match(src('components/WelcomeOverlay.tsx'), /<GetComfy inWindow/)
  assert.match(src('figgsfield/ui/NoModels.tsx'), /<GetComfy why=/)
  assert.match(src('components/NeedsSetup.tsx'), /<GetComfy why=\{why\}/)
  for (const f of ['music/music-studio.tsx', 'views/MusicHub.tsx']) assert.match(src(f), /<NeedsSetup [^\n]*onReady=/, f)
  const g = src('components/GetComfy.tsx')
  assert.match(g, /onClick=\{\(\) => void ask\('start'\)\} data-comfy-get/, 'only the button starts it')
  assert.equal(g.split("'start'").length, 2)
  assert.match(g, /open=\{!!plan\.manual\}/, 'an old Windows sees the way by hand at once'); assert.match(g, /7-zip\.org/, 'and what opens the file there')
  assert.match(g, /cannot start that one/, 'a picked folder that does not work says so')
  assert.match(g, /I already have it/); assert.match(g, /sourceUrl/); assert.match(g, /licenceUrl/)
})
