// A green blinking light on a tab while something is being made there.
import { useEffect, useState } from 'react'
import { jobsApi } from '../lib/jobs'
import { workingTabs } from '../lib/working'

/** The tabs with work going on now ('music:sfx', 'studio:shots'), pushed as jobs start and stop. */
export function useWorkingTabs(): ReadonlySet<string> {
  const [tabs, setTabs] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    let live = true
    const take = (jobs: Parameters<typeof workingTabs>[0]) => { if (live) setTabs(prev => { const next = workingTabs(jobs); return next.size === prev.size && [...next].every(t => prev.has(t)) ? prev : next }) }
    jobsApi.list().then(r => { if (r.ok) take(r.jobs || []) }).catch(() => {})
    const off = jobsApi.onChanged(take)
    return () => { live = false; off() }
  }, [])
  return tabs
}

export function WorkingDot({ on }: { on: boolean }) {
  return on ? <span className="job-working-dot is-running" role="img" aria-label="Working now" title="Working now" data-working-dot /> : null
}
