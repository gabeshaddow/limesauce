import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { presetName, sortHealth, HEALTH_WORDS, type HealthItem } from '../src/lib/automation.ts'

test('Save as preset: a short default name keeps the seed and drops the page prefix', () => {
  assert.equal(presetName('Creative Studio: a cozy cabin at dusk', 991), 'a cozy cabin at dusk, seed 991')
  assert.equal(presetName('Clips: Big Sample archive'), 'Big Sample archive')
  assert.equal(presetName(undefined), 'My preset')
})

test('health lines: down first, then to check, then OK, each in check order; plain status words', () => {
  const it = (id: string, status: HealthItem['status']): HealthItem => ({ id, name: id, status, text: '', fix: null })
  assert.deepEqual(sortHealth([it('a', 'ok'), it('b', 'warn'), it('c', 'bad'), it('d', 'ok'), it('e', 'bad')]).map(x => x.id), ['c', 'e', 'b', 'a', 'd'])
  assert.deepEqual(Object.values(HEALTH_WORDS).map(w => w.label), ['Works', 'Look here', 'Not working'])
})

test('History: a failed run that reached the engine has Run again, and only a finished one has Send to', () => {
  const src = fs.readFileSync(new URL('../src/views/StudioJobs.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  assert.match(src, /const againId = r\.source === 'engine' \? r\.id : null\n/)
  assert.match(src, /\{\(r\.status === 'success' \|\| \(r\.status === 'error' && againId\)\) && \(/)
  assert.match(src, /\{againId && <RunAgain target=/)
  assert.match(src, /\{r\.status === 'success' && first\?\.url && <SendTo /)
})

test('something never set up says so and is not counted as broken', async () => {
  const { healthWord, healthCounts, healthRows } = await import('../src/lib/automation.ts')
  const it = (id: string, status: string, state?: string) => ({ id, name: id, status, state, text: '', fix: null }) as HealthItem
  assert.deepEqual(healthWord(it('comfyui', 'warn', 'missing')), { label: 'Not set up', tone: 'neutral' })
  assert.deepEqual(healthWord(it('comfyui', 'ok', 'resting')), { label: 'Resting', tone: 'neutral' })
  assert.deepEqual(healthWord(it('postiz', 'ok', 'starting')), { label: 'Starting', tone: 'busy' })
  const rows = healthRows([it('comfyui', 'warn', 'missing'), it('models', 'warn')], [{ id: 'openshorts', name: 'Clip finder', up: false }])
  assert.deepEqual(rows.map(r => r.item.id), ['comfyui', 'models'], 'a helper nobody installed is not listed as off')
  assert.deepEqual(healthCounts(rows), { ok: 0, warn: 1, bad: 0, missing: 1 })
})

test('the big answer: resting and never set up are fine, and Fix it for me shows only for what the app can fix', async () => {
  const { healthAnswer, healthRows } = await import('../src/lib/automation.ts')
  const it = (id: string, status: string, state?: string, kind?: string) => ({ id, name: id, status, state, text: '', fix: kind ? { kind, label: 'x' } : null }) as HealthItem
  assert.deepEqual([healthAnswer([it('a', 'ok'), it('b', 'ok', 'resting', 'start-services'), it('c', 'warn', 'missing', 'page')])].map(a => [a.title, a.fixable]), [['What you set up works', 0]])
  assert.equal(healthAnswer([it('c', 'warn', 'missing', 'page')]).sub, 'Not set up yet: c.', 'never says you can make everything when a part is not there')
  assert.equal(healthAnswer([it('a', 'ok'), it('b', 'ok', 'resting', 'start-services'), it('vram', 'warn', 'missing')]).title, 'Everything works')
  const one = healthAnswer([it('gateway', 'warn', undefined, 'page')]); assert.deepEqual([one.title, one.fixable], ['1 thing needs you', 0])
  const two = healthAnswer([it('postiz', 'bad', undefined, 'start-services'), it('gateway', 'warn', undefined, 'page')]); assert.deepEqual([two.title, two.fixable], ['2 things need you', 1])
  assert.equal(healthAnswer([it('postiz', 'ok', 'starting')]).title, 'Almost ready')
  // The backup chat model rests; the retired router is not listed unless it is on.
  const rows = healthRows([it('postiz', 'ok')], [{ id: 'backup-llm', name: 'Backup chat', up: false }, { id: 'router', name: 'x', up: false }])
  assert.deepEqual(rows.map(r => [r.item.id, r.item.status, r.item.state]), [['postiz', 'ok', undefined], ['backup-llm', 'ok', 'resting']])
})

test('the page keeps addresses and process numbers under Details and never shows a button with nothing to do', () => {
  const src = fs.readFileSync(new URL('../src/components/HealthChecklist.tsx', import.meta.url), 'utf8')
  assert.ok(src.indexOf('it.tech && <p') > src.indexOf('data-health-details'), 'tech sits inside Details')
  assert.match(src, /\(a\.fixable > 0 \|\| busy\) && <button className="btn btn-accent"/)
  assert.match(src, /aria-expanded=\{open\} aria-label=\{`Details: \$\{it\.name\}`\}/)
})
