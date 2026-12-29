// Tools: a destination of its own. The first page has one box that takes a
// file or a link and offers the tools for it, then a card per tool. An open tool fills the page;
// the pills above it (App.tsx) go straight to the next tool. The built-in tools live here, the rest
// are the tool cards the main process lists (local-tools.cjs + config/local-apps.json).
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Download, FileText, Image as ImageIcon, Shrink, BookMarked, CalendarClock, FolderOpen, Upload, Wrench, X, RectangleHorizontal, type LucideIcon } from 'lucide-react'
import { Downloader } from '../components/Downloader'
import { GifMaker } from '../components/GifMaker'
import { FileShrinker } from '../components/FileShrinker'
import { ThumbnailMaker } from '../components/ThumbnailMaker'
import { PromptLibrary } from '../components/PromptLibrary'
import { PromptEnhancer } from '../components/PromptEnhancer'
import { ToolPanel } from '../components/LocalTools'
import { ViewStatus } from '../components/ErrorBoundary'
import { TaskCard } from '../components/TaskNavigation'
import { MediaThumb } from '../components/MediaThumb'
import { cc } from '../lib/api'
import { sendFileTo } from '../lib/sendFile'
import { sendMedia } from '../lib/sendTo'
import { webLink } from '../lib/webLink'
import { isQuickTool, pickTool, startActions, toolPlaces, toolRoute, type QuickToolId, type StartAction, type ToolCard } from '../lib/tools'

const ICONS: Record<string, LucideIcon> = { post: CalendarClock, downloader: Download, gif: ImageIcon, shrink: Shrink, thumbnail: RectangleHorizontal, prompts: BookMarked, scrapling: FileText }
type Navigate = ((id: string) => void) | undefined
/** The one prompt library. Enhance opens the same enhancer the Home wand uses, right above the list;
 *  Send to fills in the target page and opens it. */
function PromptsTool({ onNavigate }: { onNavigate: Navigate }) {
  const [enhance, setEnhance] = useState<{ text: string; n: number } | null>(null)
  const [reload, setReload] = useState(0)
  const [note, setNote] = useState('')
  return (
    <div className="space-y-3" data-prompts-tool>
      {enhance && <PromptEnhancer text={enhance.text} n={enhance.n} onClose={() => setEnhance(null)} useLabel="Copy and close"
        onUse={(text) => { void navigator.clipboard?.writeText(text).then(() => setNote('Copied the improved prompt.')).catch(() => setNote('Could not copy. Use Copy in the panel.')) }}
        onSaved={() => setReload(n => n + 1)} onOpenPlace={onNavigate} />}
      {note && <p className="text-caption text-dim" role="status">{note}</p>}
      <PromptLibrary reloadKey={reload} onOpenPlace={onNavigate} onEnhance={(text) => { setNote(''); setEnhance({ text, n: Date.now() }) }} />
    </div>
  )
}
const QUICK_VIEWS: Record<QuickToolId, (onNavigate: Navigate) => React.ReactElement> = {
  downloader: () => <Downloader />,
  gif: () => <GifMaker />,
  shrink: () => <FileShrinker />,
  thumbnail: () => <ThumbnailMaker />,
  prompts: (onNavigate) => <PromptsTool onNavigate={onNavigate} />,
}

/** Drop a file or paste a link, then pick what to do with it. The tool opens with it filled in; its own button starts the work. */
function StartBox({ cards, onNavigate, dropped, over }: { cards: ToolCard[]; onNavigate: Navigate; dropped: { file: string; count: number; n: number } | null; over: boolean }) {
  const [text, setText] = useState('')
  useEffect(() => { if (dropped) setText(dropped.file) }, [dropped])
  const boxRef = useRef<HTMLInputElement>(null)
  const input = text.trim()
  const link = webLink(input)
  const actions = useMemo(() => startActions(input, cards), [input, cards])
  const [error, setError] = useState('')
  useEffect(() => setError(''), [input])
  const go = async (a: StartAction) => {
    if (a.id === 'downloader' || a.id === 'scrapling') { sendFileTo(a.id, link || input); setText(''); onNavigate?.(toolRoute(a.id)); return }
    const r = await sendMedia(a.id, { file: input })
    if (r.ok) setText(''); else setError(r.note)
  }
  const choose = async () => { const r = await cc().mediaPick?.('any'); if (r?.ok && r.paths?.[0]) setText(r.paths[0]) }
  return (
    <section aria-label="Start with a file or a link" data-tools-start
      className={'card p-4 border transition-colors ' + (over ? 'border-accent bg-accent/5' : 'border-line')}>
      <div className="flex flex-wrap items-center gap-3">
        <span className="icon-chip shrink-0" aria-hidden="true"><Upload size={16} /></span>
        <input ref={boxRef} className="input h-10 min-w-[220px] flex-1 text-lead" value={text} onChange={e => setText(e.target.value)} aria-label="A file or a link"
          onKeyDown={e => { if (e.key === 'Enter' && actions[0]) void go(actions[0]) }} placeholder="Drop a file or paste a link. I will show what I can do with it." />
        {input ? <button type="button" className="btn btn-ghost btn-lg" onClick={() => { setText(''); boxRef.current?.focus() }}><X size={14} aria-hidden="true" /> Clear</button>
          : <button type="button" className="btn btn-lg" onClick={() => { void choose() }}><FolderOpen size={14} aria-hidden="true" /> Choose a file</button>}
      </div>
      {dropped && dropped.count > 1 && input === dropped.file && <p className="mt-3 text-body text-dim" role="status" data-start-many>You dropped {dropped.count} files. This is the first one. Got many? Drop them on File shrinker.</p>}
      {input && (actions.length ? (
        <div className="mt-4 flex flex-wrap items-center gap-2" data-start-actions>
          {!link && <MediaThumb file={input} alt="" width={160} label={false} className="mr-1 h-12 w-20 shrink-0 rounded-lg" />}
          <span className="mr-1 text-body text-dim">What do you want to do?</span>
          <button type="button" data-start={actions[0].id} className="btn btn-accent" onClick={() => void go(actions[0])}>{actions[0].label}</button>
          {actions.slice(1).map(a => <button key={a.id} type="button" data-start={a.id} className="btn" onClick={() => void go(a)}>{a.label}</button>)}
          {error && <p className="w-full text-body text-bad" role="alert">{error}</p>}
        </div>
      ) : <p className="mt-3 text-body text-dim" role="status">I cannot open that. Try a link, a video, a picture or a song.</p>)}
    </section>
  )
}

export function Tools({ tool, onCorrect, onNavigate }: { tool?: string; onCorrect?: (id: string | null) => void; onNavigate?: (id: string) => void }) {
  // null = still loading. The quick tools never wait for this list.
  const [cards, setCards] = useState<ToolCard[] | null>(null)
  const [listError, setListError] = useState('')
  const load = () => {
    setListError('')
    const list = (window as any).cc?.toolsList
    if (!list) { setCards([]); return }
    list('tools').then((l: ToolCard[]) => setCards(Array.isArray(l) ? l : [])).catch((e: any) => { setCards([]); setListError(e?.message || String(e)) })
  }
  useEffect(load, [])

  // The whole list page takes a dropped file, not only the box at the top.
  const [over, setOver] = useState(false)
  const [dropped, setDropped] = useState<{ file: string; count: number; n: number } | null>(null)
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault(); setOver(false)
    const files = Array.from(e.dataTransfer.files || []).map(x => cc().pathForFile?.(x) || '').filter(Boolean)
    if (files.length) setDropped({ file: files[0], count: files.length, n: Date.now() })
  }

  // The link says which tool is open; without one the page lists them all.
  const current = pickTool(tool, cards)

  // A link to a tool that does not exist (or typed in another case) shows the list, or the right spelling;
  // the address is corrected in place so it names what is on screen.
  useEffect(() => {
    if (!tool || tool === current) return
    if (cards === null) return
    onCorrect?.(current)
  }, [tool, current, cards, onCorrect])

  // Tools stay mounted once opened, so a running download, GIF or shrink keeps going while you look at another tool.
  const [opened, setOpened] = useState<string[]>([])
  useEffect(() => { if (current) setOpened(o => (o.includes(current) ? o : [...o, current])) }, [current])

  const places = useMemo(() => toolPlaces(cards || []), [cards])
  const cardById = useMemo(() => new Map((cards || []).map(c => [c.id, c] as const)), [cards])

  return (
    <section className="page" aria-labelledby="tools-title">
      <div className="page-inner" data-width="wide" data-tools-page>
        <div style={{ display: current ? 'none' : undefined }} data-tools-list
          onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }}
          onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false) }}
          onDrop={onDrop}>
          <header className="mb-4">
            <h1 id="tools-title" className="page-title">Tools</h1>
            <p className="page-sub text-dim mt-2">Small helpers for your files and links.</p>
          </header>
          <StartBox cards={cards || []} onNavigate={onNavigate} dropped={dropped} over={over} />
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {places.map((p, i) => <TaskCard key={p.id} data-tool={p.id} n={i} icon={ICONS[p.id] || Wrench} label={p.label} hint={p.hint} onClick={() => onNavigate?.(p.to)} />)}
          </div>
          {cards === null && <p className="mt-4 text-caption text-faint" role="status">Looking for more tools</p>}
          {listError && <ViewStatus kind="error" message={'Some tools did not load: ' + listError} onRetry={load} className="mt-4" />}
        </div>
        <div data-tool-current={current || undefined}>
          {opened.map(id => {
            const quick = isQuickTool(id)
            const card = quick ? undefined : cardById.get(id)
            if (!quick && !card) return null
            return (
              <div key={id} style={{ display: id === current ? undefined : 'none' }} data-tool-pane={id}>
                {quick ? QUICK_VIEWS[id](onNavigate) : <ToolPanel tool={card!} onChanged={load} />}
              </div>
            )
          })}
          {current && !isQuickTool(current) && cards === null && <p className="text-body text-dim" role="status">Opening this tool</p>}
        </div>
      </div>
    </section>
  )
}
