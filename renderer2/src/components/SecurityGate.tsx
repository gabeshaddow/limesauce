import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Lock, ShieldCheck } from 'lucide-react'
import { RELOCK_EVENT, readRelock, staysOpen, syncRemember, IDLE_EVENTS } from '../lib/knowledgeLock'

type GateState = 'checking' | 'unprotected' | 'setup' | 'locked' | 'open'

// Notes lock (Knowledge until 2026-12-26). The rest of LimeSauce opens freely; only the Notes page (your Obsidian
// brain, brain chat and memory) can ask for a password. The password is optional: with none
// set, Notes opens freely and offers "Add a password".
// Unlock it once and it stays open on this PC, also after a restart, until you press Lock.
// Settings can make it relock after some idle minutes or whenever the window loses focus.
// The main process refuses every brain call while locked, so this panel is the front door,
// not the only door.
export default function SecurityGate({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<GateState>('checking')
  const [pw, setPw] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const lastActive = useRef(Date.now())
  // Settings can change the relock choice while this page is open.
  const [rule, setRule] = useState(() => readRelock())
  useEffect(() => { const h = () => setRule(readRelock()); window.addEventListener(RELOCK_EVENT, h); return () => window.removeEventListener(RELOCK_EVENT, h) }, [])

  useEffect(() => {
    let live = true
    const status = window.cc?.securityStatus?.()
    if (!status) { setState('open'); return }
    status
      .then((s) => { if (live) setState(s.setupRequired ? 'unprotected' : s.locked ? 'locked' : 'open') })
      .catch(() => { if (live) setState('open') })
    return () => { live = false }
  }, [])

  const relock = useCallback(() => {
    setState(s => {
      if (s !== 'open') return s
      void window.cc?.securityLock?.()
      return 'locked'
    })
    setPw(''); setError(null)
  }, [])

  // Idle and blur relock, only while unlocked.
  useEffect(() => {
    if (state !== 'open') return
    const { minutes, onBlur } = rule
    lastActive.current = Date.now()
    const touch = () => { lastActive.current = Date.now() }
    for (const ev of IDLE_EVENTS) window.addEventListener(ev, touch, { passive: true })
    const timer = minutes > 0 ? window.setInterval(() => { if (Date.now() - lastActive.current > minutes * 60000) relock() }, 15000) : 0
    const blur = () => { if (onBlur) relock() }
    window.addEventListener('blur', blur)
    return () => {
      for (const ev of IDLE_EVENTS) window.removeEventListener(ev, touch)
      if (timer) window.clearInterval(timer)
      window.removeEventListener('blur', blur)
    }
  }, [state, relock, rule])

  const submit = useCallback(async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    if (state === 'setup') {
      if (pw.length < 8) { setError('Use at least 8 characters.'); return }
      if (pw !== confirm) { setError('Passwords do not match.'); return }
      setBusy(true)
      const r = await window.cc?.securitySet?.(pw)
      setBusy(false)
      if (r && r.ok) { syncRemember(); setPw(''); setConfirm(''); setState('open') }
      else setError((r && r.error) || 'Could not save password.')
      return
    }
    if (!pw) return
    setBusy(true)
    const r = await window.cc?.securityUnlock?.(pw)
    setBusy(false)
    if (r && r.ok) { syncRemember(); setPw(''); setState('open') }
    else { setError('Wrong password, try again.'); setPw('') }
  }, [state, pw, confirm])

  if (state === 'checking') return null
  if (state === 'unprotected') return (
    <div className="relative h-full">
      <button type="button" onClick={() => { setError(null); setState('setup') }} className="btn btn-sm knowledge-lock" title="Lock your notes with a password" aria-label="Add a password to Notes">
        <ShieldCheck size={14} /> Add a password
      </button>
      {children}
    </div>
  )
  if (state === 'open') return (
    <div className="relative h-full">
      <button type="button" onClick={relock} className="btn btn-sm knowledge-lock" title="Lock your notes now" aria-label="Lock Notes">
        <Lock size={14} /> Lock
      </button>
      {children}
    </div>
  )

  const isSetup = state === 'setup'
  return (
    <div className="flex h-full min-h-[480px] items-center justify-center p-6" data-knowledge-lock={state}>
      <form onSubmit={submit} className="w-[400px] max-w-full rounded-2xl border border-line bg-surface p-6 shadow-2xl">
        <div className="mb-6 flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line bg-elevated">
            {isSetup ? <ShieldCheck size={20} className="text-accent" /> : <Lock size={20} className="text-accent" />}
          </span>
          <div>
            <h1 className="text-heading font-semibold text-ink">
              {isSetup ? 'Lock your notes' : 'Your notes are locked'}
            </h1>
            <p className="mt-1 text-body text-dim">
              {isSetup
                ? 'Pick a password. Only your notes get locked.'
                : 'Type your password to open them.'}
            </p>
          </div>
        </div>
        <div className="space-y-3">
          <input
            type="password"
            autoFocus
            value={pw}
            onChange={(e) => setPw(e.target.value)}
            placeholder={isSetup ? 'New password (min 8 characters)' : 'Password'}
            aria-label={isSetup ? 'New password' : 'Password'}
            className="input w-full"
          />
          {isSetup && (
            <input
              type="password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              placeholder="Repeat password"
              aria-label="Repeat password"
              className="input w-full"
            />
          )}
          {error && <p className="text-caption text-bad" role="alert">{error}</p>}
          <button
            type="submit"
            disabled={busy}
            className="btn btn-accent w-full justify-center"
          >
            {busy ? 'Working...' : isSetup ? 'Set password' : 'Unlock'}
          </button>
          {isSetup && (
            <button type="button" onClick={() => { setPw(''); setConfirm(''); setError(null); setState('unprotected') }} className="btn w-full justify-center">
              Not now
            </button>
          )}
          {!isSetup && <p className="text-caption text-faint">{staysOpen(readRelock()) ? 'They stay open until you press Lock.' : `They lock again${readRelock().minutes ? ` after ${readRelock().minutes} idle minutes` : ''}${readRelock().minutes && readRelock().onBlur ? ' and' : ''}${readRelock().onBlur ? ' when you switch away from the window' : ''}. Change this in Settings.`}</p>}
        </div>
      </form>
    </div>
  )
}
