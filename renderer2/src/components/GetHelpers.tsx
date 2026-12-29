// The Get helpers window: what is missing on this PC, what it is for, its size and licence, one button, progress,
// Stop and Try again. Opened from anywhere with the 'ls:get-helpers' event (lib/helpers). Nothing is fetched
// until the button in it is pressed. HelpersButton and HelpersNote are what a page shows in place of a dead end.
import React, { useEffect, useState } from 'react'
import { AlertCircle, CheckCircle2, Download, ExternalLink, Loader2 } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../design/ui/dialog'
import { cc } from '../lib/api'
import { HELPERS_OPEN, bytesFor, canRemove, carriesOn, cleanBack, cleanNeed, helpersCall, jobLine, needFromError, openGetHelpers, percent, sizeWords, useHelpers, type HelperId, type HelperItem } from '../lib/helpers'

const FOLDER_KEY: Partial<Record<HelperId, 'ffmpegDir' | 'ytdlpDir'>> = { ffmpeg: 'ffmpegDir', ytdlp: 'ytdlpDir' }
const Out = ({ url, children }: { url: string; children: React.ReactNode }) => (
  <button type="button" className="inline-flex min-h-6 items-center gap-0.5 underline underline-offset-2 hover:text-ink" onClick={() => void cc().openExternal(url)} title={url}>{children}<ExternalLink size={12} aria-hidden="true" /></button>
)

function Row({ it, on, onToggle, model, onModel, busy, onNote }: { it: HelperItem; on: boolean; onToggle: () => void; model: string; onModel: (id: string) => void; busy: boolean; onNote: (n: { text: string; restart?: boolean; bad?: boolean }) => void }) {
  const [asking, setAsking] = useState(false)
  const id = 'helper-' + it.id
  const remove = async () => { setAsking(false); const r = await helpersCall('remove', { id: it.id }); onNote(r.ok ? { text: `${it.name} was removed.` } : { text: r.error || 'It could not be removed.', bad: true }) }
  const pick = async () => {
    const r = await cc().folders?.('pick', { key: FOLDER_KEY[it.id]! })
    if (!r || r.cancelled) return
    onNote(r.ok ? { text: 'Saved. LimeSauce uses it after a restart.', restart: true } : { text: r.error || 'That folder could not be used.', bad: true })
  }
  const offerModels = it.models && it.from !== 'pc' && !busy
  const more = offerModels && it.ready && it.models!.some(m => !m.here)
  return (
    <li className="border-t border-line py-3 first:border-t-0" data-helper={it.id} data-ready={it.ready}>
      <div className="flex items-start gap-3">
        {it.ready ? <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-ok" aria-hidden="true" />
          : <input id={id} type="checkbox" className="mt-1 h-4 w-4 shrink-0 accent-[var(--color-accent)]" checked={on} disabled={busy} onChange={onToggle} />}
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <label htmlFor={it.ready ? undefined : id} className="text-body font-semibold text-ink">{it.name}</label>
            <span className="ml-auto shrink-0 text-caption tabular-nums text-dim">{it.ready ? (it.from === 'pc' ? 'Already on this PC' : 'Ready') : sizeWords(bytesFor(it, model)) + (it.half ? ' left' : '')}</span>
          </div>
          <p className="text-body text-dim">{it.what}</p>
          <p className="mt-0.5 text-caption text-faint">For {it.use.join(', ')}.</p>
          {offerModels && (!it.ready || more) && (
            <fieldset className="mt-2 grid gap-2 sm:grid-cols-2" disabled={busy}>
              <legend className="sr-only">How well it listens</legend>
              {it.models!.map(m => (
                <label key={m.id} className={'flex cursor-pointer items-start gap-2 rounded-[var(--radius-control)] border px-3 py-2 ' + (model === m.id && !m.here ? 'border-accent' : 'border-line')} data-helper-model={m.id}>
                  <input type="radio" name="helper-model" className="mt-0.5 accent-[var(--color-accent)]" checked={model === m.id} disabled={m.here} onChange={() => onModel(m.id)} />
                  <span className="min-w-0"><span className="block text-caption font-medium text-ink">{m.name} <span className="font-normal tabular-nums text-faint">{m.here ? 'is here' : sizeWords(m.bytes)}</span></span><span className="block text-caption text-dim">{m.hint}</span></span>
                </label>
              ))}
            </fieldset>
          )}
          {it.fix && <p className="mt-2 flex flex-wrap items-center gap-2 text-caption text-warn">{it.fix.text}<button type="button" className="btn btn-sm" onClick={() => void cc().openExternal(it.fix!.url)}><ExternalLink size={12} aria-hidden="true" />{it.fix.label}</button></p>}
          {it.restart && <p className="mt-2 text-caption text-warn">It is here. Restart LimeSauce to use it.</p>}
          <p className="mt-1 text-caption text-faint">
            {it.program} {it.version}, from <Out url={it.sourceUrl}>{it.source}</Out>. Licence: <Out url={it.licenceUrl}>{it.licence}</Out>
          </p>
          {!busy && !it.ready && FOLDER_KEY[it.id] && <button type="button" className="mt-1 mr-4 min-h-6 text-caption text-dim underline underline-offset-2 hover:text-ink" onClick={() => void pick()} data-helper-own={it.id}>I already have it</button>}
          {!busy && canRemove(it) && (asking
            ? <span className="mt-2 flex flex-wrap items-center gap-2 text-caption text-dim">Remove it from this PC? <button type="button" className="btn btn-sm" onClick={() => void remove()} data-helper-remove-yes={it.id}>Remove</button><button type="button" className="btn btn-sm btn-ghost" onClick={() => setAsking(false)}>Keep</button></span>
            : <button type="button" className="mt-1 min-h-6 text-caption text-dim underline underline-offset-2 hover:text-ink" onClick={() => setAsking(true)} data-helper-remove={it.id}>{it.fetched ? 'Remove' : 'Delete the half download'}</button>)}
        </div>
      </div>
    </li>
  )
}

/** The list with its one button. inline = part of the setup window, which has its own way on and its own restart at the end (onRestart tells it one is needed). */
export function HelpersPanel({ need, back = '', onClose, onRestart, inline = false }: { need: HelperId[]; back?: string; onClose?: () => void; onRestart?: () => void; inline?: boolean }) {
  const s = useHelpers()
  const [picked, setPicked] = useState<HelperId[]>(need)
  const [model, setModel] = useState('small')
  const [more, setMore] = useState(false) // a second listening size was picked by hand
  const [note, setNote] = useState<{ text: string; restart?: boolean; bad?: boolean } | null>(null)
  const [err, setErr] = useState('')
  const job = s?.job || null
  const running = job?.state === 'running'
  // A run that stopped keeps the listening size it was fetching.
  const seen = !!s
  useEffect(() => { if (job && job.state !== 'done' && job.need.includes('speech')) { setModel(job.model); setMore(true) } }, [seen]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!s) return <p className="py-6 text-body text-dim flex items-center gap-2" role="status"><Loader2 size={14} className="spin" aria-hidden="true" /> Looking at this PC</p>
  const items = [...s.items].sort((a, b) => Number(need.includes(b.id)) - Number(need.includes(a.id)))
  const chosen = items.filter(i => picked.includes(i.id) && (!i.ready || (more && i.from === 'app' && !!i.models?.some(m => m.id === model && !m.here))))
  const ids = chosen.map(i => i.id)
  const bytes = chosen.reduce((n, i) => n + bytesFor(i, model), 0)
  const again = carriesOn(job, ids)
  const allHere = need.every(id => s.items.find(i => i.id === id)?.ready)
  const start = async (ids: HelperId[]) => { setErr(''); setNote(null); const r = await helpersCall('start', { need: ids, model }).catch(() => null); if (!r?.ok) setErr(r?.error || 'It could not be started.') }
  const goBack = () => { onClose?.(); if (back && back !== window.location.hash) window.location.hash = back }
  return (
    <>
      <ul className={inline ? '' : '-mr-2 min-h-0 flex-1 overflow-y-auto pr-2'}>
        {items.map(it => <Row key={it.id} it={it} on={picked.includes(it.id)} onToggle={() => setPicked(p => (p.includes(it.id) ? p.filter(x => x !== it.id) : [...p, it.id]))} model={model} onModel={m => { setModel(m); setMore(true); setPicked(p => (p.includes('speech') ? p : [...p, 'speech'])) }} busy={!!running} onNote={n => { setNote(n.restart && inline ? { text: 'Saved. LimeSauce uses it after the restart at the end.' } : n); if (n.restart) onRestart?.() }} />)}
      </ul>
      <div className="space-y-3 border-t border-line pt-3">
        {running && job && (
          <div className="space-y-2" data-helpers-progress>
            <div className="h-1.5 overflow-hidden rounded-full bg-elevated" role="progressbar" aria-label="Getting helpers" aria-valuenow={percent(job)} aria-valuemin={0} aria-valuemax={100}><div className="h-full rounded-full bg-accent transition-[width] duration-200 motion-reduce:transition-none" style={{ width: percent(job) + '%' }} /></div>
            <p className="text-caption tabular-nums text-dim" role="status">{jobLine(job)}</p>
          </div>
        )}
        {again && job?.state === 'failed' && <p className="flex gap-2 text-body text-bad" role="alert"><AlertCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />{job.error}</p>}
        {again && job?.state === 'stopped' && <p className="text-body text-dim" role="status">Stopped. What came down so far is kept, so it can carry on later.</p>}
        {job?.state === 'done' && allHere && <p className="flex items-center gap-2 text-body text-ok" role="status"><CheckCircle2 size={14} aria-hidden="true" />{inline ? 'The helpers are ready.' : 'All set. You can use it right away.'}</p>}
        {err && <p className="text-body text-bad" role="alert">{err}</p>}
        {note && <p className={'flex flex-wrap items-center gap-2 text-caption ' + (note.bad ? 'text-bad' : 'text-dim')} role="status">{note.text}{note.restart && <button type="button" className="btn btn-sm" onClick={() => void cc().vaultSetup?.('restart')}>Restart now</button>}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-[200px] flex-1 text-caption text-faint">{running ? (inline ? 'You can go on to the next part. It carries on.' : 'You can close this window. It carries on.') : 'Kept in LimeSauce\'s own folder. Nothing you make is uploaded.'}</p>
          {running ? <button type="button" className="btn" onClick={() => void helpersCall('cancel')} data-helpers-stop>Stop</button>
            : again ? <button type="button" className="btn btn-accent" onClick={() => void start(ids)} data-helpers-retry>{job?.state === 'failed' ? 'Try again' : 'Carry on'}</button>
            : <>
              {!inline && (allHere || !chosen.length) && <button type="button" className={'btn ' + (chosen.length ? '' : 'btn-accent')} onClick={goBack} data-helpers-done>{allHere && job?.state === 'done' ? 'Start using it' : 'Close'}</button>}
              {chosen.length > 0 && <button type="button" className="btn btn-accent" onClick={() => void start(ids)} data-helpers-start><Download size={14} aria-hidden="true" /> Get {chosen.length === 1 ? 'it' : 'helpers'} ({sizeWords(bytes)})</button>}
            </>}
        </div>
      </div>
    </>
  )
}

/** One host, mounted by App. */
export function HelpersHost() {
  const [open, setOpen] = useState<{ need: HelperId[]; back: string; n: number } | null>(null)
  useEffect(() => {
    const on = (e: Event) => { const d = (e as CustomEvent<{ need?: unknown; back?: unknown }>).detail || {}; setOpen({ need: cleanNeed(d.need), back: cleanBack(d.back), n: Date.now() }) }
    window.addEventListener(HELPERS_OPEN, on)
    return () => window.removeEventListener(HELPERS_OPEN, on)
  }, [])
  // A finished run is forgotten on close, so the next opening starts clean. A failed or stopped one stays, to carry on.
  const close = () => { setOpen(null); void helpersCall('status').then(r => { if (r?.job?.state === 'done') void helpersCall('clear') }).catch(() => {}) }
  return (
    <Dialog open={!!open} onOpenChange={o => { if (!o) close() }}>
      {open && (
        <DialogContent overlayClassName="z-[96]" className="z-[97] flex max-h-[min(760px,90vh)] w-[min(600px,calc(100vw-32px))] flex-col gap-3" data-helpers-dialog>
          <div className="pr-8">
            <DialogTitle>Get helpers</DialogTitle>
            <DialogDescription>These free programs do some of the work. LimeSauce gets them from the people who make them, checks each one, and you can remove them here any time.</DialogDescription>
          </div>
          <HelpersPanel key={open.n} need={open.need} back={open.back} onClose={close} />
        </DialogContent>
      )}
    </Dialog>
  )
}

/** The button a page shows where something is missing. While a fetch runs it shows how far it is. */
export function HelpersButton({ need, back, label = 'Get helpers', className = 'btn btn-sm btn-accent' }: { need: HelperId[]; back?: string; label?: string; className?: string }) {
  const s = useHelpers()
  const going = s?.job?.state === 'running' && s.job.need.some(n => need.includes(n))
  return <button type="button" className={className} onClick={() => openGetHelpers({ need, back })} data-get-helpers={need.join(' ')}>{going ? <><Loader2 size={12} className="spin" aria-hidden="true" /> Getting helpers, {percent(s!.job!)}%</> : <><Download size={12} aria-hidden="true" /> {label}</>}</button>
}

/** A whole missing state: what cannot be done yet and the button. */
export function HelpersNote({ need, children, back, className = '' }: { need: HelperId[]; children: React.ReactNode; back?: string; className?: string }) {
  return (
    <div className={'card flex flex-wrap items-center gap-3 p-4 ' + className} data-helpers-note>
      <p className="min-w-[240px] flex-1 text-body text-dim">{children}</p>
      <HelpersButton need={need} back={back} className="btn btn-accent" />
    </div>
  )
}

/** Under an error: the button, when the error is a missing helper that is still missing. */
export function HelpersForError({ error, className = 'btn btn-sm mt-2' }: { error?: string | null; className?: string }) {
  const s = useHelpers()
  const need = needFromError(error)
  if (!need || need.every(id => s?.items.find(i => i.id === id)?.ready)) return null
  return <HelpersButton need={need} className={className} />
}
