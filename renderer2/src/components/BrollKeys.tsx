// The free Pexels and Pixabay keys that turn on B-roll search. Shown on the B-roll page and in the setup window.
import React, { useState } from 'react'
import { ExternalLink, KeyRound } from 'lucide-react'
import { cc } from '../lib/api'

export const brollApi = () => (window as any).cc?.broll as ((op: string, arg?: any) => Promise<any>) | undefined
const KEY_LINKS = { pexels: 'https://www.pexels.com/api/new/', pixabay: 'https://pixabay.com/api/docs/' }

export function KeySetup({ onSaved, compact, keys }: { onSaved: () => void; compact?: boolean; keys?: { pexels: boolean; pixabay: boolean } }) {
  const [src, setSrc] = useState<'pexels' | 'pixabay'>('pexels')
  const [key, setKey] = useState('')
  const [msg, setMsg] = useState('')
  const save = async () => { const r = await brollApi()?.('setKey', { source: src, key }); setMsg(r?.ok ? 'Saved on this PC.' : r?.error || 'Not saved.'); if (r?.ok) { setKey(''); onSaved() } }
  return (
    <div className="card p-4 flex flex-col gap-3 text-body" data-broll-keys>
      <h2 className="section-title"><KeyRound size={14} />{compact ? 'Your free keys' : 'Turn on free search in three steps'}</h2>
      {!compact && <ol className="list-decimal pl-6 space-y-1 text-dim" data-broll-steps>
        <li>Press Get a free key. It opens the {src === 'pexels' ? 'Pexels' : 'Pixabay'} site. Make a free account there.</li>
        <li>Copy the long code they give you. That code is your key.</li>
        <li>Paste it below and press Save key. You do this once.</li>
      </ol>}
      {!compact && <p className="text-faint">The key stays on this PC. You can use the videos and photos in your own work.</p>}
      {keys && <p className="text-faint">Pexels: {keys.pexels ? 'added' : 'not added'} · Pixabay: {keys.pixabay ? 'added' : 'not added'}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <select className="input" value={src} onChange={e => setSrc(e.target.value as 'pexels' | 'pixabay')} aria-label="Which library"><option value="pexels">Pexels</option><option value="pixabay">Pixabay</option></select>
        <button type="button" className="btn btn-ghost" onClick={() => cc().openExternal?.(KEY_LINKS[src])}><ExternalLink size={14} />Get a free {src === 'pexels' ? 'Pexels' : 'Pixabay'} key</button>
        <input className="input flex-1 min-w-[200px]" type="password" value={key} onChange={e => setKey(e.target.value)} placeholder="Paste the key" aria-label="Paste the key" autoComplete="off" />
        <button type="button" className={`btn ${compact ? '' : 'btn-accent'}`} disabled={!key.trim()} onClick={save}>Save key</button>
      </div>
      {msg && <p className="text-faint">{msg}</p>}
    </div>
  )
}
