import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { resolveRailTarget, PRIMARY_DESTINATIONS } from '../src/lib/railNav.ts'
import { ROUTE_CONTRACT_VERSION, TASK_LINKS, primaryForView, primaryForTask, routeHash, resolveRoute, paneKey, sectionForView } from '../src/lib/routes.ts'
import type { RouteView } from '../src/lib/routes.ts'
import { workingPages } from '../src/lib/working.ts'
const ws = JSON.parse(fs.readFileSync(new URL('../../config/workspaces.json', import.meta.url), 'utf8'))
const legacy: Record<string, string> = { home: 'home', studio: 'higgsfield', clips: 'create', upscale: 'create', editor: 'create', post: 'tools', studioiq: 'youtube', fleet: 'control', music: 'music', faceless: 'create', money: 'library', opportunities: 'library', memory: 'library', tools: 'tools', models: 'library', kits: 'library', projects: 'library' }
test('v1 covers the 17 original destinations that are left, non-destructively', () => {
  assert.equal(ROUTE_CONTRACT_VERSION, 1)
  assert.equal(Object.keys(legacy).length, 17)
  for (const [id, primary] of Object.entries(legacy)) {
    const v = resolveRailTarget(id, ws)
    assert.ok(v, id)
    assert.equal(primaryForView(v), primary, id)
    assert.deepEqual(resolveRoute(routeHash(v), ws).view, v)
  }
  assert.equal(PRIMARY_DESTINATIONS.length, 8)
})
test('Tools is its own destination: #/tools, old links and deep links to one tool', () => {
  assert.deepEqual(resolveRoute('#/tools', ws).view, { type: 'tools' })
  assert.equal(resolveRoute('#/tools', ws).unknown, undefined)
  // Old links: the bare id, the former Create section and its colon form.
  for (const link of ['tools', '#/create?tab=tools', 'create?tab=tools', 'create:tools']) assert.deepEqual(resolveRoute(link, ws).view, { type: 'tools' }, link)
  // It never needs a workspace record.
  assert.deepEqual(resolveRoute('#/tools', []).view, { type: 'tools' })
  assert.equal(ws.some((w: { id: string }) => w.id === 'tools'), false, 'the tools workspace record is retired')
  // One tool at a time is part of the link and round-trips.
  for (const tool of ['downloader', 'gif', 'shrink', 'prompts', 'Scrapling', 'odd id/?&#']) {
    const v: RouteView = { type: 'tools', tool }
    assert.deepEqual(resolveRoute(routeHash(v), ws).view, v, tool)
  }
  assert.equal(routeHash({ type: 'tools' }), '#/tools')
  assert.equal(routeHash({ type: 'tools', tool: 'gif' }), '#/tools?tool=gif')
  assert.deepEqual(resolveRoute('#/tools?tool=gif', ws).view, { type: 'tools', tool: 'gif' })
  const v: RouteView = { type: 'tools', tool: 'gif' }
  assert.equal(primaryForView(v), 'tools')
  assert.equal(paneKey(v), 'tools', 'one kept pane for the page, whichever tool shows')
  assert.equal(sectionForView(v), null)
  assert.equal(primaryForTask('tools'), 'tools')
})
test('Create has no Tools and no Music: no task card, no section', () => {
  assert.equal(TASK_LINKS.some(t => t.id === 'tools' || t.id === 'music'), false)
  assert.deepEqual(TASK_LINKS.filter(t => t.primary === 'create').map(t => t.id), ['clips', 'editor', 'broll', 'upscale', 'lyrics'])
})
test('Music keeps its page: the rail entry, old Create links and the bare id all open it', () => {
  for (const link of ['music', '#/music', 'create?tab=music', '#/create?tab=music', 'create:music']) assert.deepEqual(resolveRoute(link, ws).view, { type: 'music' }, link)
  assert.equal(primaryForView({ type: 'music' }), 'music')
  assert.equal(sectionForView({ type: 'music' }), null)
  assert.equal(routeHash({ type: 'music' }), '#/music')
})
test('hidden/task aliases retain the same executable owner and section', () => {
  const aliases = { higgsfield: ['studio', undefined], 'creative-studio': ['studio', undefined], mission: ['home', undefined], xport: ['music', 'xport'], agents: ['fleet', undefined], activity: ['fleet', undefined], needs: ['fleet', 'needs'], integrations: ['fleet', 'health'], health: ['fleet', 'health'], automations: ['fleet', 'schedule'], schedule: ['fleet', 'schedule'] }
  for (const [id, [type, tab]] of Object.entries(aliases)) {
    const r = resolveRoute('#/' + id, ws)
    assert.equal(r.view.type, type, id)
    assert.equal((r.view as any).tab, tab, id)
    assert.equal(r.unknown, undefined)
  }
  assert.equal(TASK_LINKS.some(t => t.id === 'xport'), false)
})
test('unknown, empty, invalid and missing config links have explicit safe fallback', () => {
  for (const id of ['not-a-route', '#/%ZZ', 'project:', 'https://example.com']) {
    assert.deepEqual(resolveRoute(id, ws).view, { type: 'home' })
    assert.ok(resolveRoute(id, ws).unknown)
  }
  assert.deepEqual(resolveRoute('', []).view, { type: 'home' })
  assert.equal(resolveRailTarget('not-a-route', ws), null)
  assert.deepEqual(resolveRoute('xport', []).view, { type: 'music', tab: 'xport' })
  for (const id of ['models', 'studio', 'kits', 'control', 'youtube']) assert.equal(resolveRoute(id, []).unknown, undefined)
})
test('old studio-tab deep links land on their contract destinations, not in-view tabs', () => {
  // The committed contract remaps the old outer tabs; only create/effects/shots stay in-view.
  assert.equal(primaryForView(resolveRoute('studio?tab=assets', ws).view), 'library')
  assert.equal(resolveRoute('studio?tab=assets', ws).view.type, 'outputs')
  assert.equal(primaryForView(resolveRoute('studio?tab=models', ws).view), 'library')
  assert.equal(resolveRoute('studio?tab=models', ws).view.type, 'models')
  // Finished studio runs are listed in Figgsfield > History, so the old jobs link opens that list.
  for (const link of ['studio?tab=jobs', 'studio:jobs', 'higgsfield?tab=jobs', '#/higgsfield?tab=jobs', 'higgsfield?tab=history']) assert.deepEqual(resolveRoute(link, ws).view, { type: 'studio', tab: 'jobs' }, link)
  assert.deepEqual(resolveRoute('higgsfield?tab=describe', ws).view, { type: 'studio', tab: 'shots' })
  for (const link of ['easyvideo', 'freevideo']) assert.deepEqual(resolveRoute(link, ws).view, { type: 'studio', tab: 'textvideo' }, link)
  assert.equal(routeHash({ type: 'studio', tab: 'jobs' }), '#/studio?tab=jobs')
  assert.equal(primaryForView(resolveRoute('studio?tab=files', ws).view), 'library')
  assert.equal(primaryForView(resolveRoute('studio?tab=notes', ws).view), 'library')
  assert.deepEqual(resolveRoute('studio?tab=bogus', ws).view, { type: 'studio' })
  assert.deepEqual(resolveRoute('fleet?tab=bogus', ws).view, { type: 'fleet' })
})
test('model, section, job and exact project identifiers round-trip without normalizing', () => {
  const views: RouteView[] = [
    { type: 'studio', modelId: 'model:?/# &', tab: 'effects' },
    { type: 'studio', tab: 'shots' },
    { type: 'studioiq', tab: 'channel' },
    { type: 'studioiq', tab: 'ranks' },
    { type: 'studioiq' },
    { type: 'fleet', tab: 'needs', job: 'recipe:own/#? &' },
    { type: 'fleet', job: 'owned:mock' },
    { type: 'projects', id: 'pr:#? /%' },
    { type: 'memory' },
  ]
  for (const v of views) assert.deepEqual(resolveRoute(routeHash(v), ws).view, v)
})
test('task links are unique and direct; Library lists Projects, Tools has Schedule post', () => {
  const links = TASK_LINKS
  assert.equal(new Set(links.map(t => t.id)).size, links.length)
  for (const t of TASK_LINKS) assert.ok(resolveRailTarget(t.id, ws), t.id)
  assert.deepEqual(links.filter(t => t.primary === 'library').map(t => t.id), ['outputs', 'projects', 'models', 'memory', 'kits'])
  for (const v of [{ type: 'projects' }, { type: 'projects', id: 'pr-1' }] as RouteView[]) { assert.equal(primaryForView(v), 'library'); assert.equal(sectionForView(v), v.type) }
  assert.deepEqual(resolveRoute('library?tab=projects', ws).view, { type: 'projects' })
  assert.equal(primaryForView({ type: 'post' }), 'tools')
  for (const r of ['library?tab=post', 'tools?tab=post', 'post']) assert.deepEqual(resolveRoute(r, ws).view, { type: 'post' }, r)
})
test('primary navigation never changes persistent job IDs or keep-alive keys', () => {
  const jobs: any[] = [ { id: 'owned:mock-1', page: 'studio', kind: 'studio-gen', status: 'running', title: 'Isolated navigation fixture', steps: [] }, { id: 'owned:mock-2', page: 'music', kind: 'music', status: 'waiting-gpu', title: 'Fixture', steps: [] } ]
  const before = JSON.stringify(jobs)
  const keys = new Set<string>()
  for (const id of [...Object.keys(legacy), ...PRIMARY_DESTINATIONS.map(p => p.id)]) {
    const view = resolveRoute(id, ws).view
    keys.add(paneKey(view))
    const work = workingPages(jobs)
    assert.equal(work.get('studio')?.running, 1)
    assert.equal(primaryForTask('studio'), 'higgsfield')
    assert.equal(primaryForTask('music'), 'music')
  }
  assert.equal(JSON.stringify(jobs), before)
  assert.ok(keys.has('studio') && !keys.has('project:fireplace'))
})
test('text to video lives in Figgsfield; old links open its tab', () => {
  assert.deepEqual(resolveRoute('freevideo', ws).view, { type: 'studio', tab: 'textvideo' })
  assert.deepEqual(resolveRailTarget('freevideo', ws), { type: 'studio', tab: 'textvideo' })
  assert.equal(TASK_LINKS.some(t => t.id === 'freevideo'), false)
  const v: RouteView = { type: 'studio', tab: 'textvideo' }
  assert.deepEqual(resolveRoute(routeHash(v), ws).view, v)
})
test('old Faceless and Cinematics links open Create, not an empty page', () => {
  for (const id of ['faceless', 'cinematics']) for (const link of [id, '#/' + id, 'create?tab=' + id, '#/create?tab=' + id]) {
    const r = resolveRoute(link, ws)
    assert.deepEqual(r.view, { type: 'create' }, link)
    assert.equal(r.unknown, undefined, link)
  }
  assert.equal(TASK_LINKS.some(t => t.id === 'faceless' || t.id === 'cinematics'), false)
})

test('hand-offs into Library > Models carry their context in the link and round-trip', () => {
  // Home's bar: the text to search.
  const q: RouteView = { type: 'models', q: 'wan 2.2' }
  assert.equal(routeHash(q), '#/models?q=wan+2.2')
  assert.deepEqual(resolveRoute(routeHash(q), ws).view, q)
  assert.deepEqual(resolveRoute('models?q=' + encodeURIComponent('h3 & more'), ws).view, { type: 'models', q: 'h3 & more' })
  assert.deepEqual(resolveRoute('library?tab=models&q=ltx', ws).view, { type: 'models', q: 'ltx' })
  // Figgsfield > Effects > Get more effects: the Civitai browser on the MiniMax H3 effect filter.
  const fx: RouteView = { type: 'models', get: 'effects' }
  assert.equal(routeHash(fx), '#/models?get=effects')
  assert.deepEqual(resolveRoute(routeHash(fx), ws).view, fx)
  // Anything else is the plain Models page; it still sits under Library > Models.
  assert.deepEqual(resolveRoute('models?get=nope', ws).view, { type: 'models' })
  assert.deepEqual(resolveRoute('models?q=%20%20', ws).view, { type: 'models' })
  for (const v of [q, fx]) { assert.equal(primaryForView(v), 'library'); assert.equal(sectionForView(v), 'models'); assert.equal(paneKey(v), 'models') }
})
