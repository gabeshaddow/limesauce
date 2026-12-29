// Control destination (redesign slice 12): the one segmented section selector and the routes it writes.
// The sections come from the committed route contract (config/route-aliases.json); the internal view
// keeps its historical tab ids (live = Activity) so existing deep links and hashes keep working.
import { destinationById } from './routeContract.ts'
import type { AgentsTab } from './railNav.ts'
import { waitsLine, type EngineJob } from './jobs.ts'

export type ControlSection = 'activity' | 'needs' | 'schedule' | 'health'

const TAB_FOR_SECTION: Record<ControlSection, AgentsTab> = { activity: 'live', needs: 'needs', schedule: 'schedule', health: 'health' }

/** The contract-declared Control sections, in order. */
export function controlSections(): ControlSection[] {
  const d = destinationById('control')
  return (d?.sections || []).filter((s): s is ControlSection => s in TAB_FOR_SECTION)
}

export function tabForSection(section: string | null | undefined): AgentsTab {
  return (section && (TAB_FOR_SECTION as Record<string, AgentsTab>)[section]) || 'live'
}

export function sectionForTab(tab: AgentsTab | undefined): ControlSection {
  const hit = (Object.keys(TAB_FOR_SECTION) as ControlSection[]).find(s => TAB_FOR_SECTION[s] === tab)
  return hit || 'activity'
}

/** The route id the segmented control navigates to (resolved by the contract like any deep link). */
export function controlRoute(section: ControlSection, opts: { settings?: boolean } = {}): string {
  const q = new URLSearchParams({ tab: section })
  if (opts.settings) q.set('settings', '1')
  return 'control?' + q
}

/** Segmented-control model: exactly one pressed button, and the active one is the current section. */
export function segmentModel(current: string | null | undefined): { section: ControlSection; pressed: boolean }[] {
  const active = controlSections().includes(current as ControlSection) ? current : 'activity'
  return controlSections().map(section => ({ section, pressed: section === active }))
}

/** "What is running and what needs me", from the real job list. Unknown stays unknown. */
export function controlSummary(jobs: EngineJob[] | null): { running: number; queued: number; stopped: number } | null {
  if (!jobs) return null
  const live = jobs.filter(j => !j.dismissed)
  return {
    running: live.filter(j => j.status === 'running').length,
    queued: live.filter(j => j.status === 'queued' || j.status === 'waiting-gpu').length,
    stopped: live.filter(j => j.status === 'error' || j.status === 'interrupted' || j.status === 'paused').length,
  }
}

/** The Control header: work in progress, then what waits for a person (the same number as the bell and the list,
 *  which already holds the stopped jobs). Empty = nothing at all. */
export function controlPills(sum: { running: number; queued: number }, needs: number): { tone: 'busy' | 'neutral' | 'warn'; text: string }[] {
  const out: { tone: 'busy' | 'neutral' | 'warn'; text: string }[] = []
  if (sum.running) out.push({ tone: 'busy', text: `${sum.running} working` })
  if (sum.queued) out.push({ tone: 'neutral', text: `${sum.queued} in line` })
  if (needs) out.push({ tone: 'warn', text: waitsLine(needs) })
  return out
}
