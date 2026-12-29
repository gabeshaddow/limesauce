// Create template gallery (slice 7): renderer helpers. Run: node --test tests/templateGallery.test.ts
// Unit fixtures shaped like template-launch.cjs gallery()/preflight() replies; not live data.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  parseGallery, isLaunchable, cardMedia, blockedReason, inputHint, taskFromPreflight, levelAllowed,
  type GalleryTemplate, type TemplatePreview,
} from '../src/lib/templateGallery.ts'
import * as galleryLib from '../src/lib/templateGallery.ts'

const provenance = { recordId: 'civitai:' + 'a'.repeat(64) + ':101:' + 'b'.repeat(64), source: 'civitai' as const, sha256: 'a'.repeat(64), modelId: 202, versionId: 101, creator: { username: 'unit-creator', sourceUrl: 'https://civitai.com/user/unit-creator' }, uploader: null, sourceUrl: 'https://civitai.com/images/100', fetchedAt: '2026-11-01T00:00:00.000Z' }
const videoPreview: TemplatePreview = { state: 'available', type: 'video', url: 'http://127.0.0.1:1/clip.mp4', stillUrl: 'http://127.0.0.1:1/still.jpg', level: 'safe', preference: 'safe', provenance }
function tpl(over: Partial<GalleryTemplate> = {}): GalleryTemplate {
  return { id: 'preset:first-person-h3', name: 'First-person POV', task: 'video', summary: 'Input: defaults. Output: a POV clip.', modelId: 'smpov',
    target: { capabilityId: 'studio.make', presetId: 'first-person-h3', engineId: 'h3', modelName: 'sample_pov_minimaxh3.safetensors' },
    requiredInputs: [{ name: 'prompt', type: 'text', source: false }], optionalInputs: [{ name: 'image', type: 'image', source: true }],
    defaults: { prompt: 'smpov, walking', aspectRatio: '16:9', duration: 5, seed: 42 }, ready: true, issues: [],
    action: { kind: 'use-template', templateId: 'preset:first-person-h3', trigger: 'click' }, preview: videoPreview, ...over }
}

test('gallery renders only validated templates as cards; the rest are honest blocked rows', () => {
  const blocked = tpl({ id: 'preset:genjitsu', task: 'image', ready: false, action: null, issues: [{ code: 'MISSING_INPUT', field: 'image', message: 'A real input is required' }], preview: { state: 'none', reason: 'No verified example.' } })
  const lying = tpl({ id: 'tpl:lying', ready: true, issues: [{ code: 'PREVIEW_UNAVAILABLE', field: 'preview.recordId', message: 'Preview record unavailable: cached media bytes missing' }] })
  const wrongAction = tpl({ id: 'tpl:wrong', action: { kind: 'use-template', templateId: 'preset:other', trigger: 'click' } })
  const v = parseGallery({ ok: true, documentVersion: 1, preference: 'safe', omitted: 4, templates: [tpl(), blocked, lying, wrongAction, { junk: true }] })
  assert.equal(v.status, 'ok')
  if (v.status !== 'ok') return
  assert.deepEqual(v.ready.map(t => t.id), ['preset:first-person-h3'])
  assert.deepEqual(v.blocked.map(t => t.id), ['preset:genjitsu', 'tpl:lying', 'tpl:wrong'])
  assert.deepEqual(v.tasks, ['video', 'image'])
  assert.equal(blockedReason(blocked), 'Needs an image you select first.')
  assert.equal(blockedReason(lying), 'Preview record unavailable: cached media bytes missing')
  assert.equal(isLaunchable(tpl({ modelId: null })), false)
  assert.equal(inputHint(tpl()), 'Runs on defaults; optional an image in the composer.')
})

test('service errors, lock and missing replies become error states, never an empty success', () => {
  assert.deepEqual(parseGallery(undefined), { status: 'error', error: 'The template service did not answer.' })
  assert.deepEqual(parseGallery({ ok: false, error: 'Template document is not valid JSON.' }), { status: 'error', error: 'Template document is not valid JSON.' })
  assert.equal(parseGallery({ ok: false, locked: true }).status, 'error')
})

test('video entries show the still; the muted clip plays only on hover/focus, when visible and motion is allowed', () => {
  const base = { reducedMotion: false, preference: 'safe' }
  assert.deepEqual(cardMedia(videoPreview, { ...base, active: false }), { kind: 'video', still: videoPreview.state === 'available' ? videoPreview.stillUrl : '', src: 'http://127.0.0.1:1/clip.mp4', play: false })
  assert.equal((cardMedia(videoPreview, { ...base, active: true }) as { play: boolean }).play, true)
  assert.equal((cardMedia(videoPreview, { ...base, active: true, visible: false }) as { play: boolean }).play, false)
  assert.equal((cardMedia(videoPreview, { ...base, active: true, reducedMotion: true }) as { play: boolean }).play, false)
  const image: TemplatePreview = { ...videoPreview, type: 'image', url: 'http://127.0.0.1:1/full.jpg' }
  assert.deepEqual(cardMedia(image, { ...base, active: true }), { kind: 'image', src: 'http://127.0.0.1:1/full.jpg' })
})

test('missing preview and preference states never produce a media URL', () => {
  const o = { active: true, reducedMotion: false, preference: 'safe' }
  assert.deepEqual(cardMedia({ state: 'none', reason: 'No verified example.' }, o), { kind: 'none', reason: 'No verified example.' })
  assert.deepEqual(cardMedia({ state: 'unavailable', reason: 'Preview record is not in the verified local cache' }, o), { kind: 'none', reason: 'Preview record is not in the verified local cache' })
  assert.equal(cardMedia({ ...videoPreview, level: 'unknown' } as TemplatePreview, o).kind, 'none')
  assert.equal(cardMedia({ ...videoPreview, level: 'soft' } as TemplatePreview, o).kind, 'none')
  assert.equal(cardMedia({ ...videoPreview, stillUrl: '' } as TemplatePreview, o).kind, 'none')
  assert.equal(levelAllowed('soft', 'soft'), true)
  assert.equal(levelAllowed('soft', 'adult'), false)
  assert.equal(levelAllowed('adult', 'soft'), false)
})

test('the studio launch chain is gone: a studio preset card never starts anything from the gallery', () => {
  // Figgsfield > Effects runs studio presets. The gallery only opens task pages and recipes.
  for (const gone of ['launchFromPreflight', 'templatePlane', 'templateEngineSettings']) assert.equal(gone in galleryLib, false, gone)
  const handoff = { schemaVersion: 1, kind: 'task', mode: 'workspace', templateId: 'preset:first-person-h3', task: 'video', capabilityId: 'studio.make', page: 'studio', recipeId: null, defaults: {}, sources: {}, pending: [] }
  assert.deepEqual(taskFromPreflight(tpl(), { ok: true, handoff }), { ok: false, error: 'Studio templates launch in the composer.' })
  assert.equal(taskFromPreflight(tpl(), { ok: true }).ok, false)
  assert.equal(taskFromPreflight(tpl(), { locked: true }).ok, false)
  assert.deepEqual(taskFromPreflight(tpl(), { ok: false, issues: [{ code: 'NATIVE_PREFLIGHT', message: 'ComfyUI unavailable; preflight never starts services.' }] }), { ok: false, error: 'ComfyUI unavailable; preflight never starts services.' })
})

test('a studio preset is recognised ready or blocked, so a blocked one cannot leak into the Create gallery', () => {
  assert.equal(galleryLib.isStudioTemplate(tpl()), true)
  // Blocked: the launcher sends no action. The old check looked only at the action and let these through.
  assert.equal(galleryLib.isStudioTemplate(tpl({ ready: false, action: null, mode: 'studio' })), true)
  assert.equal(galleryLib.isStudioTemplate(tpl({ ready: false, action: null, mode: undefined })), true)
  const task = tpl({ id: 'tpl:thumbnail-from-frame', task: 'thumbnail', mode: 'workspace', target: { capabilityId: 'thumb.make' }, action: { kind: 'open-task', templateId: 'tpl:thumbnail-from-frame', capabilityId: 'thumb.make', page: 'clips', trigger: 'click' } })
  assert.equal(galleryLib.isStudioTemplate(task), false)
  assert.equal(galleryLib.isStudioTemplate({ ...task, ready: false, action: null }), false)
})
