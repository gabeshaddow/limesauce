// Ship pass stage 3: one working UI per job. Each test names the copy that went and the
// home that kept the capability. Run: node --test tests/shipDuplicates.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { signed, weekStats } from '../src/lib/homeBento.ts'
import { changeWords } from '../src/lib/accounts.ts'
import { modelMatchesSearch } from '../src/lib/modelPresentation.ts'
import { EFFECT_BASE, GET_EFFECTS_ROUTE, isEffectVersion, effectPreset } from '../src/lib/civitaiEffects.ts'
import { resolveRoute } from '../src/lib/routes.ts'

const src = (rel: string) => fs.readFileSync(new URL('../src/' + rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const exists = (rel: string) => fs.existsSync(new URL('../src/' + rel, import.meta.url))
const ws = JSON.parse(fs.readFileSync(new URL('../../config/workspaces.json', import.meta.url), 'utf8'))

test('Home: the prompt library is only in Tools; Home links to it and the wand saves into it', () => {
  const home = src('views/Home.tsx')
  assert.doesNotMatch(home, /<PromptLibrary|import \{ PromptLibrary \}/)
  assert.match(home, /onOpenPlace\?\.\('tools\?tool=prompts'\)/)
  assert.deepEqual(resolveRoute('tools?tool=prompts', ws).view, { type: 'tools', tool: 'prompts' })
  // Only one mount of the library is left, and it kept Enhance and Send to.
  const mounts = ['views/Home.tsx', 'views/Tools.tsx', 'components/LocalTools.tsx'].filter(f => /<PromptLibrary\b/.test(src(f)))
  assert.deepEqual(mounts, ['views/Tools.tsx'])
  const tools = src('views/Tools.tsx')
  assert.match(tools, /<PromptLibrary reloadKey=\{reload\} onOpenPlace=\{onNavigate\} onEnhance=/)
  assert.match(tools, /<PromptEnhancer /)
  assert.match(src('components/PromptEnhancer.tsx'), /Saved to the prompt library in Tools/)
  assert.match(src('components/PromptEnhancer.tsx'), /data-open-prompt-library/)
})

test('One chat runs the app from every page; the brain chat over the notes lives in Knowledge only', () => {
  const home = src('views/Home.tsx')
  assert.doesNotMatch(home, /Chat with any brain|data-other-brains|ProviderCard|llmChat|llmSetKey/)
  assert.doesNotMatch(home, /BrainChat/)
  const app = src('App.tsx')
  assert.equal((app.match(/<ChatPanel /g) || []).length, 1); assert.equal((app.match(/<ModelPicker /g) || []).length, 1)
  assert.ok(app.indexOf('<ModelPicker />') > app.indexOf('header-search') && app.indexOf('<ModelPicker />') < app.indexOf('<ActivityTray '), 'the model button is right beside search')
  assert.match(src('views/MemoryWorkspace.tsx'), /<BrainChat persist onOpenPlace=/, 'the saved brain chat is still reachable')
  // Ctrl+K hands the question to the same chat. It has no model switch and never picks an online model by itself.
  assert.doesNotMatch(src('components/CommandPalette.tsx'), /MODEL_CHOICES|routeModel|llmChat/); assert.match(src('components/CommandPalette.tsx'), /onAsk\(term\)/)
  const picker = src('components/ModelPicker.tsx')
  assert.match(picker, /llmSetKey\?\.\(id, value\)\n\s+setValue\(''\)/); assert.doesNotMatch(picker, /localStorage/)
  const chat = src('components/BrainChat.tsx')
  assert.match(chat, /const PROVIDER_ORDER: BrainProvider\[\] = \['qwen', 'chatgpt', 'claude', 'gemini', 'compare'\]/)
  // What the removed chat could do and this one could not: ChatGPT, and adding a Claude key.
  assert.match(chat, /llmSetKey\?\.\('anthropic', keyValue\)/)
  assert.match(chat, /type="password"/)
  assert.match(chat, /ChatGPT is not signed in on this PC/)
  // The key is cleared from the field right after the save call and never stored in the page.
  assert.match(chat, /const r = await api\?\.llmSetKey\?\.\('anthropic', keyValue\)\n\s+setKeyValue\(''\)/)
  assert.doesNotMatch(chat, /localStorage[^\n]*key/i)
})

test('Home: follower counts live in the Accounts strip only, with the week change and a notes fallback', () => {
  const bento = src('components/HomeBento.tsx')
  assert.doesNotMatch(bento, /FollowersCard|id: 'subs'|label="Subscribers"|accountSlides/)
  assert.match(bento, /label="YouTube views, 7 days"/, 'views are a different number and stay')
  const strip = src('components/HomeAccounts.tsx')
  // Stage 7: the strip reads the one live account list (lib/accounts), the same one the Accounts panel shows.
  assert.match(strip, /useAccounts\(\)/)
  assert.doesNotMatch(strip, /setInterval|bridge\.home/, 'no polling and no second account source')
  assert.match(strip, /data-account-week/)
  assert.match(strip, /data-accounts-from-notes/)
  assert.doesNotMatch(strip.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n'), /—/)
  // The words the strip shows for the week line.
  assert.equal(changeWords({ delta: 4, since: '2026-12-01T12:00:00Z', full: true }, 7), '+4 in 7 days')
  assert.equal(changeWords(null, 7), '')
  assert.equal(signed(-12), '-12'); assert.equal(signed(0), '+0'); assert.equal(signed(1200), '+1,200')
  const day = (date: string, yt_subscribers: number | null) => ({ date, exists: true, yt_views: null, yt_subscribers, yt_top_video: null, yt_top_video_url: null, yt_top_video_views: null, posts_out: null, songs_made: null, renders_made: null, clips_made: null, money_moves: null, needs_me: null, agent_runs: null })
  assert.equal(weekStats([day('2026-12-01', 800), day('2026-12-02', 806)] as never).subscribers.value, 806)
  assert.equal(weekStats([day('2026-12-01', null)] as never).subscribers.value, null, 'no reading, no fallback tile')
})

test('Home: one Running card (the bento one); the Now strip keeps next, suggestions, goals and journal', () => {
  const now = src('components/NowStrip.tsx')
  assert.doesNotMatch(now, /aria-label="Running"|n\.running/)
  for (const keep of ['aria-label="Do this next"', 'aria-label="Suggested today"', 'aria-label="Goals"', 'aria-label="Journal"']) assert.ok(now.includes(keep), keep)
  assert.match(src('components/HomeBento.tsx'), /id: 'running', title: 'Running now'/)
})

test('Home: the model search is one line that opens Library > Models on the same matches', () => {
  const home = src('views/Home.tsx')
  assert.doesNotMatch(home, /Open in Studio|matchedModels|LazyVideo|Full library/)
  assert.match(home, /data-home-model-search/)
  assert.match(home, /onOpenPlace\('models\?q=' \+ encodeURIComponent\(q\)\)/)
  // Home counts with the function the Models page filters with, so the count is the number of cards shown.
  assert.match(home, /catalog\.filter\(m => modelMatchesSearch\(m, q\)\)\.length/)
  assert.match(src('components/ModelsGrid.tsx'), /return modelMatchesSearch\(m, query\) &&/)
  assert.match(src('components/ModelsGrid.tsx'), /setShowFiles\(true\);[^\n]*setQuery\(handoff\.q\)/)
  const m = { name: 'wan2.2_i2v_high.safetensors', description: 'Image to video', kind: 'Video model', path: 'C:/models/wan' }
  assert.equal(modelMatchesSearch(m as never, 'WAN2.2'), true)
  assert.equal(modelMatchesSearch(m as never, 'image to video'), true)
  assert.equal(modelMatchesSearch(m as never, 'ltx'), false)
  assert.equal(modelMatchesSearch(m as never, '  '), true)
})

test('Effects: Get more effects opens the one Civitai browser on the MiniMax H3 filter and still saves effect cards', () => {
  assert.equal(exists('components/GetEffects.tsx'), false)
  assert.equal(GET_EFFECTS_ROUTE, 'models?get=effects')
  assert.deepEqual(resolveRoute(GET_EFFECTS_ROUTE, ws).view, { type: 'models', get: 'effects' })
  const fx = src('views/StudioEffects.tsx')
  assert.match(fx, /new CustomEvent\(OPEN_PAGE_EVENT, \{ detail: GET_EFFECTS_ROUTE \}\)/)
  assert.match(fx, /addEventListener\(EFFECTS_CHANGED_EVENT/)
  assert.match(src('components/ModelsGrid.tsx'), /if \(handoff\.get === 'effects'\) \{ setGetPreset\('effects'\); setGetModels\(true\); return \}/)
  const civ = src('components/CivitaiBrowser.tsx')
  // The filter is carried: add-ons only, the H3 base, the full list, adult add-ons left out unless allowed.
  assert.match(civ, /useState<'both' \| 'Checkpoint' \| 'LORA'>\(effects \? 'LORA' : 'both'\)/)
  assert.match(civ, /useState\(effects \? EFFECT_BASE : ''\)/)
  assert.match(civ, /const BASES = \['', EFFECT_BASE,/)
  assert.match(civ, /base === EFFECT_BASE \? \{ sfw: hideAdult \} : \{\}/)
  // What GetEffects did and the browser did not: the effect card, by itself after a download and by button for one already there.
  assert.match(civ, /studioPresetSave\?\.\(effectPreset\(/)
  assert.match(civ, /data-add-effect=/)
  assert.match(civ, /data-back-to-effects/)
  assert.equal(isEffectVersion('LORA', EFFECT_BASE), true)
  assert.equal(isEffectVersion('lora', 'minimax h3'), true)
  assert.equal(isEffectVersion('Checkpoint', EFFECT_BASE), false)
  assert.equal(isEffectVersion('LORA', 'SDXL 1.0'), false)
  assert.equal(effectPreset({ modelName: 'Zoom', versionId: 7, fileName: 'zoom.safetensors', trainedWords: ['zoomfx'] }).id, 'civitai-7')
})

// ---- palette: one entry per place; labels: one source ----
import { palettePlaces } from '../src/lib/palettePlaces.ts'
import { matchScore } from '../src/lib/palette.ts'
import { routeHash, TASK_LINKS } from '../src/lib/routes.ts'
import { CONTRACT, DESTINATIONS, SECTION_LABELS, placeLabel, sectionLabel } from '../src/lib/routeContract.ts'
import { CAPABILITIES, PAGES } from '../src/lib/capabilities.ts'
import { PAGE_LABEL } from '../src/lib/chatActions.ts'

const wsList = Array.isArray(ws) ? ws : ws.workspaces

test('palette: every place is listed once, under one name', () => {
  const places = palettePlaces(wsList)
  const at = places.map(p => routeHash(resolveRoute(p.route, wsList).view))
  assert.equal(new Set(at).size, at.length, 'no two entries open the same place')
  assert.equal(new Set(places.map(p => p.label)).size, places.length)
  for (const p of places) assert.equal(resolveRoute(p.route, wsList).unknown, undefined, p.route)
  // Sections with a task link keep the task-link name; the "Create · Clips" twin is gone.
  const labels = places.map(p => p.label)
  for (const t of TASK_LINKS.filter(t => t.id !== 'outputs')) assert.ok(labels.includes(t.label), t.label)
  // My stuff (Outputs) is Library's first screen: one entry, found by either name.
  assert.ok(!labels.includes('My stuff'))
  assert.match(places.find(p => p.label === 'Library')!.keywords, /outputs.*My stuff|My stuff.*outputs/i)
  for (const gone of ['Create · Clips', 'Library · Models', 'Library · Notes', 'Projects · Projects', 'Activity · Running']) assert.ok(!labels.includes(gone), gone)
  // Sections without one still have their entry.
  for (const keep of ['YouTube · Trends', 'Activity · Waiting for you', 'Activity · Is it working?', 'Figgsfield · History']) assert.ok(labels.includes(keep), keep)
  // A fresh install with no Hermes hides Activity > Agents, here too.
  const noAgents = palettePlaces(wsList, id => (DESTINATIONS.find(d => d.id === id)?.sections || []).filter(s => s !== 'schedule'))
  assert.ok(!noAgents.some(p => p.label === 'Activity · Agents'))
})

test('palette: the old page-only actions are search words on their page', () => {
  const places = palettePlaces(wsList)
  const best = (term: string) => places.map(p => ({ p, s: matchScore({ label: p.label, hint: p.hint, keywords: p.keywords, kind: 'page' }, term) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s)[0]?.p.label
  assert.equal(best('ask my brain'), 'Notes')
  assert.equal(best('find shorts in a video'), 'Clips')
  assert.equal(best('find youtube keywords'), 'YouTube')
  assert.equal(best('write post drafts'), 'Schedule post')
  assert.equal(best('agents and schedule'), 'Activity · Agents')
  assert.equal(best('health'), 'Activity · Is it working?')
  assert.equal(best('studio jobs and history'), 'Figgsfield · History')
  assert.deepEqual(resolveRoute('higgsfield?tab=jobs', wsList).view, { type: 'studio', tab: 'jobs' })
  // None of them is an action any more; the three that do something stay, the vault one only with a vault.
  const app = src('App.tsx')
  for (const gone of ["label: 'Ask my brain'", "label: 'Health'", "label: 'Agents and schedule'", "label: 'Studio jobs and history'", 'paletteCapabilities()']) assert.ok(!app.includes(gone), gone)
  for (const keep of ["label: 'Settings'", "label: 'Open models folder'", 'RECIPE_IDS.map']) assert.ok(app.includes(keep), keep)
  assert.match(app, /\.\.\.\(vaultFound \? \[\{ label: 'Open Obsidian vault'/)
})

test('labels: sections, task links, chat page buttons and capability pages read one source', () => {
  // Every section has a name in the contract, and the shell reads it from there.
  for (const d of DESTINATIONS) for (const s of d.sections) assert.equal(SECTION_LABELS[s], CONTRACT.places![s].label, s)
  assert.doesNotMatch(src('lib/routeContract.ts'), /freevideo: 'Text to video'|editor: 'Editor'/)
  assert.equal(sectionLabel('lyrics'), 'Lyric videos')
  // Task links carry no names of their own.
  assert.doesNotMatch(src('lib/routes.ts'), /label: '/)
  assert.equal(TASK_LINKS.find(t => t.id === 'memory')!.label, 'Notes')
  assert.equal(TASK_LINKS.find(t => t.id === 'post')!.label, 'Schedule post', 'one name for it everywhere')
  // Capability pages: every id opens a real place and its name is the contract's.
  for (const [id, label] of Object.entries(PAGES)) {
    assert.equal(resolveRoute(id, wsList).unknown, undefined, id)
    assert.equal(label, placeLabel(id), id)
    assert.equal(PAGE_LABEL[id], placeLabel(id), id)
  }
  for (const c of CAPABILITIES) if (c.page) assert.ok(PAGES[c.page], c.id)
  // The two stale pointers: lyric videos render in Create > Lyrics, the prompt enhancer lives in Tools.
  assert.equal(CAPABILITIES.find(c => c.id === 'hyperframes.render')!.page, 'lyrics')
  assert.equal(CAPABILITIES.find(c => c.id === 'prompt.enhance')!.page, 'tools')
})

// ---- Control > Health: one list ----
import { healthCounts, healthRows, type HealthItem, type HealthSvc } from '../src/lib/automation.ts'

test('Health: one list; each service line carries its own Start, Restart and Stop', () => {
  assert.equal(exists('components/HealthPanel.tsx'), false)
  assert.doesNotMatch(src('views/Agents.tsx'), /HealthPanel/)
  const list = src('components/HealthChecklist.tsx')
  // What the removed panel had and the list did not.
  for (const kept of ['Fix it for me', '<SystemGauges size={96} columns={4} />', 'Graphics card', 'Chat model', 'Space and jobs', "act('start')", "act('restart')", "act('stop')", 'healthApi.fixAll()']) assert.ok(list.includes(kept), kept)
  assert.doesNotMatch(list, /section-title">Services</, 'no second service list')

  const it = (id: string, status: 'ok' | 'warn' | 'bad'): HealthItem => ({ id, name: id, status, text: '', fix: null })
  const can = { start: true, stop: false, restart: false }
  const svc = (id: string, up: boolean): HealthSvc => ({ id, name: id, up, state: up ? 'live' : 'off', can })
  const services = [svc('router', false), svc('comfyui', true), svc('backup-llm', false), svc('openshorts', false), svc('studioiq', true), svc('postiz', false)]
  // A PC without the personal pack: its checks are the app's own; personal services that are off are not listed.
  const fresh = healthRows([it('comfyui', 'ok'), it('openshorts', 'bad'), it('studioiq', 'ok'), it('models', 'ok'), it('vram', 'ok')], services)
  assert.deepEqual(fresh.map(r => r.item.id), ['openshorts', 'comfyui', 'studioiq', 'models', 'vram'])
  assert.deepEqual(fresh.filter(r => r.service).map(r => r.item.id), ['openshorts', 'comfyui', 'studioiq'])
  assert.deepEqual(healthCounts(fresh), { ok: 4, warn: 0, bad: 1, missing: 0 })
  // ...but one that is running there is shown, so it can be stopped.
  assert.ok(healthRows([it('comfyui', 'ok')], [svc('postiz', true)]).some(r => r.item.id === 'postiz' && r.item.status === 'ok'))
  // With the pack: every service is on the list once, the backup brain included, and nothing twice.
  const mine = healthRows([it('comfyui', 'ok'), it('router', 'bad'), it('llm', 'bad'), it('openshorts', 'ok'), it('studioiq', 'ok'), it('postiz', 'bad')], services)
  const ids = mine.map(r => r.item.id)
  assert.equal(new Set(ids).size, ids.length)
  assert.ok(!ids.includes('router') || mine.find(r => r.item.id === 'router')!.item.fix === null)
  for (const s of services) assert.ok(mine.find(r => r.item.id === s.id)?.service, s.id)
  assert.equal(mine.find(r => r.item.id === 'backup-llm')!.item.state, 'resting', 'it starts when it is needed, so off is fine')
  assert.equal(mine.find(r => r.item.id === 'llm')!.service, undefined)
  assert.equal(healthRows([it('comfyui', 'ok')], [{ id: 'comfyui', name: 'ComfyUI', up: false, state: 'starting' }])[0].service!.state, 'starting')
})

test('YouTube research has one home, and the upload audit moved into My channels', () => {
  assert.equal(exists('components/YouTubeResearch.tsx'), false)
  assert.equal(resolveRoute('youtube', wsList).view.type, 'studioiq')
  // The second keyword, outlier and competitor UI is gone; the parts only this file had are kept.
  const kept = src('views/studio-iq/YtTools.tsx')
  assert.doesNotMatch(kept, /function (KeywordPanel|OutlierPanel|CompetitorPanel|YouTubeResearch)\(/)
  for (const part of ['export function useYtState(', 'export function AuditPanel(', 'export function ChannelAudit(', 'export function SeasonPanel(', 'export function PrepublishAudit(', 'export function TitleLab(']) assert.ok(kept.includes(part), part)
  assert.match(kept, /cc\(\)\.ytAudit\?\.\(\{ fresh: true \}\)/, 'Audit now still runs the audit')
  // The audit shows in My channels, also before the index has the channel.
  assert.equal((src('views/studio-iq/MyChannel.tsx').match(/<ChannelAudit \/>/g) || []).length, 2)
  assert.match(src('views/studio-iq/Tools.tsx'), /from '\.\/YtTools'/)
})

test('Create: picture cards, and a short Do it all for me row replaces the bundled template gallery; Clips starts its recipe', () => {
  const nav = src('components/TaskNavigation.tsx')
  assert.match(nav, /data-create-recipes/)
  assert.match(nav, /RECIPE_IDS\.map\(\(id, i\) => <button key=\{id\} data-recipe=\{id\} onClick=\{\(\) => launchRecipe\(id\)\}/)
  // The big choices show real examples (2026-12-26, before that icons only); each says it is one and plays only when pointed at.
  assert.match(nav, /<CreateCards onPick=\{onPick\} \/>/)
  const cards = src('components/CreateCards.tsx')
  assert.match(cards, /<MediaThumb file=\{file\}[^\n]*playing=\{on\}/)
  assert.match(cards, />Example<\/span>/)
  assert.doesNotMatch(cards, /autoPlay|https?:/)
  assert.doesNotMatch(nav, /Nothing made here yet|Not run yet/)
  // The gallery stays for templates the owner imports, and draws nothing when there are none.
  assert.match(nav, /<TemplateGallery embedded ownOnly \/>/)
  const gallery = src('components/TemplateGallery.tsx')
  assert.match(gallery, /if \(ownOnly && !\(shown && \(shown\.ready\.length \|\| shown\.blocked\.length\)\)\) return null/)
  assert.doesNotMatch(gallery, /config\/templates\.json; it appears/, 'no developer path in the empty state')
  const shipped = JSON.parse(fs.readFileSync(new URL('../../config/templates.json', import.meta.url), 'utf8'))
  assert.deepEqual(shipped.templates, [])
  // Long video to clips is the Clips page itself: one box that takes a link or a file.
  assert.match(src('components/Clipper.tsx'), /api\('addLink', p\.value, settings\)/)
})
