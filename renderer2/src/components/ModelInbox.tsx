// "You downloaded a model in your browser. Bring it in." Files from civitai.com land in the Downloads folder, where
// the Studio does not look. This line shows up where models are picked, and nothing moves until the button is pressed
// (model-inbox.cjs checks the file, moves it to the model library and looks up its picture).
import { useCallback, useEffect, useRef, useState } from 'react'
import { Download } from 'lucide-react'
import { cc } from '../lib/api'

interface Found { id: string; name: string; kind: 'model' | 'style'; sizeMB: number; folder: string }
interface InboxJob { id: string; name: string; kind: 'model' | 'style'; state: 'working' | 'done' | 'error'; step: string; progress: number; note?: string; error?: string }
interface Inbox { ok: boolean; error?: string; found?: Found[]; jobs?: InboxJob[] }
const ask = (op: string, id?: string) => (cc() as unknown as { civitai?: (op: string, arg?: unknown) => Promise<Inbox> } | undefined)?.civitai?.(op, id ? { id } : undefined)

const size = (mb: number) => mb >= 1024 ? (mb / 1024).toFixed(1) + ' GB' : mb + ' MB'
const kindName = (k: string) => k === 'style' ? 'style or add-on' : 'model'
const focus = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'
const SHOWN = 4

export function ModelInbox({ className = '', onAdded }: { className?: string; onAdded?: () => void }) {
  const [found, setFound] = useState<Found[]>([])
  const [jobs, setJobs] = useState<InboxJob[]>([])
  const [error, setError] = useState('')
  const [all, setAll] = useState(false)
  // Jobs that were over before this line opened are old news. The ones seen working here report how they went.
  const mine = useRef(new Set<string>()), told = useRef(new Set<string>()), added = useRef(onAdded)
  added.current = onAdded
  const look = useCallback(async () => {
    try {
      const r = await ask('inbox')
      if (!r?.ok) return
      setFound(r.found || [])
      for (const j of r.jobs || []) if (j.state === 'working') mine.current.add(j.id)
      const list = (r.jobs || []).filter(j => mine.current.has(j.id))
      setJobs(list)
      for (const j of list) if (j.state === 'done' && !told.current.has(j.id)) { told.current.add(j.id); added.current?.() }
    } catch { /* The next look asks again. */ }
  }, [])
  const working = jobs.some(j => j.state === 'working')
  useEffect(() => {
    void look()
    const t = setInterval(() => void look(), working ? 1000 : 15000)
    const back = () => void look()
    window.addEventListener('focus', back)
    return () => { clearInterval(t); window.removeEventListener('focus', back) }
  }, [look, working])

  const bring = async (id: string) => {
    setError(''); mine.current.add(id); told.current.delete(id)
    try { const r = await ask('inbox-bring', id); if (!r?.ok) setError(r?.error || 'That did not work. Try again.') } catch { setError('That did not work. Try again.') }
    void look()
  }
  const later = async (id: string) => { try { await ask('inbox-later', id) } catch { /* It stays listed. */ } void look() }
  // A file that failed is listed again as found, so its line there carries the button and this one the reason.
  if (!found.length && !jobs.length && !error) return null
  const shown = all ? found : found.slice(0, SHOWN)
  return <section className={`rounded-xl border border-line bg-surface p-3 text-caption text-ink ${className}`} aria-label="New in your Downloads folder" data-model-inbox>
    {found.length > 0 && <p className="flex items-center gap-2 font-medium"><Download size={14} aria-hidden="true" />{found.length === 1 ? 'You downloaded something new.' : `You downloaded ${found.length} new things.`} <span className="font-normal text-dim">Bring it in to use it here.</span></p>}
    {shown.map(f => <div key={f.id} className="mt-2 flex flex-wrap items-center gap-2" data-inbox-file={f.kind}>
      <span className="min-w-0 flex-1 truncate" title={f.name}>{f.name}</span>
      <span className="shrink-0 text-dim">{kindName(f.kind)} · {size(f.sizeMB)}</span>
      <button type="button" className={`btn btn-sm btn-accent ${focus}`} onClick={() => void bring(f.id)} data-inbox-bring>Bring it in</button>
      <button type="button" className={`btn btn-sm ${focus}`} onClick={() => void later(f.id)} aria-label={`Not now: ${f.name}`}>Not now</button>
    </div>)}
    {found.length > SHOWN && <button type="button" className={`mt-2 underline ${focus}`} onClick={() => setAll(a => !a)}>{all ? 'Show less' : `Show ${found.length - SHOWN} more`}</button>}
    <div role="status">
      {jobs.map(j => <div key={j.id} className="mt-2" data-inbox-job={j.state}>
        <p className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate" title={j.name}>{j.name}</span><span className="shrink-0 text-dim">{j.state === 'working' ? `${j.step || 'Starting'} · ${Math.round(j.progress * 100)}%` : j.state === 'done' ? 'Done' : 'Not moved'}</span></p>
        {j.state === 'working' && <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-elevated"><div className="h-full bg-accent transition-[width]" style={{ width: `${Math.max(2, j.progress * 100)}%` }} /></div>}
        {j.state === 'done' && <p className="text-dim">{j.note || 'It is in your models now.'}</p>}
        {j.state === 'error' && <p className="text-bad">{j.error}</p>}
      </div>)}
    </div>
    {error && <p role="alert" className="mt-2 text-bad">{error}</p>}
  </section>
}
