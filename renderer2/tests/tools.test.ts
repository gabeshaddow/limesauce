// The Tools destination (ship pass stage 1): its tool list, the one-tool deep link,
// the palette entries, and the retired Create > Tools shape.
// Run: node --test tests/tools.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { QUICK_TOOLS, TOOL_PAGES, isQuickTool, pickTool, startActions, toolEntries, toolPage, toolPaletteEntries, toolPlaces, toolRoute, type ToolCard } from '../src/lib/tools.ts'
import { resolveRoute, routeHash } from '../src/lib/routes.ts'
import { destsFor } from '../src/lib/sendTo.ts'
import { DESTINATIONS } from '../src/lib/routeContract.ts'

const src = (rel: string) => fs.readFileSync(new URL('../src/' + rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const exists = (rel: string) => fs.existsSync(new URL('../src/' + rel, import.meta.url))

// The real app registry, shaped like cc:tools:list answers (local-tools.cjs adds the base cards on top).
const apps = JSON.parse(fs.readFileSync(new URL('../../config/local-apps.json', import.meta.url), 'utf8'))
const appList: any[] = Array.isArray(apps) ? apps : Array.isArray(apps.services) ? apps.services : Object.values(apps)
const BASE = [['comfy', 'local-web'], ['xport', 'local-web']]
const card = (id: string, type: string, label = id): ToolCard => ({ id, label, type, description: label + ' description', installed: false, running: false })
// Every record the main process knows. Seven of them are really a page (config/tool-pages.json), not a tool card.
const RECORDS: ToolCard[] = [...BASE.map(([id, type]) => card(id, type)), ...appList.filter(a => a && a.id).map(a => card(a.id, a.type, a.label || a.name || a.id))]
// What cc:tools:list('tools') answers: the records that are tools.
const CARDS: ToolCard[] = RECORDS.filter(c => !toolPage(c.id))

test('the five built-in tools lead the list, in order; captions moved to YouTube', () => {
  assert.deepEqual(QUICK_TOOLS.map(q => q.label), ['Downloader', 'File shrinker', 'GIF maker', 'Thumbnail maker', 'Prompt library'])
  assert.deepEqual(toolEntries([]).map(e => e.id), ['downloader', 'shrink', 'gif', 'thumbnail', 'prompts'], 'they never wait for the card list')
  assert.ok(isQuickTool('gif') && !isQuickTool('scrapling') && !isQuickTool('captions'))
  assert.deepEqual(resolveRoute('tools?tool=captions', []).view, { type: 'studioiq', tab: 'captions' }, 'the old link opens Captions and titles on YouTube')
})

test('every tool card that is left is listed once, after the built-in tools', () => {
  const entries = toolEntries(CARDS)
  assert.deepEqual(entries.slice(5).map(e => e.id).sort(), CARDS.map(c => c.id).sort(), 'no surviving card is dropped')
  assert.equal(new Set(entries.map(e => e.id)).size, entries.length)
})

test('Schedule post is listed with the tools and opens its own page', () => {
  const places = toolPlaces(CARDS)
  assert.deepEqual([places[0].label, places[0].to], ['Schedule post', 'post'])
  assert.deepEqual(resolveRoute(places[0].to, []).view, { type: 'post' })
  assert.equal(places.length, 1 + toolEntries(CARDS).length)
  assert.ok(places.every(p => p.hint), 'every card says what it does')
})

test('the start box offers only tools that take the file or link', () => {
  const ids = (s: string) => startActions(s, CARDS).map(a => a.id)
  assert.deepEqual(ids('https://example.com/a'), ['downloader', 'scrapling'])
  assert.deepEqual(startActions('https://example.com/a', []).map(a => a.id), ['downloader'], 'no page reader on this PC, no button for it')
  assert.deepEqual(ids('C:\\v\\a.mp4'), ['shrink', 'gif', 'clips', 'editor', 'post'])
  assert.deepEqual(ids('C:\\v\\a.png'), ['upscale', 'easyvideo', 'shrink', 'editor', 'post'])
  // Every button leads somewhere that really takes the file.
  for (const f of ['a.png', 'a.mp3', 'a.mp4']) assert.deepEqual(ids('C:\\v\\' + f).filter(id => !destsFor({ file: 'C:\\v\\' + f }).some(d => d.id === id)), [], f)
  assert.deepEqual(ids('C:\\v\\a.mp3'), ['lyrics', 'shrink', 'editor'])
  assert.deepEqual(ids('youtube.com/watch?v=1'), ['downloader', 'scrapling'], 'a link without https')
  assert.deepEqual([ids('C:\\v\\a.docx'), ids('hello'), ids('')], [[], [], []])
})

test('the slop cut: cards that could not run or were developer plumbing are gone, with their guides', () => {
  const CUT = ['dify', 'open-seo', 'autoresearch', 'composio', 'acestep', 'mmaudio', 'free-b-roll', 'motion-graphics',
    'obsidian-skills', 'marketingskills', 'superpowers', 'agent-reach', 'agent-skills', 'rea', 'skills-cli', 'gws', 'playwright-cli']
  const guides = JSON.parse(fs.readFileSync(new URL('../../config/tool-guides.json', import.meta.url), 'utf8'))
  const main = fs.readFileSync(new URL('../../local-tools.cjs', import.meta.url), 'utf8')
  const ids = RECORDS.map(c => c.id.toLowerCase())
  for (const id of CUT) {
    assert.equal(ids.includes(id), false, id + ' card')
    assert.equal(id in guides, false, id + ' guide')
    assert.doesNotMatch(main, new RegExp("id:'" + id + "'"), id + ' base card')
  }
  // What is left: two base records and seven app records. Every one still has its guide.
  assert.deepEqual(ids.sort(), ['ai-thumbnail-pro', 'comfy', 'openshorts', 'postiz', 'scrapling', 'thumbgen-ais', 'xport', 'youtube-pipeline'])
  for (const id of ids) assert.ok(guides[id], id + ' keeps its guide')
  // The captions helper and the thumbnail engine are found through these two records, so they stay.
  for (const id of ['youtube-pipeline', 'thumbgen-ais']) assert.ok(appList.some(a => a.id === id), id)
  // No skill reader and no fixed version-check runner is left in the main process.
  assert.doesNotMatch(main, /skillFiles|type==='skill'|runArgv/)
  assert.doesNotMatch(main, /money|fireplace|categories/)
})

test('a card that reuses a quick tool id cannot shadow the built-in tool', () => {
  const entries = toolEntries([card('gif', 'cli', 'Impostor'), ...CARDS])
  assert.equal(entries.filter(e => e.id === 'gif').length, 1)
  assert.equal(entries.find(e => e.id === 'gif')!.label, 'GIF maker')
})

test('which tool shows: the link decides, no link or an unknown one shows the list of tools', () => {
  assert.equal(pickTool(undefined, CARDS), null)
  assert.equal(pickTool('', null), null)
  assert.equal(pickTool('gif', CARDS), 'gif')
  assert.equal(pickTool('scrapling', CARDS), 'scrapling')
  assert.equal(pickTool('SCRAPLING', CARDS), 'scrapling', 'card links match in any case')
  assert.equal(pickTool('gone', CARDS), null)
  assert.equal(pickTool('dify', CARDS), null, 'so does a link to a card the slop cut removed')
  // While the card list is still loading, a card link is kept.
  assert.equal(pickTool('scrapling', null), 'scrapling')
  // An app that became a page is never the open tool.
  assert.equal(pickTool('comfy', null), null)
  assert.equal(pickTool('comfy', RECORDS), null)
})

test('the palette has one entry per quick tool and per tool card, each opening that tool on the Tools page', () => {
  const entries = toolPaletteEntries(CARDS)
  assert.equal(entries.length, 5 + CARDS.length)
  assert.deepEqual(entries.slice(0, 5).map(e => e.label), ['Tools · Downloader', 'Tools · File shrinker', 'Tools · GIF maker', 'Tools · Thumbnail maker', 'Tools · Prompt library'])
  assert.equal(new Set(entries.map(e => e.label)).size, entries.length, 'labels are unique')
  for (const e of entries) {
    assert.equal(e.to, toolRoute(e.id))
    const r = resolveRoute(e.to, [])
    assert.deepEqual(r.view, { type: 'tools', tool: e.id }, e.id)
    assert.equal(r.unknown, undefined, e.id)
    assert.equal(pickTool((r.view as { tool?: string }).tool, CARDS), e.id, 'the page shows the tool the entry names')
    assert.doesNotMatch(e.label + e.hint, /—/, 'no em dash in palette copy')
  }
  assert.deepEqual(toolPaletteEntries([]).map(e => e.id), ['downloader', 'shrink', 'gif', 'thumbnail', 'prompts'], 'quick tools are listed before the cards load')
  assert.equal(routeHash({ type: 'tools', tool: 'shrink' }), '#/' + toolRoute('shrink'))
})

test('the app wires the Tools page: lazy view, kept pane, palette entries', () => {
  const app = src('App.tsx')
  assert.match(app, /const Tools = lazy\(\(\) => import\('\.\/views\/Tools'\)/)
  assert.match(app, /pane\('tools', <Tools tool=\{view\.type === 'tools' \? view\.tool : undefined\}/)
  // An unknown tool link: the page reports the tool it shows and the app fixes the address without a new history entry.
  assert.match(app, /onCorrect=\{correctTool\}/)
  assert.match(app, /window\.history\.replaceState\(window\.history\.state, '', routeHash\(next\)\)/)
  assert.match(src('views/Tools.tsx'), /if \(!tool \|\| tool === current\) return\n\s+if \(cards === null\) return\n\s+onCorrect\?\.\(current\)/)
  assert.match(app, /for \(const t of toolPaletteEntries\(toolCards\)\)/)
  assert.match(app, /run: \(\) => pickRef\.current\(t\.to\)/)
  assert.doesNotMatch(app, /^import \{[^}]*\bTools\b[^}]*\} from '\.\/views\/Tools'/m, 'Tools is not in the main chunk')
})

test('the Tools page: a start box, a card per tool and one tool at a time', () => {
  const page = src('views/Tools.tsx')
  assert.match(page, /<h1 id="tools-title" className="page-title">Tools<\/h1>/)
  assert.match(page, /<p className="page-sub text-dim mt-2">[^<]+<\/p>/)
  assert.match(page, /<StartBox /)
  assert.match(page, /places\.map\(\(p, i\) => <TaskCard /, 'one card per tool')
  // The cards are the same links as the pills, so the pills wait until a tool is open.
  assert.match(src('App.tsx'), /!\(view\.type === 'tools' && !openTool\) && subnav\.items\.length > 1/)
  for (const c of ['<Downloader ', '<GifMaker />', '<FileShrinker />', '<ThumbnailMaker />', '<PromptLibrary ', '<ToolPanel tool=']) assert.ok(page.includes(c), c)
  assert.match(page, /display: id === current \? undefined : 'none'/, 'only the current tool shows; opened tools stay mounted')
  // UI copy rules: no em dashes, no emoji.
  for (const f of ['views/Tools.tsx', 'lib/tools.ts', 'components/Downloader.tsx', 'components/GifMaker.tsx', 'components/FileShrinker.tsx', 'components/PromptLibrary.tsx', 'components/LocalTools.tsx']) {
    const copy = src(f).split('\n').filter(l => !/^\s*(\/\/|\/?\*)/.test(l)).join('\n')
    assert.doesNotMatch(copy, /—/, f + ' has an em dash')
    assert.doesNotMatch(copy, /\p{Extended_Pictographic}/u, f + ' has an emoji')
  }
})

test('apps that are really a page leave the Tools list and the palette; their old links open the page', () => {
  assert.deepEqual(Object.keys(TOOL_PAGES).sort(), ['ai-thumbnail-pro', 'captions', 'comfy', 'openshorts', 'postiz', 'thumbgen-ais', 'xport', 'youtube-pipeline'])
  // Listed nowhere, even when the main process still sends the record.
  const listed = toolEntries(RECORDS).map(e => e.id.toLowerCase())
  const palette = toolPaletteEntries(RECORDS).map(e => e.id.toLowerCase())
  for (const id of Object.keys(TOOL_PAGES)) { assert.equal(listed.includes(id), false, id + ' in the list'); assert.equal(palette.includes(id), false, id + ' in the palette') }
  assert.deepEqual(listed.slice(5).sort(), ['scrapling'])
  // The main process leaves them out of the Tools list but keeps the records (their old links still resolve).
  const main = fs.readFileSync(new URL('../../local-tools.cjs', import.meta.url), 'utf8')
  assert.match(main, /workspace==='tools'\?!isPage\(x\)/)
  // Old deep links land on the exact page that owns the job now.
  const ws = JSON.parse(fs.readFileSync(new URL('../../config/workspaces.json', import.meta.url), 'utf8'))
  assert.deepEqual(resolveRoute('#/tools?tool=comfy', ws).view, { type: 'studio' })
  assert.deepEqual(resolveRoute('tools?tool=openshorts', ws).view, { type: 'clips' })
  assert.deepEqual(resolveRoute('tools?tool=postiz', ws).view, { type: 'post' })
  assert.deepEqual(resolveRoute('tools?tool=xport', ws).view, { type: 'music' })
  for (const id of ['youtube-pipeline', 'YouTube-Pipeline']) assert.deepEqual(resolveRoute('tools?tool=' + id, ws).view, { type: 'studioiq', tab: 'captions' }, id)
  for (const id of Object.keys(TOOL_PAGES)) assert.equal(resolveRoute('tools?tool=' + id, ws).unknown, undefined, id)
  // The one that could open an app keeps that as a link on their page.
  assert.match(src('views/CreativeStudio.tsx'), /<OpenLocalApp id="comfy" label="ComfyUI"/)
  assert.doesNotMatch(src('views/Clips.tsx') + src('components/Clipper.tsx'), /openshorts/i, 'Clips does not need another program')
  assert.match(src('views/Post.tsx'), /st\?\.postiz\?\.up \? <button[^\n]*Open Postiz/, 'only offered while it runs')
  // Home's "All tools" shortcut opens Tools, not Create.
  assert.match(src('components/HomeBento.tsx'), /label: 'All tools'[^\n]*onOpenPlace\('tools'\)/)
})

test('Create > Tools is retired: no special case, no dead quick-tools branch, no unused focus event', () => {
  assert.equal(exists('views/ProjectView.tsx'), false, 'the generic workspace page is gone')
  const lt = src('components/LocalTools.tsx')
  assert.doesNotMatch(lt, /\bquick\b/)
  assert.doesNotMatch(lt, /Downloader|GifMaker|FileShrinker|PromptLibrary|toolFocus/)
  assert.match(lt, /export function ToolPanel\(/)
  assert.match(lt, /!needsInput\(tool\) && !missing && <button/, 'no Start button for an app that is not on this PC')
  assert.equal(exists('lib/toolFocus.ts'), false, 'the focus event had no sender; the deep link replaced it')
  const nav = src('components/TaskNavigation.tsx')
  assert.doesNotMatch(nav, /OWN_RAIL|tools: Wrench|music: Music/)
  const create = DESTINATIONS.find(d => d.id === 'create')!
  assert.deepEqual(create.sections, ['clips', 'editor', 'broll', 'upscale', 'lyrics'])
})
