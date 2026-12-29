import assert from 'node:assert/strict'
import { test } from 'node:test'
import { estimateLine, reviewWhy, coveredPostJobs, clock, type RecipeReview } from '../src/lib/recipes.ts'
import { buildBoard } from '../src/lib/jobs.ts'

const R = (o: Partial<RecipeReview> = {}): RecipeReview => ({ jobId: 'recipe:long-to-shorts-1', title: 'Long video to Shorts: x', at: new Date().toISOString(), reviewed: false, review: { recipe: 'long-to-shorts', title: 'Talk', account: 'samrivera', items: [{ file: 'a', url: 'u', title: 't', kind: 'short' }, { file: 'b', url: 'u', title: 't', kind: 'short' }], drafts: [{ id: 'post1', status: 'review', versions: 3, error: null }, { id: 'post2', status: 'review', versions: 3, error: null }], note: '' }, ...o })

test('estimate and review lines are plain words', () => {
  assert.equal(estimateLine({ minutes: 20, gpuMinutes: 18, diskMb: 520 }), 'About 20 min, 18 of them on the GPU, 520 MB of space')
  assert.equal(estimateLine({ minutes: 9, gpuMinutes: 5, diskMb: 1400 }), 'About 9 min, 5 of them on the GPU, 1.4 GB of space')
  assert.equal(reviewWhy(R()), 'Ready to review: 2 videos, 6 drafts')
  assert.equal(clock(65), '1:05')
})

test('Needs me shows one card per finished recipe, not its job and Post jobs again', () => {
  const r = R()
  const job = { id: r.jobId, kind: 'recipe:long-to-shorts', source: 'engine' as const, title: r.title, status: 'done' as const, updatedAt: r.at, steps: [] }
  const b = buildBoard({ jobs: [job], postJobs: [{ id: 'post1', status: 'review' }, { id: 'post2', status: 'review' }, { id: 'post9', status: 'review' }], recipeReviews: [{ jobId: r.jobId, title: 'Talk', at: r.at, reviewed: false, why: reviewWhy(r), postJobIds: [...coveredPostJobs([r])] }] })
  assert.deepEqual(b.waiting.map(x => x.id).sort(), ['post:post9', 'recipe:' + r.jobId].sort())
  assert.equal(b.waiting.filter(x => x.source === 'Recipe').length, 1)
  assert.equal(b.waiting.filter(x => x.source === 'Post').length, 1, 'only the Post job the recipe does not cover')
  assert.equal(b.done.length, 0)
  const after = buildBoard({ jobs: [job], recipeReviews: [{ jobId: r.jobId, title: 'Talk', at: r.at, reviewed: true, why: '', postJobIds: [] }] })
  assert.equal(after.waiting.length, 0); assert.equal(after.done[0].why, 'Reviewed')
})
