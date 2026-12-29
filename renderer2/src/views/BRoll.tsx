// Create > B-roll: search free stock video and photos (Pexels, Pixabay), preview them, and keep only
// the clips you pick. Every kept clip is credited in SOURCES.md next to it and shows up in the Library.
import React, { useEffect, useState } from 'react'
import { Search, Download, FolderOpen, ExternalLink, Check, Loader2 } from 'lucide-react'
import { cc } from '../lib/api'
import { KeySetup } from '../components/BrollKeys'
import { SendTo } from '../components/SendTo'
import { PageHeader } from '../components/ui'

interface Item { id: string; source: 'pexels' | 'pixabay'; type: 'video' | 'photo'; thumb: string; preview: string; file: string; width: number; height: number; duration: number; author: string; authorUrl: string; page: string }
type BrollApi = { broll?: (op: string, arg?: unknown) => Promise<any> }
const api = () => (cc() as unknown as BrollApi).broll


export function BRoll() {
  const [keys, setKeys] = useState<{ pexels: boolean; pixabay: boolean } | null>(null)
  const [query, setQuery] = useState('')
  const [type, setType] = useState<'video' | 'photo'>('video')
  const [items, setItems] = useState<Item[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [kept, setKept] = useState<Record<string, string>>({})
  const [getting, setGetting] = useState<string | null>(null)
  const [last, setLast] = useState('')

  const loadKeys = async () => { const r = await api()?.('keyStatus').catch(() => null); setKeys(r?.ok ? { pexels: !!r.pexels, pixabay: !!r.pixabay } : { pexels: false, pixabay: false }) }
  useEffect(() => { void loadKeys() }, [])

  const search = async () => {
    const q = query.trim(); if (!q) return
    setBusy(true); setError('')
    const r = await api()?.('search', { query: q, type, n: 12 })
    setBusy(false); setLast(q)
    if (!r?.ok) { setError(r?.error || 'Search did not work.'); setItems([]); return }
    setItems(r.items || [])
    if (r.errors?.length) setError(r.errors.join(' '))
  }
  const keep = async (it: Item) => {
    setGetting(it.id)
    const r = await api()?.('get', { item: it, query: last })
    setGetting(null)
    if (r?.ok) setKept(k => ({ ...k, [it.id]: r.file })); else setError(r?.error || 'Download did not work.')
  }
  const hasKey = keys && (keys.pexels || keys.pixabay)

  return (
    <section className="page" aria-label="Free clips and photos">
      <div className="page-inner space-y-6" data-width="wide">
        <PageHeader title="Free clips and photos" sub="From Pexels and Pixabay. Press Keep on your favorites."
          actions={<button className="btn btn-ghost" onClick={async () => { const r = await api()?.('folder'); if (r?.dir) cc().openPath(r.dir) }}><FolderOpen size={14} />Open the folder</button>} />

        {keys && !hasKey && <KeySetup onSaved={loadKeys} />}

        {hasKey && <form className="flex flex-wrap gap-2 items-center" onSubmit={e => { e.preventDefault(); void search() }}>
          <div className="relative flex-1 min-w-[260px]">
            <Search size={16} className="absolute left-4 top-1/2 -translate-y-1/2 text-faint" aria-hidden="true" />
            <input className="input w-full h-10 !pl-10" value={query} onChange={e => setQuery(e.target.value)} placeholder="What do you want to see? A city at night" aria-label="What do you want to see" data-broll-query />
          </div>
          <div className="subnav-track" role="group" aria-label="Kind">
            {(['video', 'photo'] as const).map(t => <button type="button" key={t} aria-pressed={type === t} className="subnav-pill" onClick={() => setType(t)}>{t === 'video' ? 'Video' : 'Photos'}</button>)}
          </div>
          <button type="submit" className="btn btn-accent btn-lg" disabled={busy || !hasKey || !query.trim()} data-broll-search>{busy ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}Search</button>
        </form>}
        {error && <p className="text-body text-bad" role="alert">{error}</p>}

        {!items.length && !busy && hasKey && <p className="text-body text-faint">Type what you want to see.</p>}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4 empty:hidden">
          {items.map(it => <ResultCard key={it.id} it={it} kept={kept[it.id]} getting={getting === it.id} onKeep={() => keep(it)} />)}
        </div>
        {keys && hasKey && <KeySetup compact onSaved={loadKeys} keys={keys} />}
      </div>
    </section>
  )
}

function ResultCard({ it, kept, getting, onKeep }: { it: Item; kept?: string; getting: boolean; onKeep: () => void }) {
  const [hover, setHover] = useState(false)
  return (
    <div className="card overflow-hidden flex flex-col" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} data-broll-item={it.id}>
      <div className="relative aspect-video bg-black">
        {it.type === 'video' && hover && it.preview ? <video src={it.preview} autoPlay muted loop playsInline className="absolute inset-0 w-full h-full object-cover" />
          : <img src={it.thumb} alt="" loading="lazy" className="absolute inset-0 w-full h-full object-cover" />}
        {it.duration > 0 && <span className="absolute left-2 top-2 rounded-full bg-black/70 text-white text-caption px-2 py-0.5">{it.duration}s</span>}
        <span className="absolute right-2 top-2 rounded-full bg-black/70 text-white text-caption px-2 py-0.5">{it.source === 'pexels' ? 'Pexels' : 'Pixabay'}</span>
      </div>
      <div className="p-3 flex items-center gap-2 text-body">
        <span className="flex-1 min-w-0 truncate text-dim" title={it.author}>by {it.author || 'unknown'} · {it.width}x{it.height}</span>
        <button type="button" className="btn btn-sm btn-ghost btn-icon" title="Open the page" aria-label="Open the page" onClick={() => cc().openExternal?.(it.page)}><ExternalLink size={14} /></button>
        {kept && <SendTo iconOnly className="btn btn-sm btn-ghost btn-icon" item={{ file: kept, title: it.type === 'video' ? 'this clip' : 'this photo' }} />}
        {kept ? <button type="button" className="btn btn-sm btn-ghost" onClick={() => cc().openPath(kept)}><Check size={14} />Kept</button>
          : <button type="button" className="btn btn-sm" disabled={getting} onClick={onKeep} data-broll-keep>{getting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}Keep</button>}
      </div>
    </div>
  )
}

