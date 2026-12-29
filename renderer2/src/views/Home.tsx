// Home: the landing tab. One bar: Enter sends what you typed to the chat beside the page (it uses the model
// picked in the top bar), the wand improves what you typed, and a short lookup word offers the
// matching models in Library > Models. The prompt library lives in Tools.
import { AmikaStage, AmikaOffer, useAmika } from '../components/Amika'
import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Layers, Search, Wand2, BookMarked } from 'lucide-react'
import { cc, ModelCatalogEntry, ModelCatalogItem } from '../lib/api'
import { normalizeModel } from '../lib/normalizeModel'
import { HomeAccounts } from '../components/HomeAccounts'
import { HomeBento } from '../components/HomeBento'
import { useProfileName } from '../lib/profile'
import { NowStrip } from '../components/NowStrip'
import { LaunchHealth } from '../components/HealthChecklist'
import { SetupCard } from '../components/SetupCheck'
import { openChat, setupChat, useChatModel } from '../lib/chatModel'
import { barIntent, barPage, barPlace, pictureOf } from '../lib/homeBar'
import { openGetHelpers } from '../lib/helpers'
import { requestHandoff } from '../lib/handoff'
import { modelMatchesSearch } from '../lib/modelPresentation'
import { useViewVisible } from '../lib/visibility'
import { PromptEnhancer } from '../components/PromptEnhancer'

const ProjectsStrip = lazy(() => import('./Projects').then(m => ({ default: m.ProjectsStrip })))

const focus = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'

export function Home({ onOpenStudio, onOpenModels, onOpenMission, onOpenFleet, onOpenMemory, onOpenHiggsfield, onOpenNote, onOpenPlace }: {
  onOpenStudio: (modelId?: string) => void
  onOpenModels: () => void
  onOpenMission: () => void
  onOpenFleet: () => void
  onOpenNote: (path: string) => void
  onOpenMemory: () => void
  onOpenHiggsfield: () => void
  /** Opens a place by id or route ('clips', 'tools?tool=prompts', 'models?q=wan'). */
  onOpenPlace?: (rail: string, studioTab?: 'effects') => void
}) {
  const [query, setQuery] = useState('')
  const [enhance, setEnhance] = useState<{ text: string; n: number } | null>(null)
  const [catalog, setCatalog] = useState<ModelCatalogEntry[]>([])
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const items: ModelCatalogItem[] = await cc().modelsCatalog()
        if (alive) setCatalog((items || []).map(normalizeModel))
      } catch (e: any) { if (alive) setCatalogError(e?.message || String(e)) }
    })()
    return () => { alive = false }
  }, [])

  useEffect(() => { searchRef.current?.focus() }, [])
  // Home opens at its top: it used to come back scrolled a little, which cut the head off the character beside the bar.
  const visible = useViewVisible()
  const pageRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => { if (visible) pageRef.current?.scrollTo(0, 0) }, [visible])
  // Wand / Ctrl+E: enhance what is typed in the bar.
  const openEnhance = useCallback((text?: string) => {
    const t = (text ?? searchRef.current?.value ?? '').trim()
    if (!t) { searchRef.current?.focus(); return }
    setEnhance({ text: t, n: Date.now() })
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'e') return
      // Only while Home is the visible page (it stays mounted when hidden).
      if (!searchRef.current || searchRef.current.offsetParent === null) return
      e.preventDefault(); openEnhance()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openEnhance])

  // Lookup (short, noun-like) offers the matching models while typing; chat-like text waits for Enter.
  const intent = barIntent(query)
  const lookup = intent === 'lookup'
  const q = query.trim()
  // The count only. The models themselves are shown in Library > Models, which opens with this text searched.
  const matches = useMemo(() => (lookup && q ? catalog.filter(m => modelMatchesSearch(m, q)).length : 0), [lookup, q, catalog])
  const openModels = () => (onOpenPlace ? onOpenPlace('models?q=' + encodeURIComponent(q)) : onOpenModels())
  // A plain request opens its page, no chat model needed. The rest goes to the chat; with no model here that is said, and what was typed stays.
  const model = useChatModel(), noChat = model?.ready === false
  const [asked, setAsked] = useState('')
  const placeOf = (t: string) => (onOpenPlace ? barPlace(t, !noChat) || barPage(t) : null)
  const place = placeOf(q)
  const go = (typed: string) => {
    const to = placeOf(typed)
    if (to?.to === 'settings') { window.dispatchEvent(new CustomEvent('ls:open-settings')); setQuery('') }
    else if (to?.to === 'helpers') { openGetHelpers(); setQuery('') }
    else if (to) {
      // "a picture of a stone cottage": the words after "of" wait in the prompt box of the page.
      const made = to.to === 'higgsfield' ? pictureOf(typed) : null
      if (made) requestHandoff({ to: 'studio', text: made.text, settings: { kind: made.kind, setup: { kind: made.kind, model: '', prompt: made.text } } })
      onOpenPlace!(to.to); setQuery('')
    } else if (noChat) { setAsked(typed) } else { openChat(typed); setQuery('') }
  }
  const openLibrary = () => onOpenPlace?.('tools?tool=prompts')

  const name = useProfileName()
  const amika = useAmika()

  return (
    <div ref={pageRef} className="page">
      <div className="page-inner space-y-4" data-width="wide">
        {/* The headline, the bar and the accounts share the space beside Amika, so the latest thing made shows without scrolling. */}
        <div className="flex items-start gap-6" data-home-top>
          <div className="flex-1 min-w-0 space-y-3">
          <header>
            <h1 className="text-title font-semibold tracking-[-0.02em] text-ink"><span className="font-medium text-faint">{name ? `Hi, ${name}.` : 'Hi there.'}</span> What do you want to make?</h1>
          </header>

        {/* ---------- universal search: the first thing on Home ---------- */}
        <section aria-label="Universal search" className="relative z-10">
          <div className="relative">
            <Search size={20} className="absolute left-5 top-1/2 -translate-y-1/2 text-faint" aria-hidden="true" />
            <input
              ref={searchRef}
              type="search"
              role="searchbox"
              aria-label="Ask or search"
              placeholder={noChat ? 'Say what you want to make' : 'Ask anything, or say what you want to make'}
              value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => { const typed = e.currentTarget.value.trim(); if (e.key === 'Enter' && typed) { e.preventDefault(); go(typed) } else if (e.key === 'Escape') { setEnhance(null) } }}
              className="prompt-bar w-full h-12 pl-12 pr-32 rounded-full text-ink text-lead placeholder:text-faint"
            />
            <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-1">
              {query && (
                <button onClick={() => setQuery('')} aria-label="Clear search" title="Clear search" className={`w-8 h-8 rounded-lg grid place-items-center text-dim hover:text-ink ${focus}`}>
                  <ArrowLeft size={14} className="rotate-90" />
                </button>
              )}
              <button onClick={() => openEnhance()} aria-label="Enhance prompt (Ctrl+E)" title="Make your words better (Ctrl+E)" data-testid="wand"
                className={`w-8 h-8 rounded-lg grid place-items-center transition-colors ${query.trim() ? 'text-accent hover:bg-accent/10' : 'text-faint hover:text-dim'} ${focus}`}>
                <Wand2 size={16} />
              </button>
              <button onClick={openLibrary} aria-label="Open the prompt library in Tools" title="Prompt library" data-testid="library-toggle"
                className={`w-8 h-8 rounded-lg grid place-items-center transition-colors text-faint hover:text-dim ${focus}`}>
                <BookMarked size={16} />
              </button>
            </div>
          </div>
          {enhance && (
            <PromptEnhancer text={enhance.text} n={enhance.n} onClose={() => setEnhance(null)}
              onUse={(t) => { setQuery(t); searchRef.current?.focus() }}
              onOpenPlace={onOpenPlace ? (rail) => onOpenPlace(rail) : undefined} onAskChat={openChat} onOpenLibrary={onOpenPlace ? openLibrary : undefined} />
          )}
          {place ? <p className="mt-2 flex flex-wrap items-center gap-2 text-caption text-dim" data-testid="bar-place">Press Enter to open {place.label}.{!noChat && <button type="button" className={`min-h-6 underline underline-offset-2 hover:text-ink ${focus}`} onClick={() => { openChat(q); setQuery('') }}>Ask the chat instead</button>}</p>
            : noChat && asked && asked === q ? <div className="mt-2 flex flex-wrap items-center gap-3 text-body text-dim" role="status" data-testid="bar-no-chat">The chat is not set up yet.<button type="button" className={`btn btn-sm btn-accent ${focus}`} onClick={setupChat}>Set up chat</button></div>
            : intent === 'chat' && <p className="text-caption text-faint mt-2" data-testid="bar-hint">{noChat ? 'Try: make a lyric video.' : 'Press Enter to ask.'}</p>}
          {/* ---------- model lookup: one line that hands off to Library > Models with the text searched ---------- */}
          {lookup && q && !place && (
            <div className="mt-2 flex items-center gap-2 flex-wrap text-caption text-dim" data-home-model-search>
              <Layers size={14} className="text-faint" aria-hidden="true" />
              <span className="min-w-0">{catalogError ? 'You can look in Models.' : matches ? `${matches} of your models ${matches === 1 ? 'fits' : 'fit'} "${q}".` : `No model fits "${q}".`}</span>
              <button onClick={openModels} className={`btn btn-sm ${focus}`}>{matches ? 'Show in Models' : 'Open Models'}</button>
            </div>
          )}
          {catalogError && <p className="text-caption text-bad mt-2">Your models did not load: {catalogError}</p>}
        </section>

        <HomeAccounts onOpenPlace={onOpenPlace ? (place) => onOpenPlace(place) : undefined} />
          </div>
          {amika?.ready ? <AmikaStage status={amika} className="hidden md:block w-[250px] h-[270px] shrink-0 -mt-4 -mb-2 z-20" /> : amika?.needsLibs ? <p className="hidden md:block max-w-[250px] self-end text-caption text-faint" data-amika-repair>{amika.error ? `Amika could not get ready: ${amika.error}` : 'Getting Amika ready...'}</p> : null}
        </div>

        {/* ---------- first run: what this PC still needs. With nothing made yet the start tiles come first (order-first in HomeBento) ---------- */}
        <div className="flex flex-col gap-4 empty:hidden">
        <SetupCard />

        {/* ---------- bento: hero, numbers, charts, schedule, shortcuts (real data only) ---------- */}
        {onOpenPlace && <HomeBento onOpenPlace={(place) => onOpenPlace(place)} />}
        </div>

        {/* ---------- Now: the next thing to do, suggestions, goals and journal ---------- */}
        <NowStrip onOpenPlace={onOpenPlace ? (rail) => onOpenPlace(rail) : undefined} onOpenNote={onOpenNote} />
        <LaunchHealth onOpenPage={onOpenPlace ? (rail) => onOpenPlace(rail) : undefined} />
        <Suspense fallback={null}><ProjectsStrip onOpenProject={(id) => onOpenPlace?.(id ? 'project:' + id : 'projects')} onNavigate={onOpenPlace ? (rail) => onOpenPlace(rail) : undefined} /></Suspense>
        {amika && !amika.ready && !amika.needsLibs && <AmikaOffer status={amika} />}
      </div>
    </div>
  )
}
