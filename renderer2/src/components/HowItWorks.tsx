// The pictures that explain Projects and People: choice cards, the three step strip, the person card and
// "Show me an example". The words are in lib/howItWorks.ts. Every example is marked Example and saves nothing.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, BookOpen, Briefcase, Check, ChevronRight, Disc3, Film, Images, Lightbulb, Mic, Music, Pencil, Scissors, Send, Tv, UserRound, type LucideIcon } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '../design/ui/dialog'
import { PageHeader, Pill } from './ui'
import { MediaThumb } from './MediaThumb'
import { cc } from '../lib/api'
import { api as lyricApi } from '../lib/lyricApi'
import { kindWord } from '../lib/kits'
import { EXAMPLE_PERSON, EXAMPLE_PROJECT, PERSON_CAN, PROJECT_STRIP, pickPictures, type ExampleId } from '../lib/howItWorks'

type Pictures = Partial<Record<ExampleId, string>>
let kept: Pictures | null = null
/** Real pictures and clips that ship with LimeSauce, from the same two lists the prompt library and the lyric looks read. */
export function useExamplePictures(on = true): Pictures {
  const [pics, setPics] = useState<Pictures>(kept || {})
  useEffect(() => {
    if (!on || kept) return
    let live = true
    void Promise.all([Promise.resolve(cc()?.promptLib?.('starters' as 'list')).catch(() => null), Promise.resolve(lyricApi('status')).catch(() => null)]).then(([s, l]) => {
      const got = pickPictures(s?.starters, l?.templates)
      if (s?.ok && l?.ok) kept = got
      if (live) setPics(got)
    })
    return () => { live = false }
  }, [on])
  return pics
}

/** One strong colour and one icon for each kind of project and person. */
const LOOKS: Record<string, [LucideIcon, string]> = {
  song: [Music, '#7c3aed'], album: [Disc3, '#c2410c'], clips: [Scissors, '#0369a1'], client: [Briefcase, '#0f766e'], idea: [Lightbulb, '#a16207'],
  artist: [Mic, '#be185d'], person: [UserRound, '#7c3aed'], account: [Tv, '#b91c1c'], name: [Pencil, '#7c3aed'], share: [Send, '#15803d'],
}
export const lookOf = (id: string): [LucideIcon, string] => LOOKS[id] || [Film, '#475569']
export function ColorTile({ id, size = 24, className = '', children }: { id: string; size?: number; className?: string; children?: ReactNode }) {
  const [I, color] = lookOf(id)
  return <div className={`grid place-items-center text-white ${className}`} style={{ background: `linear-gradient(135deg, ${color}, color-mix(in srgb, ${color} 60%, #000))` }} data-color-tile={id} aria-hidden="true">{children || <I size={size} />}</div>
}
/** A shipped picture, or the coloured tile when it is not there. */
function Picture({ file, id, className = '', playing, faces }: { file?: string; id: string; className?: string; playing?: boolean; faces?: boolean }) {
  return file ? <MediaThumb file={file} alt="" label={false} playing={playing} faces={faces} width={320} className={className} /> : <ColorTile id={id} className={className} size={32} />
}

/** "What are you making?" One picture for each kind. Pressing one picks it. */
export function ChoiceCards({ choices, onPick }: { choices: [id: string, label: string][]; onPick: (id: string) => void }) {
  const pics = useExamplePictures()
  const [over, setOver] = useState('')
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-5" role="group" aria-label="What are you making?" data-choices>
        {choices.map(([id, label]) => { const [I, color] = lookOf(id); return (
          <button key={id} type="button" className="card group overflow-hidden text-left active:scale-[0.98]" onClick={() => onPick(id)} data-choice={id}
            onMouseEnter={() => setOver(id)} onMouseLeave={() => setOver('')} onFocus={() => setOver(id)} onBlur={() => setOver('')}>
            <Picture file={pics[id as ExampleId]} id={id} className="aspect-[4/3] w-full" playing={over === id} faces />
            <span className="flex items-center gap-2 p-3 text-section font-semibold">
              <span className="grid h-6 w-6 shrink-0 place-items-center rounded-lg text-white" style={{ background: color }}><I size={14} aria-hidden="true" /></span>{label}
            </span>
          </button>) })}
      </div>
      {Object.keys(pics).length > 0 && <p className="text-caption text-faint">Example pictures, made with LimeSauce.</p>}
    </div>
  )
}

/** Three small pictures side by side, like cards in a hand. */
function Fan({ files, className = '' }: { files: [string | undefined, string][]; className?: string }) {
  return <div className={`flex justify-center ${className}`} aria-hidden="true">
    {files.map(([f, id], i) => <Picture key={i} file={f} id={id} className={`aspect-[3/4] h-full rounded-lg border border-line ${['-rotate-6', 'z-10 -mx-2', 'rotate-6'][i] || ''}`} />)}
  </div>
}

/** Name it, LimeSauce makes it, you check it. */
export function ThreeSteps() {
  const pics = useExamplePictures()
  const art = [
    <ColorTile key="n" id="name" className="h-16 w-16 rounded-xl" />,
    <Fan key="m" className="h-16 w-32" files={[[pics.album, 'album'], [pics.idea, 'idea'], [pics.seventies, 'song']]} />,
    <ColorTile key="s" id="share" className="h-16 w-16 rounded-xl" />,
  ]
  return (
    <ol className="grid items-center gap-3 md:grid-cols-[1fr_auto_1.4fr_auto_1fr]" aria-label="How it works" data-three-steps>
      {PROJECT_STRIP.map((say, i) => [
        i > 0 && <li key={'to' + i} className="hidden text-faint md:block" aria-hidden="true"><ChevronRight size={20} /></li>,
        <li key={say} className="flex items-center gap-3"><span className="shrink-0">{art[i]}</span><span className="text-body font-medium"><span className="text-faint">{i + 1}. </span>{say}</span></li>,
      ])}
    </ol>
  )
}

/** "Mango Moon" -> MM: what a card shows until there is a photo. */
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map(w => [...w][0] || '').join('').toUpperCase()

/** A person as a trading card. Their own colours make the frame. */
export function PersonCard({ name, kind, picture, colors = [], voice, about, example, footer }: {
  name: string; kind: string; picture?: ReactNode; colors?: string[]; voice?: string; about?: string; example?: boolean; footer?: ReactNode
}) {
  const [I, color] = lookOf(kind)
  const a = colors[0] || color, b = colors[1] || a
  return (
    <div className="flex h-full flex-col rounded-2xl p-2" style={{ background: `linear-gradient(150deg, ${a}, ${b})` }} data-person-card={example ? 'example' : 'real'}>
      <div className="relative aspect-[4/3] shrink-0 overflow-hidden rounded-xl">
        {picture || <ColorTile id={kind} size={40} className="h-full w-full">{initials(name) && <span className="text-display font-semibold">{initials(name)}</span>}</ColorTile>}
        {example && <span className="absolute left-2 top-2 rounded bg-surface px-2 py-0.5 text-micro font-semibold text-ink">Example</span>}
      </div>
      <div className="mt-2 flex-1 space-y-2 rounded-xl bg-surface p-3">
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-heading font-semibold text-ink" title={name}>{name}</span>
          <span className="flex shrink-0 items-center gap-1 text-caption text-dim"><I size={12} aria-hidden="true" />{kindWord(kind)}</span>
        </div>
        {colors.length > 0 && <div className="flex gap-1" role="img" aria-label="Their colours">{colors.slice(0, 6).map((c, i) => <span key={c + i} className="h-4 w-4 rounded-full border border-line" style={{ background: c }} />)}</div>}
        {voice && <p className="flex items-start gap-2 text-caption text-dim"><Mic size={12} className="mt-0.5 shrink-0" aria-hidden="true" /><span className="line-clamp-1"><span className="sr-only">Voice: </span>{voice}</span></p>}
        {about && <p className="flex items-start gap-2 text-caption text-dim"><BookOpen size={12} className="mt-0.5 shrink-0" aria-hidden="true" /><span className="line-clamp-2"><span className="sr-only">About: </span>{about}</span></p>}
        {footer}
      </div>
    </div>
  )
}
export function ExamplePerson() {
  const { person } = useExamplePictures()
  const p = EXAMPLE_PERSON
  return <PersonCard example name={p.name} kind={p.kind} colors={p.colors} voice={p.voice} about={p.about} picture={person && <MediaThumb file={person} alt="A made-up singer" label={false} faces width={480} className="h-full w-full" />} />
}
const CAN_ICONS: Record<string, LucideIcon> = { face: Images, voice: Mic, story: Pencil }
export function PersonCan() {
  return <div className="space-y-2" data-person-can><h3 className="text-body font-semibold text-dim">Then you can</h3>
    <ul className="space-y-3">{PERSON_CAN.map(c => { const I = CAN_ICONS[c.id]; return <li key={c.id} className="flex items-center gap-3 text-body font-medium"><span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-accent/15 text-accent"><I size={16} aria-hidden="true" /></span>{c.say}</li> })}</ul>
  </div>
}

function ExampleProject() {
  const pics = useExamplePictures()
  const steps: [string, string, ReactNode][] = [
    ['Start', 'Name it and pick your song.', <Picture key="a" file={pics.song} id="song" className="h-40 w-full rounded-xl" />],
    ['Make', 'Videos and pictures show up here.', <Fan key="b" className="h-40 items-center py-2" files={[[pics.album, 'album'], [pics.song, 'song'], [pics.seventies, 'clips']]} />],
    ['Share', 'Nothing goes out until you say OK.', <div key="c" className="relative h-40"><Picture file={pics.song} id="share" className="h-full w-full rounded-xl" /><span className="absolute bottom-2 right-2 grid h-10 w-10 place-items-center rounded-full bg-ok text-surface"><Check size={24} aria-hidden="true" /></span></div>],
  ]
  return <ol className="grid gap-4 sm:grid-cols-3">{steps.map(([name, say, art], i) => <li key={name} className="space-y-2">{art}<p className="text-section font-semibold">{i + 1}. {name}</p><p className="text-body text-dim">{say}</p></li>)}</ol>
}

/** A card that could not be read: why, a way back, and another try. */
export function LoadFailed({ title, back, why, onBack, onRetry }: { title: string; back: string; why: string; onBack: () => void; onRetry: () => unknown }) {
  return <div className="page"><div className="page-inner space-y-6" data-width="wide" data-load-failed>
    <button type="button" className="btn btn-ghost btn-sm mb-2" onClick={onBack}><ArrowLeft size={14} aria-hidden="true" /> {back}</button>
    <PageHeader title={title} />
    <div className="flex flex-wrap items-center gap-3"><p className="text-body text-dim" role="alert">{why}</p><button type="button" className="btn" onClick={() => void onRetry()}>Try again</button></div>
  </div></div>
}

/** The one button that shows more. It opens pictures, and "Make" there opens the real form. */
export function ShowExample({ of, onStart }: { of: 'project' | 'person'; onStart: () => void }) {
  const [open, setOpen] = useState(false)
  const next = useRef(false)
  const project = of === 'project'
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {/* The dialog gives the focus back to its trigger when it closes; only then the form opens. */}
      <DialogTrigger asChild><button type="button" className="btn btn-ghost" data-show-example={of}><Images size={14} aria-hidden="true" /> Show me an example</button></DialogTrigger>
      <DialogContent className={`flex max-h-[88vh] flex-col gap-4 overflow-y-auto ${project ? 'w-[min(760px,calc(100vw-32px))]' : 'w-[min(600px,calc(100vw-32px))]'}`}
        onCloseAutoFocus={() => { if (next.current) { next.current = false; setTimeout(onStart) } }}>
        <div className="flex flex-wrap items-center gap-2 pr-10"><DialogTitle className="!pr-0">{project ? EXAMPLE_PROJECT : EXAMPLE_PERSON.name}</DialogTitle><Pill tone="info">Example</Pill></div>
        <DialogDescription className="!mt-0">{project ? 'A made-up song, from start to finish.' : 'A made-up singer. This is not saved.'}</DialogDescription>
        {project ? <ExampleProject /> : <div className="grid items-center gap-6 sm:grid-cols-[240px_1fr]"><ExamplePerson /><PersonCan /></div>}
        <div className="flex justify-end"><button type="button" className="btn btn-accent" onClick={() => { next.current = true; setOpen(false) }}>{project ? 'Make my own' : 'Save my own'}</button></div>
      </DialogContent>
    </Dialog>
  )
}
