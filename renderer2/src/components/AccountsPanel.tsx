// Accounts: every connected account in one list. Real picture, handle, followers or subscribers, views,
// likes and posts where the platform gives them, the change since last week from stored readings, when it was
// last read, and its state in plain words. Add, rename, move, remove (with undo), refresh one or all.
// The numbers are kept current by the updater in the main process and arrive on the event stream.
import React, { useEffect, useId, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, KeyRound, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { Button, EmptyState, ErrorState, LoadingState, Pill } from './ui'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../design/ui/dialog'
import { AccountAvatar, Sparkline } from './AccountBits'
import { AddAccount, usePlatforms } from './AddAccount'
import { ACCOUNTS_OPEN, accountsApi, changeWords, displayName, fmtAgo, fmtCount, fmtDay, fmtDayTime, handleText, periodWords, signed, stateWords, totalsWords, useAccounts, type Account, type Platform } from '../lib/accounts'
import { cc } from '../lib/api'

function IconButton({ label, onClick, disabled, children, ...rest }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode } & Record<`data-${string}`, string>) {
  return <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label={label} title={label} disabled={disabled} onClick={onClick} {...rest}>{children}</button>
}

/** The key box of one account: add, replace or remove the user's own key. The key is never shown again. */
function KeyBox({ account, platform, onClose }: { account: Account; platform: Platform; onClose: () => void }) {
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const id = useId()
  const target = platform.keyScope === 'platform' ? { platform: platform.id } : { id: account.id }
  const save = async () => {
    const typed = key; setKey(''); setBusy(true); setMsg('')
    const r = await accountsApi.setKey(target, typed)
    setBusy(false)
    if (r.ok) onClose(); else setMsg(r.error || 'The key was not saved.')
  }
  const remove = async () => { setBusy(true); const r = await accountsApi.clearKey(target); setBusy(false); if (r.ok) onClose(); else setMsg(r.error || 'The key was not removed.') }
  return (
    <form className="space-y-2 rounded-[var(--radius-sm)] border border-line bg-bg/40 p-3" data-key-edit={account.id} onSubmit={e => { e.preventDefault(); void save() }}>
      <p className="text-caption font-semibold text-ink">{platform.keyName}{platform.keyScope === 'platform' ? `, used for every ${platform.label} account` : ` for ${handleText(account)}`}</p>
      <p className="text-caption text-dim">{platform.keyWhy} It is kept encrypted on this PC and is only sent to {platform.label}.</p>
      <label htmlFor={id} className="sr-only">{platform.keyName}</label>
      <input id={id} type="password" className="input w-full" value={key} maxLength={4096} autoComplete="off" spellCheck={false} placeholder={account.hasKey ? 'Paste a new key to replace the saved one' : 'Paste your key'} onChange={e => setKey(e.target.value)} />
      {msg && <p role="alert" className="text-caption text-bad">{msg}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="small" disabled={!key.trim()} busy={busy}>Save key</Button>
        {account.hasKey && <Button size="small" onClick={() => void remove()} disabled={busy}>Remove saved key</Button>}
        <Button size="small" variant="ghost" onClick={() => void cc().openExternal?.(platform.keyHelp)}>How to get one</Button>
        <Button size="small" variant="ghost" onClick={onClose}>Close</Button>
      </div>
    </form>
  )
}

/** The longer look at one account: a bigger line, the change over a day, a week and a month, and the readings as a list. */
function History({ account }: { account: Account }) {
  const rows = account.spark.slice(-8).reverse()
  const periods: [string, number, typeof account.change.day][] = [['Day', 1, account.change.day], ['Week', 7, account.change.week], ['Month', 30, account.change.month]]
  return (
    <div className="space-y-3 rounded-[var(--radius-sm)] border border-line bg-bg/40 p-3" data-history={account.id}>
      {account.readings >= 2
        ? <Sparkline account={account} width={780} height={96} large />
        : <p className="text-caption text-faint">{account.readings === 1 ? 'One reading so far. The line shows after the next one.' : 'No reading yet, so there is nothing to draw.'}</p>}
      <dl className="grid grid-cols-3 gap-4">
        {periods.map(([name, days, c]) => (
          <div key={name}>
            <dt className="text-caption text-faint">{name}</dt>
            <dd className="text-body tabular-nums text-ink" data-change={name.toLowerCase()}>{periodWords(c, days, account.lastSuccessAt) || <span className="text-faint">Not enough history yet</span>}</dd>
          </div>
        ))}
      </dl>
      {account.change.month && !periodWords(account.change.month, 30, account.lastSuccessAt) && <p className="text-caption tabular-nums text-dim" data-change="first">Since the first reading, {fmtDayTime(account.change.month.since)}: {signed(account.change.month.delta)}</p>}
      {rows.length > 0 && (
        <table className="w-full text-caption tabular-nums">
          <caption className="pb-1 text-left text-faint">Latest readings{account.readings > rows.length ? `, ${rows.length} of ${fmtCount(account.readings)}` : ''}</caption>
          <tbody>
            {rows.map(r => (
              <tr key={r.at} className="border-t border-line/60">
                <td className="py-1 text-dim">{new Date(r.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td>
                <td className="py-1 text-right text-ink">{fmtCount(r.followers)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

function Row({ account, platform, index, count, onMove, onRemove }: { account: Account; platform: Platform | undefined; index: number; count: number; onMove: (dir: -1 | 1) => void; onRemove: () => void }) {
  const [renaming, setRenaming] = useState(false)
  const [label, setLabel] = useState(account.label)
  const [keyOpen, setKeyOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [note, setNote] = useState('')
  const s = stateWords(account)
  const extras = [
    account.views != null ? `${fmtCount(account.views)} ${account.viewsWord}` : '',
    account.likes != null ? `${fmtCount(account.likes)} likes` : '',
    account.posts != null ? `${fmtCount(account.posts)} ${account.platform === 'youtube' || account.platform === 'tiktok' ? 'videos' : account.platform === 'pinterest' ? 'pins' : 'posts'}` : '',
  ].filter(Boolean)
  const week = changeWords(account.change.week, 7)
  const saveName = async () => { setRenaming(false); if (label.trim() !== account.label) await accountsApi.rename(account.id, label) }
  const refresh = async () => { setNote(''); const r = await accountsApi.refresh(account.id); if (!r.ok && r.error) setNote(r.error) }
  return (
    <li className="space-y-3 px-4 py-3" data-account-row={account.id} data-status={account.status}>
      <div className="flex items-center gap-3">
        <AccountAvatar account={account} />
        <div className="min-w-0 flex-[1.3]">
          {renaming ? (
            <form onSubmit={e => { e.preventDefault(); void saveName() }}>
              <label className="sr-only" htmlFor={'rn-' + account.id}>Name for {handleText(account)}</label>
              <input id={'rn-' + account.id} className="input h-8 w-full" autoFocus value={label} maxLength={60} placeholder="Your own name for it" data-rename-input
                onChange={e => setLabel(e.target.value)} onBlur={() => void saveName()} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setLabel(account.label); setRenaming(false) } }} />
            </form>
          ) : <p className="truncate text-body font-semibold text-ink" data-account-name>{displayName(account)}</p>}
          <p className="truncate text-caption text-dim">
            {account.platformLabel} · <a href={account.url} target="_blank" rel="noreferrer" className="underline-offset-2 hover:text-ink hover:underline">{handleText(account)}</a>
          </p>
        </div>
        <div className="min-w-0 flex-1">
          {account.followers != null ? (
            <>
              <p className="flex flex-wrap items-baseline gap-x-2"><strong className="font-display text-heading leading-none tabular-nums text-ink" data-followers>{fmtCount(account.followers)}</strong><span className="whitespace-nowrap text-caption text-faint" title={account.precision === 'rounded' ? `${account.platformLabel} only gives this number rounded.` : undefined}>{account.word}{account.precision === 'rounded' ? ', rounded' : ''}</span></p>
              <p className="mt-1 truncate text-caption tabular-nums text-dim" data-week>{week || (account.readings === 1 ? 'First reading' : '')}</p>
            </>
          ) : <p className="text-caption text-faint" data-followers="none">No number yet</p>}
          {extras.length > 0 && <p className="mt-0.5 truncate text-caption tabular-nums text-faint" data-extras>{extras.join(' · ')}</p>}
        </div>
        <div className="hidden w-[132px] flex-none md:block">
          {account.readings >= 2 ? <Sparkline account={account} /> : null}
        </div>
        <div className="w-[150px] flex-none text-right">
          <Pill tone={s.tone} title={s.detail}>{s.label}</Pill>
          <p className="mt-1 truncate text-caption text-faint" data-updated title={account.lastSuccessAt ? new Date(account.lastSuccessAt).toLocaleString('en-US') : undefined}>{account.lastSuccessAt ? 'Updated ' + fmtAgo(account.lastSuccessAt) : 'Never read'}</p>
        </div>
      </div>
      {(account.status !== 'fine' || account.stale) && !account.busy && <p className={'text-caption ' + (s.tone === 'bad' ? 'text-bad' : 'text-dim')} data-state-detail>{s.detail}</p>}
      {note && <p role="status" className="text-caption text-dim">{note}</p>}
      <div className="flex flex-wrap items-center gap-1">
        <Button size="small" variant="ghost" onClick={() => void refresh()} disabled={account.busy} data-refresh={account.id}><RefreshCw size={12} aria-hidden="true" className={account.busy ? 'spin' : ''} />Refresh now</Button>
        <Button size="small" variant="ghost" aria-expanded={historyOpen} onClick={() => setHistoryOpen(o => !o)} data-history-toggle={account.id}><ChevronDown size={12} aria-hidden="true" className={historyOpen ? 'rotate-180' : ''} />History</Button>
        {platform?.hasKey && <Button size="small" variant={account.status === 'needs_key' ? 'secondary' : 'ghost'} aria-expanded={keyOpen} onClick={() => setKeyOpen(o => !o)} data-key-toggle={account.id}><KeyRound size={12} aria-hidden="true" />{account.hasKey ? 'Change key' : 'Add your key'}</Button>}
        <span className="flex-1" />
        <IconButton label={'Rename ' + displayName(account)} onClick={() => { setLabel(account.label); setRenaming(true) }} data-rename={account.id}><Pencil size={14} aria-hidden="true" /></IconButton>
        <IconButton label={'Move ' + displayName(account) + ' up'} disabled={index === 0} onClick={() => onMove(-1)} data-move-up={account.id}><ArrowUp size={14} aria-hidden="true" /></IconButton>
        <IconButton label={'Move ' + displayName(account) + ' down'} disabled={index === count - 1} onClick={() => onMove(1)} data-move-down={account.id}><ArrowDown size={14} aria-hidden="true" /></IconButton>
        <IconButton label={'Remove ' + displayName(account)} onClick={onRemove} data-remove={account.id}><Trash2 size={14} aria-hidden="true" /></IconButton>
      </div>
      {keyOpen && platform && <KeyBox account={account} platform={platform} onClose={() => setKeyOpen(false)} />}
      {historyOpen && <History account={account} />}
    </li>
  )
}

export function AccountsPanel({ startAdding = false, startPlatform }: { startAdding?: boolean; startPlatform?: string }) {
  const { snap, loaded, error } = useAccounts()
  const platforms = usePlatforms()
  const [adding, setAdding] = useState(startAdding)
  const [refreshing, setRefreshing] = useState(false)
  const [note, setNote] = useState('')
  const [undo, setUndo] = useState<{ id: string; text: string } | null>(null)
  const undoTimer = useRef<number | null>(null)
  useEffect(() => () => { if (undoTimer.current) window.clearTimeout(undoTimer.current) }, [])
  const accounts = snap.accounts
  const t = totalsWords(snap.totals)

  const refreshAll = async () => {
    setRefreshing(true); setNote('')
    const r = await accountsApi.refresh()
    setRefreshing(false)
    if (!r.ok && r.error) setNote(r.error)
    else if ((r.skipped || []).length && !r.checked) setNote('Every account was checked a moment ago.')
  }
  const move = (i: number, dir: -1 | 1) => {
    const ids = accounts.map(a => a.id); const j = i + dir
    if (j < 0 || j >= ids.length) return
    ;[ids[i], ids[j]] = [ids[j], ids[i]]
    void accountsApi.reorder(ids)
  }
  const remove = async (a: Account) => {
    const r = await accountsApi.remove(a.id)
    if (!r.ok) { setNote(r.error || 'The account could not be removed.'); return }
    setUndo({ id: a.id, text: `${a.platformLabel} ${handleText(a)} was removed. Its history is kept, so Undo brings it all back.` })
    if (undoTimer.current) window.clearTimeout(undoTimer.current)
    undoTimer.current = window.setTimeout(() => setUndo(null), 20000)
  }
  const restore = async () => { if (!undo) return; const r = await accountsApi.restore(undo.id); setUndo(null); if (!r.ok) setNote(r.error || 'It could not be brought back.') }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4" data-accounts-panel>
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1" data-accounts-totals>
          {t.value
            ? <p className="flex flex-wrap items-baseline gap-x-2"><strong className="font-display text-headline leading-none tabular-nums text-ink">{t.value}</strong><span className="text-body text-dim">{t.label}</span></p>
            : <p className="text-body text-dim">{t.note || 'No account added yet.'}</p>}
          {t.value && t.note && <p className="mt-1 text-caption tabular-nums text-dim">{t.note}</p>}
        </div>
        {accounts.length > 0 && <Button onClick={() => void refreshAll()} busy={refreshing} data-refresh-all>{!refreshing && <RefreshCw size={14} aria-hidden="true" />}Refresh all</Button>}
        {!adding && <Button variant="primary" onClick={() => setAdding(true)} data-add-open><Plus size={14} aria-hidden="true" />Add account</Button>}
      </div>
      {snap.offline && <p role="status" className="text-caption text-warn" data-offline>You are offline. Numbers are not being checked until the connection is back.</p>}
      {note && <p role="status" className="text-caption text-dim" data-panel-note>{note}</p>}
      {undo && (
        <div role="status" className="flex items-center gap-3 rounded-[var(--radius-sm)] border border-line bg-elevated px-3 py-2" data-undo>
          <p className="min-w-0 flex-1 text-caption text-dim">{undo.text}</p>
          <Button size="small" onClick={() => void restore()} data-undo-button>Undo</Button>
        </div>
      )}
      {/* One scroll area for the Add account form and the list: with many accounts, or in a small window, the
          form never squeezes the list to nothing and its buttons never fall outside the panel. */}
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto" data-accounts-scroll>
        {adding && (
          <section className="card flex-none p-4" aria-label="Add account" data-add-section>
            <h3 className="section-title mb-3">Add account</h3>
            <AddAccount platforms={platforms} initialPlatform={startPlatform} onCancel={() => setAdding(false)} cancelLabel="Close" doneLabel="Done" />
          </section>
        )}
        {!loaded ? <LoadingState label="Reading your accounts" />
          : error ? <ErrorState title="The account list could not be read" body={error} action={<Button size="small" onClick={() => void accountsApi.list()}>Try again</Button>} />
          : accounts.length === 0 ? (!adding ? <EmptyState title="No accounts yet" body="Add the accounts you post to. LimeSauce reads their follower counts on this PC and keeps them current. Nothing is posted." action={<Button onClick={() => setAdding(true)}>Add account</Button>} /> : null)
          : (
            <ul className="card flex-none divide-y divide-line overflow-hidden" data-account-list>
              {accounts.map((a, i) => <Row key={a.id} account={a} platform={platforms.find(p => p.id === a.platform)} index={i} count={accounts.length} onMove={dir => move(i, dir)} onRemove={() => void remove(a)} />)}
            </ul>
          )}
      </div>
      {accounts.length > 0 && <p className="text-caption text-faint">Checked about every 6 hours while LimeSauce is open, never while offline. Read only: nothing is posted, followed or sent.{snap.totals.oldestReadAt ? ` Oldest number shown: ${fmtDay(snap.totals.oldestReadAt)}.` : ''}</p>}
    </div>
  )
}

/** One host, mounted by App. Anything can open it with openAccounts() from lib/accounts. */
export function AccountsHost() {
  const [open, setOpen] = useState<{ add: boolean; platform?: string; n: number } | null>(null)
  useEffect(() => {
    const on = (e: Event) => { const d = (e as CustomEvent<{ add?: boolean; platform?: string }>).detail || {}; setOpen({ add: !!d.add, platform: d.platform, n: Date.now() }) }
    window.addEventListener(ACCOUNTS_OPEN, on)
    return () => window.removeEventListener(ACCOUNTS_OPEN, on)
  }, [])
  return (
    <Dialog open={!!open} onOpenChange={o => { if (!o) setOpen(null) }}>
      {open && (
        <DialogContent className="flex max-h-[88vh] w-[min(920px,calc(100vw-32px))] flex-col gap-4" data-accounts-dialog>
          <div className="pr-8">
            <DialogTitle>Accounts</DialogTitle>
            <DialogDescription>Follower and subscriber counts for every account you add, on any platform. Read only.</DialogDescription>
          </div>
          <AccountsPanel key={open.n} startAdding={open.add} startPlatform={open.platform} />
        </DialogContent>
      )}
    </Dialog>
  )
}
