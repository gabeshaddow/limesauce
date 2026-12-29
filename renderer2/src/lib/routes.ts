// Route layer for the primary shell (redesign slice 4). Resolution goes
// through lib/routeContract.ts — the committed route alias contract
// (config/route-aliases.json) with the exact semantics route-registry.cjs
// enforces — and this file maps (destination, section, record) onto the view
// that owns it. Old rail ids, hidden aliases, workspace records (xport) and
// project: records all keep resolving; unknown routes land on the declared
// fallback destination with a reason instead of dead-ending.
import type { Workspace } from './api.ts'
import { resolveRailTarget, type RailTarget, type PrimaryId } from './railNav.ts'
import { CONTRACT, place, resolveContractParts, sectionLabel, type RouteResolution } from './routeContract.ts'
import type { SiqTab } from './studioIq.ts'
import { toolPage } from './tools.ts'
export const ROUTE_CONTRACT_VERSION = 1
export type RouteView = NonNullable<RailTarget>
export interface TaskLink { id: string; label: string; hint: string; primary: PrimaryId }
// Which places get a task link, and under which destination. Names and hints come from the
// route contract (config/route-aliases.json, places), the one source for both.
const TASK_IDS: readonly [id: string, place: string, primary: PrimaryId][] = [
  ['clips', 'clips', 'create'], ['editor', 'editor', 'create'], ['broll', 'broll', 'create'], ['upscale', 'upscale', 'create'],
  ['lyrics', 'lyrics', 'create'],
  ['outputs', 'outputs', 'library'], ['projects', 'projects', 'library'], ['models', 'models', 'library'], ['memory', 'knowledge', 'library'], ['kits', 'kits', 'library'],
  ['post', 'post', 'tools'],
]
export const TASK_LINKS: readonly TaskLink[] = TASK_IDS.map(([id, p, primary]) => ({ id, label: place(p).label || sectionLabel(p), hint: place(p).hint || '', primary }))
export function primaryForView(v: RouteView): PrimaryId {
  if (v.type === 'home' || v.type === 'mission') return 'home'
  if (v.type === 'create' || v.type === 'library' || v.type === 'music' || v.type === 'tools') return v.type
  if (v.type === 'studioiq') return 'youtube'
  if (v.type === 'fleet') return 'control'
  // Studio assets/models/files/notes/jobs are not view states anymore: the
  // registry resolves those deep links to Library/Control. The studio view
  // itself is the Figgsfield destination.
  if (v.type === 'studio') return 'higgsfield'
  const id = v.type
  return TASK_LINKS.find(t => t.id === id)?.primary || 'control'
}
export function paneKey(v: RouteView): string { return v.type === 'mission' ? 'home' : v.type }
export function primaryForTask(id: string): PrimaryId {
  const task = TASK_LINKS.find(t => t.id === id)
  if (task) return task.primary
  const view = resolveRailTarget(id, [])
  return view ? primaryForView(view) : 'control'
}
export function routeId(v: RouteView): string { return v.type === 'projects' && v.id ? 'project:' + v.id : v.type === 'mission' ? 'home' : v.type }

// Contract section ids for YouTube differ from the internal StudioIQ tab ids in
// three places (channels/channel, rank/ranks, helpers/tools). Keep both directions explicit so
// hashes round-trip through the registry.
const SIQ_SECTION_TO_TAB: Record<string, SiqTab> = {
  channels: 'channel', competitors: 'competitors', comments: 'comments', rank: 'ranks', scripts: 'scripts', seo: 'seo', captions: 'captions', trends: 'trends',
  ideas: 'ideas', outliers: 'outliers', helpers: 'tools', coach: 'coach',
}
const SIQ_TAB_TO_SECTION: Partial<Record<SiqTab, string>> = { channel: 'channels', ranks: 'rank', tools: 'helpers' }

export function routeHash(v: RouteView): string {
  const q = new URLSearchParams()
  if (v.type === 'studio') {
    // 'create' is the section default; only in-view disclosures need a param.
    if (v.tab && v.tab !== 'create') q.set('tab', v.tab)
    if (v.modelId) q.set('model', v.modelId)
  }
  if (v.type === 'fleet') {
    // 'live' is the Control default (Activity); only non-default sections need a param.
    if (v.tab && v.tab !== 'live') q.set('tab', v.tab)
    if (v.job) q.set('job', v.job)
    // Control > Settings is the destination's contextual inspector, not a section or a new tier.
    if (v.settings) q.set('settings', '1')
  }
  // Hand-offs into Library > Models: the text to search (Home's bar) or the effect list (Figgsfield > Effects).
  if (v.type === 'models') { if (v.get) { q.set('get', v.get); if (v.get === 'styles' && v.base) q.set('base', v.base) } else if (v.q) q.set('q', v.q) }
  // The Tools page shows one tool at a time; the open tool is part of the link.
  if (v.type === 'tools' && v.tool) q.set('tool', v.tool)
  if (v.type === 'studioiq' && v.tab && v.tab !== 'keywords') {
    q.set('tab', SIQ_TAB_TO_SECTION[v.tab] || v.tab)
  }
  if (v.type === 'music' && v.tab) q.set('tab', v.tab)
  return '#/' + encodeURIComponent(routeId(v)) + (q.size ? '?' + q : '')
}

function viewForResolution(res: RouteResolution, workspaces: Workspace[], q: URLSearchParams, rawInput: string): { view: RouteView; unknown?: string } {
  const rawId = rawInput.trim().replace(/^#\/?/, '').split('?')[0]
  if (res.fallback) return { view: { type: 'home' }, unknown: rawId }
  const dest = res.destination!
  if (res.record?.kind === 'project') return { view: { type: 'projects', id: res.record.id } }
  const section = res.section
  if (dest === 'home') return { view: { type: 'home' } }
  if (dest === 'higgsfield') {
    // In-view disclosures of the Figgsfield page (effects, shots) plus the model
    // preselect are view-level params the registry intentionally does not own.
    let view: { type: 'studio'; modelId?: string; tab?: 'create' | 'effects' | 'shots' | 'textvideo' | 'jobs' } = { type: 'studio' }
    const asked = q.get('tab') || (rawId.includes(':') ? rawId.split(':')[1] : null)
    // The names on the tabs work in a link too.
    const tab = asked === 'history' ? 'jobs' : asked === 'describe' ? 'shots' : asked
    // History (tab=jobs) is the only list of finished studio runs; old studio?tab=jobs links land there.
    if (tab === 'effects' || tab === 'shots' || tab === 'textvideo' || tab === 'jobs') view.tab = tab
    // Text to video lives in Figgsfield now; the old freevideo link opens that tab.
    if (res.alias === 'freevideo' || res.alias === 'easyvideo') view.tab = 'textvideo'
    const model = q.get('model')
    if (model) view.modelId = model
    return { view }
  }
  // Music and Tools are destinations of their own (they were Create sections until the ship pass).
  if (dest === 'music') {
    const tab = res.alias === 'xport' ? 'xport' : q.get('tab') || (rawId.includes(':') ? rawId.split(':')[1] : null)
    if (tab === 'quick' || tab === 'sfx' || tab === 'xport') return { view: { type: 'music', tab } }
    return { view: { type: 'music' } }
  }
  if (dest === 'tools') {
    if (section === 'post') return { view: { type: 'post' } }
    const tool = q.get('tool')
    // An app that is really a page (ComfyUI, OpenShorts, Postiz...) has no tool card: its old link opens the page.
    const page = toolPage(tool)
    if (page) return { view: resolveRoute(page, workspaces).view }
    return { view: tool ? { type: 'tools', tool } : { type: 'tools' } }
  }
  if (dest === 'create') {
    switch (section) {
      case 'clips': return { view: { type: 'clips' } }
      case 'broll': return { view: { type: 'broll' } }
      case 'upscale': return { view: { type: 'upscale' } }
      case 'editor': return { view: { type: 'editor' } }
      case 'lyrics': return { view: { type: 'lyrics' } }
      default: return { view: { type: 'create' } }
    }
  }
  if (dest === 'library') {
    switch (section) {
      case 'models': {
        if (q.get('get') === 'effects') return { view: { type: 'models', get: 'effects' } }
        // Studio > Style > Get more styles (for one base model), and the first picture model for a new user.
        if (q.get('get') === 'pictures') return { view: { type: 'models', get: 'pictures' } }
        if (q.get('get') === 'styles') { const base = (q.get('base') || '').trim().slice(0, 60); return { view: base ? { type: 'models', get: 'styles', base } : { type: 'models', get: 'styles' } } }
        const text = (q.get('q') || '').trim().slice(0, 120)
        return { view: text ? { type: 'models', q: text } : { type: 'models' } }
      }
      case 'knowledge': return { view: { type: 'memory' } }
      case 'kits': return { view: { type: 'kits' } }
      case 'projects': return { view: { type: 'projects' } }
      default: return { view: { type: 'outputs' } } // the Library default is Outputs
    }
  }
  if (dest === 'youtube') {
    const tab = section ? SIQ_SECTION_TO_TAB[section] : undefined
    return { view: tab ? { type: 'studioiq', tab } : { type: 'studioiq' } }
  }
  if (dest === 'control') {
    const job = q.get('job') || undefined
    const base: { type: 'fleet'; tab?: 'live' | 'needs' | 'schedule' | 'health'; job?: string; settings?: boolean } = job ? { type: 'fleet', job } : { type: 'fleet' }
    if (q.get('settings') === '1') base.settings = true
    switch (section) {
      case 'needs': base.tab = 'needs'; return { view: base }
      case 'schedule': base.tab = 'schedule'; return { view: base }
      case 'health': base.tab = 'health'; return { view: base }
      default: return { view: base } // Activity (live) is the Control default
    }
  }
  return { view: { type: 'home' }, unknown: rawId }
}

export function resolveRoute(input: string, workspaces: Workspace[]): { view: RouteView; unknown?: string; reason?: string } {
  // routeHash percent-encodes record ids and older links may still carry
  // encoded hashes; decode the path before resolution so exact record ids
  // round-trip. The registry itself never decodes, so decoding stays here, at
  // the renderer entry point (the parity test compares raw-to-raw). The path
  // and query are pre-split so a decoded id containing '?' is not re-split.
  const raw = input.replace(/^#\/?/, '')
  const [rawPath, rawQuery = ''] = raw.split('?')
  let path = rawPath
  try { path = decodeURIComponent(rawPath) } catch { return { view: { type: 'home' }, unknown: rawPath } }
  // A place inside a page (History, Quick song) is opened by its own id too: the chat and saved links use those.
  const inside = place(path)
  if (inside.of && inside.route && !CONTRACT.aliases[path]) return resolveRoute(inside.route, workspaces)
  const res = resolveContractParts(path, rawQuery, workspaces)
  let q = new URLSearchParams()
  try { q = new URLSearchParams(rawQuery) } catch { /* malformed query: resolve on the path alone */ }
  const out: { view: RouteView; unknown?: string; reason?: string } = viewForResolution(res, workspaces, q, path)
  if (res.reason) out.reason = res.reason
  return out
}

/** The one-level contract section a view belongs to (drives the shell's
    segmented section selector). null = destination default or a record. */
export function sectionForView(v: RouteView): string | null {
  if (v.type === 'studio') return null // Figgsfield is its own destination with no section selector
  if (v.type === 'clips') return 'clips'
  if (v.type === 'upscale') return 'upscale'
  if (v.type === 'editor') return 'editor'
  if (v.type === 'lyrics') return 'lyrics'
  if (v.type === 'broll') return 'broll'
  if (v.type === 'outputs') return 'outputs'
  if (v.type === 'models') return 'models'
  if (v.type === 'memory') return 'knowledge'
  if (v.type === 'kits') return 'kits'
  if (v.type === 'post') return 'post'
  if (v.type === 'studioiq') return v.tab && v.tab !== 'keywords' ? SIQ_TAB_TO_SECTION[v.tab] || v.tab : null
  if (v.type === 'fleet') return v.tab === 'needs' || v.tab === 'schedule' || v.tab === 'health' ? v.tab : 'activity'
  if (v.type === 'projects') return 'projects' // the list and one open project
  return null
}
