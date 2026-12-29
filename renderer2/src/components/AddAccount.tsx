// Add account: the one flow for connecting an account, used by the Accounts panel, Home and the Welcome steps.
// Pick a platform, type the handle, read the one line that says what is read. Nothing is posted and no
// password is asked for. Where a platform only allows its own API, the form says "Needs your key" and takes
// the user's own key, which goes straight to the encrypted store in the main process.
import React, { useEffect, useId, useMemo, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { Button, Pill } from './ui'
import { AccountAvatar } from './AccountBits'
import { accountsApi, fmtCount, stateWords, useAccounts, type Platform } from '../lib/accounts'
import { cc } from '../lib/api'

export function usePlatforms(): Platform[] {
  const [list, setList] = useState<Platform[]>([])
  useEffect(() => { let live = true; void accountsApi.platforms().then(p => { if (live) setList(p) }); return () => { live = false } }, [])
  return list
}

/** What happened to the account that was just added, from the live list: reading, the real number, or why not. */
function AddedResult({ id }: { id: string }) {
  const { snap } = useAccounts()
  const a = snap.accounts.find(x => x.id === id)
  if (!a) return null
  const s = stateWords(a)
  const reading = a.busy || a.status === 'waiting'
  return (
    <div className="flex items-center gap-3 rounded-[var(--radius-sm)] border border-line bg-surface px-3 py-2" data-added={id} data-added-status={a.status} role="status">
      <AccountAvatar account={a} size={36} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-body font-medium text-ink">{a.platformLabel} {a.handle} was added</p>
        <p className="text-caption text-dim">
          {reading ? 'Reading it for the first time.' : a.followers != null ? `${fmtCount(a.followers)} ${a.word}${a.precision === 'rounded' ? `, rounded by ${a.platformLabel}` : ''}.` : s.detail + (a.status === 'needs_key' ? ' You can add it any time: open Accounts and choose Add your key.' : '')}
        </p>
      </div>
      <Pill tone={reading ? 'busy' : s.tone}>{reading ? 'Reading' : s.label}</Pill>
    </div>
  )
}

export function AddAccount({ platforms, only, initialPlatform, onAdded, onCancel, cancelLabel = 'Cancel', doneLabel }: {
  platforms: Platform[]
  /** Show only this platform (Welcome connects one at a time). */
  only?: string
  initialPlatform?: string
  onAdded?: (id: string) => void
  onCancel?: () => void
  cancelLabel?: string
  /** When set, a button with this label shows after an account was added. */
  doneLabel?: string
}) {
  const { snap } = useAccounts()
  const [platformId, setPlatformId] = useState(only || initialPlatform || '')
  const [handle, setHandle] = useState('')
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [added, setAdded] = useState<string[]>([])
  const handleId = useId(), keyId = useId()
  useEffect(() => { if (only) setPlatformId(only) }, [only])
  const p = useMemo(() => platforms.find(x => x.id === platformId) || null, [platforms, platformId])
  const keySaved = !!p && p.keyScope === 'platform' && !!snap.platformKeys[p.id]
  const keyOnly = !!p && p.hasKey && !p.hasPublic

  const submit = async () => {
    if (!p || busy) return
    setBusy(true); setError('')
    const typedKey = key
    setKey('') // the key leaves the page as soon as it is sent
    try {
      const r = await accountsApi.add(p.id, handle)
      if (!r.ok || !r.id) { setError(r.error || 'The account could not be added.'); return }
      if (typedKey.trim()) {
        const k = await accountsApi.setKey(p.keyScope === 'platform' ? { platform: p.id } : { id: r.id }, typedKey)
        if (!k.ok) setError((k.error || 'The key was not saved.') + ' The account was added without it.')
      }
      setAdded(a => [...a, r.id!]); setHandle('')
      onAdded?.(r.id)
    } finally { setBusy(false) }
  }

  return (
    <form className="space-y-4" data-add-account onSubmit={e => { e.preventDefault(); void submit() }}>
      {!only && (
        <fieldset>
          <legend className="field-label">Platform</legend>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {platforms.map(x => (
              <button key={x.id} type="button" aria-pressed={x.id === platformId} data-platform={x.id} onClick={() => { setPlatformId(x.id); setError('') }}
                className={'flex h-8 items-center justify-between gap-2 rounded-[var(--radius-sm)] border px-3 text-left text-body transition-colors ' + (x.id === platformId ? 'border-accent bg-elevated font-semibold text-ink' : 'border-line bg-surface text-dim hover:border-line-strong hover:text-ink')}>
                <span className="truncate">{x.label}</span>
                {!x.hasPublic && <span className="shrink-0 text-caption font-normal text-faint">key</span>}
              </button>
            ))}
          </div>
          {platforms.length === 0 && <p className="mt-2 text-caption text-faint" role="status">Loading the platforms.</p>}
        </fieldset>
      )}
      {p && (
        <>
          <p className="text-body text-dim" data-reads>{p.reads}</p>
          <div className="space-y-2">
            <label htmlFor={handleId} className="field-label block">{p.label} {p.id === 'linkedin' ? 'company page ID' : 'handle or profile link'}</label>
            <input id={handleId} className="input w-full" value={handle} maxLength={200} autoComplete="off" spellCheck={false} placeholder={p.handleHint} data-handle
              onChange={e => { setHandle(e.target.value); setError('') }} />
          </div>
          {p.hasKey && (
            <div className="space-y-2 rounded-[var(--radius-sm)] border border-line bg-bg/40 p-3" data-key-box>
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-caption font-semibold text-ink">{keyOnly ? 'Needs your key' : 'Your key, optional'}</p>
                {keySaved && <Pill tone="ok">{p.keyName} saved</Pill>}
              </div>
              <p className="text-caption text-dim">{p.keyWhy} It is kept encrypted on this PC and is only sent to {p.label}.</p>
              {!keySaved && (
                <>
                  <label htmlFor={keyId} className="sr-only">{p.keyName}</label>
                  <input id={keyId} type="password" className="input w-full" value={key} maxLength={4096} autoComplete="off" spellCheck={false} placeholder={p.keyName + (keyOnly ? '' : ' (optional)')} data-key
                    onChange={e => setKey(e.target.value)} />
                  <p className="text-caption text-faint">
                    {keyOnly ? 'You can add the account now and the key later. Until then it shows "Needs your key" and no number. ' : ''}
                    <button type="button" className="inline-flex min-h-6 items-center gap-1 underline underline-offset-2 hover:text-dim" onClick={() => void cc().openExternal?.(p.keyHelp)}>How to get one <ExternalLink size={12} aria-hidden="true" /></button>
                  </p>
                </>
              )}
            </div>
          )}
        </>
      )}
      {error && <p role="alert" className="text-caption text-bad" data-add-error>{error}</p>}
      {added.map(id => <AddedResult key={id} id={id} />)}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" disabled={!p || !handle.trim()} busy={busy} data-add-submit>{added.length ? 'Add another' : 'Add account'}</Button>
        {doneLabel && added.length > 0 && <Button onClick={onCancel} data-add-done>{doneLabel}</Button>}
        {onCancel && !(doneLabel && added.length > 0) && <Button variant="ghost" onClick={onCancel} data-add-cancel>{cancelLabel}</Button>}
      </div>
    </form>
  )
}
