// Control destination + Settings (redesign slice 12): segment selection, old Control routes through the
// contract, the two-level navigation ceiling, settings bridge states and the shared primitives.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { CONTRACT, DESTINATIONS, resolveContract, sectionLabel } from '../src/lib/routeContract.ts'
import { resolveRoute, routeHash, sectionForView, primaryForView } from '../src/lib/routes.ts'
import { controlSections, controlRoute, segmentModel, tabForSection, sectionForTab, controlSummary, controlPills, type ControlSection } from '../src/lib/control.ts'
import { PREVIEW_LEVEL_WORDS, SETTINGS_MISSING, isPreviewLevel, saveStateFrom, securityLine, settingsApi } from '../src/lib/settings.ts'
import { colorInputValue, normalizeHex } from '../src/lib/fields.ts'
import type { EngineJob } from '../src/lib/jobs.ts'

const ws = JSON.parse(fs.readFileSync(new URL('../../config/workspaces.json', import.meta.url), 'utf8'))
const src = (p: string) => fs.readFileSync(new URL('../src/' + p, import.meta.url), 'utf8')

test('Control has exactly the four contract sections, labelled Running / Waiting for you / Agents / Is it working?', () => {
  assert.deepEqual(controlSections(), ['activity', 'needs', 'schedule', 'health'])
  assert.deepEqual(controlSections().map(sectionLabel), ['Running', 'Waiting for you', 'Agents', 'Is it working?'])
})

test('segment selection: every section routes to its own view, exactly one button is pressed', () => {
  for (const s of controlSections()) {
    const model = segmentModel(s)
    assert.equal(model.filter(m => m.pressed).length, 1, s)
    assert.equal(model.find(m => m.pressed)!.section, s)
    const { view, unknown } = resolveRoute(controlRoute(s), ws)
    assert.equal(unknown, undefined, s)
    assert.equal(view.type, 'fleet', s)
    assert.equal(primaryForView(view), 'control')
    assert.equal(sectionForView(view), s, 'the shell selector marks the selected section pressed')
    assert.equal((view as { tab?: string }).tab || 'live', tabForSection(s))
    assert.equal(sectionForTab(tabForSection(s)), s)
  }
  // Unknown selection falls back to Activity, still one pressed button.
  assert.deepEqual(segmentModel('bogus').filter(m => m.pressed).map(m => m.section), ['activity'])
})

test('Settings is a view parameter of Control (inspector), round-trips through the hash and keeps the section', () => {
  const v = { type: 'fleet' as const, tab: 'needs' as const, settings: true }
  assert.match(routeHash(v), /settings=1/)
  assert.deepEqual(resolveRoute(routeHash(v), ws).view, v)
  assert.deepEqual(resolveRoute(controlRoute('health', { settings: true }), ws).view, { type: 'fleet', tab: 'health', settings: true })
  // No settings flag unless asked; settings never becomes a section or a destination.
  assert.doesNotMatch(routeHash({ type: 'fleet', tab: 'needs' }), /settings/)
  assert.ok(!DESTINATIONS.some(d => d.id === 'settings' || d.sections.includes('settings')))
  assert.equal(sectionForView(v), 'needs')
})

test('old Control routes still resolve through the contract to the right section', () => {
  const expected: Record<string, ControlSection> = {
    fleet: 'activity', agents: 'activity', control: 'activity', activity: 'activity', needs: 'needs',
    schedule: 'schedule', automations: 'schedule', health: 'health', integrations: 'health',
    'fleet?tab=needs': 'needs', 'agents?tab=health': 'health', 'control?tab=schedule': 'schedule',
  }
  for (const [route, section] of Object.entries(expected)) {
    const c = resolveContract(route, ws)
    assert.equal(c.destination, 'control', route)
    assert.equal(c.known, true, route)
    assert.equal(c.fallback, false, route)
    const { view } = resolveRoute(route, ws)
    assert.equal(view.type, 'fleet', route)
    assert.equal(sectionForView(view), section, route)
  }
  // job deep links keep their record id.
  assert.deepEqual(resolveRoute('activity?job=recipe%3Aown', ws).view, { type: 'fleet', job: 'recipe:own' })
})

test('no screen exceeds two navigation levels: destination, then at most one section', () => {
  assert.ok(DESTINATIONS.length <= CONTRACT.railMax)
  for (const d of DESTINATIONS) {
    assert.ok(Array.isArray(d.sections), d.id)
    for (const s of d.sections) assert.equal(typeof s, 'string', `${d.id} sections are flat strings, not trees`)
  }
  // Every alias and every alias tab lands on (destination, ≤1 section), never deeper.
  const routes: string[] = []
  for (const [id, a] of Object.entries(CONTRACT.aliases)) {
    routes.push(id)
    for (const t of Object.keys(a.tabs || {})) routes.push(id + '?tab=' + t)
  }
  for (const d of DESTINATIONS) for (const s of d.sections) routes.push(d.id + '?tab=' + s)
  for (const r of routes) {
    const c = resolveContract(r, ws)
    assert.ok(c.destination && DESTINATIONS.some(d => d.id === c.destination), r)
    if (c.section) assert.ok(DESTINATIONS.find(d => d.id === c.destination)!.sections.includes(c.section), r)
    const levels = 1 + (c.section ? 1 : 0)
    assert.ok(levels <= 2, r)
  }
  // The shell renders one segmented selector (group + aria-pressed), not a tablist.
  const app = src('App.tsx')
  assert.equal((app.match(/role="group" aria-label=\{subnavOwner\.label \+ ' sections'\}/g) || []).length, 1)
  assert.match(app, /aria-pressed=\{active\}/)
  // Control's own surfaces add no second tier: no tablists/tabs and no nested section selector.
  for (const f of ['views/Agents.tsx', 'views/Automations.tsx', 'views/Integrations.tsx', 'components/ActivityList.tsx',
    'components/NeedsMe.tsx', 'components/HealthChecklist.tsx', 'components/SettingsSheet.tsx', 'components/PhoneUpdates.tsx']) {
    const text = src(f)
    assert.doesNotMatch(text, /role=["']tab(list|panel)?["']/, f)
    assert.doesNotMatch(text, /\balert\([^)]|window\.confirm\(/, f + ' uses inline states, not alert()/confirm()')
  }
  // Settings groups are headings, and the sheet never opens a second inspector or a modal.
  const sheet = src('components/SettingsSheet.tsx')
  assert.doesNotMatch(sheet, /\srole="dialog"|<dialog\b|<SettingsSheet/)
  assert.match(sheet, /<h3 className="section-title">/)
})

test('settings bridge: missing bridge is an honest not-loaded state, never a fake success', async () => {
  ;(globalThis as any).window = {}
  assert.equal(settingsApi.available(), false)
  assert.deepEqual(await settingsApi.read(), SETTINGS_MISSING)
  assert.deepEqual(await settingsApi.setPreview('soft'), SETTINGS_MISSING)
  const calls: unknown[][] = []
  ;(globalThis as any).window = { cc: { settings: async (op: string, arg?: unknown) => { calls.push([op, arg]); return { ok: true, preview: { maxLevel: arg || 'safe', levels: ['safe', 'soft'], defaultLevel: 'safe' } } } } }
  assert.equal(settingsApi.available(), true)
  assert.equal((await settingsApi.setPreview('soft')).preview?.maxLevel, 'soft')
  assert.deepEqual(calls, [['setPreview', 'soft']])
  delete (globalThis as any).window
})

test('settings save state comes from the persisted read-back, not the click', () => {
  const ok = { ok: true, preview: { maxLevel: 'soft' as const, levels: ['safe' as const, 'soft' as const], defaultLevel: 'safe' as const } }
  assert.equal(saveStateFrom(ok, 'soft', 'T').kind, 'saved')
  assert.equal(saveStateFrom(ok, 'safe').kind, 'error', 'read-back mismatch is an error')
  assert.deepEqual(saveStateFrom({ ok: false, locked: true }, 'soft'), { kind: 'error', message: 'Unlock LimeSauce to change this.' })
  assert.equal(saveStateFrom(SETTINGS_MISSING, 'soft').kind, 'error')
  assert.equal(isPreviewLevel('adult'), true)
  assert.equal(isPreviewLevel('garbage'), false)
  assert.deepEqual(Object.keys(PREVIEW_LEVEL_WORDS), ['safe', 'soft', 'adult'])
  assert.match(securityLine({ known: true, setupRequired: false, locked: false }), /unlocked/)
  assert.match(securityLine({ known: true, setupRequired: true, locked: false }), /notes have no password/)
  assert.match(securityLine(undefined), /unavailable/)
})

test('Control "now" summary counts real job states and keeps unknown unknown', () => {
  assert.equal(controlSummary(null), null)
  const j = (status: string, dismissed = false) => ({ id: status + dismissed, kind: 'k', source: 'engine', title: 't', status, steps: [], dismissed }) as unknown as EngineJob
  assert.deepEqual(controlSummary([j('running'), j('queued'), j('waiting-gpu'), j('error'), j('interrupted'), j('done'), j('error', true)]), { running: 1, queued: 2, stopped: 2 })
})

test('the Control header says what waits, in the same words and number as the Waiting for you list', () => {
  assert.deepEqual(controlPills({ running: 0, queued: 0 }, 0), [], 'only then "All quiet."')
  assert.deepEqual(controlPills({ running: 0, queued: 0 }, 6).map(p => p.text), ['6 things wait for you'])
  assert.deepEqual(controlPills({ running: 1, queued: 2 }, 1).map(p => p.text), ['1 working', '2 in line', '1 thing waits for you'])
  // Header, bell and list read one shared board.
  for (const f of ['views/Agents.tsx', 'components/ActivityTray.tsx', 'components/NeedsMe.tsx']) assert.match(src(f), /useBoardSources\(\)/, f)
  assert.match(src('views/Agents.tsx'), /controlPills\(sum [^)]*, board\.waiting\.length\)/)
  // The Activity pop-up never says "All quiet" next to a bell with a number.
  assert.match(src('components/ActivityTray.tsx'), /needs \? `Nothing running\. \$\{waitsLine\(needs\)\}\.` : 'All quiet\.'/)
})

test('shared caption primitives keep the exact old behaviour', () => {
  assert.equal(normalizeHex('#ffaa00'), '#FFAA00')
  assert.equal(colorInputValue('#12abEF'), '#12abEF', 'Clips: value passes through unchanged')
  assert.equal(colorInputValue('', '#FFFFFF'), '#FFFFFF', 'live captions: unset colour shows white')
  assert.equal(colorInputValue('red', '#FFFFFF'), '#FFFFFF')
  assert.equal(colorInputValue('#00FF00', '#FFFFFF'), '#00FF00')
  // Every former implementation now routes through the shared component.
  assert.doesNotMatch(src('components/LiveCaptions.tsx'), /type="color"/)
  assert.match(src('components/LiveCaptions.tsx'), /<ColorField /)
})

test('dark and light both render through tokens; new surfaces add no one-off colours and respect reduced motion', () => {
  const css = src('index.css') + src('design/tokens.css')
  assert.match(css, /:root\[data-theme="light"\]\s*\{/)
  assert.match(css, /:root\[data-motion="static"\] \*/)
  for (const f of ['components/SettingsSheet.tsx', 'components/fields.tsx', 'views/Agents.tsx']) {
    const text = src(f)
    assert.doesNotMatch(text, /#[0-9a-fA-F]{6}\b/, f + ' has no hard-coded colour')
    assert.doesNotMatch(text, /rgba?\(|hsla?\(|style=\{\{\s*(color|background)/, f + ' uses token classes only')
  }
  assert.match(src('components/fields.tsx'), /motion-reduce:transition-none/)
})
