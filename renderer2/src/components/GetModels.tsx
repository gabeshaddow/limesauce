// "Get more models" inside the chat model menu: a few that suit a home graphics card, or any model by name or
// link. The download runs in the main process through Ollama, so closing the menu does not stop it.
import React, { useEffect, useState } from 'react'
import { ArrowLeft, Check, Download, ExternalLink, Loader2, Search, X } from 'lucide-react'
import { bridge } from '../lib/chatModel'
import { FIT, gb, pullLine, pullPercent, pulling, type ModelFound, type ModelPick, type PullJob } from '../lib/modelPull'

export const BestTag = ({ children }: { children: React.ReactNode }) => <span className="shrink-0 rounded-full border border-line px-2 text-caption text-accent" data-best>{children}</span>

export function PullStatus({ job, onUse }: { job: PullJob; onUse: (id: string) => void }) {
  const go = (op: 'pull' | 'pull-stop' | 'pull-clear') => bridge()?.chatModel?.(op, job.name) // a refusal comes back in job.error
  const pct = pullPercent(job)
  return (
    <div className="mx-2 my-2 p-3 rounded-xl border border-line space-y-2" data-pull={job.status}>
      <div className="flex items-center gap-2">
        <span className="flex-1 min-w-0 truncate text-body">{job.label}</span>
        {pulling(job) && <button className="btn btn-sm" onClick={() => go('pull-stop')}>Stop</button>}
        {(job.status === 'stopped' || job.status === 'error') && !job.over && <button className="btn btn-sm" onClick={() => go('pull')}>{job.done ? 'Continue' : 'Try again'}</button>}
        {job.status === 'done' && <button className="btn btn-sm btn-accent" onClick={() => onUse('local:' + job.name)}>Use it</button>}
        {!pulling(job) && <button className="btn btn-sm btn-ghost btn-icon" aria-label={'Hide ' + job.label} title="Hide" onClick={() => go('pull-clear')}><X size={14} aria-hidden="true" /></button>}
      </div>
      {pulling(job) && <div role="progressbar" aria-label={'Downloading ' + job.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="h-1.5 rounded-full bg-line overflow-hidden"><div className="h-full rounded-full bg-accent" style={{ width: pct + '%' }} /></div>}
      <p className={`text-caption ${job.status === 'error' ? 'text-bad' : 'text-dim'}`} role={job.status === 'error' ? 'alert' : undefined}>{pullLine(job)}</p>
      {job.update && <button className="btn btn-sm" onClick={() => bridge()?.openExternal?.('https://ollama.com/download')}>Get Ollama update <ExternalLink size={12} aria-hidden="true" /></button>}
    </div>
  )
}

/** Ollama does not answer: start it when it is on this PC, or get it. Every press says what came of it. */
function OllamaOff({ installed, onCheck }: { installed: boolean; onCheck?: () => Promise<unknown> | void }) {
  const [doing, setDoing] = useState<'' | 'start' | 'check'>('')
  const [said, setSaid] = useState('')
  const run = async (what: 'start' | 'check') => {
    if (doing) return
    setDoing(what); setSaid('')
    try {
      if (what === 'start') { const r = await bridge()?.chatModel?.('start-ollama'); if (!r?.ok) { setSaid(r?.error || 'Ollama did not start.'); return } }
      await onCheck?.()
      // Seen only when it is still off: once Ollama answers, this whole box is gone.
      setSaid(what === 'start' ? 'Ollama is on. Press Check again.' : installed ? 'Still off. Press Start Ollama.' : 'Ollama is still not found on this PC.')
    } catch (e: any) { setSaid(e?.message || String(e)) } finally { setDoing('') }
  }
  const spin = <Loader2 size={12} className="spin" aria-hidden="true" />
  return (
    <div className="mx-2 mb-2 space-y-2 rounded-xl border border-line p-3" data-need-ollama={installed ? 'off' : 'missing'}>
      <p className="text-body text-dim">{installed ? 'Ollama is on this PC, but it is turned off. Start it to see your chat models and get more.' : 'First you need Ollama, a free program that runs chat models on this PC. Install it and open it, then come back here.'}</p>
      <div className="flex gap-2">
        {installed
          ? <button className="btn btn-sm btn-accent" disabled={!!doing} onClick={() => void run('start')}>{doing === 'start' ? <>{spin} Starting</> : 'Start Ollama'}</button>
          : <button className="btn btn-sm btn-accent" onClick={() => bridge()?.openExternal?.('https://ollama.com/download')}>Get Ollama <ExternalLink size={12} aria-hidden="true" /></button>}
        <button className="btn btn-sm" disabled={!!doing} onClick={() => void run('check')}>{doing === 'check' ? <>{spin} Checking</> : 'Check again'}</button>
      </div>
      <p className="text-caption text-dim empty:hidden" role="status">{said}</p>
    </div>
  )
}

export function GetModels({ job, onBack, onUse, off = false, installed = false, onCheck }: { job: PullJob | null; /** Left out in the setup window, where there is no list to go back to. */ onBack?: () => void; onUse: (id: string) => void; /** Ollama is not running, so nothing can be fetched yet. */ off?: boolean; /** It is on this PC, only turned off. */ installed?: boolean; onCheck?: () => Promise<unknown> | void }) {
  const [picks, setPicks] = useState<ModelPick[] | null>(null)
  const [free, setFree] = useState<number | null>(null)
  const [text, setText] = useState('')
  const [found, setFound] = useState<ModelFound | null>(null)
  const [looking, setLooking] = useState(false)
  const [error, setError] = useState('')
  const busy = pulling(job)
  useEffect(() => {
    let on = true
    bridge()?.chatModel?.('picks').then((r: any) => { if (on && r?.ok) { setPicks(r.picks); setFree(r.free) } }).catch(() => { if (on) setPicks([]) })
    return () => { on = false }
  }, [job?.status])
  const look = async () => {
    if (!text.trim() || looking) return
    setLooking(true); setError(''); setFound(null)
    try { const r = await bridge()?.chatModel?.('look', text); if (r?.ok) setFound(r); else setError(r?.error || 'That model could not be checked.') }
    catch (e: any) { setError(e?.message || String(e)) }
    setLooking(false)
  }
  const get = async (name: string) => {
    setError('')
    const r = await bridge()?.chatModel?.('pull', name)
    if (r?.ok === false) setError(r.error); else { setFound(null); setText('') }
  }
  const row = (m: { name: string; label: string; bytes: number; fit: ModelPick['fit']; have: boolean; note?: string; best?: string }) => (
    <div key={m.name} className="flex items-center gap-2 px-2 py-2" data-get={m.name}>
      <span className="flex-1 min-w-0">
        {m.best && <span className="block mb-1"><BestTag>Best for this PC</BestTag></span>}
        <span className="block truncate text-body">{m.label}</span>
        {m.note && <span className="block text-caption text-dim">{m.note}</span>}
        <span className={`block text-caption ${m.fit === 'big' ? 'text-bad' : 'text-faint'}`}>{[gb(m.bytes), m.best || FIT[m.fit]].filter(Boolean).join('. ')}</span>
      </span>
      {m.have ? <span className="text-caption text-accent flex items-center gap-1 shrink-0"><Check size={12} aria-hidden="true" /> On this PC</span>
        : <button className="btn btn-sm shrink-0" disabled={busy || off} title={busy ? 'One download at a time' : off ? (installed ? 'Start Ollama first' : 'Get Ollama first') : undefined} aria-label={'Download ' + m.label} onClick={() => get(m.name)}><Download size={12} aria-hidden="true" /> Download</button>}
    </div>
  )
  return (
    <div data-get-models>
      {onBack && <div className="flex items-center gap-1 px-1 pt-1">
        <button className="btn btn-sm btn-ghost btn-icon" onClick={onBack} title="Back to your models" aria-label="Back to your models"><ArrowLeft size={14} aria-hidden="true" /></button>
        <h3 className="text-section font-semibold">Get more models</h3>
      </div>}
      <p className="px-2 pt-1 pb-2 text-caption text-dim">Free to download. They run on this PC through Ollama.{free !== null && ` ${gb(free)} free on the drive.`}</p>
      {off && (
        <OllamaOff installed={installed} onCheck={onCheck} />
      )}
      {job && <PullStatus job={job} onUse={onUse} />}
      {error && <p className="px-2 py-1 text-caption text-bad" role="alert">{error}</p>}
      {!picks ? <p className="flex items-center gap-2 p-3 text-body text-dim"><Loader2 size={14} className="spin" /> Looking</p> : picks.map(row)}
      <div className="px-2 pt-2 pb-2 mt-1 border-t border-line space-y-2">
        <h4 className="text-body font-semibold">Any other model</h4>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); look() }}>
          <input className="input flex-1 min-w-0" value={text} onChange={(e) => { setText(e.target.value); setFound(null) }} aria-label="Model name or link" placeholder="Paste a name or link" spellCheck={false} />
          <button type="submit" className="btn" disabled={!text.trim() || looking}>{looking ? <Loader2 size={14} className="spin" /> : <Search size={14} aria-hidden="true" />} Check</button>
        </form>
        {found && <div className="-mx-2">{row(found)}</div>}
        <div className="flex flex-wrap gap-x-3 text-caption">
          <button className="text-dim underline inline-flex min-h-6 items-center gap-1" onClick={() => bridge()?.openExternal?.('https://ollama.com/search')}>Browse Ollama <ExternalLink size={12} aria-hidden="true" /></button>
          <button className="text-dim underline inline-flex min-h-6 items-center gap-1" onClick={() => bridge()?.openExternal?.('https://huggingface.co/models?library=gguf&pipeline_tag=text-generation&sort=trending')}>Browse Hugging Face <ExternalLink size={12} aria-hidden="true" /></button>
        </div>
        <p className="text-caption text-faint">Best is worked out from your graphics card, your memory and test scores from December 2026, mostly by Artificial Analysis.</p>
      </div>
    </div>
  )
}
