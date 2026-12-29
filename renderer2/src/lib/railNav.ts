// LimeSauce rail: the grouped presentation of the committed route contract, and the
// compatibility dispatch from an id (or an old alias) to the view it opens. One file
// since the ship pass: the old flat rail builder (lib/rail.ts) is gone.
// The contract (config/route-aliases.json) still owns destinations and routing;
// this file only decides grouping, order and which entry lights up. Models and
// Notes are Library sections in the contract today and get their own rail
// entries here; Music and Tools are destinations of their own (brief section 5: the rail lists the section 6 tabs). Projects and Post
// are Library sections (2026-12-21); project:ID links open a project inside Library.
import type { Workspace } from './api'
import type { SiqTab } from './studioIq'
import { CONTRACT, DESTINATIONS, sectionLabel } from './routeContract.ts'
import { YT_JOBS, youtubeJob, youtubeRoute } from './youtubeJobs.ts'

export interface RailEntry {
  id: string
  label: string
  /** What pick() receives. */
  to: string
  /** Contract destination this entry lives under. */
  destination: string
  /** Library section this entry owns, if any. */
  section?: string
}
export interface RailNavGroup { id: string; label: string; entries: RailEntry[] }

const label = (id: string) => DESTINATIONS.find(d => d.id === id)?.label || id
const dest = (id: string): RailEntry => ({ id, label: label(id), to: id, destination: id })
const libSection = (section: string, text: string): RailEntry => ({ id: section, label: text, to: `library?tab=${section}`, destination: 'library', section })

export const RAIL_NAV: RailNavGroup[] = [
  { id: 'make', label: 'Make', entries: [dest('home'), dest('create'), dest('higgsfield'), dest('music'), dest('tools')] },
  { id: 'collection', label: 'Your things', entries: [dest('library'), libSection('models', sectionLabel('models')), libSection('knowledge', sectionLabel('knowledge'))] },
  { id: 'grow', label: 'Grow', entries: [dest('youtube')] },
  { id: 'system', label: 'This PC', entries: [dest('control')] },
]

export interface SubnavItem { key: string; to: string; label?: string; active: boolean }
/** The one-level sub-nav for the current place. */
export function shellSubnav(destination: string, section: string | null | undefined, sectionsOf: (dest: string) => string[]): { owner: string; items: SubnavItem[] } {
  if (destination === 'tools') return { owner: destination, items: [] } // its pills are the tools themselves (App.tsx, lib/tools.ts toolPlaces)
  // YouTube has many sections, so its pills are the three jobs they belong to; the page itself lists the open job's sections.
  if (destination === 'youtube') return { owner: destination, items: YT_JOBS.map(j => ({ key: j.id, to: youtubeRoute(j.sections[0]), label: j.label, active: youtubeJob(section).id === j.id })) }
  const items: SubnavItem[] = subnavSections(destination, sectionsOf(destination)).map(s => ({ key: s, to: destination + '?tab=' + s, active: section === s }))
  return { owner: destination, items }
}

export const RAIL_SECTION_ENTRIES = new Set(RAIL_NAV.flatMap(g => g.entries).filter(e => e.section).map(e => e.section!))
const SECTION_HOME = new Map(RAIL_NAV.flatMap(g => g.entries).filter(e => e.section).map(e => [e.section!, e.destination] as const))

/** The one rail entry that is lit for the current destination and section. */
export function activeRailEntry(destination: string, section: string | null | undefined): string {
  if (section && SECTION_HOME.get(section) === destination) return section
  return destination
}

/** Sections the shell's sub-nav shows for a destination: rail-owned sections are left out. */
export function subnavSections(destination: string, sections: string[]): string[] {
  return sections.filter(s => SECTION_HOME.get(s) !== destination)
}

// ---------- Id to view (old ids, aliases, hidden records) ----------
export const STUDIO_RAIL_ID = 'studio'
export const STUDIO_ALIASES: readonly string[] = ['higgsfield', 'creative-studio']

// Creative Studio tabs that remain view-level state. The rest of the former tab
// list (assets/models/files/notes/jobs) is no longer a view state: the registry
// resolves those deep links to their real destinations (Library, Control).
export type StudioViewTab = 'create' | 'effects' | 'shots' | 'textvideo' | 'jobs'

export type RailTarget =
  | { type: 'create' }
  | { type: 'library' }
  | { type: 'outputs' }
  | { type: 'home' }
  | { type: 'models'; q?: string; get?: 'effects' | 'styles' | 'pictures'; base?: string }
  | { type: 'music'; tab?: MusicTab }
  | { type: 'tools'; tool?: string }
  | { type: 'studio'; modelId?: string; tab?: StudioViewTab }
  | { type: 'mission' }
  | { type: 'fleet'; tab?: AgentsTab; job?: string; settings?: boolean }
  | { type: 'memory' }
  | { type: 'clips' }
  | { type: 'studioiq'; tab?: SiqTab }
  | { type: 'post' }
  | { type: 'upscale' }
  | { type: 'editor' }
  | { type: 'lyrics' }
  | { type: 'broll' }
  | { type: 'projects'; id?: string }
  | { type: 'kits' }
  | null

/** The places on Music that have their own link. Songs is the page itself. */
export type MusicTab = 'quick' | 'sfx' | 'xport'

/** Tabs of the Agents page (Phase 0.5 merge: Automations and Integrations live here now). */
export type AgentsTab = 'live' | 'needs' | 'schedule' | 'health'

/** Fixed primary maximum, declared by the route contract. No overflow/More destination is created. */
export const RAIL_MAX = CONTRACT.railMax

export const PRIMARY_DESTINATIONS = DESTINATIONS.map(d => ({ id: d.id, label: d.label, hint: d.hint, sections: d.sections }))
export type PrimaryId = (typeof PRIMARY_DESTINATIONS)[number]['id']

export function isStudioId(id: string): boolean {
  return id === STUDIO_RAIL_ID || STUDIO_ALIASES.includes(id)
}

/** Map a rail id (or alias) to the view it opens. */
export function resolveRailTarget(id: string, workspaces: Workspace[]): RailTarget {
  if (id === 'create' || id === 'library' || id === 'outputs') return { type: id }
  if (id === 'youtube') return { type: 'studioiq' }
  if (id === 'control') return { type: 'fleet' }
  if (id === 'home') return { type: 'home' }
  if (id === 'models') return { type: 'models' }
  if (id === 'music') return { type: 'music' }
  if (id === 'tools') return { type: 'tools' }
  if (id === 'freevideo' || id === 'easyvideo') return { type: 'studio', tab: 'textvideo' }
  if (isStudioId(id)) return { type: 'studio' }
  if (id === 'mission') return { type: 'mission' }
  // Xport Studio's old workspace page is gone; its tools are on Music.
  if (id === 'xport') return { type: 'music', tab: 'xport' }
  // Money / Plays and Opportunities were cut in v3; old links land on Projects.
  if (id === 'money' || id === 'opportunities') return { type: 'projects' }
  if (id === 'fleet' || id === 'agents') return { type: 'fleet' }
  if (id === 'activity') return { type: 'fleet', tab: 'live' }
  if (id === 'needs') return { type: 'fleet', tab: 'needs' }
  if (id === 'memory') return { type: 'memory' }
  if (id === 'integrations' || id === 'health') return { type: 'fleet', tab: 'health' }
  if (id === 'automations' || id === 'schedule') return { type: 'fleet', tab: 'schedule' }
  if (id === 'clips') return { type: 'clips' }
  if (id === 'cinematics' || id === 'faceless') return { type: 'create' } // both pages are gone; old links open Create
  if (id === 'upscale') return { type: 'upscale' }
  if (id === 'editor') return { type: 'editor' }
  if (id === 'lyrics') return { type: 'lyrics' }
  if (id === 'broll') return { type: 'broll' }
  if (id === 'studioiq') return { type: 'studioiq' }
  if (id === 'post') return { type: 'post' }
  if (id === 'projects') return { type: 'projects' }
  if (id === 'kits') return { type: 'kits' }
  if (id.startsWith('project:') && id.length > 8) return { type: 'projects', id: id.slice(8) }
  return null
}
