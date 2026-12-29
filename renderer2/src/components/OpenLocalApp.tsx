// One small "Open <app>" link for a local app that is really part of a page: ComfyUI on Figgsfield,
// OpenShorts on Clips. These used to be tool cards. The link checks the app (cc:tools:run), opens it
// over the page when it answers, and says plainly why not when it does not. Nothing is started that
// the app record cannot start, and only local addresses are ever opened.
import { useState } from 'react'
import { ArrowLeft, ExternalLink, Loader2 } from 'lucide-react'
import { cc } from '../lib/api'

type RunReply = { ok: boolean; url?: string; error?: string }

export function OpenLocalApp({ id, label, title, className = '' }: { id: string; label: string; title?: string; className?: string }) {
  const [busy, setBusy] = useState(false)
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const open = async () => {
    setBusy(true); setError('')
    try {
      const run = (cc() as unknown as { toolRun?: (id: string, input?: string) => Promise<RunReply> }).toolRun
      if (!run) { setError('Restart LimeSauce to load this link.'); return }
      const r = await run(id, '')
      if (r?.ok && r.url) setUrl(r.url)
      // The record's own reason is written for developers; say the plain thing and where to start it.
      else setError(`${label} is not running. Start it in Activity, under Is it working?, then press this again.`)
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setBusy(false) }
  }
  return (
    <span className={`inline-flex max-w-full flex-wrap items-center gap-2 ${className}`} data-open-local-app={id}>
      <button type="button" className="btn btn-sm btn-ghost" onClick={open} disabled={busy} title={title}>
        {busy ? <Loader2 size={12} className="spin" aria-hidden="true" /> : <ExternalLink size={12} aria-hidden="true" />} Open {label}
      </button>
      {error && <span role="alert" className="text-caption text-warn max-w-[340px]" data-open-local-app-error>{error}</span>}
      {url && (
        <div role="dialog" aria-modal="true" aria-label={label} className="fixed inset-0 z-50 flex flex-col bg-bg" data-open-local-app-view>
          <div className="flex items-center gap-3 p-3 bg-surface border-b border-line">
            <button type="button" className="btn btn-sm" onClick={() => setUrl('')} autoFocus><ArrowLeft size={14} aria-hidden="true" /> Back</button>
            <span className="text-section font-semibold">{label}</span>
            <span className="text-caption text-faint">Runs on this PC</span>
          </div>
          <div className="relative flex-1 min-h-0">
            <webview src={url} partition="persist:cc-tools" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} />
          </div>
        </div>
      )}
    </span>
  )
}
