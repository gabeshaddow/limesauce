// The prompt cards, and the picker that shows them over a page that makes things (Studio). A card
// has a real picture only when the prompt was saved with one or a past run used it; otherwise it
// shows the prompt's own words, large. A starter without a picture shows what it is good for. Picking a prompt hands its words,
// model and settings to the page. It never starts anything. The rules are in lib/promptLibrary.ts;
// the store is prompt-library.cjs in the main process. PromptLibrary.tsx uses the same cards.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, ArrowLeft, Film, Image as ImageIcon, Loader2, Music, Play, Search, Star, Type, X, type LucideIcon } from 'lucide-react'
import { MediaThumb } from './MediaThumb'
import { mediaRef } from '../lib/thumbs'
import { cc } from '../lib/api'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../design/ui/dialog'
import { Segmented } from '../design/ui/toggle-group'
import {
  blanksOf, cardPicture, currentVersion, fillVariables, gridMove, KIND_LABEL, kindOf, own, pickerList, settingsLine, starterPrompt, textPieces, unfilled,
  type CardPicture, type Guide, type LibraryPrompt, type PromptKind, type PromptSettings, type Starter, type Words,
} from '../lib/promptLibrary'

type Runs = Record<string, { runs: number; items: { url: string; type: 'image' | 'video'; file: string; ts: number; model: string }[] }>

export const KIND_ICON: Record<PromptKind, LucideIcon> = { image: ImageIcon, video: Film, music: Music, text: Type }
/** One tint per kind for a card without a picture. The icon says the kind too, so the color never speaks alone. */
const KIND_TINT: Record<PromptKind, string> = { image: 'var(--color-accent)', video: 'var(--color-ok)', music: 'var(--color-warn)', text: 'var(--color-line-strong)' }
const tintOf = (kind: PromptKind, share = 14) => `color-mix(in srgb, ${KIND_TINT[kind]} ${share}%, var(--color-elevated))`

/** A prompt without a picture shows its own words, large. */
function PromptWords({ prompt }: { prompt: LibraryPrompt }) {
  const kind = kindOf(prompt.target)
  const words = fillVariables(currentVersion(prompt), {}).slice(0, 220)
  return (
    <div className="h-full w-full overflow-hidden p-3 pr-10" style={{ background: `linear-gradient(135deg, ${tintOf(kind, 26)}, ${tintOf(kind, 10)} 70%)` }} data-pl-textcard={kind} title={prompt.preview?.missing ? 'The saved picture is no longer on this PC' : undefined}>
      <p className={'text-ink break-words ' + (words.length <= 70 ? 'text-heading font-medium line-clamp-4' : 'text-lead font-medium line-clamp-5')} aria-hidden="true">{words}</p>
    </div>
  )
}

/** A starter without a picture says what it makes and the settings it brings, with the real shape of the frame drawn as an outline. */
function StarterFacts({ prompt }: { prompt: LibraryPrompt }) {
  const s = prompt.starter!
  const [w, h] = (/^(\d+):(\d+)$/.exec(String(s.settings?.aspectRatio || '')) || [0, 0, 0]).slice(1).map(Number)
  const facts = settingsLine(s.settings).split(', ').filter(Boolean)
  if (s.needs && !/^nothing/i.test(s.needs)) facts.unshift('Needs ' + s.needs.charAt(0).toLowerCase() + s.needs.slice(1).replace(/\.$/, ''))
  return (
    <div className="flex h-full w-full flex-col gap-2 overflow-hidden p-3 pb-10" style={{ background: tintOf(s.kind) }} data-pl-starterfacts>
      <span className="grid h-9 w-11 shrink-0 place-items-center" aria-hidden="true">
        <span className="grid place-items-center rounded border-[1.5px] border-[var(--color-accent)] text-accent" style={w && h ? { width: w >= h ? 40 : Math.round(34 * w / h), height: w >= h ? Math.round(40 * h / w) : 34 } : { width: 34, height: 34 }}>
          {s.kind === 'video' ? <Play size={12} fill="currentColor" /> : <ImageIcon size={12} />}
        </span>
      </span>
      <p className="text-body text-ink line-clamp-2">{s.goodFor}</p>
      <p className="truncate text-caption text-dim">{facts.join(' \u00b7 ')}</p>
    </div>
  )
}

/** The inside of a card: the picture or the words fill it, and the name sits at its foot. The page puts its own button or list row around it. */
export function PromptCard({ prompt, picture, playing = false, about, badge, corner, height }: {
  prompt: LibraryPrompt; picture: CardPicture | null
  /** Pointed at or focused: a clip plays, and `about` comes up under the name. */
  playing?: boolean
  about?: string; badge?: React.ReactNode; corner?: React.ReactNode
  /** Fixed height in pixels, for a list that draws only the rows on screen. Without it the card is 4:3. */
  height?: number
}) {
  const kind = kindOf(prompt.target)
  const Icon = KIND_ICON[kind]
  const facts = !picture && !!prompt.starter
  const foot = picture ? 'linear-gradient(to top, rgb(0 0 0 / .88), rgb(0 0 0 / .66) 60%, transparent)' : `linear-gradient(to top, ${tintOf(kind)} 65%, transparent)`
  return (
    <div className={'relative w-full overflow-hidden text-left ' + (height ? '' : 'aspect-[4/3]')} style={height ? { height } : undefined}>
      {picture
        // "file" can be a bare name; the link is then the real thing.
        ? <div className={'h-full w-full transition-transform duration-200 motion-reduce:transform-none motion-reduce:transition-none ' + (playing ? 'scale-[1.03]' : '')} data-pl-thumb><MediaThumb file={mediaRef(picture.file, picture.url)} width={480} kind={picture.type} alt={(picture.type === 'video' ? 'Video' : 'Image') + ' made with this prompt'} className="h-full w-full" playing={playing} label={false} faces /></div>
        : facts ? <StarterFacts prompt={prompt} /> : <PromptWords prompt={prompt} />}
      {badge && <div className="absolute left-2 top-2">{badge}</div>}
      <div className={'pointer-events-none absolute inset-x-0 bottom-0 px-3 pb-2 pt-6 ' + (picture ? 'text-white' : 'text-ink')} style={{ background: foot }}>
        <div className="flex items-center gap-2"><Icon size={14} className="shrink-0" aria-hidden="true" /><span className="truncate text-body font-semibold">{prompt.title}</span></div>
        {about && !facts && (
          <div className={'grid transition-[grid-template-rows,opacity] duration-200 motion-reduce:transition-none ' + (playing ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')}>
            <p className="min-h-0 overflow-hidden text-caption line-clamp-2">{about}</p>
          </div>
        )}
      </div>
      {corner}
    </div>
  )
}

/** The prompt with its blanks marked. A blank shows what was typed, else its default, else its own name. */
export function PromptText({ text, values, className = '', ...rest }: { text: Words; values: Record<string, string>; className?: string } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={'rounded-[var(--radius-control)] border border-line bg-bg p-3 text-body leading-relaxed whitespace-pre-wrap break-words overflow-y-auto ' + className} tabIndex={0} aria-label="Prompt text" {...rest}>
      {textPieces(text, values).map((s, i) => s.name
        ? <mark key={i} title={s.name} className={'rounded px-0.5 ' + (s.filled ? 'bg-[color-mix(in_srgb,var(--color-accent)_18%,transparent)] text-ink' : s.auto ? 'bg-elevated text-ink' : 'bg-elevated text-accent font-medium')}>{s.text}</mark>
        : <React.Fragment key={i}>{s.text}</React.Fragment>)}
    </div>
  )
}

/** One box per blank. An empty box uses the default shown in it. */
export function BlankFields({ text, values, onChange, onEnter, autoFocus = false }: { text: Words; values: Record<string, string>; onChange: (name: string, value: string) => void; onEnter: () => void; autoFocus?: boolean }) {
  return (
    <div className="grid gap-x-4 gap-y-3 @lg:grid-cols-2">
      {blanksOf(text).map((b, i) => (
        <label key={b.name} className="grid min-w-0 content-start gap-2"><span className="text-caption text-dim">{b.name}</span>
          <input className="input w-full" value={own(values, b.name) || ''} placeholder={b.value || 'Type the ' + b.name} title={b.value || undefined} data-pl-var={b.name} autoFocus={autoFocus && i === 0}
            onChange={e => onChange(b.name, e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); onEnter() } }} /></label>
      ))}
    </div>
  )
}

/** The guides the starters' technique was learned from. */
export function GuidesLine({ guides }: { guides: readonly Guide[] }) {
  if (!guides.length) return null
  return (
    <p className="text-caption text-faint" data-pl-guides>Learned from these guides:{' '}
      {guides.map((g, i) => <React.Fragment key={g.url}>{i > 0 && ', '}<a className="underline underline-offset-2 hover:text-ink" href={g.url} target="_blank" rel="noreferrer">{g.by}, {g.title}</a></React.Fragment>)}
    </p>
  )
}

/** One line under a card's name. */
export function cardFacts(p: LibraryPrompt): string {
  if (p.starter) return KIND_LABEL[p.starter.kind] + ' · ' + (p.starter.preview ? p.starter.goodFor : p.starter.group)
  return [KIND_LABEL[kindOf(p.target)], p.model?.name, settingsLine(p.settings && { ...(p.settings.aspectRatio !== undefined ? { aspectRatio: p.settings.aspectRatio } : {}), ...(p.settings.duration !== undefined ? { duration: p.settings.duration } : {}) })].filter(Boolean).join(' · ')
}

export interface PickedPrompt {
  /** The words with every blank filled in. A blank with no default that was left empty stays in the text as it was. */
  text: string
  /** The model the prompt was saved with. A starter has the kind of model it is written for, with an empty id. */
  model?: { id: string; name: string }
  settings?: PromptSettings
  /** The library id, or "starter:<id>". */
  id: string
  kind: 'image' | 'video'
  negative?: string
}

const PAGE = 60
type KindChoice = 'all' | 'image' | 'video'
const KINDS: { value: KindChoice; label: string }[] = [{ value: 'image', label: 'Images' }, { value: 'video', label: 'Videos' }, { value: 'all', label: 'Both' }]

/**
 * The visual prompt list, over the page. onUse gets the filled-in prompt and the picker then calls onClose.
 * Nothing is generated: the page fills its own box and waits for the owner's click.
 */
export function PromptPicker({ kind, open, onClose, onUse }: { kind: 'image' | 'video'; open: boolean; onClose: () => void; onUse: (picked: PickedPrompt) => void }) {
  return (
    <Dialog open={open} onOpenChange={o => { if (!o) onClose() }}>
      {open && <PickerBody kind={kind} onClose={onClose} onUse={onUse} />}
    </Dialog>
  )
}

function PickerBody({ kind: startKind, onClose, onUse }: { kind: 'image' | 'video'; onClose: () => void; onUse: (picked: PickedPrompt) => void }) {
  const api = cc() as any
  const [mine, setMine] = useState<LibraryPrompt[] | null>(null)
  const [starters, setStarters] = useState<LibraryPrompt[]>([])
  const [guides, setGuides] = useState<Guide[]>([])
  const [runs, setRuns] = useState<Runs>({})
  const [err, setErr] = useState('')
  const [q, setQ] = useState('')
  const [kind, setKind] = useState<KindChoice>(startKind)
  const [limit, setLimit] = useState(PAGE)
  const [step, setStep] = useState<LibraryPrompt | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const search = useRef<HTMLInputElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const used = useRef(false)
  const [opener] = useState(() => document.activeElement as HTMLElement | null)
  const cameFrom = useRef('')

  useEffect(() => {
    let live = true
    void (async () => {
      if (!api.promptLib) { setErr('Restart LimeSauce once to load the prompt library.'); setMine([]); return }
      const [list, start] = await Promise.all([api.promptLib('list'), api.promptLib('starters')].map((p: Promise<any>) => p.catch((e: any) => ({ ok: false, error: e?.message || String(e) }))))
      if (!live) return
      if (list?.ok) setMine(list.prompts || [])
      else { setMine([]); setErr(list?.locked ? 'Locked. Unlock LimeSauce first.' : 'Your prompts did not load. ' + (list?.error || '')) }
      if (start?.ok) { setStarters((start.starters as Starter[]).map(starterPrompt)); setGuides(start.guides || []) }
      else if (list?.ok) setErr(start?.error || 'The ready made prompts did not load.')
      const pv = list?.ok ? await api.promptLib('previews').catch(() => null) : null
      if (live && pv?.ok) setRuns(pv.previews || {})
    })()
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => { setLimit(PAGE) }, [q, kind])

  const saved = useMemo(() => pickerList(mine || [], { q, kind }), [mine, q, kind])
  const ready = useMemo(() => pickerList(starters, { q, kind }), [starters, q, kind])

  const finish = (p: LibraryPrompt, filled: Record<string, string>) => {
    const v = currentVersion(p)
    if (!v || used.current) return
    used.current = true
    onUse({ text: fillVariables(v, filled), id: p.id, kind: kindOf(p.target) === 'video' ? 'video' : 'image', ...(p.model ? { model: p.model } : {}), ...(p.settings ? { settings: p.settings } : {}), ...(v.negative ? { negative: v.negative } : {}) })
    onClose()
  }
  const pick = (p: LibraryPrompt) => {
    if (!blanksOf(currentVersion(p)).length) return finish(p, {})
    cameFrom.current = p.id; setValues({}); setStep(p)
  }
  const back = useCallback(() => {
    setStep(null)
    requestAnimationFrame(() => { ([...(grid.current?.querySelectorAll<HTMLElement>('[data-pp-card]') || [])].find(c => c.dataset.ppCard === cameFrom.current) || search.current)?.focus() })
  }, [])

  const onGridKey = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    if (e.key === '/') { e.preventDefault(); search.current?.focus(); search.current?.select(); return }
    if (!e.key.startsWith('Arrow')) return
    const cards = [...(grid.current?.querySelectorAll<HTMLElement>('[data-pp-card]') || [])]
    const at = cards.indexOf(document.activeElement as HTMLElement)
    if (at < 0) return
    e.preventDefault()
    const to = gridMove(cards.map(c => { const r = c.getBoundingClientRect(); return { left: r.left, top: r.top } }), at, e.key)
    if (to >= 0) cards[to].focus()
    else if (e.key === 'ArrowUp') search.current?.focus()
  }

  const section = (title: string, list: LibraryPrompt[], note?: React.ReactNode) => list.length > 0 && (
    <section className="space-y-3" aria-label={title}>
      <div className="flex items-baseline gap-2"><h3 className="text-section font-semibold">{title}</h3><span className="text-caption text-faint tabular-nums">{list.length}</span></div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-3">
        {list.slice(0, limit).map(p => <PickerCard key={p.id} prompt={p} picture={cardPicture(p, own(runs, p.id))} onPick={() => pick(p)} />)}
      </div>
      {list.length > limit && <button className="btn btn-sm" onClick={() => setLimit(l => l + PAGE)}>Show more</button>}
      {note}
    </section>
  )

  const stepText = step ? currentVersion(step) : ''
  const left = step ? unfilled(stepText, values) : []
  return (
    <DialogContent className="flex h-[min(780px,calc(100vh-48px))] w-[min(1080px,calc(100vw-32px))] flex-col overflow-hidden p-0" data-prompt-picker
      onOpenAutoFocus={e => { e.preventDefault(); search.current?.focus() }}
      // After a prompt is used the page puts the cursor in its own box; otherwise it goes back to the button that opened this.
      onCloseAutoFocus={e => { e.preventDefault(); if (!used.current && opener?.isConnected) opener.focus() }}
      onEscapeKeyDown={e => { if (step) { e.preventDefault(); back() } else if (q) { e.preventDefault(); setQ(''); search.current?.focus() } }}>
      <header className="space-y-3 border-b border-line p-4 pr-14">
        <div>
          <DialogTitle>{step ? step.title : 'Prompts'}</DialogTitle>
          <DialogDescription>{step ? 'Fill in the blanks. An empty box uses the words shown in it.' : 'Pick one to fill in the prompt box. Nothing is made until you press Generate.'}</DialogDescription>
        </div>
        {!step && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[220px] flex-1">
              <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" aria-hidden="true" />
              <input ref={search} className="input w-full !pl-8 !pr-10" type="text" role="searchbox" value={q} placeholder="Search prompts" aria-label="Search prompts" autoComplete="off" spellCheck={false} data-pp-search
                onChange={e => setQ(e.target.value)}
                onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); grid.current?.querySelector<HTMLElement>('[data-pp-card]')?.focus() } }} />
              {q && <button className="absolute right-1 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded-full text-faint hover:text-ink" aria-label="Clear search" title="Clear" onClick={() => { setQ(''); search.current?.focus() }}><X size={14} aria-hidden="true" /></button>}
            </div>
            <Segmented label="Kind" value={kind} onValueChange={setKind} items={KINDS} />
          </div>
        )}
        {err && <p className="flex items-start gap-2 text-caption text-bad" role="alert"><AlertCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" /><span className="min-w-0 break-words">{err}</span></p>}
      </header>

      {step ? (
        <>
          <div className="@container min-h-0 flex-1 space-y-4 overflow-y-auto p-4" data-pp-blanks>
            <BlankFields text={stepText} values={values} autoFocus onChange={(n, v) => setValues(was => ({ ...was, [n]: v }))} onEnter={() => finish(step, values)} />
            <PromptText text={stepText} values={values} className="max-h-[46vh]" />
            <StarterNotes prompt={step} />
          </div>
          <footer className="flex flex-wrap items-center gap-2 border-t border-line p-4">
            <button className="btn btn-accent" onClick={() => finish(step, values)} data-pp-use>Use this prompt</button>
            <button className="btn" onClick={back}><ArrowLeft size={14} aria-hidden="true" /> Back</button>
            {left.length > 0 && <span className="text-caption text-dim">Still blank: {left.join(', ')}. {left.length === 1 ? 'It stays' : 'They stay'} in the text as written.</span>}
          </footer>
        </>
      ) : (
        <div ref={grid} className="min-h-0 flex-1 space-y-6 overflow-y-auto p-4" onKeyDown={onGridKey}>
          {mine === null && <p className="flex items-center gap-2 text-body text-dim" role="status"><Loader2 size={14} className="spin" aria-hidden="true" /> Loading your prompts</p>}
          {section('Your prompts', saved)}
          {mine !== null && !saved.length && !q && !err && <p className="text-body text-dim">{kind === 'all' ? 'You have no picture or video prompts saved yet.' : 'You have no ' + (kind === 'image' ? 'picture' : 'video') + ' prompts saved yet.'} Start from one below.</p>}
          {section('Ready made', ready, <GuidesLine guides={guides} />)}
          {mine !== null && !saved.length && !ready.length && !!q && (
            <div className="py-10 text-center"><p className="text-body text-dim">Nothing matches.</p><button className="btn btn-sm mt-3" onClick={() => { setQ(''); setKind('all'); search.current?.focus() }}>Clear search</button></div>
          )}
        </div>
      )}
    </DialogContent>
  )
}

function PickerCard({ prompt, picture, onPick }: { prompt: LibraryPrompt; picture: CardPicture | null; onPick: () => void }) {
  const [active, setActive] = useState(false)
  return (
    <button type="button" data-pp-card={prompt.id} onClick={onPick} aria-label={prompt.title + (prompt.favorite ? ', favourite' : '') + '. ' + cardFacts(prompt) + (picture ? '' : prompt.starter ? '. ' + prompt.starter.goodFor : '. No picture')}
      onMouseEnter={() => setActive(true)} onMouseLeave={() => setActive(false)} onFocus={() => setActive(true)} onBlur={() => setActive(false)}
      className="min-w-0 overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface transition-colors hover:border-[color-mix(in_srgb,var(--color-accent)_45%,var(--color-line))] focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)] focus-visible:outline-offset-2">
      <PromptCard prompt={prompt} picture={picture} playing={active} about={prompt.starter?.goodFor || cardFacts(prompt)}
        corner={prompt.favorite ? <span className="absolute right-2 top-2 grid h-6 w-6 place-items-center rounded-full bg-surface/85 text-accent"><Star size={12} fill="currentColor" aria-hidden="true" /></span> : undefined} />
    </button>
  )
}

/** What a starter is for, what it needs, a tip and the settings that suit it. Nothing for the owner's own prompts. */
export function StarterNotes({ prompt }: { prompt: LibraryPrompt }) {
  const s = prompt.starter
  if (!s) return null
  const rows: [string, string][] = [['Good for', s.goodFor], ['Needs', s.needs], ['Tip', s.tip], ['Settings to try', settingsLine(s.settings)], ['Model', s.model || ''], [s.kind === 'video' ? 'Clip made with' : 'Picture made with', s.preview ? s.previewModel || '' : '']]
  return (
    <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2 text-caption" data-pl-starter-notes>
      {rows.filter(r => r[1]).map(([k, v]) => <React.Fragment key={k}><dt className="text-faint">{k}</dt><dd className="text-dim break-words">{v}</dd></React.Fragment>)}
    </dl>
  )
}

export default PromptPicker
