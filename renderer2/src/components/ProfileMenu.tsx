// Top bar: the profile menu, top right. An avatar button (your photo or your
// initial) opens a menu: edit profile (Settings), add/remove your photo (kept
// locally), change the Knowledge password, Settings. Brand links (GitHub, X)
// live to its left, rendered by the App header from the owner profile.
import React, { useEffect, useId, useRef, useState } from 'react'
import { Camera, Info, KeyRound, Pencil, ScrollText, Settings2, Trash2 } from 'lucide-react'
import { Button } from './ui'
import { useProfileName, initialOf } from '../lib/profile'
import { syncRemember } from '../lib/knowledgeLock'
import { cc, type OwnerProfile } from '../lib/api'
import { openCredits } from '../lib/openCredits'

const AVATAR_KEY = 'cc-profile-avatar'
const readAvatar = (): string => { try { return localStorage.getItem(AVATAR_KEY) || '' } catch { return '' } }
const writeAvatar = (v: string) => { try { v ? localStorage.setItem(AVATAR_KEY, v) : localStorage.removeItem(AVATAR_KEY) } catch { /* private mode */ } }

/** Cover-crop any picked image to a 128px square PNG data URL (tiny in localStorage). */
function downscale(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      const side = Math.min(img.width, img.height)
      const c = document.createElement('canvas')
      c.width = 128; c.height = 128
      const ctx = c.getContext('2d')
      if (!ctx || side <= 0) { URL.revokeObjectURL(url); reject(new Error('could not read the image')); return }
      ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 128, 128)
      URL.revokeObjectURL(url)
      resolve(c.toDataURL('image/png'))
    }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('not an image')) }
    img.src = url
  })
}

/** Brand marks (24x24 paths): lucide's deprecated brand icons, kept inline so they never churn. */
export function GithubMark({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
    </svg>
  )
}
export function XMark({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z" />
    </svg>
  )
}

function MenuItem({ icon, label, onClick, danger }: { icon: React.ReactNode; label: string; onClick: () => void; danger?: boolean }) {
  return (
    <button type="button" role="menuitem" onClick={onClick}
      className={`flex w-full items-center min-h-8 gap-3 rounded-lg px-3 py-1 text-left text-body hover:bg-elevated ${danger ? 'text-bad' : 'text-ink'}`}>
      <span className="text-dim">{icon}</span>{label}
    </button>
  )
}

type PwMode = 'loading' | 'setup' | 'change'

function PasswordDialog({ onClose }: { onClose: () => void }) {
  const [mode, setMode] = useState<PwMode>('loading')
  const [cur, setCur] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [done, setDone] = useState(false)

  useEffect(() => {
    const st = cc().securityStatus
    if (!st) { setErr('Security is not available in this build.'); return }
    void st().then(r => setMode(r && r.setupRequired ? 'setup' : 'change')).catch(() => setErr('Could not read the password status.'))
  }, [])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (next.length < 8) { setErr('The new password must be at least 8 characters.'); return }
    if (next !== confirm) { setErr('The two new passwords do not match.'); return }
    if (mode === 'change' && !cur) { setErr('Enter your current password.'); return }
    setBusy(true); setErr('')
    try {
      let r: { ok: boolean; error?: string } | undefined
      if (mode === 'change') {
        r = await cc().securityChange!(cur, next)
        if (r && r.error === 'no-password-set') r = await cc().securitySet!(next) // the record vanished; set it fresh
      } else {
        r = await cc().securitySet!(next)
      }
      if (r && r.ok) { setDone(true); syncRemember() }
      else setErr(r && r.error === 'wrong-password' ? 'Current password is wrong.' : (r && r.error ? 'Could not change the password.' : 'Could not change the password.'))
    } catch { setErr('Could not change the password.') }
    setBusy(false)
  }

  return (
    <div className="fixed inset-0 z-[85] bg-black/60 grid place-items-center p-6" role="dialog" aria-modal="true" aria-label="Change password"
      onMouseDown={e => { if (e.target === e.currentTarget) onClose() }} onKeyDown={e => { if (e.key === 'Escape') onClose() }}>
      <div className="card w-full max-w-sm p-6 space-y-3">
        <h2 className="text-heading font-semibold">Change password</h2>
        <p className="text-caption text-dim">This locks your notes. It stays on this PC.</p>
        {done ? (
          <div className="space-y-3">
            <p className="text-body text-ok">Password updated.</p>
            <div className="flex justify-end"><Button onClick={onClose}>Done</Button></div>
          </div>
        ) : (
          <form className="space-y-4" onSubmit={e => void submit(e)}>
            {mode === 'change' && (
              <div className="space-y-2">
                <label className="field-label block" htmlFor="pw-cur">Current password</label>
                <input id="pw-cur" type="password" className="input w-full" autoComplete="current-password" value={cur} onChange={e => setCur(e.target.value)} />
              </div>
            )}
            <div className="space-y-2">
              <label className="field-label block" htmlFor="pw-new">New password</label>
              <input id="pw-new" type="password" className="input w-full" autoComplete="new-password" minLength={8} value={next} onChange={e => setNext(e.target.value)} />
            </div>
            <div className="space-y-2">
              <label className="field-label block" htmlFor="pw-again">Repeat new password</label>
              <input id="pw-again" type="password" className="input w-full" autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)} />
            </div>
            {err && <p role="alert" className="text-caption text-bad">{err}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
              <Button type="submit" disabled={busy || mode === 'loading'}>{busy ? 'Saving' : (mode === 'setup' ? 'Set password' : 'Change password')}</Button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}

export function ProfileMenu({ owner, onOpenSettings, onShowAbout }: { owner: OwnerProfile | null; onOpenSettings: () => void; onShowAbout?: () => void }) {
  const name = useProfileName()
  const [avatar, setAvatar] = useState(readAvatar)
  const [open, setOpen] = useState(false)
  const [pwOpen, setPwOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const menuId = useId()

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open])

  const pickPhoto = () => fileRef.current?.click()
  const onPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files && e.target.files[0]
    e.target.value = ''
    if (!f) return
    try { const url = await downscale(f); writeAvatar(url); setAvatar(url) } catch { /* not an image: keep the current one */ }
  }
  const removePhoto = () => { writeAvatar(''); setAvatar('') }

  return (
    <div ref={wrapRef} className="relative">
      <input ref={fileRef} type="file" accept="image/*" className="hidden" aria-hidden="true" tabIndex={-1} onChange={e => void onPhoto(e)} />
      <button type="button" aria-haspopup="menu" aria-expanded={open} aria-controls={menuId}
        aria-label="Profile menu" title="Profile menu" data-profile-menu
        className="relative grid h-8 w-8 place-items-center overflow-hidden rounded-full border border-line bg-elevated hover:border-accent/60"
        onClick={() => setOpen(o => !o)}>
        {avatar
          ? <img src={avatar} alt="" className="absolute inset-0 h-full w-full object-cover" />
          : <span className="text-caption font-semibold text-dim">{initialOf(name)}</span>}
      </button>
      {open && (
        <div id={menuId} role="menu" data-profile-panel className="glass-strong rounded-[var(--radius-menu)] absolute right-0 top-[calc(100%+8px)] z-40 w-64 p-2">
          <div className="flex items-center gap-3 px-3 py-2">
            <span className="relative grid h-9 w-9 flex-none place-items-center overflow-hidden rounded-full border border-line bg-bg/60">
              {avatar
                ? <img src={avatar} alt="" className="absolute inset-0 h-full w-full object-cover" />
                : <span className="text-body font-semibold text-dim">{initialOf(name)}</span>}
            </span>
            <span className="min-w-0">
              <span className="block truncate text-body font-medium">{name || 'Guest'}</span>
              {owner?.artist && <span className="block truncate text-caption text-faint">{owner.artist}</span>}
            </span>
          </div>
          <div className="mx-2 my-1 h-px bg-line" />
          <MenuItem icon={<Pencil size={14} />} label="Edit profile" onClick={() => { setOpen(false); onOpenSettings() }} />
          <MenuItem icon={<Camera size={14} />} label={avatar ? 'Change photo' : 'Add photo'} onClick={() => pickPhoto()} />
          {avatar && <MenuItem icon={<Trash2 size={14} />} label="Remove photo" danger onClick={() => { removePhoto(); setOpen(false) }} />}
          <div className="mx-2 my-1 h-px bg-line" />
          <MenuItem icon={<KeyRound size={14} />} label="Change password" onClick={() => { setOpen(false); setPwOpen(true) }} />
          <MenuItem icon={<Settings2 size={14} />} label="Settings" onClick={() => { setOpen(false); onOpenSettings() }} />
          <MenuItem icon={<ScrollText size={14} />} label="Credits" onClick={() => { setOpen(false); openCredits() }} />
          {onShowAbout && (
            <>
              <div className="mx-2 my-1 h-px bg-line" />
              <MenuItem icon={<Info size={14} />} label="Set up LimeSauce" onClick={() => { setOpen(false); onShowAbout() }} />
            </>
          )}
        </div>
      )}
      {pwOpen && <PasswordDialog onClose={() => setPwOpen(false)} />}
    </div>
  )
}
