// The Figgsfield destination (a primary rail tab): the picture and video page on local ComfyUI,
// with Text to video, Effects, Describe and History one click away.
import React, { Suspense, lazy, useEffect, useState } from 'react'
import { ListChecks, Wand2, ScanText, Sparkles, Clapperboard } from 'lucide-react'
const FreeVideo = lazy(() => import('./FreeVideo').then(m => ({ default: m.FreeVideo })))
import { FiggsfieldPage } from '../figgsfield/ui/StudioPage'
import './CreativeStudio.css'
import { StudioJobs, runHistoryImportOnce } from './StudioJobs'
import { StudioEffects, SaveAsPresetButton } from './StudioEffects'
import { OpenLocalApp } from '../components/OpenLocalApp'
import { Describe } from './ShotLibrary'
import { KitPicker } from '../components/KitPicker'
import { HardwareBars } from "../components/HardwareBars"
import { WorkingDot, useWorkingTabs } from '../components/WorkingDot'
import { PaneVisible } from '../lib/visibility'
import { kitsApi, known, motionLine, withMotion, type Kit } from '../lib/kits'
import { setReferenceEverywhere, useVideoWords } from '../figgsfield/core/choices'
import { getRemixPin, setRemixPin, pinLine, REMIX_PIN_EVENT, type RemixPin } from '../lib/remix'

/** A Library remix's kept seed and engine values, shown until Clear. */
function RemixPinChip() {
  const [pin, setPin] = useState<RemixPin | null>(getRemixPin())
  useEffect(() => { const h = () => setPin(getRemixPin()); window.addEventListener(REMIX_PIN_EVENT, h); return () => window.removeEventListener(REMIX_PIN_EVENT, h) }, [])
  if (!pin) return null
  return (
    <span className="inline-flex items-center gap-2 rounded-lg border border-line bg-elevated px-2 py-0.5 text-caption text-dim" data-remix-pin title={pin.modelId ? 'Used when this model runs. Pick another model and they are not used.' : 'Used with whichever model you pick.'}>
      Kept for the next runs: {pinLine(pin)}{pin.label ? ` (${pin.label})` : ''}
      <button className="min-h-6 underline text-faint hover:text-ink" onClick={() => setRemixPin(null)} data-remix-clear>Clear</button>
    </span>
  )
}

/** The movement line that was put in the video prompt. The prompt is kept when LimeSauce closes, so this is too. */
const MOVES_KEY = 'openhiggsfield.videoPrompt.moves'
const savedMoves = () => { try { return localStorage.getItem(MOVES_KEY) || '' } catch { return '' } }
const saveMoves = (line: string) => { try { localStorage.setItem(MOVES_KEY, line) } catch { /* storage is full or off */ } }

export type StudioTab = 'create' | 'effects' | 'shots' | 'textvideo' | 'jobs'

// What remains inside the studio section after the shell took over navigation:
// in-view disclosures (inline), not a second tab tree. The old Assets/Models/
// Files/Notes/Jobs tabs are gone as views — their deep links resolve through
// the route registry to their real destinations (Library Outputs/Models/
// Knowledge, Control Activity).
type Disclosure = 'textvideo' | 'effects' | 'shots' | 'jobs'
const DISCLOSURES: { id: Disclosure; label: string; icon: React.ReactNode }[] = [
  { id: 'textvideo', label: 'Text to video', icon: <Clapperboard size={14} /> },
  { id: 'effects', label: 'Effects', icon: <Wand2 size={14} /> },
  { id: 'shots', label: 'Describe', icon: <ScanText size={14} /> },
  { id: 'jobs', label: 'History', icon: <ListChecks size={14} /> },
]

export function CreativeStudio({ initialModelId, initialTab, openSignal }: { initialModelId?: string; initialTab?: StudioTab; openSignal?: number }) {
  const working = useWorkingTabs()
  const [createModelId, setCreateModelId] = useState<string | undefined>(initialModelId)
  /* The Create canvas stays mounted for the whole session: in-flight runs and
     the composer draft survive every trip away (the shell keeps the pane hidden,
     and the canvas itself is never unmounted here). */
  // Clicking Figgsfield lands on the studio composer (prompt + model picker + content
  // library) exactly like the original app. Templates/Shots/Effects stay one click away
  // via the disclosure buttons; a deep link may still name a model or a disclosure.
  const [disclosure, setDisclosure] = useState<Disclosure | null>(initialTab && initialTab !== 'create' ? initialTab : null)
  // Every explicit Figgsfield open lands on the composer (prompt + model picker + content
  // library), exactly like the original app. The canvas is kept mounted for the whole
  // session, so without this the last disclosure (e.g. the templates gallery) sticks
  // across rail clicks. Declared first so deep links that name a model or a tab still win.
  useEffect(() => { if (openSignal) setDisclosure(null) }, [openSignal])
  useEffect(() => { if (initialModelId) { setCreateModelId(initialModelId); setDisclosure(null) } }, [initialModelId])
  useEffect(() => { if (initialTab && initialTab !== 'create') setDisclosure(initialTab) }, [initialTab, openSignal])
  /* Effects stays mounted once it was opened: the chat can bring the grid to the front by itself, and a half filled
     form (words, photos, title) must still be there after that. */
  const [effectsOpened, setEffectsOpened] = useState(false)
  useEffect(() => { if (disclosure === 'effects') setEffectsOpened(true) }, [disclosure])
  /* Kick the one-time history import as soon as the studio opens, not only
     when the Jobs tab is visited. */
  useEffect(() => { void runHistoryImportOnce() }, [])

  /* A kit opens its LoRA (or model) and puts its first face in as the reference picture for image and video.
     How their videos move goes in the video prompt as its own line, where it can be read and changed. Never in the picture prompt. */
  const [kitNote, setKitNote] = useState('')
  const [moves, setMoves] = useState(savedMoves)
  const movesIn = useVideoWords(s => !!moves && s.text.includes(moves))
  const applyKit = async (k: Kit | null) => {
    const line = motionLine(k?.motionNote), video = useVideoWords.getState()
    video.write(withMotion(video.text, line, moves)); setMoves(line); saveMoves(line)
    if (!k) { setKitNote(''); return }
    const model = known(k.defaults.studioLora) || known(k.defaults.studioModel)
    if (model) setCreateModelId(model)
    const face = k.files.faces[0]
    if (face) {
      const r = await kitsApi.image(k.id, face)
      if (r.ok && r.url) setReferenceEverywhere(r.url)
    }
    setKitNote([face ? 'their face is added' : 'no face saved yet', model ? `model ${model}` : 'no model saved'].join(', '))
  }

  return (
    <div className="h-full flex flex-col min-h-0">
      <div className="shrink-0 flex flex-wrap items-center gap-2 px-4 sm:px-6 pb-3">
        <div className="subnav-track" role="group" aria-label="Figgsfield sections">
        <button data-disclosure="studio" aria-pressed={disclosure === null} onClick={() => setDisclosure(null)} className="subnav-pill gap-2">
          <Sparkles size={14} aria-hidden="true" />Studio<WorkingDot on={working.has('studio:studio')} />
        </button>
        {DISCLOSURES.map(d => (
          <button
            key={d.id}
            data-disclosure={d.id}
            aria-pressed={disclosure === d.id}
            onClick={() => setDisclosure(d.id)}
            className="subnav-pill gap-2"
          >
            {d.icon}{d.label}<WorkingDot on={working.has('studio:' + d.id)} />
          </button>
        ))}
        </div>
        <RemixPinChip />
        <div className="flex-1" />
        {disclosure === null && <KitPicker page="studio" onPick={applyKit} />}
        {disclosure === null && kitNote && <span className="text-caption text-faint" data-kit-note>{kitNote}{movesIn ? ', how they move is in the video prompt' : ''}</span>}
        {disclosure === null && <div><SaveAsPresetButton /></div>}
        {disclosure === null && <div><HardwareBars /></div>}
        {/* Advanced: the node editor this page drives. It was a tool card; this is its one home now. The easy video page stays free of it. */}
        {disclosure !== 'textvideo' && <OpenLocalApp id="comfy" label="ComfyUI" title="Advanced: open the ComfyUI node editor that runs behind this page" />}
        <span className="text-caption text-faint">Runs on this PC, no credits</span>
      </div>
      <div className="flex-1 min-h-0 relative">
        <div className="absolute inset-0" style={{ display: disclosure ? 'none' : 'block' }} aria-hidden={!!disclosure}>
          <div className="fg-host"><PaneVisible value={!disclosure}><FiggsfieldPage openModel={createModelId} /></PaneVisible></div>
        </div>
        {/* Studio templates live in Effects (the same presets, with previews); task templates live on Create. */}
        {disclosure === 'textvideo' && <div className="h-full overflow-y-auto relative z-10" data-studio-textvideo><Suspense fallback={<div className="p-6 text-body text-faint">Loading text to video</div>}><FreeVideo /></Suspense></div>}
        {(effectsOpened || disclosure === 'effects') && <div className="h-full overflow-y-auto relative z-10" style={{ display: disclosure === 'effects' ? undefined : 'none' }}><PaneVisible value={disclosure === 'effects'}><StudioEffects /></PaneVisible></div>}
        {disclosure === 'shots' && <div className="h-full overflow-y-auto relative z-10"><Describe onUsePrompt={() => setDisclosure(null)} /></div>}
        {disclosure === 'jobs' && <div className="h-full overflow-y-auto relative z-10"><StudioJobs /></div>}
      </div>
    </div>
  )
}
