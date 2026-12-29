import assert from 'node:assert/strict'
import { test } from 'node:test'
import { modelProvenance } from '../src/lib/modelPresentation.ts'
import { deriveModelCard } from '../src/lib/modelCards.ts'
import type { ModelPreviewProvenance, StudioModelCardRaw } from '../src/lib/api.ts'
const provenance: ModelPreviewProvenance = { schemaVersion: 2, source: 'civitai', sha256: 'a'.repeat(64), modelId: 1, versionId: 2, creator: { username: 'Creator', sourceUrl: 'https://civitai.com/user/Creator' }, sourceUrl: 'https://civitai.com/models/1?modelVersionId=2', stale: true }
test('shared model provenance keeps creator distinct from unknown uploader; legacy and missing explicit', () => {
 const p = modelProvenance({ previewProvenance: provenance, previewMedia: [{ type: 'video', url: 'http://127.0.0.1/m', thumbnailUrl: 'http://127.0.0.1/t', uploader: null, rating: { level: 'safe', endpoint: 'model-gallery', raw: { nsfwLevel: 1 } } }] })
 assert.equal(p.creator, 'Creator'); assert.equal(p.uploader, 'Unknown'); assert.equal(p.rating, 'Safe · PG'); assert.equal(p.cache, 'Stale cache'); assert.match(p.identity, /Model 1 · version 2/)
 assert.equal(modelProvenance({}).creator, 'Unknown')
 assert.match(modelProvenance({ previewProvenance: { ...provenance, schemaVersion: 1 } }).verification, /Legacy/)
 assert.equal(modelProvenance({ previewProvenance: { ...provenance, sourceUrl: 'javascript:alert(1)' } }).sourceUrl, undefined)
})
test('picker projection retains schema2 provenance and exact cached poster (not own output)', () => {
 const raw = { id: 'x', name: 'x', title: 'x', kind: 'LoRA', base: 'x', compatible: true, action: 'lora', engine: 'image', notes: '', usageHint: '', civitaiSummary: '', triggers: [], tags: [], example: null, previewUrl: 'http://127.0.0.1/video', previewType: 'video', previewProvenance: provenance, previewMedia: [{ type: 'video', url: 'http://127.0.0.1/video', thumbnailUrl: 'http://127.0.0.1/still', uploader: null }] } as StudioModelCardRaw
 const card = deriveModelCard(raw)
 assert.deepEqual(card.previewProvenance, provenance)
 assert.equal(card.preview?.thumbnailUrl, 'http://127.0.0.1/still')
 assert.equal(card.preview?.source, 'catalog')
})
