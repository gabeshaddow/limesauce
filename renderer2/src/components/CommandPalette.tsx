import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Search, Sparkles, FileText, Layers, Copy, Check, Loader2, History,
} from 'lucide-react'
import { Kbd } from './ui'
import { sourceNotePath, useVaultSearch, type SearchHit } from '../lib/useVaultSearch'
import { SearchHitContent } from './NoteHit'
import { useChatModel } from '../lib/chatModel'
import { buildSections, itemId, jumpGroup, loadRecent, pushRecent, wrapIndex, RECENT_KEY } from '../lib/palette'

export interface PaletteAction {
  label: string
  hint?: string
  /** Extra words the search matches; not shown on the row. */
  keywords?: string
  icon: React.ReactNode
  run: () => void
  /** 'page' = a rail page (listed under Pages); default 'action'. */
  kind?: 'page' | 'action'
}

type Row =
  | { kind: 'ask' }
  | { kind: 'note'; note: SearchHit }
  | { kind: 'model'; name: string; bytes: number }
  | { kind: 'item'; item: PaletteAction; recent: boolean }

function fmtGB(bytes: number): string {
  return (bytes / 1024 ** 3).toFixed(1) + ' GB'
}

/**
 * Ctrl+K palette. Grouped Recent / Pages / Actions (plus Ask, vault notes and models
 * while typing). Keyboard: arrows wrap, Home/End, PageUp/PageDown jump between groups,
 * Enter runs, Esc closes. Listbox semantics so screen readers announce the active row.
 */
export function CommandPalette({
  open, onClose, actions, pages = [], onOpenNote, onOpenModels, models, onAsk, hasNotes = true,
}: {
  open: boolean
  onClose: () => void
  actions: PaletteAction[]
  pages?: PaletteAction[]
  onOpenNote: (rel: string) => void
  onOpenModels: () => void
  models: { name: string; bytes: number }[]
  /** Hands the typed words to the chat panel. */
  onAsk: (text: string) => void
  /** A vault of notes is connected, so notes are searched too. */
  hasNotes?: boolean
}) {
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(0)
  const { hits: notes, busy: noteBusy, error: searchError } = useVaultSearch(q, open && hasNotes)
  const [inspected, setInspected] = useState<SearchHit | null>(null)
  const chatModel = useChatModel()
  const [recent, setRecent] = useState<string[]>(() => loadRecent(typeof localStorage === 'undefined' ? null : localStorage))
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const term = q.trim()

  // reset on open
  useEffect(() => {
    if (open) {
      setQ(''); setSel(0); setInspected(null);
      setTimeout(() => inputRef.current?.focus(), 30)
    }
  }, [open])

  // Return focus to the invoking control on Escape or selection. Keep the
  // existing palette, search and keyboard model rather than a second overlay.
  useEffect(() => {
    if (!open) return
    const previous = document.activeElement as HTMLElement | null
    return () => { if (previous?.isConnected) previous.focus() }
  }, [open])

  const sections = useMemo(() => buildSections(pages, actions.map(a => ({ ...a, kind: a.kind || 'action' as const })), recent, term), [pages, actions, recent, term])

  const modelRows = useMemo<Row[]>(() => {
    if (!term) return []
    const s = term.toLowerCase()
    return models.filter(m => m.name.toLowerCase().includes(s)).slice(0, 8).map(m => ({ kind: 'model' as const, name: m.name, bytes: m.bytes }))
  }, [term, models])
  const noteRowArr = useMemo<Row[]>(() => (notes || []).map(n => ({ kind: 'note' as const, note: n })), [notes])

  // One flat, keyboard-navigable list; group headers are visual and map to start indices.
  const { rows, groups } = useMemo(() => {
    const r: Row[] = []
    const g: { label: string; start: number; icon?: React.ReactNode }[] = []
    for (const s of sections) {
      g.push({ label: s.label, start: r.length, icon: s.key === 'recent' ? <History size={12} /> : undefined })
      for (const it of s.items) r.push({ kind: 'item', item: it as PaletteAction, recent: s.key === 'recent' })
    }
    if (noteRowArr.length) { g.push({ label: 'Notes', start: r.length }); r.push(...noteRowArr) }
    if (modelRows.length) { g.push({ label: 'Models', start: r.length }); r.push(...modelRows) }
    // Asking comes first only when no page fits, so Enter goes to the page the words name.
    if (term) {
      if (sections.length && sections[0].key !== 'close') { g.push({ label: 'Ask', start: r.length }); r.push({ kind: 'ask' }) }
      else { for (const x of g) x.start++; g.unshift({ label: 'Ask', start: 0 }); r.unshift({ kind: 'ask' }) }
    }
    return { rows: r, groups: g }
  }, [term, sections, noteRowArr, modelRows])

  useEffect(() => { setSel(0); setInspected(null) }, [q])
  useEffect(() => { if (sel >= rows.length) setSel(Math.max(0, rows.length - 1)) }, [rows.length, sel])
  // keep the active row visible
  useEffect(() => {
    if (!open) return
    const el = listRef.current?.querySelector<HTMLElement>(`[data-row="${sel}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [sel, open])

  if (!open) return null

  const remember = (a: PaletteAction) => {
    const next = pushRecent(recent, itemId({ label: a.label, kind: a.kind || 'action' }))
    setRecent(next)
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)) } catch { /* private mode: recent stays in memory */ }
  }

  const execute = (row: Row) => {
    if (row.kind === 'ask') { onClose(); setTimeout(() => onAsk(term), 40); return }
    if (row.kind === 'note') {
      const rel = sourceNotePath(row.note)
      if (rel) { onClose(); setTimeout(() => onOpenNote(rel), 40) }
      else setInspected(row.note)
      return
    }
    if (row.kind === 'model') { onClose(); setTimeout(() => onOpenModels(), 40); return }
    const a = row.item
    remember(a)
    onClose(); setTimeout(() => a.run(), 40)
  }

  const starts = groups.map(g => g.start)
  const onKey = (e: React.KeyboardEvent) => {
    const n = rows.length
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel(s => wrapIndex(s, 1, n)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel(s => wrapIndex(s, -1, n)) }
    else if (e.key === 'PageDown') { e.preventDefault(); setSel(s => jumpGroup(s, starts, 1)) }
    else if (e.key === 'PageUp') { e.preventDefault(); setSel(s => jumpGroup(s, starts, -1)) }
    else if (e.key === 'Home' && (e.ctrlKey || !q)) { e.preventDefault(); setSel(0) }
    else if (e.key === 'End' && (e.ctrlKey || !q)) { e.preventDefault(); setSel(Math.max(0, n - 1)) }
    else if (e.key === 'Enter') { e.preventDefault(); const r = rows[sel]; if (r) execute(r) }
    else if (e.key === 'Escape') onClose()
  }

  const optId = (i: number) => `cc-pal-opt-${i}`
  const rowCls = (isSel: boolean) => `w-full flex items-center gap-3 px-3 py-2 rounded-[var(--radius-control)] text-left transition-colors ${isSel ? 'palette-sel' : 'border border-transparent'}`
  const iconBox = 'text-dim grid place-items-center w-8 h-8 rounded-full bg-elevated shrink-0'

  return (
    <div className="fixed inset-0 z-50 grid place-items-start pt-[12vh] px-6" onClick={onClose}>
      <div className="absolute inset-0 bg-black/55 backdrop-blur-sm" />
      <div
        role="dialog" aria-modal="true" aria-label="Command palette"
        className="relative mx-auto w-full max-w-[680px] glass-strong rounded-[var(--radius-card)] overflow-hidden fade-up shadow-[var(--shadow-dialog)]"
        onClick={e => e.stopPropagation()}
      >
        {/* header: search */}
        <div className="flex items-center gap-3 px-4 h-14 border-b border-line">
          <Search size={16} className="text-faint shrink-0" aria-hidden="true" />
          <input
            ref={inputRef}
            value={q}
            onChange={e => setQ(e.target.value)}
            onKeyDown={onKey}
            role="combobox"
            aria-expanded="true"
            aria-controls="cc-pal-list"
            aria-activedescendant={rows.length ? optId(sel) : undefined}
            aria-autocomplete="list"
            aria-label="Search LimeSauce"
            placeholder="Type what you want: resize, song, subtitles…"
              data-palette-input
            className="flex-1 bg-transparent text-lead placeholder:text-faint"
          />
          <Kbd>esc</Kbd>
        </div>

        {/* body */}
        <div ref={listRef} id="cc-pal-list" role="listbox" aria-label="Results" className="max-h-[min(540px,calc(88vh-160px))] overflow-y-auto p-2">
          {rows.map((row, i) => {
            const g = groups.find(gg => gg.start === i)
            const header = g
              ? <div key={'h' + i} role="presentation" className="ui-caps px-3 pt-3 pb-2 flex items-center gap-2">{g.icon}{g.label}</div>
              : null
            const isSel = i === sel
            const common = { id: optId(i), 'data-row': i, role: 'option', 'aria-selected': isSel, onMouseMove: () => { if (sel !== i) setSel(i) } } as const

            if (row.kind === 'ask') {
              const block = (
                <div {...common} onClick={() => execute(row)} className={rowCls(isSel) + ' cursor-pointer'}>
                  <span className="text-accent grid place-items-center w-8 h-8 rounded-full bg-elevated shrink-0"><Sparkles size={14} /></span>
                  <span className="flex-1 min-w-0 truncate text-body">Ask the chat: {term}</span>
                  {chatModel && <span className="text-caption text-faint shrink-0">{chatModel.label}{chatModel.online ? ', online' : ''}</span>}
                </div>
              )
              return <React.Fragment key={i}>{header}{block}</React.Fragment>
            }

            if (row.kind === 'note') {
              const el = (
                <div key={'n' + i} {...common} onClick={() => execute(row)} className={rowCls(isSel) + ' !items-start cursor-pointer'}>
                  <span className={iconBox + ' mt-0.5'}><FileText size={14} /></span>
                  <span className="flex-1 min-w-0">
                    <SearchHitContent hit={row.note} />
                    <span className="block text-caption text-accent mt-1">{sourceNotePath(row.note) ? 'Open source note' : 'Inspect source record'}</span>
                  </span>
                </div>
              )
              return <React.Fragment key={i}>{header}{el}</React.Fragment>
            }

            if (row.kind === 'model') {
              const el = (
                <div key={'m' + i} {...common} onClick={() => execute(row)} className={rowCls(isSel) + ' cursor-pointer'}>
                  <span className={iconBox}><Layers size={14} /></span>
                  <span className="text-body font-medium flex-1 truncate">{row.name}</span>
                  <span className="text-caption text-faint shrink-0">{fmtGB(row.bytes)}</span>
                </div>
              )
              return <React.Fragment key={i}>{header}{el}</React.Fragment>
            }

            const a = row.item
            const el = (
              <div key={'a' + i} {...common} onClick={() => execute(row)} className={rowCls(isSel) + ' cursor-pointer'}>
                <span className={iconBox}>{a.icon}</span>
                <span className="text-body font-medium flex-1 truncate">{a.label}</span>
                {a.hint && <span className="text-caption text-faint truncate max-w-[45%]">{a.hint}</span>}
                {row.recent && <span className="text-caption text-faint shrink-0">{a.kind === 'page' ? 'page' : 'action'}</span>}
              </div>
            )
            return <React.Fragment key={i}>{header}{el}</React.Fragment>
          })}

          {term && hasNotes && <div role="status" aria-live="polite" className="px-3 py-2 text-caption text-faint">
            {searchError ? 'Your notes could not be searched just now.' : noteBusy ? <span className="inline-flex items-center gap-2"><Loader2 size={12} className="spin" /> Searching notes</span> : !notes.length ? 'No notes match.' : ''}
          </div>}
          {inspected && <pre aria-label="Source record" className="px-3 py-2 text-caption whitespace-pre-wrap break-all">{JSON.stringify(inspected, null, 2)}</pre>}
          {rows.length === 0 && (
            <div className="px-4 py-8 text-center text-caption text-faint">Nothing to show yet.</div>
          )}
        </div>

        {/* footer hint */}
        <div className="px-4 py-2 border-t border-line flex items-center gap-3 text-caption text-faint flex-wrap">
          <span className="flex items-center gap-1"><Kbd>↑↓</Kbd> move</span>
          <span className="flex items-center gap-1"><Kbd>PgUp PgDn</Kbd> next group</span>
          <span className="flex items-center gap-1"><Kbd>↵</Kbd> open</span>
        </div>
      </div>
    </div>
  )
}
