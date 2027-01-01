// Control > Health: Updates (report-only versions, yt-dlp update on a click) and Usage (local Xport
// funnel counters: card views, clicks and discount claims, kept on this PC only).
import { useCallback, useEffect, useState } from 'react'
import { RefreshCw, Download, ExternalLink, Bug } from 'lucide-react'
import { cc } from '../lib/api'
import { Pill } from './ui'
import { reportUrl } from '../lib/report'
import { XPORT_CARDS, type XportApi, type XportCount } from '../lib/xport'

type Updates = Awaited<ReturnType<NonNullable<ReturnType<typeof cc>['updatesCheck']>>>
// There only once LimeSauce has a public release page (config/app-release.json); page is that fixed page.
type AppRelease = { latest?: string | null; behind?: boolean; page?: string }

export function UpdatesPanel() {
  const [u, setU] = useState<Updates | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const load = useCallback(async (force = false) => {
    const f = cc().updatesCheck; if (!f) { setU({ ok: false, error: 'Updates are not available in this build.' }); return }
    try { setU(await f({ force })) } catch (e) { setU({ ok: false, error: String((e as Error)?.message || e) }) }
  }, [])
  useEffect(() => { void load() }, [load])
  const updateYt = async () => {
    setBusy(true); setMsg(null)
    try { const r = await cc().dl?.('update'); setMsg(r?.ok ? r.message || 'Done.' : r?.error || 'yt-dlp could not update.'); await load(true) }
    finally { setBusy(false) }
  }
  const app: Partial<NonNullable<Updates['app']>> & AppRelease = u?.app || {}
  return (
    <section className="bento p-4 space-y-3" aria-label="Updates" data-updates>
      <div className="flex items-center gap-2">
        <h3 className="flex-1 text-body font-semibold text-ink">Updates</h3>
        <button className="btn btn-sm" onClick={() => void cc().openExternal?.(reportUrl(u?.app?.version || ''))} data-report><Bug size={12} aria-hidden="true" /> Report a problem</button>
        <button className="btn btn-sm btn-ghost btn-icon" onClick={() => void load(true)} aria-label="Check for updates again" title="Check again"><RefreshCw size={14} aria-hidden="true" /></button>
      </div>
      {!u ? <p className="text-caption text-dim">Checking…</p> : !u.ok ? <p className="text-caption text-dim">{u.error}</p> : <>
        <p className="text-caption text-dim">{u.app?.name} {u.app?.version || ''}. Nothing installs on its own; you choose what to update.</p>
        {app.behind && app.page && (
          <div className="flex flex-wrap items-center gap-2 text-caption" data-app-update>
            <span className="min-w-[160px] flex-1 font-medium text-ink">A new LimeSauce is ready: {app.latest}</span>
            <button className="btn btn-sm" onClick={() => void cc().openExternal?.(app.page!)}><ExternalLink size={12} aria-hidden="true" /> See the new version</button>
          </div>
        )}
        <div className="divide-y divide-line">
          {(u.tools || []).map(t => (
            <div key={t.id} className="flex flex-wrap items-center gap-2 py-2 text-caption" data-update-tool={t.id}>
              <span className="w-24 font-medium">{t.name}</span>
              <span className="min-w-[160px] flex-1 text-dim font-mono">{!t.present ? 'Not installed' : `${t.local || '?'}${t.latest ? `  ·  latest ${t.latest}` : ''}`}</span>
              {t.present && <Pill tone={t.behind ? 'warn' : t.latest ? 'ok' : 'neutral'}>{t.behind ? 'Update available' : t.latest ? 'Up to date' : 'Installed'}</Pill>}
              {t.canUpdate && t.behind && <button className="btn btn-sm" disabled={busy} onClick={() => void updateYt()}><Download size={12} /> {busy ? 'Updating…' : 'Update'}</button>}
              {!t.canUpdate && t.behind && <button className="btn btn-sm" onClick={() => void cc().openExternal?.(t.page)}><ExternalLink size={12} /> Release page</button>}
            </div>
          ))}
        </div>
        {msg && <p className="text-caption text-dim" role="status">{msg}</p>}
        {u.at && <p className="text-caption text-faint">Checked {new Date(u.at).toLocaleString()}</p>}
      </>}
    </section>
  )
}

const label = (id: string) => id === 'promo' ? 'Discount card' : id === 'touch-voice' ? 'After a song: your own voice' : XPORT_CARDS.find(c => c.id === id)?.title || id

export function UsagePanel() {
  const [counts, setCounts] = useState<Record<string, XportCount> | null>(null)
  useEffect(() => { const x = (window as unknown as { cc?: { xport?: XportApi } }).cc?.xport; if (x) void x.counts().then(setCounts).catch(() => setCounts({})) }, [])
  const rows = Object.entries(counts || {}).sort((a, b) => (b[1].click + b[1].claim) - (a[1].click + a[1].claim))
  if (!rows.length) return null // nothing counted yet
  return (
    <section className="bento p-4 space-y-3" aria-label="Usage" data-usage>
      <h3 className="text-body font-semibold text-ink">Usage: Xport Studio cards</h3>
      <p className="text-caption text-dim">How often each Xport card in Music was seen and used. Counted on this PC only and never sent anywhere.</p>
      {!counts ? <p className="text-caption text-dim">Loading…</p> : rows.length === 0 ? <p className="text-caption text-dim">No card views yet. Open Music to start counting.</p> : (
        <table className="w-full text-caption">
          <thead><tr className="text-faint text-left"><th className="font-normal py-1">Card</th><th className="font-normal text-right">Seen</th><th className="font-normal text-right">Clicked</th><th className="font-normal text-right">Claimed</th><th className="font-normal text-right">Click rate</th></tr></thead>
          <tbody>
            {rows.map(([id, c]) => (
              <tr key={id} className="border-t border-line">
                <td className="py-2">{label(id)}</td>
                <td className="text-right font-mono">{c.view}</td>
                <td className="text-right font-mono">{c.click}</td>
                <td className="text-right font-mono">{c.claim}</td>
                <td className="text-right font-mono">{c.view ? `${Math.round(((c.click + c.claim) / c.view) * 100)}%` : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
