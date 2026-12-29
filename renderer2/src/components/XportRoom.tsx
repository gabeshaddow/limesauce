// The Xport Studio room inside Music: lockup, promo, tool cards and the after-song touchpoint, in the app's own look.
// Rules (brief section 6): one promo per screen, no popups, every upsell dismissable for 30 days,
// licensed users see no upsell, counters stay on this PC, the song generator is never gated.
import { useEffect, useRef, useState } from 'react'
import { Copy, Check, X, ExternalLink, FolderOpen, Scissors, Repeat2, Play } from 'lucide-react'
import { AssetPicker } from './AssetPicker'
import { SendTo } from './SendTo'
import { MUSIC_TAB_EVENT } from '../lib/sendTo'
import { assetsApi } from '../lib/assets'
import { XPORT_CARDS, XPORT_DISCLOSURE, XPORT_FREE_LINE, cardAction, showPromo, fmtPrice, promoOff, type XportApi, type XportCard, type XportPromoReply, type XportRunResult, type XportStatus } from '../lib/xport'
import { XPORT_DEMOS, type DemoVoice } from '../lib/xportDemo'
import './xport-room.css'

type AudioToolsApi = { status(): Promise<{ ok: boolean; available?: boolean; formats?: string[] }>; run(op: string, file: string, o: object): Promise<{ ok: boolean; file?: string; bytes?: number; assetId?: string | null; error?: string }> }
const api = (): XportApi | undefined => (window as unknown as { cc?: { xport?: XportApi } }).cc?.xport
const audio = (): AudioToolsApi | undefined => (window as unknown as { cc?: { audioTools?: AudioToolsApi } }).cc?.audioTools
// The demo clips from xportstudio.com, bundled so they play offline.
const DEMO_URLS = import.meta.glob<string>('../xport-demo/*.m4a', { eager: true, query: '?url', import: 'default' })
const demoUrl = (file: string) => DEMO_URLS['../xport-demo/' + file]

/** Hear it: the original take, then the same take in each voice. One player per card. */
function DemoPlayer({ card }: { card: string }) {
  const takes = XPORT_DEMOS[card]
  const [takeId, setTakeId] = useState(takes?.[0]?.id)
  const [playing, setPlaying] = useState<string | null>(null)
  const el = useRef<HTMLAudioElement | null>(null)
  useEffect(() => () => { el.current?.pause() }, [])
  if (!takes?.length) return null
  const take = takes.find(t => t.id === takeId) || takes[0]
  const play = (v: DemoVoice) => {
    const a = el.current; const url = demoUrl(v.file); if (!a || !url) return
    if (playing === v.id && !a.paused) { a.pause(); setPlaying(null); return }
    a.src = url; a.currentTime = 0; void a.play().then(() => setPlaying(v.id)).catch(() => setPlaying(null))
  }
  return (
    <div className="xport-demo" data-xport-demo={card}>
      <div className="flex items-center gap-2">
        <span className="xport-demo-label">Hear it</span>
        {takes.map(t => <button key={t.id} type="button" className={'xport-link' + (t.id === take.id ? ' is-on' : '')} aria-pressed={t.id === take.id} onClick={() => { el.current?.pause(); setPlaying(null); setTakeId(t.id) }}>{t.label}</button>)}
      </div>
      <div className="flex flex-wrap gap-2">
        {take.voices.map(v => <button key={v.id} type="button" className={'xport-demo-voice' + (v.id === 'original' ? ' is-original' : '') + (playing === v.id ? ' is-playing' : '')} aria-pressed={playing === v.id} data-demo-voice={v.id} onClick={() => play(v)}>{v.label}</button>)}
      </div>
      <audio ref={el} preload="none" onEnded={() => setPlaying(null)} onPause={() => setPlaying(null)} />
      <p className="xport-card-note">Demo clips from xportstudio.com. Original first, then the same take in each voice.</p>
    </div>
  )
}

/** How many Xport tools are running, for the light on the tab. */
export const XPORT_BUSY_EVENT = 'ls:xport-busy'
let xportRuns = 0
const countRun = (by: number) => { xportRuns += by; window.dispatchEvent(new CustomEvent(XPORT_BUSY_EVENT, { detail: xportRuns })) }

const seen = new Set<string>()
const view = (card: string) => { if (seen.has(card)) return; seen.add(card); void api()?.track('view', card) }

/** Shared room state: engine status, promo and dismissals, loaded once per mount. */
export function useXport() {
  const [status, setStatus] = useState<XportStatus | null>(null)
  const [promo, setPromo] = useState<XportPromoReply | null>(null)
  const [dismissed, setDismissed] = useState<string[]>([])
  useEffect(() => {
    const x = api(); if (!x) return
    let live = true
    void Promise.all([x.status(), x.promo(), x.dismissed()]).then(([s, p, d]) => { // The list can come back as an error answer (app locked, bridge down): the page must not crash on it.
      if (live) { setStatus(s); setPromo(p); setDismissed(Array.isArray(d) ? d : []) } }).catch(() => {})
    return () => { live = false }
  }, [])
  const dismiss = (card: string) => { setDismissed(d => [...d, card]); void api()?.dismiss(card) }
  const refresh = () => { void api()?.status().then(setStatus).catch(() => {}) }
  return { status, promo, dismissed, dismiss, refresh }
}

/** The Music page title. Xport's tools and offer have their own tab (XportStudio.tsx). */
export function MusicHead() {
  return (
    <header className="page-head pb-2">
      <div className="min-w-0 flex-1">
        <h1 className="page-title">Music</h1>
        <p className="page-sub">Your Machine. Your Music. Say an idea, get a song.</p>
      </div>
    </header>
  )
}

export function XportPromoCard({ promo, status, dismissed, onDismiss }: { promo: XportPromoReply | null; status: XportStatus | null; dismissed: string[]; onDismiss: (c: string) => void }) {
  const [copied, setCopied] = useState(false)
  const show = showPromo(promo, status, dismissed)
  useEffect(() => { if (show) view('promo') }, [show])
  if (!show || !promo?.promo) return null
  const p = promo.promo
  const pro = fmtPrice(promo.prices?.pro, promo.prices?.currency)
  const copy = async () => { try { await navigator.clipboard.writeText(p.code); setCopied(true); setTimeout(() => setCopied(false), 1400) } catch { /* clipboard blocked */ } }
  const claim = () => void api()?.open({ card: 'promo', url: status?.proCheckout || p.checkoutUrl || promo.downloadUrl, claim: true, code: p.code })
  return (
    <section className="xport-promo" aria-label="Xport Studio discount">
      <div className="min-w-0">
        <p className="xport-promo-head">LimeSauce users get {promoOff(p)} Xport Studio Pro</p>
        <p className="xport-promo-sub">{pro ? `Pro is ${pro} one time. Enter the code at checkout on xportstudio.com.` : 'Enter the code at checkout on xportstudio.com.'}{p.expires ? ` Ends ${new Date(p.expires).toLocaleDateString()}.` : ''}</p>
      </div>
      <button type="button" className="xport-code" onClick={() => void copy()} title="Copy the code">
        <span>{p.code}</span>{copied ? <Check size={12} /> : <Copy size={12} />}
      </button>
      <button type="button" className="btn btn-sm" onClick={claim}>Claim discount</button>
      <button type="button" className="xport-x" aria-label="Hide this offer for 30 days" title="Hide for 30 days" onClick={() => onDismiss('promo')}><X size={14} /></button>
    </section>
  )
}

function Fallback({ op }: { op: 'convert' | 'trim' }) {
  const [file, setFile] = useState<{ file: string; title: string } | null>(null)
  const [format, setFormat] = useState('mp3')
  const [start, setStart] = useState('0')
  const [end, setEnd] = useState('30')
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<{ ok: boolean; file?: string; assetId?: string | null; error?: string } | null>(null)
  const go = async () => {
    const a = audio(); if (!a || !file) return
    setBusy(true); setRes(null); countRun(1)
    try { setRes(await a.run(op, file.file, { format, start: Number(start), end: Number(end) })) } finally { setBusy(false); countRun(-1) }
  }
  return (
    <div className="xport-fallback">
      <div className="flex flex-wrap items-center gap-2">
        <AssetPicker types={['audio', 'video']} label={file ? 'Pick another' : 'Pick a file'} title="Audio or video" onPick={(a) => a[0] && setFile({ file: a[0].file, title: a[0].title || a[0].file })} className="btn btn-sm" />
        <span className="xport-file" title={file?.file}>{file ? file.title : 'Nothing picked yet'}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="xport-seg" role="group" aria-label="Format">
          {['mp3', 'wav', 'flac', 'm4a', 'ogg'].map(f => <button key={f} type="button" aria-pressed={format === f} onClick={() => setFormat(f)}>{f.toUpperCase()}</button>)}
        </div>
        {op === 'trim' && <>
          <label className="xport-num">From <input inputMode="decimal" value={start} onChange={e => setStart(e.target.value)} aria-label="Start in seconds" /> s</label>
          <label className="xport-num">to <input inputMode="decimal" value={end} onChange={e => setEnd(e.target.value)} aria-label="End in seconds" /> s</label>
        </>}
        <button type="button" className="btn btn-sm" disabled={!file || busy} onClick={() => void go()}>{busy ? 'Working...' : op === 'trim' ? 'Trim' : 'Convert'}</button>
      </div>
      {res && (res.ok
        ? <p className="xport-ok">Saved to your Library. <button type="button" className="xport-link" onClick={() => res.assetId && void assetsApi.reveal(res.assetId)}><FolderOpen size={12} /> Show file</button> <SendTo item={{ type: 'audio', file: res.file, id: res.assetId }} className="xport-link" /></p>
        : <p className="xport-err" role="alert">{res.error}</p>)}
    </div>
  )
}

/** A free tool run through Xport Studio's own engine. Outputs land in the Library under Xport. */
function XportRun({ tool }: { tool: string }) {
  const [file, setFile] = useState<{ file: string; title: string } | null>(null)
  const [format, setFormat] = useState('mp3')
  const [start, setStart] = useState('0')
  const [end, setEnd] = useState('30')
  const [busy, setBusy] = useState<string | null>(null)
  const [pct, setPct] = useState<number | null>(null)
  const [res, setRes] = useState<XportRunResult | null>(null)
  useEffect(() => api()?.onProgress?.((d) => { if (d.jobId === busy) setPct(Math.round(d.progress * 100)) }), [busy])
  const go = async () => {
    const x = api(); if (!x?.run || !file) return
    const jobId = 'xp-' + tool + '-' + Date.now()
    setBusy(jobId); setPct(null); setRes(null); countRun(1)
    try { setRes(await x.run({ tool, file: file.file, jobId, opts: { format, start: Number(start), end: Number(end) } })) } finally { setBusy(null); countRun(-1) }
  }
  const types: ('audio' | 'video')[] = tool === 'convert' || tool === 'trim' ? ['audio', 'video'] : ['audio']
  return (
    <div className="xport-fallback" data-xport-run={tool}>
      <div className="flex flex-wrap items-center gap-2">
        <AssetPicker types={types} label={file ? 'Pick another' : 'Pick a file'} title="Audio file" onPick={(a) => a[0] && setFile({ file: a[0].file, title: a[0].title || a[0].file })} className="btn btn-sm" />
        <span className="xport-file" title={file?.file}>{file ? file.title : 'Nothing picked yet'}</span>
      </div>
      {(tool === 'convert' || tool === 'trim') && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="xport-seg" role="group" aria-label="Format">
            {['mp3', 'wav', 'flac', 'm4a', 'ogg'].map(f => <button key={f} type="button" aria-pressed={format === f} onClick={() => setFormat(f)}>{f.toUpperCase()}</button>)}
          </div>
          {tool === 'trim' && <>
            <label className="xport-num">From <input inputMode="decimal" value={start} onChange={e => setStart(e.target.value)} aria-label="Start in seconds" /> s</label>
            <label className="xport-num">to <input inputMode="decimal" value={end} onChange={e => setEnd(e.target.value)} aria-label="End in seconds" /> s</label>
          </>}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-sm" disabled={!file || !!busy} onClick={() => void go()}>{busy ? (pct != null ? `Working... ${pct}%` : 'Working...') : 'Run in Xport Studio'}</button>
        {busy && <button type="button" className="xport-link" onClick={() => void api()?.cancel?.(busy)}>Cancel</button>}
      </div>
      {res && (res.ok ? <div className="space-y-1">
        {res.analysis && <p className="xport-ok xport-mono">{res.analysis.key || 'Key unknown'}{res.analysis.altKey ? ` (or ${res.analysis.altKey})` : ''} · {res.analysis.bpm != null ? `${Math.round(res.analysis.bpm)} BPM` : 'BPM unknown'}{res.analysis.halfBpm ? ` · half ${Math.round(res.analysis.halfBpm)}` : ''}{res.analysis.doubleBpm ? ` · double ${Math.round(res.analysis.doubleBpm)}` : ''}</p>}
        {(res.files || []).map(f => <p key={f.file} className="xport-ok"><span className="xport-mono">{f.name}</span> <button type="button" className="xport-link" onClick={() => f.assetId && void assetsApi.reveal(f.assetId)}><FolderOpen size={12} /> Show file</button> <SendTo item={{ type: 'audio', file: f.file, id: f.assetId, title: f.name }} className="xport-link" /></p>)}
        {tool === 'stems' && (res.files || []).length > 0 && <button type="button" className="xport-link" onClick={() => { void api()?.track('click', 'touch-master'); const el = document.getElementById('xport-card-master'); if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.classList.add('is-flash'); setTimeout(() => el.classList.remove('is-flash'), 1600) } }}>Clean and master these stems</button>}
      </div> : <p className="xport-err" role="alert">{res.cancelled ? 'Cancelled.' : res.error}</p>)}
    </div>
  )
}

function ToolCard({ c, status, onDismiss, promo, onRefresh }: { c: XportCard; status: XportStatus | null; onDismiss: (c: string) => void; promo: XportPromoReply | null; onRefresh: () => void }) {
  const [open, setOpen] = useState(false)
  const [starting, setStarting] = useState<string | null>(null)
  const act = cardAction(c, status)
  useEffect(() => { if (act.upsell) view(c.id) }, [act.upsell, c.id])
  const click = () => {
    const x = api(); if (!x) return
    if (act.kind === 'fallback' || act.kind === 'run-xport') { setOpen(o => !o); return }
    if (act.kind === 'start-xport') { setStarting('Starting Xport Studio...'); void x.start?.().then(r => { setStarting(r.ok ? null : r.error || 'Xport Studio did not start.'); onRefresh() }); return }
    if (act.kind === 'open-app') { void x.open({ card: c.id, app: true }); return }
    if (act.kind === 'open-web' && c.web) { if (!x.openTool) { setStarting('Restart LimeSauce to open Xport tools here.'); return } void x.openTool({ card: c.id, path: c.web }).then(r => { if (!r.ok) setStarting(r.error || 'Could not open the tool.') }); return }
    void x.open({ card: c.id, url: act.kind === 'try-pro' ? (status?.proCheckout || promo?.downloadUrl) : promo?.downloadUrl })
  }
  return (
    <article className={`xport-card ${c.tier === 'pro' ? 'is-pro' : ''}`} id={`xport-card-${c.id}`} data-xport-card={c.id}>
      <div className="flex items-start justify-between gap-2">
        <h3 className="xport-card-title">{c.title}</h3>
        <span className={`xport-chip ${c.tier === 'pro' ? 'is-pro' : ''}`}>{c.tier === 'pro' ? (status?.licensed ? 'Unlocked' : 'Pro') : 'Free'}</span>
      </div>
      <p className="xport-card-line">{c.line}</p>
      {c.id === 'voice' && !status?.licensed && <p className="xport-card-note">{status?.trialActive ? `Your voice trial has ${status.trialDaysRemaining ?? 0} days left.` : 'Voice conversion comes with a 7-day free trial in Xport Studio.'}</p>}
      {act.kind === 'fallback' && <p className="xport-card-note">{XPORT_FREE_LINE}.</p>}
      {act.kind === 'open-web' && <p className="xport-card-note">Free, from xportstudio.com. Opens in a LimeSauce window.</p>}
      {c.tier === 'pro' && <DemoPlayer card={c.id} />}
      {act.kind === 'try-pro' && promo?.promo && <p className="xport-card-note">Code <span className="xport-mono">{promo.promo.code}</span> takes {promoOff(promo.promo)} Pro.</p>}
      <div className="flex flex-wrap items-center gap-2 mt-auto pt-2">
        <button type="button" className="btn btn-sm" onClick={click} aria-expanded={act.kind === 'fallback' || act.kind === 'run-xport' ? open : undefined} disabled={!!starting && starting.endsWith('...')}>
          {act.kind === 'fallback' ? (c.fallback === 'trim' ? <Scissors size={12} /> : <Repeat2 size={12} />) : act.kind === 'run-xport' ? <Play size={12} /> : <ExternalLink size={12} />}{act.label}
        </button>
        {act.kind === 'open-web' && c.fallback && <button type="button" className="xport-link" aria-expanded={open} onClick={() => setOpen(o => !o)}>Offline version</button>}
        {act.kind === 'fallback' && <button type="button" className="xport-link" onClick={() => void api()?.open({ card: c.id, url: promo?.downloadUrl })}>Get Xport Studio (free)</button>}
        {act.upsell && <button type="button" className="xport-x ml-auto" aria-label={`Hide ${c.title} for 30 days`} title="Hide for 30 days" onClick={() => onDismiss(c.id)}><X size={12} /></button>}
      </div>
      {starting && <p className={starting.endsWith('...') ? 'xport-card-note' : 'xport-err'} role="status">{starting}</p>}
      {open && (act.kind === 'fallback' || act.kind === 'open-web') && c.fallback && <Fallback op={c.fallback} />}
      {open && act.kind === 'run-xport' && <XportRun tool={c.id} />}
    </article>
  )
}

export function XportTools({ status, promo, dismissed, onDismiss, onRefresh = () => {} }: { status: XportStatus | null; promo: XportPromoReply | null; dismissed: string[]; onDismiss: (c: string) => void; onRefresh?: () => void }) {
  const cards = XPORT_CARDS.filter(c => !(cardAction(c, status).upsell && dismissed.includes(c.id)))
  const free = cards.filter(c => c.tier === 'free'), pro = cards.filter(c => c.tier === 'pro')
  return (
    <section className="xport-tools" aria-label="Xport Studio tools">
      <h2 className="xport-h2">Free tools</h2>
      {free.length > 0 && <div className="xport-grid">{free.map(c => <ToolCard key={c.id} c={c} status={status} promo={promo} onDismiss={onDismiss} onRefresh={onRefresh} />)}</div>}
      {pro.length > 0 && <>
        <h2 className="xport-h2 mt-6">Pro{promo?.prices?.pro != null && !status?.licensed ? ` · ${fmtPrice(promo.prices.pro, promo.prices.currency)} one time` : ''}</h2>
        <div className="xport-grid">{pro.map(c => <ToolCard key={c.id} c={c} status={status} promo={promo} onDismiss={onDismiss} onRefresh={onRefresh} />)}</div>
      </>}
      <p className="xport-about"><button type="button" className="xport-link" onClick={() => void api()?.openTool?.({ card: 'freetools', path: '/freetools/' })}><ExternalLink size={12} /> All 35 free Xport tools</button></p>
      <p className="xport-about">{XPORT_DISCLOSURE}</p>
    </section>
  )
}

/** After a song is made: one quiet line pointing at the voice card. Dismissable for 30 days. */
export function XportTouch({ dismissed, onDismiss }: { dismissed: string[]; onDismiss: (c: string) => void }) {
  useEffect(() => { if (!dismissed.includes('touch-voice')) view('touch-voice') }, [dismissed])
  if (dismissed.includes('touch-voice')) return null
  const go = () => {
    void api()?.track('click', 'touch-voice')
    // The voice card lives in the Xport Studio tab: MusicHub opens it, then the card is shown.
    window.dispatchEvent(new CustomEvent(MUSIC_TAB_EVENT, { detail: 'xport' }))
    setTimeout(() => {
      const el = document.getElementById('xport-card-voice')
      if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.classList.add('is-flash'); setTimeout(() => el.classList.remove('is-flash'), 1600) }
    }, 150)
  }
  return (
    <div className="xport-touch">
      <button type="button" className="xport-link" onClick={go}>Put your own voice on this</button>
      <span className="xport-touch-sub">with Xport Studio</span>
      <button type="button" className="xport-x" aria-label="Hide for 30 days" title="Hide for 30 days" onClick={() => onDismiss('touch-voice')}><X size={12} /></button>
    </div>
  )
}
