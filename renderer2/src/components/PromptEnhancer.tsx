// Instant Enhance: the wand in the Home bar (and Ctrl+E). Rewrites the typed text
// for one target with the local 27B, shows before and after with what changed,
// and offers Use this, Try again, Undo, Copy, Save and Send to. Save puts the prompt in the one
// prompt library, which lives in Tools; the same panel runs there for the library's own Enhance.
import React, { useEffect, useState } from 'react'
import { Check, Copy, Loader2, RotateCcw, Save, Send, Undo2, Wand2, X } from 'lucide-react'
import { cc, type EnhanceResult, type PromptTarget } from '../lib/api'
import { sendPrompt, SEND_LABEL, type SendTarget } from '../lib/sendPrompt'

const FALLBACK_TARGETS: PromptTarget[] = [
  { id: 'image-sdxl', label: 'Image: SDXL', group: 'Image', hint: '', send: ['studio'] },
  { id: 'video-wan', label: 'Video: Wan 2.2', group: 'Video', hint: '', send: ['studio'] },
  { id: 'music', label: 'Music: YuE2', group: 'Music', hint: '', send: ['music'] },
  { id: 'chat', label: 'Chat or research', group: 'Chat', hint: '', send: ['brain', 'agents'] },
]

export function PromptEnhancer({ text, n, onUse, onClose, onOpenPlace, onAskChat, onOpenLibrary, onSaved, useLabel = 'Use this' }: {
  text: string
  /** Bumped by the wand / Ctrl+E to run again on the current text. */
  n: number
  onUse: (text: string) => void
  onClose: () => void
  onOpenPlace?: (rail: string) => void
  onAskChat?: (text: string) => void
  /** Opens the prompt library in Tools (shown after a save). */
  onOpenLibrary?: () => void
  /** Called after a save, so a library on the same page reloads. */
  onSaved?: () => void
  useLabel?: string
}) {
  const api = cc() as any
  const [targets, setTargets] = useState<PromptTarget[]>(FALLBACK_TARGETS)
  const [target, setTarget] = useState<string>('auto')
  const [history, setHistory] = useState<EnhanceResult[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [note, setNote] = useState('')
  const [saved, setSaved] = useState(false)
  const [source, setSource] = useState(text)
  const result = history[history.length - 1]

  useEffect(() => { api.promptTargets?.().then((r: any) => { if (r?.ok && r.targets?.length) setTargets(r.targets) }).catch(() => {}) }, [])

  const run = async (opts: { again?: boolean; forceTarget?: string; input?: string } = {}) => {
    const input = (opts.input ?? source).trim()
    if (!input || busy) return
    if (!api.promptEnhance) { setErr('Restart LimeSauce once to load the enhancer.'); return }
    setBusy(true); setErr(''); setNote('')
    const t = opts.forceTarget ?? target
    try {
      const r: EnhanceResult = await api.promptEnhance({ text: input, target: t === 'auto' ? undefined : t, previous: opts.again ? result?.after : undefined })
      if (r?.locked) setErr('Locked. Unlock LimeSauce first.')
      else if (!r?.ok) setErr(r?.error || 'The enhancer did not answer.')
      else setHistory(h => [...h, r])
    } catch (e: any) { setErr(e?.message || String(e)) } finally { setBusy(false) }
  }
  // New text from the bar (wand or Ctrl+E) starts a fresh run.
  useEffect(() => { setSource(text); setHistory([]); run({ input: text }) /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [n])

  const pickTarget = (id: string) => { setTarget(id); if (source.trim()) run({ forceTarget: id }) }
  const undo = () => { if (history.length > 1) setHistory(h => h.slice(0, -1)); else { onUse(source); onClose() } }
  const copy = async () => { if (!result?.after) return; await navigator.clipboard.writeText(result.after + (result.negative ? '\n\nNegative: ' + result.negative : '')); setNote('Copied.') }
  const save = async () => {
    if (!result?.after) return
    const r = await api.promptLib?.('save', { title: source.slice(0, 50), target: result.target, text: result.after, negative: result.negative, source: 'enhance', note: 'Enhanced from: ' + source.slice(0, 200) })
    setNote(r?.ok ? `Saved to the prompt library in Tools${r.existed ? ' (already there)' : ''}.` : (r?.error || 'Save failed.'))
    setSaved(!!r?.ok); if (r?.ok) onSaved?.()
  }
  const send = (to: SendTarget) => { if (result?.after) setNote(sendPrompt(to, result.after, { targetId: result.target, onOpenPlace, onAskChat })) }

  const groups = Array.from(new Set(targets.map(t => t.group)))
  const sendList = (result?.send?.length ? result.send : ['studio', 'brain']) as SendTarget[]
  const allSend: SendTarget[] = Array.from(new Set([...sendList, 'studio', 'music', 'agents', 'brain'] as SendTarget[]))

  return (
    <div className="mt-3 rounded-2xl border border-line bg-surface p-4 space-y-3" aria-label="Instant enhance" data-testid="enhancer">
      <div className="flex items-center gap-2">
        <Wand2 size={14} className="text-accent" />
        <span className="text-section font-semibold flex-1">Enhance for {result?.targetLabel || (target === 'auto' ? 'the right target' : targets.find(t => t.id === target)?.label)}</span>
        {result?.ms != null && <span className="text-caption text-faint">{(result.ms / 1000).toFixed(1)}s on the local chat model</span>}
        <button className="btn btn-sm btn-ghost btn-icon" onClick={onClose} aria-label="Close enhancer" title="Close"><X size={12} /></button>
      </div>

      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Target">
        <button role="radio" aria-checked={target === 'auto'} className={`chip min-h-6 !normal-case cursor-pointer ${target === 'auto' ? '!border-accent/60 !text-accent bg-accent/10' : 'hover:text-ink'}`} onClick={() => pickTarget('auto')}>Auto{result && target === 'auto' ? `: ${result.targetLabel}` : ''}</button>
        {groups.map(g => (
          <span key={g} className="inline-flex flex-wrap gap-1 items-center">
            <span className="ui-caps ml-1">{g}</span>
            {targets.filter(t => t.group === g).map(t => (
              <button key={t.id} role="radio" aria-checked={target === t.id} title={t.hint} onClick={() => pickTarget(t.id)}
                className={`chip min-h-6 !normal-case cursor-pointer ${target === t.id ? '!border-accent/60 !text-accent bg-accent/10' : 'hover:text-ink'}`}>{t.label.replace(/^(Image|Video|Music|YouTube): /, '')}</button>
            ))}
          </span>
        ))}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-xl border border-line bg-elevated/50 p-3 min-w-0">
          <div className="ui-caps mb-1">Before</div>
          <div className="text-body whitespace-pre-wrap break-words" data-testid="enh-before">{source}</div>
        </div>
        <div className="rounded-xl border border-accent/40 bg-accent/5 p-3 min-w-0" aria-live="polite">
          <div className="ui-caps !text-accent mb-1">After{history.length > 1 ? ` (take ${history.length})` : ''}</div>
          {busy && <div className="text-caption text-dim flex items-center gap-2"><Loader2 size={12} className="spin" /> Rewriting with your notes. Usually a few seconds; longer when the GPU is busy.</div>}
          {!busy && result?.after && <div className="text-body whitespace-pre-wrap break-words" data-testid="enh-after">{result.after}</div>}
          {!busy && result?.negative && <div className="mt-2 text-caption text-dim"><span className="text-faint">Avoid: </span>{result.negative}</div>}
          {!busy && !result && !err && <div className="text-caption text-faint">Nothing yet.</div>}
        </div>
      </div>

      {err && <div className="text-caption text-bad">{err}</div>}
      {result?.changes?.length ? (
        <div className="text-caption">
          <div className="text-faint mb-1">What changed</div>
          <ul className="list-disc pl-6 space-y-0.5 text-dim">{result.changes.map((c, i) => <li key={i}>{c}</li>)}</ul>
          {result.notes?.length ? <div className="mt-1 text-faint">Rules from your notes: {result.notes.map(n => `[[${n}]]`).join(', ')}</div> : null}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <button className="btn btn-accent btn-sm" disabled={!result?.after || busy} onClick={() => { onUse(result!.after!); onClose() }}><Check size={12} /> {useLabel}</button>
        <button className="btn btn-sm" disabled={busy || !source.trim()} onClick={() => run({ again: true })}><RotateCcw size={12} /> Try again</button>
        <button className="btn btn-sm" disabled={busy} onClick={undo}><Undo2 size={12} /> Undo</button>
        <button className="btn btn-sm" disabled={!result?.after} onClick={copy}><Copy size={12} /> Copy</button>
        <button className="btn btn-sm" disabled={!result?.after} onClick={save}><Save size={12} /> Save</button>
        <span className="ui-caps ml-2">Send to</span>
        {allSend.map(s => <button key={s} className={`btn btn-sm ${sendList.includes(s) ? '' : 'btn-ghost'}`} disabled={!result?.after || busy} onClick={() => send(s)}><Send size={12} /> {s === 'brain' && onAskChat ? 'Chat' : SEND_LABEL[s]}</button>)}
      </div>
      {note && <div className="text-caption text-ok" role="status">{note}{saved && onOpenLibrary && <> <button className="min-h-6 underline underline-offset-2 hover:text-ink" onClick={onOpenLibrary} data-open-prompt-library>Open the prompt library</button></>}</div>}
    </div>
  )
}

export default PromptEnhancer
