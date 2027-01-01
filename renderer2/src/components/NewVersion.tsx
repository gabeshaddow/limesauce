import { useEffect, useState } from 'react'
import { Check, Download } from 'lucide-react'
import { cc } from '../lib/api'
import { Tooltip } from '../design/ui/tooltip'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../design/ui/dialog'

type AppRelease = { version?: string | null; latest?: string | null; behind?: boolean; page?: string }
type How = { ok: boolean; way?: 'git' | 'zip' | null; why?: string; running?: number }
const OPEN = 'ls-open-update'
/** Opens the update window from another page (Settings, About). */
export const openUpdate = () => window.dispatchEvent(new Event(OPEN))

/**
 * In the top bar: "You're on the latest update", or the Update button. Looked up a little after the start and then every 15
 * minutes; main only asks GitHub every 6 hours, or sooner when that did not work. Unknown (offline) shows nothing.
 */
export function NewVersion() {
  const [app, setApp] = useState<AppRelease | null>(null)
  const [open, setOpen] = useState(false)
  const [how, setHow] = useState<How | null>(null)
  const [busy, setBusy] = useState<'' | 'look' | 'go'>('')
  const [err, setErr] = useState('')
  const look = async (force = false) => {
    const r = await cc().updatesCheck?.({ force }).catch(() => null)
    const a = r?.app as AppRelease | undefined
    if (a?.latest) setApp(a)
  }
  useEffect(() => {
    const t = window.setTimeout(() => void look(), 6000), again = window.setInterval(() => void look(), 15 * 60000)
    const show = () => { void look(); setOpen(true) }
    window.addEventListener(OPEN, show)
    return () => { window.clearTimeout(t); window.clearInterval(again); window.removeEventListener(OPEN, show) }
  }, [])
  useEffect(() => {
    if (!open) return
    setErr(''); setHow(null)
    void cc().updateApp?.('how').then(setHow).catch(() => setHow({ ok: false }))
  }, [open])
  const go = async () => {
    setBusy('go'); setErr('')
    const r = await cc().updateApp?.('start').catch(() => null)
    if (!r?.ok) { setBusy(''); setErr(r?.error || 'The update did not start.') }
  }
  if (!app?.latest) return null
  if (!app.behind) {
    const text = busy === 'look' ? 'Checking' : "You're on the latest update"
    return (
      <Tooltip label={`LimeSauce ${app.version}. Click to check again.`} side="bottom">
        <button className="btn btn-sm btn-ghost shrink-0" disabled={busy === 'look'} aria-label={text} data-latest-version
          onClick={() => { setBusy('look'); void look(true).finally(() => setBusy('')) }}>
          <Check size={14} className="text-ok" aria-hidden="true" /> <span className="hidden xl:inline">{text}</span>
        </button>
      </Tooltip>
    )
  }
  const latest = String(app.latest).replace(/^v/i, '')
  const page = () => void cc().openExternal?.(app.page!)
  return <>
    <button className="btn btn-sm btn-accent shrink-0" onClick={() => setOpen(true)} data-new-version><Download size={14} aria-hidden="true" /> Update</button>
    <Dialog open={open} onOpenChange={o => { if (busy !== 'go') setOpen(o) }}>
      <DialogContent data-update-dialog>
        <DialogTitle>LimeSauce {latest} is out</DialogTitle>
        <DialogDescription>You have {app.version}. Your work and settings stay.</DialogDescription>
        <div className="mt-4 space-y-4 text-body">
          {!how ? <p className="text-dim">Checking</p>
            : how.way ? <p className="text-dim">LimeSauce closes, updates in a small window and opens again. This takes a few minutes.</p>
              : <p className="text-dim">{how.why || 'This copy cannot update itself.'}</p>}
          {!!how?.way && !!how.running && <p className="text-warn" role="status">{how.running === 1 ? 'Something is' : how.running + ' things are'} still being made. Updating now stops that.</p>}
          {!!how?.way && !how.running && <p className="text-caption text-dim">Videos waiting in line on Figgsfield are lost, so let them finish first.</p>}
          {err && <p role="alert" className="text-caption text-bad">{err}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <button className="btn btn-ghost" disabled={busy === 'go'} onClick={page}>What is new</button>
            {how && !how.way ? <button className="btn btn-accent" onClick={page}>Get it from GitHub</button>
              : <button className="btn btn-accent" disabled={!how || busy === 'go'} onClick={() => void go()} data-update-now>{busy === 'go' ? 'Closing LimeSauce' : 'Update now'}</button>}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  </>
}
