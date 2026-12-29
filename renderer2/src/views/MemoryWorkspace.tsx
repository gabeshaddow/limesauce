import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Activity, AlertTriangle, BookOpen, Brain, FileText, FolderOpen, MessageCircle, Save, Search, Share2 } from 'lucide-react'
import {
  MemoryDoc, MemoryNote,
  formatMtime, isStaleWrite, memoryAvailable, memoryBridgeMissingMessage,
  memoryRead, memorySearch, memoryWrite,
} from '../lib/memory'
import { Card, CardHead, EmptyNote, Page, PageHeader } from '../components/ui'
import ObsidianDiagnostics from '../components/ObsidianDiagnostics'
import { OPEN_PAGE_EVENT } from '../lib/kits'
import BrainChat from '../components/BrainChat'
import ConnectAis from '../components/ConnectAis'

const BrainView = React.lazy(() => import('../components/BrainView')) // three.js loads only with the Brain graph

type DocState =
  | { kind: 'none' }
  | { kind: 'loading' }
  | { kind: 'ready'; doc: MemoryDoc; content: string; baseMtime: number | string }
  | { kind: 'error'; message: string }

export default function MemoryWorkspace({ pendingNote, onPendingNoteConsumed, requestedView, onRequestedViewConsumed, onOpenPlace }: { onOpenPlace?: (place: string) => void; pendingNote?: string | null; onPendingNoteConsumed?: () => void; requestedView?: 'chat' | null; onRequestedViewConsumed?: () => void }) {
  const available = memoryAvailable()
  const [view, setView] = useState<'brain' | 'chat' | 'notes' | 'ais'>(requestedView === 'chat' ? 'chat' : 'brain')
  const [query, setQuery] = useState('')
  const [notes, setNotes] = useState<MemoryNote[] | null>(null)
  const [searchBusy, setSearchBusy] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [doc, setDoc] = useState<DocState>({ kind: 'none' })
  const [dirty, setDirty] = useState(false)
  const [saveBusy, setSaveBusy] = useState(false)
  const [saveMsg, setSaveMsg] = useState<{ ok: boolean; text: string } | null>(null)
  // Counted apart, so opening a note never leaves a running search stuck on "Searching".
  const seq = useRef(0), openSeq = useRef(0)
  // A note asked for while the open one has changes that are not saved: nothing is thrown away without a click.
  const [asked, setAsked] = useState<string | null>(null)
  const dirtyRef = useRef(false)
  dirtyRef.current = dirty

  const runSearch = useCallback(async (q: string) => {
    const term = q.trim()
    const n = ++seq.current
    if (!term) { setNotes(null); setSearchError(null); setSearchBusy(false); return }
    setSearchBusy(true)
    setSearchError(null)
    try {
      const r = await memorySearch(term)
      if (n === seq.current) setNotes(r)
    } catch (e: any) {
      if (n === seq.current) setSearchError(e?.message || String(e))
    } finally {
      if (n === seq.current) setSearchBusy(false)
    }
  }, [])

  // Results come as you type; Enter and the button search right away.
  useEffect(() => { const t = setTimeout(() => void runSearch(query), 300); return () => clearTimeout(t) }, [query, runSearch])

  const openNote = useCallback(async (rel: string, dropChanges = false) => {
    if (dirtyRef.current && !dropChanges) { setAsked(rel); return }
    setAsked(null)
    const n = ++openSeq.current
    setDoc({ kind: 'loading' })
    setDirty(false)
    setSaveMsg(null)
    try {
      const d = await memoryRead(rel)
      if (n === openSeq.current) {
        setDoc({ kind: 'ready', doc: d, content: d.content, baseMtime: d.mtime })
      }
    } catch (e: any) {
      if (n === openSeq.current) setDoc({ kind: 'error', message: e?.message || String(e) })
    }
  }, [])

  // 'Ask my brain' from the command palette opens the Brain chat tab.
  useEffect(() => {
    if (requestedView === 'chat') { setView('chat'); onRequestedViewConsumed?.() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedView])

  // Open a note handed over from the main-search palette (switch to Notes view).
  useEffect(() => {
    if (pendingNote) {
      setView('notes')
      openNote(pendingNote)
      onPendingNoteConsumed?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingNote])

  // Open a note clicked in the Brain graph (switch to Notes view).
  const openFromBrain = useCallback((rel: string) => {
    setView('notes')
    openNote(rel)
  }, [openNote])

  const save = async (): Promise<boolean> => {
    if (doc.kind !== 'ready' || saveBusy) return false
    setSaveBusy(true)
    setSaveMsg(null)
    try {
      const r = await memoryWrite(doc.doc.rel, doc.content, doc.baseMtime)
      if (isStaleWrite(r)) {
        setSaveMsg({ ok: false, text: 'Not saved: this note was changed somewhere else since you opened it. Copy your changes, then open it again to get the newest version.' })
      } else if (r?.ok) {
        setDoc({ kind: 'ready', doc: { ...doc.doc, mtime: r.mtime ?? doc.doc.mtime, backup: r.backup ?? doc.doc.backup }, content: doc.content, baseMtime: r.mtime ?? doc.baseMtime })
        setDirty(false)
        setSaveMsg({ ok: true, text: r.backup ? 'Saved. The version from before is kept as a backup.' : 'Saved.' })
        return true
      } else {
        setSaveMsg({ ok: false, text: 'Not saved' + (r?.error ? ': ' + r.error : '. Try again.') })
      }
    } catch (e: any) {
      setSaveMsg({ ok: false, text: 'Not saved: ' + (e?.message || e) })
    } finally {
      setSaveBusy(false)
    }
    return false
  }
  const saveThenOpen = async () => { const next = asked; if (!next) return; if (await save()) void openNote(next, true); else setAsked(null) }

  if (!available) {
    return (
      <Page width="narrow">
          <PageHeader title="Notes" />
          <Card>
            <CardHead icon={<AlertTriangle size={14} />} title="Notes could not start" sub="Restart LimeSauce, then try again" />
            <div className="px-4 pb-4 text-body text-dim leading-relaxed">{memoryBridgeMissingMessage()}</div>
          </Card>
          <ObsidianDiagnostics />
      </Page>
    )
  }

  const tabBase = 'subnav-pill flex items-center gap-2'

  return (
    <div className="h-full flex flex-col relative z-10">
      <div className="px-4 sm:px-6 pt-6 pb-4 shrink-0">
        <PageHeader title="Notes" sub="See your notes, or ask them a question." actions={<>
          {/* Notes views are a visualization control (graph/list/ask/diagnostics),
              not a nested navigation tier (redesign: one-level sections only). */}
          <div role="group" aria-label="Notes views" className="subnav-track">
            <button aria-pressed={view === 'brain'} className={tabBase} onClick={() => setView('brain')}>
              <Brain size={14} /> Map
            </button>
            <button aria-pressed={view === 'chat'} className={tabBase} onClick={() => setView('chat')}>
              <MessageCircle size={14} /> Ask my notes
            </button>
            <button aria-pressed={view === 'notes'} className={tabBase} onClick={() => setView('notes')}>
              <BookOpen size={14} /> Read
            </button>
            <button aria-pressed={view === 'ais'} className={tabBase} onClick={() => setView('ais')} data-notes-ais>
              <Share2 size={14} /> Connect AIs
            </button>
            {/* Vault diagnostics live in Activity > Is it working? (redesign: diagnostics are there, not in Library). */}
            <button className={tabBase} onClick={() => window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: 'health' }))} title="See if your notes are found" data-open-diagnostics>
              <Activity size={14} /> Check
            </button>
          </div>
        </>} />
      </div>

      {view === 'chat' && (
        <div className="flex-1 min-h-0 px-4 sm:px-6 pb-6">
          <div className="h-full bento p-4">
            <BrainChat persist onOpenPlace={onOpenPlace} onConnect={() => setView('ais')} />
          </div>
        </div>
      )}
      {view === 'ais' && <div className="relative flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 pb-8"><ConnectAis onOpenNote={openFromBrain} /></div>}
      {view === 'brain' && (
        <div className="flex-1 min-h-0 px-4 sm:px-6 pb-6">
          <div className="h-full bento overflow-hidden">
            <React.Suspense fallback={<div className="p-4 text-body text-dim">Drawing your map...</div>}><BrainView onOpenNote={openFromBrain} /></React.Suspense>
          </div>
        </div>
      )}
      {view === 'notes' && (
        <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 pb-6">
          <div className="flex items-center gap-2 max-w-[560px] mb-4">
            <div className="relative flex-1 min-w-0">
              <Search size={14} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
              <input
                value={query}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') runSearch(query) }}
                placeholder="Search your notes"
                aria-label="Search your notes"
                className="input w-full !pl-8"
              />
            </div>
            <button className="btn btn-accent" onClick={() => runSearch(query)} disabled={searchBusy || !query.trim()}>
              {searchBusy ? 'Searching' : 'Search'}
            </button>
          </div>

          {searchError && (
            <div className="mb-4 card px-4 py-3 border-bad/40 text-body text-bad flex items-center gap-2">
              <AlertTriangle size={14} className="shrink-0" /> {searchError}
            </div>
          )}

          <div className="grid grid-cols-12 gap-4">
            <div className="col-span-12 lg:col-span-5 min-h-[280px]">
              <Card className="bento h-full flex flex-col">
                <CardHead icon={<BookOpen size={14} />} title="Search results" sub={notes === null ? 'Type a word above' : `${notes.length >= 50 ? 'The best ' : ''}${notes.length} ${notes.length === 1 ? 'note' : 'notes'}`} />
                {notes === null
                  ? <EmptyNote text="Type a word above and matching notes show here." />
                  : notes.length === 0
                    ? <EmptyNote text="No note has that. Try another word." />
                    : <div className="overflow-y-auto">
                        {notes.map(n => (
                          <button key={n.rel} onClick={() => openNote(n.rel)}
                            className="w-full text-left px-4 py-2 border-t border-line hover:bg-elevated/60 transition-colors">
                            <div className="text-body font-semibold truncate">{n.title || n.rel}</div>
                            <div className="text-caption text-faint truncate mt-0.5">{n.rel}</div>
                            {n.snippet && <div className="text-caption text-dim truncate mt-0.5">{n.snippet}</div>}
                          </button>
                        ))}
                      </div>}
              </Card>
            </div>

            <div className="col-span-12 lg:col-span-7 min-h-[280px]">
              <Card className="bento h-full flex flex-col">
                <CardHead
                  icon={<FileText size={14} />}
                  title="Note"
                  sub={doc.kind === 'ready' ? (doc.doc.path || doc.doc.rel) : 'Pick one from the results'}
                  right={doc.kind === 'ready' && (
                    <div className="flex items-center gap-2">
                      <span className="chip !normal-case">{formatMtime(doc.doc.mtime)}</span>
                      <button className="btn btn-sm" onClick={() => void save()} disabled={saveBusy || !dirty}>
                        <Save size={14} /> {saveBusy ? 'Saving' : 'Save'}
                      </button>
                    </div>
                  )}
                />
                {asked && (
                  <div className="mx-4 mb-3 rounded-xl border border-line px-3 py-2 text-body flex flex-wrap items-center gap-2" role="alert" data-unsaved-note>
                    <span className="flex-1 min-w-[180px]">This note has changes you did not save.</span>
                    <button className="btn btn-sm" onClick={() => void saveThenOpen()} disabled={saveBusy}>Save, then open the other</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => void openNote(asked, true)}>Open without saving</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => setAsked(null)}>Stay here</button>
                  </div>
                )}
                <div className="flex-1 px-4 pb-4">
                  {doc.kind === 'none' && <EmptyNote text="Pick a note from the results to read or change it." />}
                  {doc.kind === 'loading' && <EmptyNote text="Opening the note" />}
                  {doc.kind === 'error' && (
                    <div className="text-body text-bad flex items-center gap-2"><AlertTriangle size={14} className="shrink-0" /> {doc.message}</div>
                  )}
                  {doc.kind === 'ready' && (
                    <div className="flex flex-col gap-3">
                      <textarea
                        value={doc.content}
                        onChange={e => { setDoc({ ...doc, content: e.target.value }); setDirty(true); setSaveMsg(null) }}
                        spellCheck={false}
                        aria-label="Note text"
                        className="flex-1 min-h-[340px] w-full px-4 py-3 rounded-lg border border-line bg-elevated text-body leading-relaxed font-mono resize-y"
                      />
                      {saveMsg && (
                        <div className={`rounded-xl border px-3 py-2 text-body flex flex-wrap items-start gap-2 ${saveMsg.ok ? 'border-ok/40 text-ok' : 'border-bad/40 text-bad'}`}>
                          {saveMsg.ok ? <Save size={14} className="shrink-0 mt-0.5" /> : <AlertTriangle size={14} className="shrink-0 mt-0.5" />}
                          <span className="min-w-[180px] flex-1">{saveMsg.text}</span>
                          {!saveMsg.ok && (
                            <button className="btn btn-sm shrink-0 ml-auto" onClick={() => openNote(doc.doc.rel, true)}>
                              <FolderOpen size={14} /> Open it again
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </Card>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
