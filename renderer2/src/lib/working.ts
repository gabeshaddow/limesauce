import type { EngineJob } from './jobs.ts'

/** Which Music tab a running generation belongs to, from its engine name. */
function musicTab(title: string): 'songs' | 'acestep' | 'sfx' | null {
  return /YuE2 Music/.test(title) ? 'songs' : /ACE-Step/.test(title) ? 'acestep' : /MMAudio/.test(title) ? 'sfx' : null
}

/** Tabs inside Music and Figgsfield with work going on right now, as 'music:sfx' or 'studio:shots'. */
export function workingTabs(jobs: EngineJob[]): Set<string> {
  const tabs = new Set<string>()
  for (const j of jobs) {
    if (!['running', 'queued', 'waiting-gpu'].includes(j.status)) continue
    if (j.kind === 'research:shots') tabs.add('studio:shots')
    else if (j.kind === 'easy-video') tabs.add('studio:textvideo')
    else if (j.kind === 'studio-gen') { const m = musicTab(j.title); tabs.add(m ? 'music:' + m : 'studio:studio') }
  }
  return tabs
}

/** Central jobs includes mirrored legacy producers. Never infer work from selected view. */
export function workingPages(jobs: EngineJob[]): Map<string, { running: number; queued: number }> {
  const pages = new Map<string, { running: number; queued: number }>()
  const seen = new Set<string>()
  const aliases: Record<string, string> = { higgsfield: 'studio', 'creative-studio': 'studio', agents: 'fleet', activity: 'fleet', schedule: 'fleet', automations: 'fleet' }
  for (const j of jobs) {
    if (seen.has(j.id) || !['running', 'queued', 'waiting-gpu'].includes(j.status)) continue
    seen.add(j.id)
    const legacyMusic = j.kind === 'studio-gen' && /^Creative Studio: YuE2 Music/.test(j.title)
    const legacyFireplace = j.kind === 'studio-gen' && /^studio-gen:fireplace-(still|loop)-/.test(j.id)
    const page = legacyMusic || (j.kind === 'studio-gen' && musicTab(j.title)) ? 'music' : j.kind === 'research:shots' ? 'studio' : legacyFireplace ? 'studio' : aliases[j.page || ''] || j.page || 'fleet'
    const n = pages.get(page) || { running: 0, queued: 0 }
    if (j.status === 'running') n.running++
    else n.queued++
    pages.set(page, n)
  }
  return pages
}
