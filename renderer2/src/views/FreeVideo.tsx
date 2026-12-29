// The Text to video tab: the license first, then the easy "Make a video" page. The full FreeVideo
// screen opens over it in the same tab, and only when FreeVideo itself answers.
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { AlertCircle, ArrowLeft, ExternalLink, FileText, Loader2 } from 'lucide-react'
import { EasyVideo } from '../components/EasyVideo'
import { cc, type EasyVideoStatus, type FreeVideoStatus } from '../lib/api'
import { isLocalUrl, setupWords, workspaceOf } from '../lib/easyVideo'
import { usePoll } from '../lib/visibility'
import { H3_LICENSE_NAME, H3_LICENSE_SUMMARY, H3_LICENSE_URL, H3_MODEL_URL, readAccepted, writeAccepted } from '../lib/h3License'

const focus = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'

export function FreeVideo() {
  const [accepted, setAccepted] = useState(readAccepted)
  const [full, setFull] = useState(false)
  if (!accepted) return <H3LicenseGate onAccept={() => { writeAccepted(); setAccepted(true) }} />
  if (full) return <FullFreeVideo onBack={() => setFull(false)} />
  return <EasyVideo onFull={() => setFull(true)} licenseText={<LicenseText />} />
}

type Guest = HTMLWebViewElement & { stop(): void }

/** FreeVideo's own screen. Started first when it is off, and never shown while something else answers. */
function FullFreeVideo({ onBack }: { onBack: () => void }) {
  const [fv, setFv] = useState<FreeVideoStatus | null>(null)
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [showLicense, setShowLicense] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const guest = useRef<Guest | null>(null)
  const back = useRef<HTMLButtonElement>(null)
  const missed = useRef(0)

  const look = useCallback(async () => {
    const [ev, now] = await Promise.all([
      cc().easyVideo?.('status').catch(() => null) as Promise<EasyVideoStatus | null> | undefined,
      cc().freevideoStatus?.().catch(() => null) as Promise<FreeVideoStatus | null> | undefined,
    ])
    setFv(now || null)
    return workspaceOf(ev, now)
  }, [])

  useEffect(() => { back.current?.focus() }, [])
  // Open it: look, start it when it is not there, then look until it answers.
  useEffect(() => {
    let live = true
    const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
    void (async () => {
      setError(''); setUrl(''); setLoading(true); missed.current = 0
      let found = await look()
      if (!found && live) {
        const r = await cc().freevideoStart?.().catch(() => null)
        if (live && (!r || !r.ok)) { setError(/^Another program/.test(r?.error || '') ? 'Another program is in the way. Close other programs, then try again.' : 'FreeVideo could not start. Try again. If it still does not work, close LimeSauce and open it again.'); return }
        for (let i = 0; i < 20 && live && !found; i++) { found = await look(); if (!found) await wait(1500) }
      }
      if (!live) return
      if (found) setUrl(found)
      else setError('FreeVideo did not answer. Try again, or use the easy page.')
    })()
    return () => { live = false }
  }, [attempt, look])

  // While it is open: keep the setup line fresh, and take the screen away if FreeVideo really stops.
  usePoll(async () => {
    const found = await look()
    if (found) { missed.current = 0; if (found !== url) setUrl(found); return }
    if (++missed.current >= 3) { setUrl(''); setError('FreeVideo stopped. Press Try again to start it.') }
  }, 4000, !!url, { immediate: false })

  useEffect(() => {
    const wv = guest.current
    if (!wv || !url) return
    const ready = () => setLoading(false)
    const failure = (event: Event) => {
      const e = event as Event & { errorCode?: number; isMainFrame?: boolean }
      if (e.errorCode === -3 || e.isMainFrame === false) return
      setUrl(''); setError('FreeVideo could not open. It may still be starting. Try again.')
    }
    // The main process allows only this PC's own pages here; this is the second check.
    const navigation = (event: Event) => {
      const e = event as Event & { url?: string; isMainFrame?: boolean }
      if (e.isMainFrame === false || !e.url || isLocalUrl(e.url)) return
      try { wv.stop() } catch { /* not ready */ }
      setUrl(''); setError('FreeVideo tried to open a web page, so it was stopped. Try again.')
    }
    wv.addEventListener('did-finish-load', ready)
    wv.addEventListener('did-fail-load', failure)
    wv.addEventListener('did-start-navigation', navigation)
    return () => {
      wv.removeEventListener('did-finish-load', ready)
      wv.removeEventListener('did-fail-load', failure)
      wv.removeEventListener('did-start-navigation', navigation)
    }
  }, [url])

  const setup = url ? setupWords(fv) : ''
  return (
    <section className="flex h-full flex-col bg-bg" aria-label="The full FreeVideo" data-full-freevideo>
      <h1 className="sr-only">The full FreeVideo</h1>
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-surface px-4 py-2">
        <button ref={back} type="button" onClick={onBack} className={`btn ${focus}`} data-easy-return><ArrowLeft size={14} aria-hidden="true" />Back to the easy page</button>
        <p className="min-w-0 flex-1 basis-40 text-body text-dim" role="status">{setup}</p>
        <span className="shrink-0 text-caption font-medium" data-h3-name>Model: MiniMax H3</span>
        <button type="button" onClick={() => setShowLicense(v => !v)} aria-expanded={showLicense} className={`btn btn-ghost shrink-0 ${focus}`} data-h3-license>
          <FileText size={14} aria-hidden="true" />License
        </button>
        {url && <button type="button" onClick={() => void cc().freevideoOpen?.()} className={`btn btn-ghost shrink-0 ${focus}`}><ExternalLink size={14} aria-hidden="true" />Open in my browser</button>}
      </div>
      <div className="relative min-h-0 flex-1">
        {showLicense && <div className="absolute right-3 top-3 z-20 max-h-[calc(100%-24px)] w-[min(420px,calc(100%-24px))] overflow-y-auto rounded-xl border border-line bg-surface p-4 shadow-lg" role="dialog" aria-label="MiniMax H3 license"><LicenseText /><div className="mt-4 flex justify-end"><button type="button" className={`btn btn-sm ${focus}`} onClick={() => setShowLicense(false)}>Close</button></div></div>}
        {url && <webview
          ref={(el) => { guest.current = el as Guest | null }}
          src={url}
          partition="persist:cc-comfy"
          webpreferences="contextIsolation=yes,nodeIntegration=no,sandbox=yes"
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: loading ? 0 : 1, transition: 'opacity .25s ease' }}
        />}
        {(error || !url || loading) && (
          <div className="absolute inset-0 grid place-items-center p-6">
            <div className="flex max-w-sm flex-col items-center gap-4 text-center">
              {error ? <AlertCircle size={24} className="text-warn" aria-hidden="true" /> : <Loader2 size={24} className="spin text-dim" aria-hidden="true" />}
              <div role={error ? 'alert' : 'status'}>
                <h2 className="text-heading font-semibold">{error ? 'FreeVideo is not open' : 'Opening the full FreeVideo'}</h2>
                <p className="mt-2 text-body text-dim">{error || 'It has to start up first, so this can take a little while.'}</p>
              </div>
              {error && <button type="button" className={`btn btn-accent ${focus}`} onClick={() => setAttempt(n => n + 1)}>Try again</button>}
            </div>
          </div>
        )}
      </div>
    </section>
  )
}

/** The plain summary and links. Shared by the first-use gate and the License buttons. */
function LicenseText() {
  return (
    <div className="space-y-2 text-body leading-relaxed">
      <h2 className="section-title">The rules of MiniMax H3</h2>
      <ul className="list-disc ml-4 space-y-1 text-dim">{H3_LICENSE_SUMMARY.map(l => <li key={l}>{l}</li>)}</ul>
      <p className="text-dim">This is the short version. The full rules are what count. Their name is {H3_LICENSE_NAME}.</p>
      <p className="flex flex-wrap gap-3">
        <a className={`inline-flex min-h-6 items-center underline ${focus}`} href={H3_LICENSE_URL} target="_blank" rel="noreferrer">Read the full rules</a>
        <a className={`inline-flex min-h-6 items-center underline ${focus}`} href={H3_MODEL_URL} target="_blank" rel="noreferrer">About MiniMax H3</a>
      </p>
    </div>
  )
}

/** First use: read the license summary and accept it before anything starts or downloads. */
function H3LicenseGate({ onAccept }: { onAccept: () => void }) {
  return (
    <section className="grid min-h-full place-items-center bg-bg p-4 md:p-6" aria-label="Make a video: the rules first" data-h3-gate>
      <div className="w-full max-w-lg space-y-4 rounded-2xl border border-line bg-surface p-6">
        <div>
          <h1 className="page-title">Make a video</h1>
          <p className="page-sub">A grown-up should read this once. After that you can start making videos. Nothing starts until you press the button.</p>
        </div>
        <LicenseText />
        <button type="button" onClick={onAccept} className={`btn btn-accent btn-lg ${focus}`} data-h3-accept>I read the rules and say yes</button>
      </div>
    </section>
  )
}
