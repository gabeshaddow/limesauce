// My looks: the looks somebody saved under a name. One list, used in three places: before a video is read, over all
// clips of a video, and in one clip. Saving, renaming and deleting go to the app's preset file (clip-my-looks.cjs).
import React, { useCallback, useEffect, useState } from 'react'
import { Bookmark, Check, MoreHorizontal, Pencil, RefreshCw, Trash2 } from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../design/ui/dropdown-menu'
import { clipperApi as api, lookLine, type ClipperStatus, type MyLook } from '../lib/clipper'

type Choices = NonNullable<ClipperStatus['choices']>
const CHANGED = 'ls:clip-looks'
export function useMyLooks(): { looks: MyLook[]; err: string } {
  const [looks, setLooks] = useState<MyLook[]>([]), [err, setErr] = useState('')
  useEffect(() => {
    let live = true
    const ask = () => void api('myLooks').then(r => { if (live) { setLooks(r?.looks || []); setErr(r?.ok ? '' : r?.error || '') } }).catch(() => {})
    ask(); window.addEventListener(CHANGED, ask)
    return () => { live = false; window.removeEventListener(CHANGED, ask) }
  }, [])
  return { looks, err }
}
const changed = () => window.dispatchEvent(new Event(CHANGED))

/** The list. onPick puts a look on something; clip lets a look take over how that clip looks now. */
export function MyLooks({ looks, choices, picked, onPick, clip, className = '' }: { looks: MyLook[]; choices: Choices; picked?(l: MyLook): boolean; onPick(l: MyLook): void; clip?: { projectId: string; clipId: string }; className?: string }) {
  const [naming, setNaming] = useState(''), [name, setName] = useState(''), [err, setErr] = useState(''), [gone, setGone] = useState('')
  const does = async (r: Promise<any>) => { const a = await r.catch(() => null); if (a?.ok) { setErr(''); changed(); return true } setErr(a?.error || 'That did not work.'); return false }
  const rename = async (l: MyLook) => { if (name.trim() === l.name || !name.trim()) { setNaming(''); return } if (await does(api('renameLook', l.id, name))) setNaming('') }
  return (
    <div className={className} data-my-looks>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-2">
        {looks.map(l => {
          const c = choices.captions.find(x => x.id === l.look.captions), on = !!picked?.(l)
          return (
            <li key={l.id} className={'flex min-w-0 items-center rounded-xl border bg-bg ' + (on ? 'border-accent ring-1 ring-accent' : 'border-line hover:border-line-strong')}>
              {naming === l.id ? (
                <form className="flex min-w-0 flex-1 gap-2 p-2" onSubmit={e => { e.preventDefault(); void rename(l) }}>
                  <input autoFocus className="input min-w-0 flex-1" value={name} maxLength={40} aria-label="New name" onFocus={e => e.target.select()} onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setNaming(''); setErr('') } }} />
                  <button className="btn" type="submit">Save</button>
                </form>
              ) : <>
                <button type="button" className="flex min-w-0 flex-1 items-center gap-3 rounded-xl p-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent" aria-pressed={picked ? on : undefined} onClick={() => { setErr(''); onPick(l) }} data-my-look={l.name}>
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-[#3b3f48] text-body font-semibold" aria-hidden="true" style={{ color: l.look.captions === 'none' ? '#9aa0ab' : l.look.color || c?.hi || c?.fill || '#fff', textShadow: '0 0 3px #000, 0 0 2px #000' }}>{l.look.captions === 'none' ? '-' : 'Aa'}</span>
                  <span className="min-w-0"><span className="block truncate text-body font-medium">{l.name}</span><span className="block truncate text-caption text-dim" title={lookLine(l, choices)}>{lookLine(l, choices)}</span></span>
                  {on && <Check size={14} strokeWidth={3} className="ml-auto shrink-0 text-accent" aria-hidden="true" />}
                </button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild><button className="btn btn-sm btn-ghost btn-icon mr-1" aria-label={'Change ' + l.name}><MoreHorizontal size={14} /></button></DropdownMenuTrigger>
                  <DropdownMenuContent className="w-60" align="end">
                    <DropdownMenuItem onSelect={() => { setName(l.name); setErr(''); setNaming(l.id) }}><Pencil size={14} aria-hidden="true" /> Rename</DropdownMenuItem>
                    {clip && <DropdownMenuItem onSelect={() => { void does(api('updateLook', clip.projectId, clip.clipId, l.id)) }}><RefreshCw size={14} aria-hidden="true" /> Make it look like this clip</DropdownMenuItem>}
                    <DropdownMenuItem onSelect={() => { void does(api('removeLook', l.id)).then(ok => { if (ok) setGone(l.name) }) }}><Trash2 size={14} aria-hidden="true" /> Delete</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>}
            </li>
          )
        })}
      </ul>
      {gone && <p className="mt-2 flex items-center gap-3 text-caption text-dim" role="status">{gone} is deleted.<button className="btn btn-sm" onClick={() => { void does(api('putLookBack')).then(() => setGone('')) }}>Put it back</button></p>}
      {err && <p className="mt-2 text-caption text-bad" role="alert">{err}</p>}
    </div>
  )
}

/** Keep how a clip looks, under a name. */
export function SaveLook({ projectId, clipId }: { projectId: string; clipId: string }) {
  const [name, setName] = useState(''), [say, setSay] = useState<{ ok: boolean; text: string } | null>(null)
  const save = useCallback(async () => {
    const r = await api('saveLook', projectId, clipId, name).catch(() => null)
    if (r?.ok) { setSay({ ok: true, text: r.look.name + ' is saved. You can pick it for your next video.' }); setName(''); changed() } else setSay({ ok: false, text: r?.error || 'That look was not saved.' })
  }, [projectId, clipId, name])
  return (
    <form onSubmit={e => { e.preventDefault(); void save() }} data-save-look>
      <div className="flex gap-2">
        <input className="input min-w-0 flex-1" value={name} maxLength={40} placeholder="Name, like My podcast" aria-label="Name for this look" onChange={e => { setName(e.target.value); setSay(null) }} />
        <button className="btn" type="submit" disabled={!name.trim()}><Bookmark size={14} aria-hidden="true" /> Save this look</button>
      </div>
      {say && <p className={'mt-2 text-caption ' + (say.ok ? 'text-ok' : 'text-bad')} role={say.ok ? 'status' : 'alert'}>{say.text}</p>}
    </form>
  )
}
