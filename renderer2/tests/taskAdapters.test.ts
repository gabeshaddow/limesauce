// Slice 8 task adapters in the Create gallery: renderer helpers. Run: node --test tests/taskAdapters.test.ts
// Unit fixtures shaped like template-launch.cjs gallery()/preflight() replies for task templates; not live data.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseGallery, isTaskLaunchable, taskFromPreflight, taskSteps, type GalleryTemplate, type TaskHandoff } from '../src/lib/templateGallery.ts'

function task(over: Partial<GalleryTemplate> = {}): GalleryTemplate {
  return { id: 'tpl:song-from-style', name: 'Song from a style', task: 'music', summary: 'Input: a style. Output: a song.', modelId: null,
    target: { capabilityId: 'music.make' }, requiredInputs: [{ name: 'style', type: 'text', source: false }], optionalInputs: [],
    defaults: { style: 'warm jazz' }, ready: true, issues: [], mode: 'workspace',
    action: { kind: 'open-task', templateId: 'tpl:song-from-style', capabilityId: 'music.make', page: 'music', trigger: 'click' },
    preview: { state: 'none', reason: 'No approved song is registered as an example yet.' }, ...over }
}
const handoff = (over: Partial<TaskHandoff> = {}): TaskHandoff => ({ schemaVersion: 1, kind: 'task', mode: 'workspace', templateId: 'tpl:song-from-style', task: 'music', capabilityId: 'music.make', page: 'music', recipeId: null, defaults: { style: 'warm jazz' }, sources: {}, pending: [], ...over })

test('ready task cards are runnable cards; unusable or mismatched ones are blocked rows', () => {
  const unusable = task({ id: 'tpl:upscale-media', task: 'upscale', target: { capabilityId: 'upscale.media' }, ready: false, mode: 'unusable', action: null, issues: [{ code: 'CAPABILITY_NOT_REGISTERED', field: 'target.capabilityId', message: 'upscale.media is not in the capability registry, so nothing can run it.' }] })
  const wrongPage = task({ id: 'tpl:x', action: { kind: 'open-task', templateId: 'tpl:x', capabilityId: 'other.cap', page: 'music', trigger: 'click' } })
  const recipe = task({ id: 'recipe:fireplace-video', task: 'fireplace', mode: 'recipe', target: { capabilityId: 'recipe.run', recipeId: 'fireplace-video' }, action: { kind: 'open-recipe', templateId: 'recipe:fireplace-video', capabilityId: 'recipe.run', recipeId: 'fireplace-video', trigger: 'click' } })
  const v = parseGallery({ ok: true, preference: 'safe', templates: [task(), unusable, wrongPage, recipe] })
  assert.equal(v.status, 'ok'); if (v.status !== 'ok') return
  assert.deepEqual(v.ready.map(t => t.id), ['tpl:song-from-style', 'recipe:fireplace-video'])
  assert.deepEqual(v.blocked.map(t => t.id), ['tpl:upscale-media', 'tpl:x'])
  assert.equal(isTaskLaunchable(task({ ready: true, issues: [{ code: 'X', field: null, message: 'x' }] })), false)
})

test('a fresh preflight must match the card; a task click is prefill + open page, never generate or approve', () => {
  const t = task()
  assert.equal(taskFromPreflight(t, { ok: true, handoff: handoff({ page: 'clips' }) }).ok, false)
  assert.equal(taskFromPreflight(t, { ok: true, handoff: handoff({ templateId: 'tpl:other' }) }).ok, false)
  assert.equal(taskFromPreflight(t, { ok: false, issues: [{ code: 'SOURCE_MISMATCH', message: 'a video or still: Select an existing image or video in Library.' }] }).ok, false)
  const r = taskFromPreflight(t, { ok: true, handoff: handoff() })
  assert.equal(r.ok, true); if (!r.ok) return
  assert.deepEqual(taskSteps(r.handoff), [{ kind: 'prefill', to: 'music', text: 'warm jazz' }, { kind: 'open-page', page: 'music' }])
  // Pages without a prefill channel just open (the Pick step lives there); recipes open the existing launcher.
  assert.deepEqual(taskSteps(handoff({ capabilityId: 'upscale.media', page: 'upscale', defaults: {} })), [{ kind: 'open-page', page: 'upscale' }])
  assert.deepEqual(taskSteps(handoff({ mode: 'recipe', capabilityId: 'recipe.run', page: null, recipeId: 'fireplace-video', defaults: { scene: 'first-frost' } })), [{ kind: 'open-recipe', recipeId: 'fireplace-video', input: { scene: 'first-frost' } }])
  for (const h of [handoff(), handoff({ mode: 'recipe', recipeId: 'long-to-shorts' })]) for (const s of taskSteps(h)) assert.ok(['prefill', 'open-page', 'open-recipe'].includes(s.kind))
})
