// Prompt library: its own small app inside Tools, laid out as a gallery. Two tabs (the ready made prompts that ship with
// the app, and the person's own), a row of pills to narrow them, and a full width grid of picture cards. A card opens in a
// side sheet over the page (PromptDetails.tsx): fill in its blanks, send it to the page that makes things, copy it, edit it
// (the old wording is kept as a version), duplicate, delete with undo, tag and star it. Writing a new one uses the same
// sheet. Prompts come in and go out as a JSON file. A picture shows on a prompt only when it was saved with one or a real
// past run used it, and the file is still on this PC. The cards are the ones in PromptPicker.tsx. A ready made prompt
// enters the library only through Save a copy. The store, the file jobs and the run matching live in the main process
// (prompt-library.cjs, prompt-ipc.cjs); the page rules are in lib/promptLibrary.ts. Nothing here polls: the list is read
// when the page opens, when you come back to it, and after each change. Only the rows on screen are drawn, so a library of thousands scrolls and
// searches like a small one.
import { cardFacts, GuidesLine, KIND_ICON, PromptCard } from './PromptPicker'
import { DetailButtons, Fold, isLive, PromptDetails, STATUS, type DetailActions, type Preview } from './PromptDetails'
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { AlertCircle, BookMarked, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Cog, CopyPlus, Dices, Download, FolderOpen, ImageUp, Image as ImageIcon, LayoutGrid, Loader2, MessageCircle, MoreHorizontal, Palette, Pencil, Plus, Repeat, Search, Send, Sparkles, Star, Tag, Undo2, Upload, Video, X, type LucideIcon } from 'lucide-react'
import { cc, type EvolveJob, type PromptTarget } from '../lib/api'
import { Pill } from './ui'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '../design/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '../design/ui/dropdown-menu'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../design/ui/tabs'
import { sendPrompt } from '../lib/sendPrompt'
import { useDials, usePick } from '../figgsfield/core/choices'
import { pinAvoid, unpinLook } from '../lib/remix'
import { readModels } from '../figgsfield/core/models'
import { columnsFor, rowsFor, rowSlice, scrollParentOf } from '../lib/virtualGrid'
import {
  cardPicture, countLine, currentVersion, DEFAULT_TARGET, fillVariables, filterPrompts, hasFilter, importLine, isBuiltIn, keepSelection, KIND_LABEL, kindCounts, kindOf, moveIndex, openingTab, own, parseTags, rowFacts, starterGroups, studioPlan, surprisePick,
  tagCounts, titleFrom, unfilled, useTargets, type KindFilter, type LibraryTab, type PromptKind, type UseTarget,
  MAX_PROMPT, starterCopy, starterPrompt, type Guide, type LibraryPrompt, type Starter,
} from '../lib/promptLibrary'

type Row = LibraryPrompt
type Draft = { id: string | null; title: string; target: string; tags: string; text: string; negative: string; url: string; by: string }
type Note = { text: string; undo?: () => Promise<void> }

const FALLBACK_TARGETS: PromptTarget[] = [
  { id: 'image-sdxl', label: 'Image: SDXL', group: 'Image', hint: '', send: [] },
  { id: 'video-wan', label: 'Video: Wan 2.2', group: 'Video', hint: '', send: [] },
  { id: 'music', label: 'Music', group: 'Music', hint: '', send: [] },
  { id: 'chat', label: 'Chat or research', group: 'Chat', hint: '', send: [] },
]
// Cards per row and their height follow the width of the page. Only the rows on screen are drawn.
const CARD_MIN = 220, CARD_GAP = 16, CARD_SHAPE = 0.8
const TAB_KEY = 'limesauce.prompts.tab'
const lastTab = (): string | null => { try { return localStorage.getItem(TAB_KEY) } catch { return null } }
const GROUP_ICON: Record<string, LucideIcon> = { Pictures: ImageIcon, Loops: Repeat, 'From a photo': ImageUp, 'People talking': MessageCircle, 'Camera moves': Video, Styles: Palette }
const editable = (el: EventTarget | null) => el instanceof HTMLElement && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
const folderOf = (file: string) => file.replace(/[\\/][^\\/]*$/, '')

/** A pill that narrows the cards. Only made for something that is really there. */
function CategoryPill({ icon: Icon, label, count, on, onClick, ...rest }: { icon: LucideIcon; label: string; count: number; on: boolean; onClick: () => void } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className="btn btn-sm" aria-pressed={on} onClick={onClick} {...rest}>
      <Icon size={14} aria-hidden="true" /> {label} <span className="font-normal tabular-nums text-dim">{count}</span>
    </button>
  )
}

/** `reloadKey`: bump it to read the list again (the enhancer on the same page saved a prompt). */
export function PromptLibrary({ onEnhance, onOpenPlace, reloadKey = 0 }: { onEnhance?: (text: string) => void; onOpenPlace?: (rail: string) => void; reloadKey?: number }) {
  const api = cc() as any
  const [prompts, setPrompts] = useState<Row[] | null>(null)
  const [previews, setPreviews] = useState<Record<string, Preview>>({})
  const [jobs, setJobs] = useState<EvolveJob[]>([])
  const [targets, setTargets] = useState<PromptTarget[]>(FALLBACK_TARGETS)
  const [loadErr, setLoadErr] = useState('')
  const [err, setErr] = useState('')
  const [note, setNote] = useState<Note | null>(null)
  const [warn, setWarn] = useState('')
  // What the edit form held when it opened, so Escape can tell typed work from an untouched form.
  const draftBase = useRef('')
  const [escArmed, setEscArmed] = useState(false)
  const [q, setQ] = useState('')
  const [kind, setKind] = useState<KindFilter>('all')
  const [tag, setTag] = useState<string | null>(null)
  const [favorites, setFavorites] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [scope, setScope] = useState<LibraryTab>('starters')
  const [group, setGroup] = useState<string | null>(null) // which ready made ones
  const [appOnly, setAppOnly] = useState(false) // the prompts the app itself uses
  const [starters, setStarters] = useState<Row[] | null>(null)
  const [guides, setGuides] = useState<Guide[]>([])
  const [box, setBox] = useState({ width: 0, margin: 0, bar: 0 }) // the grid's width, how far down it starts, and the height of the bar that stays on top
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null)
  const [away, setAway] = useState(false) // another page or tool is on screen
  const [detailId, setDetailId] = useState<string | null>(null) // the prompt open in the sheet; it stays open when a filter hides its card
  const [active, setActive] = useState<string | null>(null) // the card pointed at
  const [listFocus, setListFocus] = useState(false)
  const [searchFocus, setSearchFocus] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [values, setValues] = useState<Record<string, Record<string, string>>>({})
  const [moreFields, setMoreFields] = useState(false)
  const [busy, setBusy] = useState('')
  const [over, setOver] = useState(false)
  const root = useRef<HTMLElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLInputElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const newRef = useRef<HTMLButtonElement>(null)
  const sheetRef = useRef<HTMLDivElement>(null)
  const backTo = useRef<'list' | 'new' | 'nowhere'>('list') // where the cursor goes when the sheet closes
  const openedAt = useRef(0)
  const reveal = useRef(false) // bring the picked card into view once it is in the list
  const opened = useRef(false)
  const wasAway = useRef(false)

  const load = useCallback(async () => {
    if (!api.promptLib) { setLoadErr('Restart LimeSauce once to load the prompt library.'); setPrompts([]); return }
    try {
      const r = await api.promptLib('list')
      if (r?.locked) { setLoadErr('Locked. Unlock LimeSauce first.'); setPrompts([]); return }
      const list: Row[] = r?.prompts || []
      if (!opened.current) { opened.current = true; setScope(openingTab(list.filter(p => !isBuiltIn(p)).length, lastTab())) }
      setLoadErr(''); setPrompts(list)
    } catch (e: any) { setLoadErr('Your prompts did not load. ' + (e?.message || String(e))); setPrompts([]); return }
    // Pictures come after the list: reading past runs must never hold the list back.
    void api.promptLib('previews').then((p: any) => { if (p?.ok) setPreviews(p.previews || {}) }).catch(() => {})
    void api.evolveList?.().then((j: any) => { if (j?.ok) setJobs(j.jobs || []) }).catch(() => {})
  }, [api])

  const loadStarters = useCallback(async () => {
    const r = await Promise.resolve(api.promptLib?.('starters')).catch(() => null)
    setStarters(r?.ok ? (r.starters as Starter[]).map(starterPrompt) : []); setGuides(r?.ok ? r.guides || [] : [])
  }, [api])
  const retry = () => { void load(); if (!starters?.length) { setStarters(null); void loadStarters() } }

  useEffect(() => {
    void load(); void loadStarters()
    void api.promptTargets?.().then((r: any) => { if (r?.ok && r.targets?.length) setTargets(r.targets) }).catch(() => {})
    void api.promptLib?.('status').then((s: any) => {
      if (s?.writeBlocked) setWarn(s.writeBlocked)
      else if (s?.unreadableCopy) setWarn('The saved library could not be read, so a new one was started. Your old file was kept at ' + s.unreadableCopy)
      else if (s?.cleanupCopy) setWarn('Part of the saved library could not be read and was left out. The file as it was is kept at ' + s.cleanupCopy)
    }).catch(() => {})
    const off = api.onEvolveChanged?.((j: EvolveJob[]) => { setJobs(j) })
    return () => { off?.() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => { if (reloadKey) void load() /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [reloadKey])
  // The page stays alive while another one is on screen, and a prompt can be saved there (Save prompt in Figgsfield), so coming back reads the list again.
  useEffect(() => { if (wasAway.current && !away) void load(); wasAway.current = away /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [away])

  const all = prompts || []
  const ready = starters || []
  // The two prompts the app itself uses are in the same store, but they are not the person's own: they have a pill of their own and are never counted.
  const saved = useMemo(() => all.filter(p => !isBuiltIn(p)), [all])
  const builtIn = useMemo(() => all.filter(isBuiltIn), [all])
  const onStarters = scope === 'starters'
  const onApp = !onStarters && appOnly && builtIn.length > 0
  const filter = useMemo(() => (onStarters ? { q, tag: group } : onApp ? { q } : { q, kind, tag, favorites }), [onStarters, onApp, q, group, kind, tag, favorites])
  const pool = onStarters ? ready : onApp ? builtIn : saved
  const shown = useMemo(() => filterPrompts(pool, filter), [pool, filter])
  const tags = useMemo(() => tagCounts(saved), [saved])
  const kinds = useMemo(() => kindCounts(saved), [saved])
  const groups = useMemo(() => starterGroups(ready), [ready])
  const stars = useMemo(() => saved.filter(p => p.favorite).length, [saved])
  const filtered = hasFilter(filter)
  const index = shown.findIndex(p => p.id === selected)
  const lastIndex = useRef(0)
  if (index >= 0) lastIndex.current = index
  const current = index >= 0 ? shown[index] : null
  const sheetPrompt = detailId ? all.find(p => p.id === detailId) || ready.find(p => p.id === detailId) || null : null

  // Keep one prompt picked while the list changes under it.
  useEffect(() => {
    const next = keepSelection(shown.map(p => p.id), selected, lastIndex.current)
    if (next !== selected) setSelected(next)
  }, [shown, selected])
  const cols = columnsFor(box.width, CARD_MIN, CARD_GAP)
  const cardHeight = Math.round(((box.width - CARD_GAP * (cols - 1)) / cols || CARD_MIN) * CARD_SHAPE)
  // The page itself scrolls, so the cards get the whole window once the title is out of the way.
  const virt = useVirtualizer({ count: rowsFor(shown.length, cols), getScrollElement: () => scrollEl, estimateSize: () => cardHeight, gap: CARD_GAP, overscan: 2, scrollMargin: box.margin, scrollPaddingStart: box.bar + 8, scrollPaddingEnd: 16 })
  useLayoutEffect(() => { virt.measure() /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [cardHeight, cols])
  const loaded = prompts !== null
  useLayoutEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const parent = scrollParentOf(el)
    setScrollEl(parent)
    const read = () => {
      // No width means another page or tool is on screen. The sheet then goes away with this page, and what was typed in it stays.
      const width = el.clientWidth
      setAway(!width)
      if (!width || !parent) return
      const margin = Math.round(el.getBoundingClientRect().top - parent.getBoundingClientRect().top + parent.scrollTop), bar = barRef.current?.offsetHeight || 0
      setBox(was => (was.width === width && was.margin === margin && was.bar === bar ? was : { width, margin, bar }))
    }
    read()
    const ro = new ResizeObserver(read)
    ro.observe(el)
    // What is above the grid can grow (the enhancer opens there), which moves the grid without changing its own size.
    if (parent) { ro.observe(parent); if (parent.firstElementChild) ro.observe(parent.firstElementChild) }
    if (barRef.current) ro.observe(barRef.current)
    return () => ro.disconnect()
  }, [loaded])
  // Another tab, pill or search starts at the top of the cards again.
  useLayoutEffect(() => { const top = box.margin - box.bar - 16; if (scrollEl && box.margin && scrollEl.scrollTop > top) scrollEl.scrollTop = Math.max(0, top) /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [filter])
  useEffect(() => { if (tag && !tags.some(t => t.tag.toLowerCase() === tag.toLowerCase())) setTag(null) }, [tag, tags])
  useEffect(() => { if (kind !== 'all' && !kinds.some(k => k.kind === kind)) setKind('all') }, [kind, kinds])
  useEffect(() => { if (favorites && !stars) setFavorites(false) }, [favorites, stars])
  // A card picked with the keys, or one just saved, is brought into view. Pointing and clicking never moves the page.
  useEffect(() => { if (reveal.current && index >= 0) { reveal.current = false; requestAnimationFrame(() => virt.scrollToIndex(Math.floor(index / cols), { align: 'auto' })) } /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [selected, index, cols])
  // The menu that holds Edit gives the cursor back first, so this waits one frame.
  useEffect(() => { if (!draft) return; const f = requestAnimationFrame(() => titleRef.current?.focus()); return () => cancelAnimationFrame(f) /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [draft?.id, !!draft])

  // "/" jumps to the search box from anywhere on the page, while this tool is the one on screen.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || editable(e.target)) return
      const el = root.current
      if (!el || el.offsetParent === null) return
      const a = document.activeElement
      if (a && a !== document.body && !el.contains(a) && a.closest('[role="dialog"], [role="menu"]')) return
      e.preventDefault(); searchRef.current?.focus(); searchRef.current?.select()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const say = (text: string, undo?: () => Promise<void>) => { setErr(''); setNote({ text, undo }) }
  const fail = (r: any, fallback: string) => { setNote(null); setErr(r?.locked ? 'Locked. Unlock LimeSauce first.' : r?.error || fallback) }
  const call = async (op: string, ...args: unknown[]) => { try { return await api.promptLib(op, ...args) } catch (e: any) { return { ok: false, error: e?.message || String(e) } } }

  const valuesFor = (p: Row) => own(values, p.id) || {}
  const filledText = (p: Row) => fillVariables(currentVersion(p), valuesFor(p))
  const blanks = (p: Row) => unfilled(currentVersion(p), valuesFor(p))
  const blankNote = (p: Row) => { const b = blanks(p); return b.length ? ` ${b.join(', ')} ${b.length === 1 ? 'is' : 'are'} still blank.` : '' }

  const copy = async (p: Row | null) => {
    if (!p) return
    const v = currentVersion(p); if (!v) return
    const text = filledText(p) + (v.negative ? '\n\nNegative: ' + v.negative : '')
    try { await navigator.clipboard.writeText(text); say('Copied.' + blankNote(p)) } catch { fail(null, 'Could not copy. Select the text and press Ctrl C.') }
  }
  const useIn = async (p: Row, t: UseTarget) => {
    const text = filledText(p)
    leaveSheet()
    if (t.id === 'higgsfield-image' || t.id === 'higgsfield-video') {
      const video = t.id === 'higgsfield-video'
      // Figgsfield shows one box at a time, the image one or the video one, and it follows the model that is picked.
      // So a model of the right kind is picked too (as its own Image and Video tabs do), and the prompt is on screen
      // when the page opens. The model list is read again here: Figgsfield may not have been opened yet, or a model came in since.
      const want = video ? 'video' : 'image'
      sendPrompt('studio', text, { targetId: want, onOpenPlace })
      const models = await readModels(true).catch(() => [])
      // The same rules as the prompt list in Figgsfield: which model, which of the saved settings, and what could not be used.
      const plan = studioPlan({ kind: want, model: p.model, settings: p.settings, negative: currentVersion(p)?.negative }, models, usePick.getState().model)
      if (plan.model) {
        usePick.getState().pickModel(plan.model.id)
        const keys = Object.keys(plan.settings)
        if (keys.length) useDials.getState().keep(plan.model.id, plan.settings)
        // A value kept from an earlier Remix would win over the one this prompt brings.
        unpinLook(plan.model.id, keys); pinAvoid(plan.model, plan.negative)
      }
      say(`${video ? 'Video' : 'Image'} prompt filled in Figgsfield.` + (!plan.model ? ` Pick ${video ? 'a video' : 'an image'} model there to see it.` : plan.note && ' ' + plan.note) + blankNote(p))
    } else if (t.id === 'music') { sendPrompt('music', text, { onOpenPlace }); say('Style filled in Music.' + blankNote(p)) }
  }

  const patchLocal = (id: string, patch: Partial<Row>) => setPrompts(list => (list || []).map(p => (p.id === id ? { ...p, ...patch } : p)))
  const toggleStar = async (p: Row) => {
    patchLocal(p.id, { favorite: !p.favorite })
    const r = await call('update', p.id, { favorite: !p.favorite })
    if (r?.ok === false) { patchLocal(p.id, { favorite: p.favorite }); fail(r, 'Could not save the star.') }
  }
  const setTags = async (p: Row, next: string[]) => {
    const before = p.tags || []
    patchLocal(p.id, { tags: next })
    const r = await call('update', p.id, { tags: next })
    if (r?.ok === false) { patchLocal(p.id, { tags: before }); fail(r, 'Could not save the tags.') } else if (r?.prompt) patchLocal(p.id, { tags: r.prompt.tags })
  }
  const addTags = (p: Row, typed: string) => { const next = parseTags([...(p.tags || []), ...typed.split(',')]); if (next.length !== (p.tags || []).length) void setTags(p, next) }

  const goTab = (t: LibraryTab) => { try { localStorage.setItem(TAB_KEY, t) } catch { /* the tab is just not remembered */ } if (t === scope) return; lastIndex.current = 0; setScope(t); setSelected(null) }
  /** Picks one of the person's own prompts and makes sure nothing hides it. */
  const showMine = (id: string | null) => { clearFilters(); goTab('mine'); if (id) { reveal.current = true; setSelected(id) } }
  const openCard = (id: string) => { backTo.current = 'list'; openedAt.current = Date.now(); reveal.current = false; setSelected(id); setDetailId(id); clearNote() }
  /** Moving on clears a plain note. One that still offers Undo stays. */
  const clearNote = () => { setErr(''); setNote(n => (n?.undo ? n : null)) }
  /** Closes the sheet without giving the cursor back: something else is about to take over. */
  const leaveSheet = () => { backTo.current = 'nowhere'; setDetailId(null) }
  const dirty = !!draft && JSON.stringify(draft) !== draftBase.current
  const closeSheet = () => { if (dirty && !escArmed) return setEscArmed(true); setDraft(null); setDetailId(null) }
  const openDraft = (d: Draft) => { draftBase.current = JSON.stringify(d); setEscArmed(false); setMoreFields(!!(d.tags || d.negative || d.url || d.by)); openedAt.current = Date.now(); setDraft(d) }
  const startNew = () => { backTo.current = 'new'; setDetailId(null); setNote(null); setErr(''); openDraft({ id: null, title: '', target: !onStarters && kind !== 'all' ? DEFAULT_TARGET[kind as PromptKind] : 'image-sdxl', tags: (!onStarters && tag) || '', text: '', negative: '', url: '', by: '' }) }
  const startEdit = (p: Row) => { const v = currentVersion(p); setNote(null); setErr(''); openDraft({ id: p.id, title: p.title, target: p.target, tags: (p.tags || []).join(', '), text: v?.text || '', negative: v?.negative || '', url: p.source?.url || '', by: p.source?.by || '' }) }
  const saveDraft = async () => {
    if (!draft || busy) return
    const text = draft.text.trim()
    if (!text) { setErr('Write the prompt first.'); return }
    setBusy('save')
    try {
      const tagList = parseTags(draft.tags)
      const found = draft.url.trim() || draft.by.trim() ? { url: draft.url.trim(), by: draft.by.trim() } : null
      if (!draft.id) {
        const r = await call('save', { title: draft.title.trim() || titleFrom(text), target: draft.target, text, negative: draft.negative.trim() || undefined, tags: tagList, source: found || 'typed' })
        if (!r?.ok) return fail(r, 'Could not save.')
        const id = r.prompt.id
        backTo.current = 'list'; await load(); setDraft(null); showMine(id)
        // Saving words that are already in the library only points at the prompt that holds them: there is nothing to take back.
        say(r.created ? 'Saved.' : 'That prompt was already in the library.', r.created ? async () => { const u = await call('remove', id); if (u?.ok === false) return fail(u, 'Could not undo.'); await load(); say('Removed the new prompt.') } : undefined)
        return
      }
      const before = all.find(p => p.id === draft.id)
      const was = before && currentVersion(before)
      if (!before || !was) return fail(null, 'That prompt is no longer in the library.')
      const meta = { title: draft.title.trim() || before.title, target: draft.target, tags: tagList, source: found }
      const m = await call('update', before.id, meta)
      if (!m?.ok) return fail(m, 'Could not save.')
      let added: number | null = null
      if (text !== was.text || (draft.negative.trim() || '') !== (was.negative || '')) {
        const r = await call('save', { id: before.id, text, negative: draft.negative.trim() || undefined, source: 'edited', approve: true })
        if (!r?.ok) return fail(r, 'Could not save.')
        added = r.existed ? null : r.version
      }
      await load(); setDraft(null)
      say(added ? `Saved as version ${added}. The old wording is kept under Versions.` : 'Saved.', async () => {
        const u = await call('restore', before, { replace: true })
        if (u?.ok === false) return fail(u, 'Could not undo.')
        await load(); say('Put back the way it was.')
      })
    } finally { setBusy('') }
  }
  /** A starter becomes an ordinary prompt of the owner's own. This is the only way one enters the library. */
  const saveCopy = async (s: Starter) => {
    const r = await call('save', starterCopy(s))
    if (!r?.ok) return fail(r, 'Could not save a copy.')
    const id = r.prompt.id
    await load(); showMine(id); setDetailId(was => (was === 'starter:' + s.id ? id : was))
    say(`Saved a copy of "${s.title}" to your prompts.`, async () => { const u = await call('remove', id); if (u?.ok === false) return fail(u, 'Could not undo.'); await load(); say('Removed the copy.') })
  }
  /** The picture on the card: one of the real results below, or none (then the newest real result shows). */
  const setPicture = async (p: Row, item: Preview['items'][number] | null) => {
    const r = await call('update', p.id, { preview: item ? { url: item.url, type: item.type } : null })
    if (!r?.ok) return fail(r, 'Could not change the picture.')
    if (r.pictureMissing) return fail(null, 'That file could not be found, so the picture was not changed.')
    patchLocal(p.id, { preview: r.prompt.preview }); say(item ? 'Picture set.' : 'Picture taken off. The file itself was not touched.')
  }
  const duplicate = async (p: Row) => {
    const r = await call('duplicate', p.id)
    if (!r?.ok) return fail(r, 'Could not make a copy.')
    const id = r.prompt.id
    await load(); if (isBuiltIn(p)) clearFilters()
    reveal.current = true; setFavorites(false); setSelected(id); setDetailId(id)
    say(`Made a copy: ${r.prompt.title}.`, async () => { const u = await call('remove', id); if (u?.ok === false) return fail(u, 'Could not undo.'); setDetailId(was => (was === id ? p.id : was)); await load(); say('Removed the copy.') })
  }
  const remove = async (p: Row) => {
    const r = await call('remove', p.id)
    if (!r?.ok) return fail(r, 'Could not delete.')
    setDetailId(null); await load()
    say(`Deleted "${p.title}".`, r.removed ? async () => { const u = await call('restore', r.removed); if (u?.ok === false) return fail(u, 'Could not put it back.'); await load(); reveal.current = true; setSelected(p.id); say(`Put "${p.title}" back.`) } : undefined)
  }
  const importFile = async () => {
    setBusy('import')
    try { const r = await call('import'); if (r?.cancelled) return; if (!r?.ok) return fail(r, 'Could not import that file.'); await load(); showMine(r.ids?.[0] || null); say(importLine(r)) } finally { setBusy('') }
  }
  const importDropped = async (file: File) => {
    if (file.size > 20 * 1024 * 1024) return fail(null, 'That file is larger than 20 MB.')
    setBusy('import')
    try { const r = await call('importText', await file.text()); if (!r?.ok) return fail(r, 'Could not import that file.'); await load(); showMine(r.ids?.[0] || null); say(importLine(r)) } finally { setBusy('') }
  }
  const [exported, setExported] = useState('')
  // A plain note ("Copied", "Video prompt filled in Figgsfield.") goes away by itself, so it cannot read as stale
  // on return. A note that offers Undo or Show folder stays until the next action.
  useEffect(() => {
    if (!note || note.undo || (exported && note.text.includes(exported))) return
    const t = setTimeout(() => setNote(n => (n === note ? null : n)), 8000)
    return () => clearTimeout(t)
  }, [note, exported])
  // Typing again after the Escape warning means the work is wanted: the next Escape asks again.
  useEffect(() => { setEscArmed(false) }, [draft])
  const exportFile = async (ids?: string[]) => {
    setBusy('export'); setExported('')
    try {
      const r = await call('export', ids)
      if (r?.cancelled) return
      if (!r?.ok) return fail(r, 'Could not export.')
      setExported(r.file); say(`Saved ${r.count === 1 ? '1 prompt' : r.count.toLocaleString('en-US') + ' prompts'} to ${r.file}`)
    } finally { setBusy('') }
  }
  const approve = async (p: Row, v: number) => { const was = p.current; const r = await call('approve', p.id, v); if (!r?.ok) return fail(r, 'Could not switch version.'); await load(); say(`Version ${v} is now in use.`, was != null && was !== v ? async () => { await call('approve', p.id, was); await load(); say(`Version ${was} is in use again.`) } : undefined) }
  const evolve = async (fn: () => Promise<any> | undefined, ok: string) => { try { const r = await fn(); if (r?.ok === false) fail(r, 'That did not work.'); else say(ok) } catch (e: any) { fail(null, e?.message || String(e)) } void load() }
  const undo = async () => { const u = note?.undo; if (!u) return; setNote(null); await u() }

  const move = (delta: number) => { const i = moveIndex(index, delta, shown.length); if (i >= 0 && i !== index) { reveal.current = true; setSelected(shown[i].id) } }
  const onListKey = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    const inSearch = e.currentTarget === searchRef.current
    // Copy, Use and the star on the picked card are real buttons: Enter and Space press them.
    const onButton = !inSearch && e.target !== e.currentTarget
    if (onButton && (e.key === 'Enter' || e.key === ' ')) return
    const go = (delta: number) => { e.preventDefault(); if (onButton) listRef.current?.focus({ preventScroll: true }); move(delta) }
    if (e.key === 'ArrowDown') go(index < 0 ? 1 : cols)
    else if (e.key === 'ArrowUp') go(-cols)
    else if (e.key === 'ArrowRight' && !inSearch) go(1)
    else if (e.key === 'ArrowLeft' && !inSearch) go(-1)
    else if (e.key === 'PageDown') go(cols * 3)
    else if (e.key === 'PageUp') go(-cols * 3)
    else if (e.key === 'Home' && !inSearch) go(-shown.length)
    else if (e.key === 'End' && !inSearch) go(shown.length)
    else if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void copy(current) }
    else if (e.key === ' ' && !inSearch && current) { e.preventDefault(); openCard(current.id) }
    else if (e.key === 'Escape' && inSearch && q) { e.preventDefault(); clearSearch() }
  }
  // The first card of a new search is the picked one, so Enter copies the best match.
  const search = (text: string) => { setQ(text); lastIndex.current = 0; setSelected(null) }
  const clearSearch = () => { search(''); searchRef.current?.focus() }
  const clearFilters = () => { setQ(''); setKind('all'); setTag(null); setFavorites(false); setGroup(null); setAppOnly(false) }
  // Under "Used by the app" only the search narrows the cards, so clearing it stays there.
  const showAll = () => (onApp ? search('') : clearFilters())
  const surprise = () => { const id = surprisePick(shown.map(p => p.id), selected); if (id) { openCard(id); reveal.current = true } }
  const at = shown.findIndex(p => p.id === detailId)
  const step = (delta: number) => { const to = shown[at + delta]; if (at >= 0 && to) { reveal.current = true; setSelected(to.id); setDetailId(to.id); clearNote() } }

  const drop = (e: React.DragEvent) => {
    setOver(false)
    const f = e.dataTransfer.files?.[0]
    if (!f) return
    e.preventDefault()
    if (draft) return fail(null, 'Save or close this prompt first, then drop the file.')
    if (!/\.json$/i.test(f.name)) return fail(null, 'Drop a JSON file of prompts.')
    setDetailId(null)
    void importDropped(f)
  }

  const canSave = !loadErr && prompts !== null
  const setValue = (p: Row, name: string, value: string) => setValues(v => ({ ...v, [p.id]: { ...(own(v, p.id) || {}), [name]: value } }))
  // A built-in prompt is an instruction the app already uses in one place; it is not something to paste into a maker page.
  const placesFor = (p: Row) => (p.feature ? [] : useTargets(kindOf(p.target)))
  const targetGroups = Array.from(new Set(targets.map(t => t.group)))
  const targetKnown = (id: string) => targets.some(t => t.id === id)
  const actionsFor = (p: Row): DetailActions => ({
    copy: () => void copy(p), use: t => void useIn(p, t), saveCopy: () => { if (p.starter) void saveCopy(p.starter) },
    improve: onEnhance && (() => { const text = filledText(p); leaveSheet(); scrollEl?.scrollTo({ top: 0 }); onEnhance(text) }),
    edit: () => startEdit(p), duplicate: () => void duplicate(p), remove: () => void remove(p),
    setTags: next => void setTags(p, next), addTags: typed => addTags(p, typed), setPicture: item => void setPicture(p, item), approve: v => void approve(p, v),
    tune: tries => void evolve(() => api.evolveStart?.({ promptId: p.id, candidates: tries }), `Tuning started on ${p.title}. It runs in the background.`),
    cancelTune: id => void evolve(() => api.evolveCancel?.(id), 'Stopping the tuning run.'),
    approveTune: (id, idx) => void evolve(() => api.evolveApprove?.(id, idx), 'Approved. The app now uses the winner.'),
  })
  const sheetOpen = !away && !!(draft || sheetPrompt)

  // What just happened, in one place: at the foot of the sheet while it is open, else floating over the cards.
  const dismiss = (go: () => void) => <button type="button" className="-my-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full text-faint hover:text-ink" aria-label="Dismiss" title="Dismiss" onClick={go}><X size={14} aria-hidden="true" /></button>
  const message = err ? (
    <p className="flex items-start gap-2 text-body text-bad" role="alert"><AlertCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" /><span className="min-w-0 flex-1 break-words">{err}</span>{dismiss(() => setErr(''))}</p>
  ) : note ? (
    <div className="flex flex-wrap items-center gap-2 text-body text-ink" role="status" data-pl-note>
      <Check size={14} className="shrink-0 text-ok" aria-hidden="true" />
      <span className="min-w-0 break-words">{note.text}</span>
      {note.undo && <button type="button" className="btn btn-sm" onClick={undo} data-pl-undo><Undo2 size={12} aria-hidden="true" /> Undo</button>}
      {exported && note.text.includes(exported) && <button type="button" className="btn btn-sm btn-ghost" onClick={() => api.openPath?.(folderOf(exported))}><FolderOpen size={12} aria-hidden="true" /> Show folder</button>}
      {dismiss(() => setNote(null))}
    </div>
  ) : null

  const head = (
    <header className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <h1 className="page-title">Prompt library</h1>
        <div className="relative min-w-[180px] flex-1">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" aria-hidden="true" />
          <input ref={searchRef} className="input w-full !pl-8 !pr-10" type="text" role="searchbox" value={q} placeholder={onStarters ? 'Search ready made prompts' : 'Search your prompts'} aria-label={onStarters ? 'Search ready made prompts' : 'Search your prompts'} aria-controls={shown.length ? 'pl-listbox' : undefined} aria-activedescendant={current ? 'pl-row-' + current.id : undefined} autoComplete="off" spellCheck={false}
            onChange={e => search(e.target.value)} onKeyDown={onListKey} onFocus={() => setSearchFocus(true)} onBlur={() => setSearchFocus(false)} data-pl-search />
          {q ? <button type="button" className="absolute right-1 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded-full text-faint hover:text-ink" aria-label="Clear search" title="Clear" onClick={clearSearch}><X size={14} aria-hidden="true" /></button>
            : <kbd className="kbd absolute right-2 top-1/2 -translate-y-1/2" aria-hidden="true">/</kbd>}
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className="btn" onClick={surprise} disabled={!shown.length} aria-label="Surprise me" title="Open any one of the cards below" data-pl-surprise><Dices size={16} aria-hidden="true" /> <span className="hidden @3xl:inline">Surprise me</span></button>
          <button ref={newRef} type="button" className="btn btn-accent" onClick={startNew} disabled={!canSave} data-pl-new><Plus size={14} aria-hidden="true" /> New prompt</button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><button type="button" className="btn" disabled={!!busy || !canSave} data-pl-more>{busy ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <MoreHorizontal size={14} aria-hidden="true" />} More</button></DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem onSelect={() => void importFile()} title="Nothing you have saved is replaced." data-pl-import><Upload size={14} aria-hidden="true" /> Import from a file</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void exportFile()} disabled={!all.length} data-pl-export><Download size={14} aria-hidden="true" /> Export all to a file</DropdownMenuItem>
              {filtered && !onStarters && shown.length > 0 && <DropdownMenuItem onSelect={() => void exportFile(shown.map(p => p.id))} data-pl-export-shown><Download size={14} aria-hidden="true" /> Export the {shown.length.toLocaleString('en-US')} shown</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <p className="text-caption text-faint" data-pl-tips>Click a card to open it. <kbd className="kbd">/</kbd> searches, the arrow keys move, Enter copies, Space opens. Saved on this PC.</p>
    </header>
  )

  const warnings = (warn || loadErr) && (
    <div className="space-y-2" data-pl-status>
      {warn && <p className="flex items-start gap-2 text-caption text-warn" role="status"><AlertCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" /><span className="min-w-0 break-words">{warn}</span><button type="button" className="btn btn-sm btn-ghost btn-icon -my-1 shrink-0" aria-label="Dismiss" onClick={() => setWarn('')}><X size={12} aria-hidden="true" /></button></p>}
      {loadErr && <p className="flex items-center gap-2 text-body text-bad" role="alert"><AlertCircle size={14} className="shrink-0" aria-hidden="true" /><span className="min-w-0 break-words">{loadErr}</span><button type="button" className="btn btn-sm shrink-0" onClick={retry}>Try again</button></p>}
    </div>
  )

  const pickKind = (k: KindFilter) => { setAppOnly(false); setKind(was => (was === k ? 'all' : k)) }
  const tagOn = tag ? tags.find(t => t.tag.toLowerCase() === tag.toLowerCase()) : undefined
  const pills = onStarters ? (
    <>
      {ready.length > 0 && <CategoryPill icon={LayoutGrid} label="All" count={ready.length} on={!group} onClick={() => setGroup(null)} />}
      {groups.map(g => <CategoryPill key={g.group} icon={GROUP_ICON[g.group] || Sparkles} label={g.group} count={g.count} on={group === g.group} onClick={() => setGroup(was => (was === g.group ? null : g.group))} data-pl-group={g.group} />)}
    </>
  ) : (
    <>
      {saved.length > 0 && <CategoryPill icon={LayoutGrid} label="All" count={saved.length} on={!onApp && kind === 'all' && !favorites && !tag} onClick={() => { setAppOnly(false); setKind('all'); setFavorites(false); setTag(null) }} />}
      {stars > 0 && <CategoryPill icon={Star} label="Favourites" count={stars} on={!onApp && favorites} onClick={() => { setFavorites(f => onApp || !f); setAppOnly(false) }} data-pl-favorites />}
      {kinds.map(k => <CategoryPill key={k.kind} icon={KIND_ICON[k.kind]} label={KIND_LABEL[k.kind]} count={k.count} on={!onApp && kind === k.kind} onClick={() => (onApp ? (setAppOnly(false), setKind(k.kind)) : pickKind(k.kind))} data-pl-kind={k.kind} />)}
      {tags.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild><button type="button" className="btn btn-sm" aria-pressed={!onApp && !!tagOn} aria-label={tagOn && !onApp ? 'Tag: ' + tagOn.tag : undefined} data-pl-tagbar><Tag size={14} aria-hidden="true" /> <span className="max-w-[16ch] truncate">{tagOn && !onApp ? tagOn.tag : 'Tags'}</span> <ChevronDown size={12} aria-hidden="true" /></button></DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-[50vh] overflow-y-auto">
            <DropdownMenuRadioGroup value={tag?.toLowerCase() || ''} onValueChange={v => { setAppOnly(false); setTag(v || null) }}>
              <DropdownMenuRadioItem value="">Any tag</DropdownMenuRadioItem>
              {tags.map(t => <DropdownMenuRadioItem key={t.tag} value={t.tag.toLowerCase()}>{t.tag} <span className="ml-auto pl-4 text-caption text-faint tabular-nums">{t.count}</span></DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {builtIn.length > 0 && <CategoryPill icon={Cog} label="Used by the app" count={builtIn.length} on={onApp} onClick={() => setAppOnly(a => !a)} title="Rules this app follows when it writes for you. You can change them." data-pl-app />}
    </>
  )

  const form = draft && (
    <>
      <div className="@container min-h-0 flex-1 space-y-4 overflow-y-auto p-4" data-pl-form={draft.id || 'new'} onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void saveDraft() } }}>
        <DialogTitle className="pr-0">{draft.id ? 'Edit prompt' : 'New prompt'}</DialogTitle>
        <DialogDescription>{draft.id ? 'The old words are kept under Versions.' : 'Write it once, then use it again whenever you like.'}</DialogDescription>
        <label className="grid gap-2"><span className="field-label">Name</span>
          <input ref={titleRef} className="input w-full" value={draft.title} maxLength={120} placeholder="Left empty, the first words are used" onChange={e => setDraft({ ...draft, title: e.target.value })} /></label>
        <label className="grid gap-2"><span className="field-label">Prompt</span>
          <textarea className="input w-full !py-2 leading-relaxed" rows={8} value={draft.text} maxLength={MAX_PROMPT} spellCheck={false} placeholder="Write the prompt. Put a part you change each time in brackets, like [subject] or [subject: a red fox]." onChange={e => setDraft({ ...draft, text: e.target.value })} data-pl-text />
          <span className="text-caption text-faint tabular-nums">{draft.text.length.toLocaleString('en-US')} of {MAX_PROMPT.toLocaleString('en-US')} letters</span></label>
        <label className="grid gap-2"><span className="field-label">Made for</span>
          <select className="input w-full" value={draft.target} onChange={e => setDraft({ ...draft, target: e.target.value })}>
            {!targetKnown(draft.target) && <option value={draft.target}>{draft.target}</option>}
            {targetGroups.map(g => <optgroup key={g} label={g}>{targets.filter(t => t.group === g).map(t => <option key={t.id} value={t.id}>{t.label}</option>)}</optgroup>)}
          </select></label>
        {draft.id && all.find(p => p.id === draft.id)?.feature && <p className="text-caption text-dim">The app uses this prompt for {all.find(p => p.id === draft.id)!.feature}. Saving puts your wording in use there.</p>}
        <Fold title="More" hint={moreFields ? undefined : 'Tags, words to avoid, where you found it'} open={moreFields} onToggle={() => setMoreFields(m => !m)} data-pl-form-more>
          <label className="grid gap-2"><span className="field-label">Tags</span>
            <input className="input w-full" value={draft.tags} placeholder="portrait, night, client name" onChange={e => setDraft({ ...draft, tags: e.target.value })} /></label>
          <label className="grid gap-2"><span className="field-label">Avoid</span>
            <input className="input w-full" value={draft.negative} maxLength={2000} placeholder="What the picture should not have" onChange={e => setDraft({ ...draft, negative: e.target.value })} /></label>
          <div className="grid gap-4 @md:grid-cols-2">
            <label className="grid gap-2"><span className="field-label">Found at</span>
              <input className="input w-full" type="url" value={draft.url} maxLength={2000} placeholder="https://" onChange={e => setDraft({ ...draft, url: e.target.value })} data-pl-source-url /></label>
            <label className="grid gap-2"><span className="field-label">Written by</span>
              <input className="input w-full" value={draft.by} maxLength={120} placeholder="Leave empty for your own" onChange={e => setDraft({ ...draft, by: e.target.value })} data-pl-source-by /></label>
          </div>
        </Fold>
      </div>
      <footer className="space-y-3 border-t border-line p-4">
        {message}
        {escArmed && <p className="text-caption text-warn" role="status" data-pl-esc-warn>Not saved yet. Press Escape again to drop what you typed. The close button does the same.</p>}
        <div className="flex items-center gap-2">
          <button type="button" className="btn btn-accent btn-lg min-w-0 flex-1" onClick={saveDraft} disabled={!draft.text.trim() || busy === 'save'} title="Ctrl Enter" data-pl-save>{busy === 'save' ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />} Save</button>
          <button type="button" className="btn btn-lg" onClick={() => setDraft(null)}>Cancel</button>
        </div>
      </footer>
    </>
  )

  const sheet = (
    <Dialog open={sheetOpen} onOpenChange={o => { if (!o) closeSheet() }}>
      <DialogContent ref={sheetRef} hideClose overlayClassName="backdrop-blur-none"
        className="left-auto right-2 top-2 flex h-[calc(100vh-16px)] w-[min(560px,calc(100vw-16px))] translate-x-0 translate-y-0 flex-col overflow-hidden p-0" data-pl-sheet
        onOpenAutoFocus={e => { e.preventDefault(); (draft ? titleRef : sheetRef).current?.focus() }}
        onCloseAutoFocus={e => { e.preventDefault(); if (backTo.current === 'new') newRef.current?.focus({ preventScroll: true }); else if (backTo.current === 'list') (listRef.current || searchRef.current)?.focus({ preventScroll: true }) }}
        // A click beside a form never drops typed words, and the second half of a double click on a card does not close what the first half opened.
        onPointerDownOutside={e => { if (draft || Date.now() - openedAt.current < 400) e.preventDefault() }}
        onEscapeKeyDown={e => { if (!draft) return; e.preventDefault(); if (!escArmed && JSON.stringify(draft) !== draftBase.current) setEscArmed(true); else setDraft(null) }}
        onKeyDown={e => { if (draft || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || editable(e.target) || (e.target as HTMLElement).closest('[role="menu"]')) return; if (e.key === 'ArrowRight') { e.preventDefault(); step(1) } else if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1) } }}>
        <div className="flex items-center gap-2 border-b border-line px-4 py-2">
          {!draft && sheetPrompt && <>
            {/* These stay pressable at either end, so the cursor never falls out of the sheet. */}
            <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label="Previous prompt" title="Previous (Left arrow)" aria-disabled={at <= 0} onClick={() => step(-1)} data-pl-prev><ChevronLeft size={16} aria-hidden="true" className={at <= 0 ? 'opacity-40' : ''} /></button>
            <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label="Next prompt" title="Next (Right arrow)" aria-disabled={at < 0 || at >= shown.length - 1} onClick={() => step(1)} data-pl-next><ChevronRight size={16} aria-hidden="true" className={at < 0 || at >= shown.length - 1 ? 'opacity-40' : ''} /></button>
            {at >= 0 && <span className="text-caption text-faint tabular-nums" aria-live="polite">{at + 1} of {shown.length.toLocaleString('en-US')}</span>}
          </>}
          <span className="flex-1" />
          {!draft && sheetPrompt && !sheetPrompt.starter && <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-pressed={!!sheetPrompt.favorite} aria-label={sheetPrompt.favorite ? 'Remove from favourites' : 'Add to favourites'} title={sheetPrompt.favorite ? 'Remove from favourites' : 'Add to favourites'} onClick={() => toggleStar(sheetPrompt)} data-pl-star>
            <Star size={16} aria-hidden="true" className={sheetPrompt.favorite ? 'text-accent' : ''} fill={sheetPrompt.favorite ? 'currentColor' : 'none'} /></button>}
          <DialogClose className="btn btn-sm btn-ghost btn-icon" aria-label="Close" title="Close"><X size={16} aria-hidden="true" /></DialogClose>
        </div>
        {form || (sheetPrompt && <>
          <PromptDetails prompt={sheetPrompt} picture={cardPicture(sheetPrompt, own(previews, sheetPrompt.id))} preview={own(previews, sheetPrompt.id)} jobs={jobs.filter(j => j.promptId === sheetPrompt.id)} values={valuesFor(sheetPrompt)} targets={targets}
            onValue={(n, v) => setValue(sheetPrompt, n, v)} act={actionsFor(sheetPrompt)} />
          <footer className="space-y-3 border-t border-line p-4">
            {message}
            <DetailButtons prompt={sheetPrompt} places={placesFor(sheetPrompt)} act={actionsFor(sheetPrompt)} />
          </footer>
        </>)}
      </DialogContent>
    </Dialog>
  )

  const card = (p: Row, i: number) => {
    const on = p.id === current?.id
    const lit = active === p.id || (on && (listFocus || searchFocus))
    const job = jobs.find(j => j.promptId === p.id && isLive(j))
    const place = placesFor(p)[0]
    // On the picked card these can be reached with Tab; on the others they are for the pointer.
    const tab = on ? 0 : -1
    const show = 'transition-opacity duration-150 motion-reduce:transition-none ' + (lit ? 'opacity-100' : 'invisible opacity-0')
    return (
      <div key={p.id} id={'pl-row-' + p.id} role="option" aria-selected={on} aria-posinset={i + 1} aria-setsize={shown.length} aria-label={p.title + (p.favorite ? ', favourite' : '') + '. ' + (p.starter ? KIND_LABEL[p.starter.kind] + '. ' + p.starter.goodFor : cardFacts(p))} data-prompt={p.id} onClick={() => openCard(p.id)}
        onMouseEnter={() => setActive(p.id)} onMouseLeave={() => setActive(a => (a === p.id ? null : a))}
        className={'min-w-0 cursor-pointer overflow-hidden rounded-2xl border bg-surface transition-[border-color,box-shadow] duration-150 motion-reduce:transition-none ' + (on && lit && active !== p.id ? 'border-accent shadow-[0_0_0_2px_var(--focus-ring)]' : lit ? 'border-[color-mix(in_srgb,var(--color-accent)_60%,var(--color-line))] shadow-[var(--shadow-card)]' : 'border-line')}>
        <PromptCard prompt={p} picture={cardPicture(p, own(previews, p.id))} playing={lit} height={cardHeight - 2} about={p.starter ? p.starter.goodFor : rowFacts(p) + ((p.tags || []).length ? ' · ' + (p.tags || []).join(', ') : '')}
          badge={job && <Pill tone={STATUS[job.status].tone}>{STATUS[job.status].word}</Pill>}
          corner={(
            <div className="absolute right-2 top-2 flex items-center gap-1" onClick={e => e.stopPropagation()}>
              {place && <button type="button" tabIndex={tab} className={'result-act ' + show} aria-label={'Use in ' + place.label} title={'Use in ' + place.label} onClick={() => void useIn(p, place)} data-pl-quick-use><Send size={12} aria-hidden="true" /> Use</button>}
              <button type="button" tabIndex={tab} className={'result-act ' + show} aria-label="Copy" title="Copy" onClick={() => void copy(p)} data-pl-quick-copy><Copy size={12} aria-hidden="true" /></button>
              {!p.starter && <button type="button" tabIndex={tab} className={'result-act ' + (p.favorite ? '' : show)} aria-pressed={!!p.favorite} aria-label={p.favorite ? 'Remove from favourites' : 'Add to favourites'} title={p.favorite ? 'Remove from favourites' : 'Add to favourites'} onClick={() => void toggleStar(p)} data-pl-quick-star>
                <Star size={12} aria-hidden="true" fill={p.favorite ? 'currentColor' : 'none'} /></button>}
            </div>
          )} />
      </div>
    )
  }

  const empty = !onStarters && !onApp && !saved.length && !loadErr
  // Nothing here, but maybe in the other places: say where instead of a dead end.
  const elsewhere = q && !shown.length && !empty ? [
    { label: 'Ready made', count: onStarters ? 0 : filterPrompts(ready, { q }).length, go: () => { setGroup(null); goTab('starters') } },
    { label: 'Your prompts', count: onStarters || onApp ? filterPrompts(saved, { q }).length : 0, go: () => { setAppOnly(false); setKind('all'); setTag(null); setFavorites(false); goTab('mine') } },
    { label: 'Used by the app', count: onApp ? 0 : filterPrompts(builtIn, { q }).length, go: () => { goTab('mine'); setAppOnly(true) } },
  ].filter(e => e.count > 0) : []

  const ways = [
    { icon: Pencil, title: 'Write one', text: 'Type the words you like and give them a name.', button: 'New prompt', go: startNew, off: !canSave },
    { icon: Sparkles, title: 'Keep one that worked', text: 'Open a result you like in Figgsfield and press Save prompt. Its picture comes along.', button: 'Open Figgsfield', go: () => onOpenPlace?.('studio'), off: !onOpenPlace },
    { icon: CopyPlus, title: 'Copy a ready made one', text: 'Open a card, press the three dots and pick Save a copy. Then change it to suit you.', button: 'See ready made', go: () => { clearFilters(); goTab('starters') }, off: !ready.length },
  ]

  return (
    <section ref={root} className="@container relative space-y-4" aria-label="Prompt library" data-testid="prompt-library" data-prompt-library
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false) }} onDrop={drop}>
      {head}
      {warnings}
      {!loaded ? <div className="card flex items-center gap-2 p-6 text-body text-dim" role="status"><Loader2 size={14} className="spin" aria-hidden="true" /> Loading your prompts</div> : (
        <Tabs value={scope} onValueChange={v => goTab(v as LibraryTab)} className="space-y-3" data-pl-list>
          {/* The tabs and pills stay on top while the cards scroll under them. */}
          <div ref={barRef} className="sticky top-0 z-10 -mx-1 flex flex-wrap items-center gap-x-4 gap-y-2 bg-bg px-1 py-2">
            <TabsList aria-label="Which prompts">
              <TabsTrigger value="starters" data-pl-tab="starters">Ready made {starters && <span className="font-normal tabular-nums text-faint">{ready.length}</span>}</TabsTrigger>
              <TabsTrigger value="mine" data-pl-tab="mine">Your prompts {!loadErr && <span className="font-normal tabular-nums text-faint">{saved.length}</span>}</TabsTrigger>
            </TabsList>
            <div className="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label="Show only" data-pl-pills>{pills}</div>
            {filtered && !empty && <div className="flex items-center gap-2 text-caption text-faint">
              <span role="status" data-pl-count>{countLine(shown.length, pool.length, true)}</span>
              <button type="button" className="min-h-6 underline underline-offset-2 hover:text-ink" onClick={showAll}>Show all</button>
            </div>}
          </div>
          <TabsContent value={scope} tabIndex={-1} className="focus:outline-none">
            <div ref={wrapRef} className="space-y-4">
              {shown.length > 0 && (
                <div ref={listRef} id="pl-listbox" role="listbox" tabIndex={0} aria-label={onStarters ? 'Ready made prompts' : onApp ? 'Prompts the app uses' : 'Your prompts'} aria-activedescendant={current ? 'pl-row-' + current.id : undefined} onKeyDown={onListKey}
                  onFocus={() => setListFocus(true)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setListFocus(false) }}
                  className="relative w-full focus:outline-none" style={{ height: virt.getTotalSize() }}>
                  {virt.getVirtualItems().map(row => (
                    <div key={cols + ':' + row.index} role="presentation" className="absolute left-0 right-0 top-0 grid" style={{ transform: `translateY(${row.start - box.margin}px)`, gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap: CARD_GAP }}>
                      {rowSlice(shown, row.index, cols).map((p, i) => card(p, row.index * cols + i))}
                    </div>
                  ))}
                </div>
              )}
              {empty && (
                <div className="py-6" data-pl-empty>
                  <div className="mx-auto max-w-[60ch] text-center">
                    <BookMarked size={24} className="mx-auto text-accent" aria-hidden="true" />
                    <h2 className="mt-3 text-heading font-semibold">Your own prompts live here</h2>
                    <p className="mt-1 text-body text-dim">A saved prompt is a set of words you liked, kept so you can use it again. There are three ways to get one.</p>
                  </div>
                  <ul className="mt-6 grid gap-4 @2xl:grid-cols-3">
                    {ways.map(w => (
                      <li key={w.title} className="card flex flex-col items-start gap-2 p-4">
                        <w.icon size={20} className="text-accent" aria-hidden="true" />
                        <h3 className="text-section font-semibold">{w.title}</h3>
                        <p className="flex-1 text-body text-dim">{w.text}</p>
                        <button type="button" className="btn mt-2" onClick={w.go} disabled={w.off}>{w.button}</button>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-4 text-center text-caption text-faint">Have a JSON file of prompts? Drop it on this page.</p>
                </div>
              )}
              {!shown.length && !empty && (onStarters || !loadErr) && (
                <div className="px-4 py-12 text-center" data-pl-nomatch>
                  <p className="text-body text-dim">{onStarters && !starters ? 'Loading the ready made prompts' : onStarters && !ready.length ? 'The ready made prompts did not load.' : 'Nothing matches.'}</p>
                  <div className="mt-3 flex flex-wrap justify-center gap-2">
                    {elsewhere.map(e => <button key={e.label} type="button" className="btn btn-sm" onClick={e.go}>{e.count.toLocaleString('en-US')} in {e.label}</button>)}
                    {filtered && <button type="button" className="btn btn-sm" onClick={showAll}>Show all</button>}
                    {onStarters && starters && !ready.length && <button type="button" className="btn btn-sm" onClick={retry}>Try again</button>}
                  </div>
                </div>
              )}
              {onStarters && shown.length > 0 && <GuidesLine guides={guides} />}
            </div>
          </TabsContent>
        </Tabs>
      )}
      {(over || (message && !sheetOpen)) && (
        <div className="pointer-events-none sticky bottom-4 z-20 flex justify-center">
          <div className="glass-strong pointer-events-auto max-w-[min(100%,640px)] rounded-xl px-4 py-2" data-pl-toast>
            {over ? <p className="flex items-center gap-2 text-body text-ink"><Upload size={14} aria-hidden="true" /> Drop the JSON file to add its prompts</p> : message}
          </div>
        </div>
      )}
      {sheet}
    </section>
  )
}

export default PromptLibrary
