import { test } from 'node:test'
import assert from 'node:assert/strict'
import { workingPages, workingTabs } from '../src/lib/working.ts'
import type { EngineJob } from '../src/lib/jobs.ts'
const job = (id: string, page: string, status: EngineJob['status']): EngineJob => ({ id, page, status, kind: 'test', source: 'adapter', title: id, steps: [] })
test('work follows all central and mirrored jobs independent of selected page', () => {
  const pages = workingPages([job('a','higgsfield','running'), job('b','music','running'), job('c','faceless','queued'), job('d','clips','waiting-gpu'), job('a','higgsfield','running')])
  assert.deepEqual([...pages], [['studio',{running:1,queued:0}],['music',{running:1,queued:0}],['faceless',{running:0,queued:1}],['clips',{running:0,queued:1}]])
})
test('terminal states clear indicators; paused and interrupted are not working', () => {
  assert.equal(workingPages(['done','error','cancelled','paused','interrupted'].map((s,i) => job(String(i),'music',s as EngineJob['status']))).size,0)
})

test('a running sound, song or picture description lights its own tab and its own page', () => {
  const gen = (id: string, title: string, kind = 'studio-gen'): EngineJob => ({ id, page: 'studio', status: 'running', kind, source: 'adapter', title, steps: [] })
  const jobs = [gen('1', 'Creative Studio: MMAudio sound effect'), gen('2', 'Creative Studio: ACE-Step 1.5'), gen('3', 'Creative Studio: YuE2 Music'), gen('4', 'Creative Studio: MiniMax H3'), gen('5', 'Describe a picture', 'research:shots'), { ...gen('6', 'Video: a cat', 'easy-video'), page: 'freevideo' }]
  assert.deepEqual([...workingTabs(jobs)].sort(), ['music:acestep', 'music:sfx', 'music:songs', 'studio:shots', 'studio:studio', 'studio:textvideo'])
  assert.deepEqual([...workingPages(jobs)], [['music', { running: 3, queued: 0 }], ['studio', { running: 2, queued: 0 }], ['freevideo', { running: 1, queued: 0 }]])
  assert.equal(workingTabs(jobs.map(j => ({ ...j, status: 'done' as const }))).size, 0)
})
