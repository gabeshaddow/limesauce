// The easy "Make a video" page: its rules (lib/easyVideo.ts) and what the page may and may not say.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { cutsPicture, emptyForm, formFrom, IDEAS, isLocalUrl, jobInFront, leftWords, MAX_WORDS, newestFirst, newsOf, percentOf, ratioOf, readForm, requestOf, setupWords, shapeFor, stageWords, workspaceOf } from '../src/lib/easyVideo.ts'
import type { EasyVideoJob } from '../src/lib/api/easyVideo.ts'
import type { FreeVideoStatus } from '../src/lib/api/studio.ts'

const src = (rel: string) => fs.readFileSync(new URL('../src/' + rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const job = (p: Partial<EasyVideoJob>): EasyVideoJob => ({ id: 'a', status: 'queued', prompt: 'A cat', seconds: 5, shape: 'wide', createdAt: '2026-12-23T10:00:00Z', ...p })

test('the form comes back after a reload, and broken or unknown values become the normal choice', () => {
  const f = { words: 'A cat', seconds: 15 as const, shape: 'tall' as const, picture: 'C:\\a b.png', quality: 'best' as const }
  assert.deepEqual(readForm(JSON.stringify(f)), f)
  for (const bad of [null, '', 'nope', '7', 'null']) assert.deepEqual(readForm(bad), emptyForm())
  assert.deepEqual(readForm(JSON.stringify({ words: 4, seconds: 90, shape: 'round', picture: 1, quality: 'x' })), emptyForm())
})

test('the request follows the contract: trimmed words, a picture only when there is one', () => {
  assert.deepEqual(requestOf({ ...emptyForm(), words: '  A cat \n' }), { prompt: 'A cat', seconds: 5, shape: 'wide', quality: 'fast' })
  assert.equal(requestOf({ ...emptyForm(), words: 'x', picture: 'C:\\p.png' }).picture, 'C:\\p.png')
})

test('Make another like this keeps everything', () => {
  assert.deepEqual(formFrom(job({ seconds: 10, shape: 'square', quality: 'best', picture: 'C:\\p.png' })), { words: 'A cat', seconds: 10, shape: 'square', quality: 'best', picture: 'C:\\p.png' })
})

test('the running video is in front, then the one that waits longest; finished ones are not', () => {
  const list = [job({ id: 'q2', createdAt: 3000 }), job({ id: 'q1', createdAt: 2000 }), job({ id: 'd', status: 'done', createdAt: 4000 })]
  assert.equal(jobInFront(list), 'q1')
  assert.equal(jobInFront([...list, job({ id: 'r', status: 'running', createdAt: 1000 })]), 'r')
  assert.equal(jobInFront([list[2]]), null)
  assert.deepEqual(newestFirst(list).map(j => j.id), ['d', 'q2', 'q1'])
})

test('progress says only what is known', () => {
  assert.equal(leftWords(null), ''); assert.equal(leftWords(undefined), ''); assert.equal(leftWords(0), '')
  assert.equal(leftWords(30), 'Less than a minute left'); assert.equal(leftWords(61), 'About 1 minute left'); assert.equal(leftWords(200), 'About 3 minutes left'); assert.equal(leftWords(3900), 'About 1 hour 5 min left')
  assert.equal(percentOf(job({ percent: null })), null); assert.equal(percentOf(job({ percent: 41.9 })), 41); assert.equal(percentOf(job({ percent: 140 })), 100)
  assert.equal(stageWords(job({})), 'Waiting for its turn'); assert.equal(stageWords(job({ status: 'running' })), 'Making your video'); assert.equal(stageWords(job({ stage: 'Drawing' })), 'Drawing')
})

test('a line above the form tells about a video that is not on the screen', () => {
  assert.equal(newsOf([], null), null)
  assert.equal(newsOf([job({ status: 'done' })], null), null, 'an old video is not news')
  assert.deepEqual(newsOf([job({ status: 'running', percent: 43.6 })], null), { id: 'a', text: 'Your video is being made, 43%.', button: 'Show it' })
  assert.equal(newsOf([job({ status: 'running' })], null)?.text, 'Your video is being made.')
  assert.equal(newsOf([job({})], null)?.text, 'Your video is waiting for its turn.')
  const two = [job({ id: 'r', status: 'running' }), job({ id: 'd', status: 'done' }), job({ id: 'f', status: 'failed' })]
  assert.deepEqual([newsOf(two, 'd')?.button, newsOf(two, 'f')?.button, newsOf(two, 'gone')?.id], ['Watch it', 'See why', 'r'])
})

test('a picture picks the closest shape, and only a real cut is told', () => {
  assert.deepEqual([shapeFor(16 / 9), shapeFor(9 / 16), shapeFor(1), shapeFor(4 / 3), shapeFor(3 / 4)], ['wide', 'tall', 'square', 'wide', 'tall'])
  assert.equal(cutsPicture(16 / 9, 'wide'), false); assert.equal(cutsPicture(16 / 9, 'square'), true); assert.equal(cutsPicture(4 / 3, 'wide'), true)
})

test('the page and the video maker stop at the same number of letters', () => {
  assert.match(fs.readFileSync(new URL('../../easy-video-core.cjs', import.meta.url), 'utf8'), new RegExp(`PROMPT_MAX = ${MAX_WORDS};`))
})

test('the player takes the real size, else the picked shape', () => {
  assert.equal(ratioOf(job({ width: 1000, height: 500 })), 2)
  assert.equal(ratioOf(job({ shape: 'tall' })), 9 / 16)
})

test('the full FreeVideo shows only when FreeVideo itself answers, at an address on this PC', () => {
  const url = 'http://127.0.0.1:8288/?freevideo=launch', ev = { ok: true, engine: 'ready' as const, workspaceUrl: url }
  const task = { status: 'idle' }
  const fv = (p: Partial<FreeVideoStatus>): FreeVideoStatus => ({ ok: true, comfy: true, ...p })
  assert.equal(workspaceOf(ev, fv({ engine: { ready: true } })), url)
  assert.equal(workspaceOf(ev, fv({ engine: { ready: false, task } })), url, 'still setting up: its own screen does that')
  // Another program answers without FreeVideo: this showed the raw screen with UNKNOWN boxes.
  assert.equal(workspaceOf(ev, fv({ engine: { ready: false, detail: 'not loaded' } })), '')
  assert.equal(workspaceOf(ev, fv({ engine: null })), '')
  assert.equal(workspaceOf(ev, fv({ comfy: false })), '')
  assert.equal(workspaceOf({ ...ev, engine: 'off' }, null), '')
  assert.equal(workspaceOf({ ...ev, workspaceUrl: 'https://example.com/' }, fv({ engine: { ready: true } })), '')
  assert.equal(workspaceOf(null, fv({ engine: { ready: true } })), '', 'no address, nothing to show')
  assert.ok(!isLocalUrl('file:///C:/x') && !isLocalUrl('http://127.0.0.1.evil.com/') && isLocalUrl('http://localhost:9/'))
  assert.equal(setupWords(fv({ engine: { ready: true } })), '')
  assert.equal(setupWords(fv({ engine: { ready: false, task: { status: 'running', fraction: 0.43, remainingSeconds: 300 } } })), 'Setting up · 43% · About 5 minutes left')
})

test('the page: no engine words, no em dashes, no hardcoded port, license first', () => {
  const page = src('components/EasyVideo.tsx'), view = src('views/FreeVideo.tsx')
  // Words between tags and inside quotes that a person can read.
  const words = [...page.matchAll(/>([^<>{}=;]*[A-Za-z][^<>{}=;]*)</g), ...page.matchAll(/'([A-Z][^'\n]* [^'\n]*)'/g)].map(m => m[1]).concat(IDEAS).join('\n')
  assert.match(words, /What happens in your video\?/)
  assert.doesNotMatch(words, /comfy|\bnodes?\b|\bseed\b|\bsteps?\b|vram|\bprompt\b|\bGPU\b|\bengine\b|\brender/i)
  for (const t of [page, view, src('lib/easyVideo.ts')]) { assert.doesNotMatch(t, /—|:8188|:8288|127\.0\.0\.1:\d/); }
  assert.ok(view.indexOf('if (!accepted) return <H3LicenseGate') < view.indexOf('return <EasyVideo'), 'nothing starts before the license')
  assert.match(page, /MiniMax H3/)
  assert.match(page, /several minutes/)
  // The Make button is always in sight, and "nothing written" is said at the box, not at the button.
  assert.ok(page.indexOf('sticky bottom-0') > 0 && page.indexOf('sticky bottom-0') < page.indexOf('data-easy-make'))
  assert.ok(page.indexOf('id="easy-empty"') < page.indexOf('id="easy-ideas"'))
  assert.match(page, /if \(job\.status === 'queued'\) return null/, 'a waiting video shows no bar')
  assert.match(src('views/CreativeStudio.tsx'), /disclosure !== 'textvideo' && <OpenLocalApp id="comfy"/)
})
