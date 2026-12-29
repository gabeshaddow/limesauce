import test from 'node:test'
import assert from 'node:assert/strict'
import { runNext, cleanLink, stageIndex, stageTone, dayLabel, stepOf, stepStates, nextWords, plainHistory, STEPS, STAGE_ORDER } from '../src/lib/projects.ts'

test('the one primary action: recipe opens the launcher with the project id, page navigates, measure reads results', async () => {
  const launched: unknown[] = []
  const opened: string[] = []
  const r1 = await runNext({ id: 'pr-1', next: { label: 'Run next step', kind: 'recipe', recipe: 'fireplace-video', input: { projectId: 'pr-1', oneshotId: 'fo-1' } } }, { launch: (id, input) => launched.push([id, input]) })
  assert.deepEqual(launched, [['fireplace-video', { projectId: 'pr-1', oneshotId: 'fo-1' }]])
  assert.match(r1, /plan, then press Start.*goes in this project/)
  assert.match(await runNext({ id: 'pr-1', next: { label: 'Make the next one', kind: 'recipe', recipe: 'release-song', input: {} } }, { launch: () => {} }), /its own project/, 'the next one is a new project')
  assert.equal(await runNext({ id: 'pr-1', next: { label: 'Review drafts', kind: 'page', page: 'post' } }, { open: (p) => opened.push(p) }), '')
  assert.deepEqual(opened, ['post'])
  assert.equal(await runNext({ id: 'pr-1', next: { label: 'Measure results', kind: 'measure' } }, { measure: async () => ({ ok: true, note: '11 videos read' }) }), '11 videos read')
  assert.equal(await runNext({ id: 'pr-1', next: { label: 'Measure results', kind: 'measure' } }, { measure: async () => ({ ok: false, locked: true }) }), 'Unlock LimeSauce first.')
})

test('links, stages and dates in plain form', () => {
  assert.equal(cleanLink(' https://youtu.be/ownVideo001 '), 'https://youtu.be/ownVideo001')
  assert.equal(cleanLink('youtu.be/x'), 'https://youtu.be/x', 'https may be left out')
  assert.equal(cleanLink('final mix.mp4'), null)
  assert.equal(stageIndex('idea'), 0)
  assert.equal(stageIndex('measured'), 6)
  assert.equal(stageTone('making'), 'busy')
  assert.equal(stageTone('measured'), 'ok')
  assert.equal(dayLabel('2026-10-19T12:00:00Z'), 'Oct 19')
  assert.equal(dayLabel('nope'), '')
})

test('the history says posts', () => {
  assert.equal(plainHistory('3 post drafts, 2 files wait for your OK'), '3 posts made, 2 files wait for your OK')
  assert.equal(plainHistory('1 post drafts'), '1 post made')
  assert.equal(plainHistory('Finished Release a song'), 'Finished Release a song')
})

test('seven stages show as three steps, in order, and nothing goes backwards', () => {
  assert.deepEqual(STEPS.map(s => s[1]), ['Start', 'Make', 'Share'])
  assert.deepEqual(STAGE_ORDER.map(stepOf), ['start', 'make', 'make', 'share', 'share', 'share', 'share'])
  assert.deepEqual(stepStates('idea').map(s => s.state), ['now', 'later', 'later'])
  assert.deepEqual(stepStates('making').map(s => s.state), ['done', 'now', 'later'])
  assert.deepEqual(stepStates('scheduled').map(s => s.state), ['done', 'done', 'now'])
  assert.deepEqual(stepStates('published').map(s => s.state), ['done', 'done', 'done'], 'it is out, so all three are done')
})

test('the one next button uses plain words, and a stopped step keeps its real reason', () => {
  assert.equal(nextWords({ label: 'Run next step', kind: 'recipe', recipe: 'release-song' }).label, 'Make the videos')
  assert.equal(nextWords({ label: 'Make the next one', kind: 'recipe', recipe: 'release-song' }).label, 'Make another one')
  assert.equal(nextWords({ label: 'Run next step', kind: 'recipe', recipe: 'something-new' }).label, 'Start making')
  assert.equal(nextWords({ label: 'Retry the stopped step', kind: 'page', page: 'needs', why: 'disk is full' }).why, 'disk is full')
  assert.deepEqual(nextWords({ label: 'Somewhere', kind: 'page', page: 'new-page', why: 'x' }), { label: 'Somewhere', why: 'x' }, 'a page without its own words keeps the given ones')
})
