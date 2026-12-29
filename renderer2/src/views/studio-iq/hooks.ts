import { useCallback, useEffect, useState } from 'react'
import { useVisibleEffect } from '../../lib/visibility'
import { SiqJob } from '../../lib/studioIq'
import { siq } from './shared'

export function useJobs() {
  const [jobs, setJobs] = useState<SiqJob[]>([])
  const refresh = useCallback(async () => { const r = await siq('jobs'); if (r?.ok) setJobs(r.jobs) }, [])
  useEffect(() => { refresh() }, [refresh])
  const running = jobs.some(j => j.status === 'running')
  useVisibleEffect(() => { if (!running) return; const t = setInterval(refresh, 2500); return () => clearInterval(t) }, [running, refresh])
  return { jobs, refresh }
}
export function useSiq<T = any>(name: string, args: Record<string, unknown> = {}, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null)
  const [err, setErr] = useState('')
  const key = JSON.stringify(args)
  const load = useCallback(async () => {
    try { const r = await siq(name, args); if (r?.locked) setErr('Unlock LimeSauce to see YouTube.'); else if (!r?.ok) setErr(r?.error || 'Could not load.'); else { setErr(''); setData(r) } } catch (e: any) { setErr(String(e?.message || e)) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, key])
  useEffect(() => { load() }, [load, ...deps])
  return { data, err, reload: load }
}
/** True while the window matches, e.g. '(max-width: 1279px)'. */
export function useMedia(query: string) {
  const [on, setOn] = useState(() => window.matchMedia(query).matches)
  useEffect(() => { const m = window.matchMedia(query), set = () => setOn(m.matches); set(); m.addEventListener('change', set); return () => m.removeEventListener('change', set) }, [query])
  return on
}
