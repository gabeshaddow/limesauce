// Music > Xport Studio: Xport's tools, its offer and its own look in one tab. Everything here runs in Xport's
// own app or on xportstudio.com (lib/xport.ts); this file only lays the room out.
import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import icon from '../brand/xport/icon.png'
import wordmark from '../brand/xport/wordmark.png'
import { type XportApi } from '../lib/xport'
import maker from '../../../config/maker.json' with { type: 'json' }
import { XMark } from './ProfileMenu'
import { XportPromoCard, XportTools, useXport } from './XportRoom'
import './xport-studio.css'

const api = (): XportApi | undefined => (window as unknown as { cc?: { xport?: XportApi } }).cc?.xport

export function XportStudio() {
  const xp = useXport()
  const [note, setNote] = useState('')
  const s = xp.status
  const state = !s ? 'Looking for Xport Studio on this PC' : s.running ? (s.licensed ? `Xport Studio ${s.tier || 'Pro'} is open and connected` : s.locked ? 'Xport Studio is open' : 'Xport Studio is open and connected') : s.installed ? 'Installed on this PC, not open' : 'Not on this PC yet'
  const has = !!s && (s.installed || s.running)
  const go = async () => {
    const r = await api()?.open(has ? { card: 'room', app: true } : { card: 'room', url: xp.promo?.downloadUrl }).catch(() => null)
    setNote(r?.ok ? (r.opened === 'app' ? 'Opening Xport Studio.' : 'Opened xportstudio.com in your browser.') : r?.error || 'It did not open.')
    if (r?.ok && r.opened === 'app') setTimeout(xp.refresh, 6000)
  }
  return (
    <div className="xps" data-xport-studio>
      <div className="xps-inner !px-4 sm:!px-6">
        <header className="xps-hero">
          <img src={icon} alt="" className="xps-hero-icon" />
          <div className="xps-hero-text">
            <h1><img src={wordmark} alt="Xport Studio" className="xps-hero-word" /></h1>
            <p className="xps-hero-line">Split stems, clean up a take, find the key and tempo, master a track, or put your own voice on a song.</p>
            <p className="xps-state" role="status"><span className={`xport-dot ${s?.running ? 'is-on' : ''}`} aria-hidden="true" />{note || state}</p>
          </div>
          <button type="button" className="btn btn-lg xps-main" disabled={!s} onClick={() => void go()} data-xport-open><ExternalLink size={14} aria-hidden="true" /> {s && !has ? 'Get Xport Studio (free)' : 'Open Xport Studio'}</button>
        </header>
        <XportPromoCard promo={xp.promo} status={s} dismissed={xp.dismissed} onDismiss={xp.dismiss} />
        <XportTools status={s} promo={xp.promo} dismissed={xp.dismissed} onDismiss={xp.dismiss} onRefresh={xp.refresh} />
        {maker.x && (
          <a className="xps-follow" href={'https://x.com/' + maker.x} target="_blank" rel="noreferrer" data-xport-follow>
            <span className="xps-follow-mark" aria-hidden="true"><XMark size={24} /></span>
            <span className="min-w-0"><span className="block text-title font-semibold">Follow us for AI news</span><span className="block text-body text-dim">@{maker.x} on X</span></span>
            <ExternalLink size={16} className="ml-auto shrink-0 text-dim" aria-hidden="true" />
          </a>
        )}
      </div>
    </div>
  )
}
