import { useEffect, useState } from 'react'
import { Download } from 'lucide-react'
import { cc } from '../lib/api'

type AppRelease = { latest?: string | null; behind?: boolean; page?: string }

/** In the top bar, only when a newer LimeSauce is out. Looked up once, a little after the start. */
export function NewVersion() {
  const [app, setApp] = useState<AppRelease | null>(null)
  useEffect(() => {
    const t = window.setTimeout(() => { void cc().updatesCheck?.().then(r => setApp((r?.app as AppRelease | undefined) || null)).catch(() => {}) }, 20000)
    return () => window.clearTimeout(t)
  }, [])
  if (!app?.behind || !app.page) return null
  return <button className="btn btn-sm" onClick={() => void cc().openExternal?.(app.page!)} data-new-version><Download size={14} aria-hidden="true" /> Version {String(app.latest).replace(/^v/i, '')} is out</button>
}
