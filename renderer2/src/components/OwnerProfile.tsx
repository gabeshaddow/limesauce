// Settings > Profile: who this copy of LimeSauce belongs to. Saved in owner.json on this PC only.
// Studio IQ, recipes, post accounts and the lyric video artist read it. Social accounts are not edited here:
// they live in Accounts (Settings > Accounts, or Home), which keeps this profile's copy in step. Prompts read it at startup,
// so a change takes effect after a restart.
import React, { useEffect, useId, useState } from 'react'
import { Button } from './ui'
import { refreshProfileName } from '../lib/profile'
import { cc, type OwnerProfile as Owner } from '../lib/api'

const BLANK: Owner = { name: '', artist: '', mainAccount: '', about: '', github: '', youtube: { id: '', handle: '', name: '' }, socials: [] }
const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/

function Field({ label, hint, children }: { label: string; hint?: string; children: (id: string) => React.ReactNode }) {
  const id = useId()
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="field-label block">{label}</label>
      {children(id)}
      {hint && <p className="text-caption text-faint">{hint}</p>}
    </div>
  )
}

/** onSaved: the setup window asks for the restart itself, at its end. */
export function OwnerProfile({ onSaved }: { onSaved?: () => void } = {}) {
  const [o, setO] = useState<Owner | null>(null)
  const [msg, setMsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!cc().owner) return
    void cc().owner!('get').then(r => { setO(r.owner || BLANK) }).catch(() => setO(BLANK))
  }, [])

  if (!cc().owner) return null
  if (!o) return <p className="text-caption text-faint">Loading your profile.</p>

  const set = (patch: Partial<Owner>) => { setO({ ...o, ...patch }); setMsg(null) }
  const setYt = (patch: Partial<Owner['youtube']>) => set({ youtube: { ...o.youtube, ...patch } })
  const badId = o.youtube.id.trim() !== '' && !CHANNEL_ID.test(o.youtube.id.trim())

  const save = async () => {
    if (badId) { setMsg({ tone: 'bad', text: 'A YouTube channel ID starts with UC and is 24 characters long.' }); return }
    setBusy(true)
    try {
      // The name has its own box above; this form holds an old copy of it, so it leaves it out.
      const { name: _name, ...rest } = o
      const r = await cc().owner!('set', { owner: rest })
      if (r.ok && r.owner) { setO(r.owner); void refreshProfileName(); setMsg({ tone: 'ok', text: onSaved ? 'Saved. Every tool uses it after the restart at the end.' : 'Saved. Restart LimeSauce so every tool uses it.' }); onSaved?.() }
      else setMsg({ tone: 'bad', text: r.error || 'Could not save your profile.' })
    } catch { setMsg({ tone: 'bad', text: 'Could not save your profile.' }) }
    setBusy(false)
  }

  return (
    <form className="space-y-4 pt-1" data-owner-profile onSubmit={e => { e.preventDefault(); void save() }}>
      <Field label="Artist name" hint="Used on lyric videos and song releases.">
        {id => <input id={id} className="input w-full" value={o.artist} maxLength={80} onChange={e => set({ artist: e.target.value })} />}
      </Field>
      <Field label="Main post account" hint="The account recipes post to unless you pick another.">
        {id => <input id={id} className="input w-full" value={o.mainAccount} maxLength={80} placeholder="account id" onChange={e => set({ mainAccount: e.target.value })} />}
      </Field>
      <Field label="What you make" hint="One line. Idea and coach prompts use it.">
        {id => <textarea id={id} className="input w-full !min-h-16 !py-2" value={o.about} maxLength={600} onChange={e => set({ about: e.target.value })} />}
      </Field>
      <Field label="GitHub" hint="Your GitHub username. The top bar links to it.">
        {id => <input id={id} className="input w-full" value={o.github || ''} maxLength={80} placeholder="username" onChange={e => set({ github: e.target.value })} />}
      </Field>
      <Field label="YouTube channel ID" hint="LimeSauce compares your channel with others. Find it in YouTube Studio under Settings, Channel, Advanced.">
        {id => <input id={id} className="input w-full" value={o.youtube.id} maxLength={40} placeholder="UC..." aria-invalid={badId} onChange={e => setYt({ id: e.target.value })} />}
      </Field>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="YouTube handle">
          {id => <input id={id} className="input w-full" value={o.youtube.handle} maxLength={80} placeholder="@handle" onChange={e => setYt({ handle: e.target.value })} />}
        </Field>
        <Field label="Channel name">
          {id => <input id={id} className="input w-full" value={o.youtube.name} maxLength={120} onChange={e => setYt({ name: e.target.value })} />}
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="small" disabled={busy}>{busy ? 'Saving' : 'Save profile'}</Button>
        {msg && <p role="status" className={`text-caption ${msg.tone === 'ok' ? 'text-ok' : 'text-bad'}`}>{msg.text}</p>}
      </div>
    </form>
  )
}
