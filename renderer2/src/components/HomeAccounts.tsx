// Home > Accounts: the one place on Home for follower and subscriber counts. A total across every
// account, then one small badge per account: name, platform and count, health is a dot, and the detail is in
// the tooltip and in the Accounts panel. It reads the same live list as the panel (lib/accounts), which the
// updater in the main process keeps current, so nothing here polls. With no account added it falls back to
// the YouTube subscriber reading from the daily notes and offers Add account.
import { useEffect, useState } from 'react'
import { Plus, RefreshCw } from 'lucide-react'
import { homeApi, type DayNumbers } from '../lib/home'
import { weekStats, signed } from '../lib/homeBento'
import { AccountAvatar } from './AccountBits'
import { accountsApi, changeWords, countWord, fmtAgo, fmtCount, handleText, openAccounts, stateWords, totalsWords, useAccounts, type Account } from '../lib/accounts'

const MAX_TILES = 8
const DOT: Record<string, string> = { ok: 'bg-ok', warn: 'bg-warn', bad: 'bg-bad', neutral: 'bg-faint', busy: 'bg-accent' }

function Tile({ a }: { a: Account }) {
  const s = stateWords(a)
  const week = changeWords(a.change.week, 7)
  return (
    <button type="button" data-account={a.id} title={`${a.platformLabel} ${handleText(a)}${a.followers != null ? `: ${fmtCount(a.followers)} ${countWord(a)}` : ''}. ${s.label}. ${s.detail}`} onClick={() => openAccounts()}
      className="flex min-w-0 items-center gap-2 bg-surface px-3 py-2 text-left transition-colors hover:bg-elevated focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
      <AccountAvatar account={a} size={20} />
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate text-caption font-medium text-ink">{handleText(a)}</span>
        <span className="block truncate text-caption tabular-nums text-dim" data-account-week>{a.platformLabel}{a.followers != null && week ? `, ${week}` : ''}</span>
      </span>
      {a.followers != null
        ? <strong className="shrink-0 text-body font-semibold tabular-nums text-ink">{fmtCount(a.followers)}</strong>
        : <span className="sr-only" data-account-none>No number yet</span>}
      <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT[s.tone]}`} />
      <span className="sr-only">{s.label}</span>
    </button>
  )
}

export function HomeAccounts({ onOpenPlace }: { onOpenPlace?: (place: string) => void } = {}) {
  const { snap, loaded, error } = useAccounts()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [days, setDays] = useState<DayNumbers[] | null>(null)
  const accounts = snap.accounts
  // Only when no account is added: the subscriber reading the daily notes already hold.
  const none = loaded && accounts.length === 0
  useEffect(() => {
    if (!none || days) return
    homeApi.days(14).then(r => setDays(r.ok && r.days ? r.days : [])).catch(() => setDays([]))
  }, [none, days])
  const notes = none && days ? weekStats(days).subscribers : null
  if (!loaded || !accountsApi.available()) return null
  const t = totalsWords(snap.totals)
  const refresh = async () => {
    setBusy(true); setNote('')
    const r = await accountsApi.refresh()
    setBusy(false)
    if (!r.ok && r.error) setNote(r.error)
  }
  const shown = accounts.slice(0, MAX_TILES)
  // Nothing to show yet: one quiet line, not an empty section.
  if (none && notes?.value == null) return days ? (
    <p className="text-body text-dim flex flex-wrap items-center gap-2" data-home-accounts data-home-accounts-empty>
      <button className="btn btn-sm" onClick={() => openAccounts({ add: true })} data-home-add><Plus size={12} aria-hidden="true" />Add your accounts</button>
      to see your followers here. Nothing is ever posted.
    </p>
  ) : null
  return (
    <section aria-label="Accounts" data-home-accounts className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="section-title">Accounts</h2>
        <p className="min-w-0 flex-1 truncate text-caption text-dim" data-home-accounts-total>
          {t.value ? <><strong className="font-semibold tabular-nums text-ink">{t.value}</strong> {t.label}{t.note ? `, ${t.note}` : ''}</> : t.note}
        </p>
        {accounts.length > 0 && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void refresh()} data-home-refresh><RefreshCw size={12} aria-hidden="true" className={busy ? 'spin' : ''} />{busy ? 'Refreshing' : 'Refresh'}</button>}
        {accounts.length > 0 && <button className="btn btn-ghost btn-sm" onClick={() => openAccounts()} data-home-manage>Manage</button>}
        <button className="btn btn-ghost btn-sm" onClick={() => openAccounts({ add: true })} data-home-add><Plus size={12} aria-hidden="true" />Add account</button>
      </div>
      {error && <p role="status" className="text-caption text-warn">{error}</p>}
      {snap.offline && accounts.length > 0 && <p role="status" className="text-caption text-warn">You are offline. The numbers below are from the last read.</p>}
      {note && <p role="status" className="text-caption text-dim">{note}</p>}
      {accounts.length > 0 && (
        <div className="card overflow-hidden">
          <div className="grid grid-cols-2 gap-px bg-line sm:grid-cols-4">
            {shown.map(a => <Tile key={a.id} a={a} />)}
            {accounts.length > MAX_TILES && (
              <button type="button" className="bg-surface px-3 py-2 text-left text-caption text-dim hover:bg-elevated focus-visible:-outline-offset-2" onClick={() => openAccounts()} data-home-more>
                {accounts.length - MAX_TILES} more in Accounts
              </button>
            )}
            {/* Blank cells finish the last row, so the grid lines do not show as a grey block. */}
            {Array.from({ length: (4 - ((shown.length + (accounts.length > MAX_TILES ? 1 : 0)) % 4)) % 4 }, (_, i) => <div key={'blank' + i} className={`bg-surface sm:block ${i === 0 && (shown.length + (accounts.length > MAX_TILES ? 1 : 0)) % 2 ? '' : 'hidden'}`} aria-hidden="true" />)}
          </div>
        </div>
      )}
      {none && notes?.value != null && (
        <div className="card overflow-hidden" data-accounts-from-notes>
          <article className="bg-surface p-4" title="The latest YouTube subscriber reading in your daily notes. No account is added yet.">
            <span className="text-caption font-medium text-dim">YouTube, from your daily notes</span>
            <div className="mt-2 flex items-baseline gap-2">
              <strong className="font-display text-heading leading-none tabular-nums text-ink">{notes.value.toLocaleString('en-US')}</strong>
              <span className="text-caption text-faint">subscribers</span>
            </div>
            {notes.delta && <p className="mt-1 text-caption text-dim tabular-nums" data-account-week>{signed(notes.delta.value)} since {notes.delta.period}</p>}
            {onOpenPlace && <button className="mt-1 min-h-6 text-caption text-faint underline-offset-2 hover:text-dim hover:underline" onClick={() => onOpenPlace('youtube?tab=channels')}>Open My channels</button>}
          </article>
        </div>
      )}
    </section>
  )
}
