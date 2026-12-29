// Editor: a timeline video editor that runs on this PC. Bring in videos and sounds, place and trim them
// on lanes (overlay, video, text, captions, music, sound), add text, fades and transitions, and export.
// Every edit is one step on an undo list (lib/editorTimeline.ts); edits are written to a recovery file
// within a second and to the project a little later. The monitor, the play preview and the export all
// render through one ffmpeg graph in the main process (editor-graph.cjs), so what you see is what you get.
// Nothing here asks again and again: progress, captions and finished exports are pushed.
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, Captions, CopyPlus, Download, Film, FolderOpen, Keyboard, Loader2, Magnet, Minus, Plus, Redo2, Scissors, Trash2, Type, Undo2 } from 'lucide-react'
import { cc, type EditorExportJob, type EditorExportRecord, type EditorHistoryJson, type EditorProject, type EditorProjectMeta } from '../lib/api'
import { fileUrl } from '../lib/fileUrl'
import { onFileSent } from '../lib/sendFile'
import { useViewVisible } from '../lib/visibility'
import { Popover, PopoverContent, PopoverTrigger } from '../design/ui/popover'
import { EditorLive } from '../components/EditorLive'
import { EditorTimeline, type EditorSel, type Strip, type Wave } from '../components/EditorTimeline'
import { EditorInspector } from '../components/EditorInspector'
import { EditorMediaBin, loadFacts } from '../components/EditorMediaBin'
import { EditorExport, ExportRow } from '../components/EditorExport'
import { newText } from '../lib/editorLive'
import {
  actionFor, addMarker, addText, captionsFollow, duplicateItem, emptyHistory, freeStart, itemEnd, itemLen, nextMarker, nextShuttle, projectLength, record, redo as redoStep, removeItem, removeText, rippleDelete,
  setText, moveItemFree, moveText, snapFrame, splitAt, splitItem, splitText, trackKind, trimTo, undo as undoStep, type HistoryState,
} from '../lib/editorTimeline'
import { VIDEO_HELPER, useHelpers } from '../lib/helpers'
import { HelpersNote } from '../components/GetHelpers'
import { PageHeader } from '../components/ui'
import { KEY_HELP, addToBin, baseName, binFiles, clampZoom, fmtClock, placeFile, savedWord, sortDropped, usesOf, whenWord, zoomToFit, type DropInfo } from '../lib/editorView'

const api = () => cc() as any
type Navigate = (to: string) => void
const strip = (p: EditorProject): EditorProject => { const { clips: _c, ...rest } = p as EditorProject & { clips?: unknown }; return rest as EditorProject }
const NEW_SHAPES = [
  { id: '9x16', label: 'Vertical', ratio: '9:16', width: 1080, height: 1920 },
  { id: '1x1', label: 'Square', ratio: '1:1', width: 1080, height: 1080 },
  { id: '16x9', label: 'Wide', ratio: '16:9', width: 1920, height: 1080 },
]

/** A project card on the start page: a real frame of its first clip. */
function ProjectCard({ m, onOpen, onDelete }: { m: EditorProjectMeta; onOpen: () => void; onDelete: () => void }) {
  const [poster, setPoster] = useState<string | null>(null)
  const [ask, setAsk] = useState(false)
  useEffect(() => { let dead = false; if (m.cover) void loadFacts(m.cover).then(f => { if (!dead) setPoster(f.poster) }); return () => { dead = true } }, [m.cover])
  return (
    <li className="card overflow-hidden" data-testid="editor-project-card">
      <button type="button" onClick={onOpen} className="block w-full text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-accent)]" data-testid="editor-project-button">
        <div className="relative grid aspect-video place-items-center overflow-hidden bg-black">
          {poster ? <img src={fileUrl(poster)} alt={'A frame of ' + m.name} draggable={false} className="absolute inset-0 h-full w-full object-contain" data-project-poster /> : <Film size={20} className="text-white/50" aria-hidden="true" />}
        </div>
        <div className="px-3 pt-2">
          <div className="truncate text-body font-semibold text-ink">{m.name}</div>
          <div className="truncate text-caption text-faint">{m.clipCount ? `${m.clipCount} ${m.clipCount === 1 ? 'clip' : 'clips'} · ${fmtClock(m.duration)}` : 'Empty'} · {m.width} x {m.height} · {whenWord(m.ts)}</div>
        </div>
      </button>
      <div className="flex items-center justify-end gap-2 px-3 pb-2 pt-2">
        {ask ? (<>
          <span className="mr-auto text-caption text-dim">Delete this project? Your files stay.</span>
          <button type="button" className="btn btn-sm" onClick={() => setAsk(false)}>Keep</button>
          <button type="button" className="btn btn-sm" onClick={onDelete} data-testid="editor-project-delete-yes">Delete</button>
        </>) : <button type="button" className="btn btn-sm btn-ghost btn-icon" onClick={() => setAsk(true)} aria-label={'Delete the project ' + m.name} title="Delete this project"><Trash2 size={14} /></button>}
      </div>
    </li>
  )
}

/** One plain line about files the editor could not open. */
const couldNotRead = (files: string[], why = '') => files.length === 1
  ? `${baseName(files[0])}: ${why || 'This file could not be read. It may be damaged, or not a video, picture or sound.'}`
  : `${files.length} files could not be read and were left out: ${files.map(baseName).slice(0, 3).join(', ')}${files.length > 3 ? ' and more' : ''}.`

export function Editor({ onNavigate }: { onNavigate?: Navigate }) {
  void onNavigate
  const [meta, setMeta] = useState<EditorProjectMeta[] | null>(null)
  const [project, setProjectState] = useState<EditorProject | null>(null)
  const [history, setHistoryState] = useState<HistoryState>(emptyHistory())
  const [err, setErr] = useState('')
  const [note, setNote] = useState('')
  const [exportJob, setExportJob] = useState<EditorExportJob | null>(null)
  const [exports, setExports] = useState<EditorExportRecord[]>([])
  const [exportOpen, setExportOpen] = useState(false)
  const [sel, setSel] = useState<EditorSel>(null)
  const [t, setT] = useState(0)
  const [shuttle, setShuttle] = useState(0)
  const [pps, setPps] = useState(40)
  const [snapOn, setSnapOn] = useState(true)
  const [waves, setWaves] = useState<Record<string, Wave>>({})
  const [strips, setStrips] = useState<Record<string, Strip>>({})
  const [styles, setStyles] = useState<{ id: string; name: string }[]>([])
  const [recovery, setRecovery] = useState<{ at: number; project: EditorProject; history: EditorHistoryJson | null } | null>(null)
  const [saved, setSaved] = useState<'saved' | 'saving' | 'error'>('saved')
  const [capBusy, setCapBusy] = useState('')
  const [capError, setCapError] = useState('')
  const [regenBusy, setRegenBusy] = useState('')
  const [busy, setBusy] = useState(false)
  const [homePlay, setHomePlay] = useState<EditorExportRecord | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const tlBox = useRef<HTMLDivElement>(null)
  const projRef = useRef<EditorProject | null>(null)
  const histRef = useRef<HistoryState>(emptyHistory())
  const setProject = (p: EditorProject | null) => { projRef.current = p; setProjectState(p) }
  const setHistory = (h: HistoryState) => { histRef.current = h; setHistoryState(h) }
  const tRef = useRef(t); tRef.current = t
  const selRef = useRef(sel); selRef.current = sel

  const load = useCallback(async () => {
    const r = await api().editorList?.()
    if (!r) { setErr('Restart LimeSauce once to load the editor.'); setMeta([]); return }
    if (r.locked) { setErr('LimeSauce is locked. Unlock it first.'); setMeta([]); return }
    setMeta(r.projects || [])
    if (r.export) setExportJob(r.export)
  }, [])

  // --- saving: the recovery file fast, the project a little later --------------------------------
  const timers = useRef<{ j?: ReturnType<typeof setTimeout>; s?: ReturnType<typeof setTimeout> }>({})
  const scheduleSave = useCallback(() => {
    setSaved('saving')
    clearTimeout(timers.current.j); clearTimeout(timers.current.s)
    timers.current.j = setTimeout(() => { const p = projRef.current; if (p) api().editorAutosave?.(strip(p), histRef.current) }, 300)
    timers.current.s = setTimeout(async () => {
      const p = projRef.current; if (!p) return
      const r = await api().editorSave?.(strip(p))
      setSaved(r?.ok ? 'saved' : 'error')
      if (!r?.ok) setErr(r?.error || 'Could not save the project.')
    }, 1500)
  }, [])
  const flushSave = async () => {
    clearTimeout(timers.current.j); clearTimeout(timers.current.s)
    const p = projRef.current; if (!p) return
    await api().editorAutosave?.(strip(p), histRef.current)
    const r = await api().editorSave?.(strip(p)); setSaved(r?.ok ? 'saved' : 'error')
  }
  useEffect(() => () => { clearTimeout(timers.current.j); clearTimeout(timers.current.s); const p = projRef.current; if (p) void api().editorSave?.(strip(p)) }, [])

  /** Every edit goes through here: one step on the undo list, then autosave. */
  const commit = useCallback((label: string, changed: EditorProject) => {
    const prev = projRef.current; if (!prev) return
    const next = captionsFollow(prev, changed)
    const h = record(histRef.current, label, prev, next)
    if (h === histRef.current) return
    setHistory(h); setProject(next); setNote(label); scheduleSave()
  }, [scheduleSave])
  const doUndo = () => { const p = projRef.current; if (!p) return; const r = undoStep(histRef.current, p); if (!r) return; setHistory(r.history); setProject(r.project); setNote('Undid: ' + r.label); scheduleSave() }
  const doRedo = () => { const p = projRef.current; if (!p) return; const r = redoStep(histRef.current, p); if (!r) return; setHistory(r.history); setProject(r.project); setNote('Did again: ' + r.label); scheduleSave() }

  const enter = (p: EditorProject, hist: EditorHistoryJson | null = null) => {
    setProject(p); setHistory(hist && Array.isArray(hist.undo) ? (hist as unknown as HistoryState) : emptyHistory())
    setSel(null); setT(0); setShuttle(0); setNote(''); setErr(''); setSaved('saved'); setCapBusy(''); setCapError(''); setRegenBusy(''); setRecovery(null)
    // Show the whole edit to start with.
    requestAnimationFrame(() => { const w = tlBox.current?.clientWidth || 1100; setPps(zoomToFit(Math.max(10, projectLength(p)), w - 110)) })
  }
  const openProject = async (id: string) => {
    setErr('')
    const r = await api().editorOpen?.(id)
    if (!r?.ok || !r.project) { setErr(r?.error || 'Could not open that project.'); return }
    enter(r.project, r.history || null)
    setRecovery(r.recovery || null)
  }
  const newProject = async (s: { label: string; width: number; height: number }) => {
    setErr('')
    const day = 'Edit ' + new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    let name = day
    for (let n = 2; (meta || []).some(m => m.name === name); n++) name = `${day} (${n})`
    const r = await api().editorCreate?.({ name, width: s.width, height: s.height, fps: 30 })
    if (r?.ok && r.project) enter(r.project); else setErr(r?.error || 'Could not make the project.')
  }
  const newFromFiles = useCallback(async (files: string[], from = '') => {
    setErr('')
    const r = await api().editorCreateFrom?.({ files })
    if (r?.ok && r.project) { enter(r.project); setNote(from ? 'Opened from ' + from : 'New project'); if (r.skipped?.length) setErr(couldNotRead(r.skipped)); void load() }
    else setErr(r?.error || 'Could not open that file in the editor.')
  }, [load]) // eslint-disable-line react-hooks/exhaustive-deps
  /** Files dropped on the start page open as a new project, like Start from files. */
  const [dropping, setDropping] = useState(false)
  const dropStart = async (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault(); setDropping(false)
    const { good, note: refused } = sortDropped([...(e.dataTransfer.files || [])].map(f => (window as any).cc?.pathForFile?.(f) || ''))
    if (good.length && !busy) { setBusy(true); await newFromFiles(good).finally(() => setBusy(false)) }
    if (refused) setErr(was => [refused, was].filter(Boolean).join(' '))
  }
  const openFiles = async () => {
    setBusy(true)
    const r = await api().editorPickMany?.().catch(() => null)
    setBusy(false)
    if (!r?.ok) { if (r?.error) setErr(r.error); return }
    const files = (r.files || []).map((f: { path: string }) => f.path)
    if (files.length) await newFromFiles(files)
  }
  const backHome = async () => { setShuttle(0); await flushSave(); setProject(null); void load() }
  const delProject = async (id: string) => { await api().editorDelete?.(id); void load() }

  // The project list is read when the page comes on screen (first time, and each time you come back to it),
  // so a project made by another tool is there. Playback stops when you leave the page.
  const visible = useViewVisible()
  useEffect(() => { if (!visible) { setShuttle(0); return } if (!projRef.current) void load() }, [visible, load])
  useEffect(() => {
    api().editorStyles?.().then((r: any) => r?.ok && setStyles(r.styles || []))
    api().editorExports?.().then((r: any) => r?.ok && setExports(r.exports || []))
    const offs = [
      // "Send to Editor" from another tool: the file becomes a new project.
      onFileSent('editor', file => { void (async () => { if (projRef.current) await flushSave(); await newFromFiles([file], 'another tool') })() }),
      api().onEditorExport?.((job: EditorExportJob | null) => setExportJob(job)),
      api().onEditorExports?.((list: EditorExportRecord[]) => setExports(list || [])),
      api().onEditorCaptions?.((s: any) => { const p = projRef.current; if (p && s.projectId === p.id) { commit('Make captions', { ...p, captions: { enabled: true, styleId: s.styleId, words: s.words } }); setCapBusy(''); setCapError(''); setSel({ kind: 'captions', id: 'c1' }) } }),
      api().onEditorCaptionsJob?.((s: any) => { const p = projRef.current; if (p && s.projectId === p.id) { setCapBusy(''); setCapError(s.status === 'done' ? '' : s.status === 'cancelled' ? 'Captions were cancelled.' : 'Captions could not be made: ' + (s.error || s.status)) } }),
      api().onEditorRegenJob?.((s: any) => { const p = projRef.current; if (p && s.projectId === p.id) setRegenBusy(s.status === 'done' || s.status === 'cancelled' ? '' : 'The new take stopped: ' + (s.error || s.status)) }),
      api().onEditorChanged?.(async (s: any) => {
        const p = projRef.current; if (!p || s.projectId !== p.id) return
        const r = await api().editorOpen?.(p.id); if (r?.ok && r.project) commit('New take', { ...p, items: r.project.items }); setRegenBusy('')
      }),
    ]
    return () => { offs.forEach(o => o && o()) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Waveforms and frame strips: once per file (made by ffmpeg in the main process and cached on disk).
  const asked = useRef<{ wave: Set<string>; strip: Set<string> }>({ wave: new Set(), strip: new Set() })
  useEffect(() => {
    if (!project) return
    for (const it of project.items) {
      if (it.hasAudio !== false && !asked.current.wave.has(it.source)) {
        asked.current.wave.add(it.source)
        api().editorWave?.(it.source).then((r: any) => { if (r?.ok) setWaves(w => ({ ...w, [it.source]: { pps: r.pps, peaks: r.peaks } })) })
      }
      if (trackKind(it.track) !== 'audio' && !asked.current.strip.has(it.source)) {
        asked.current.strip.add(it.source)
        api().editorThumbs?.(it.source).then((r: any) => { if (r?.ok && r.frames?.length) setStrips(s => ({ ...s, [it.source]: { frames: r.frames, w: r.w || 16, h: r.h || 9 } })) })
      }
    }
  }, [project?.items]) // eslint-disable-line react-hooks/exhaustive-deps

  // --- edits used by the keys and the buttons ---------------------------------------------------
  const doSplit = () => {
    const p = projRef.current; if (!p) return
    const s = selRef.current, at = tRef.current
    // The picked clip or text first. When the playhead is not on it, whatever is under the playhead.
    let next = s?.kind === 'item' ? splitItem(p, s.id, at).project : s?.kind === 'text' ? splitText(p, s.id, at) : p
    if (next === p) next = splitAt(p, at)
    if (next === p) setNote('Nothing to split at the playhead. Move it onto a clip first')
    else commit('Split', next)
  }
  const doDuplicate = () => { const p = projRef.current, s = selRef.current; if (!p || s?.kind !== 'item') return; const d = duplicateItem(p, s.id); commit('Duplicate', d.project); if (d.copyId) setSel({ kind: 'item', id: d.copyId }) }
  const doTrim = (edge: 'in' | 'out') => {
    const p = projRef.current; if (!p) return
    const at = tRef.current, s = selRef.current?.kind === 'captions' ? null : selRef.current
    const under = p.items.find(i => i.track === 'v1' && at > i.start && at < itemEnd(i))
    const next = s ? trimTo(p, s, edge, at) : under ? trimTo(p, { kind: 'item', id: under.id }, edge, at) : p
    if (next === p) setNote('Move the playhead onto the clip you want to trim'); else commit('Trim', next)
  }
  /** Alt and an arrow key: move what is picked without the mouse. */
  const nudge = (by: number) => {
    const p = projRef.current, s = selRef.current; if (!p || !s) return
    if (s.kind === 'item') { const it = p.items.find(i => i.id === s.id); if (it) commit('Move', moveItemFree(p, it.id, snapFrame(it.start + by, p.fps || 30))) }
    else if (s.kind === 'text') { const x = (p.texts || []).find(y => y.id === s.id); if (x) commit('Move', moveText(p, x.id, snapFrame(x.startSec + by, p.fps || 30))) }
  }
  const doDelete = (ripple: boolean) => {
    const p = projRef.current, s = selRef.current; if (!p || !s) return
    if (s.kind === 'item') { commit(ripple ? 'Delete and close the gap' : 'Delete', ripple ? rippleDelete(p, s.id) : removeItem(p, s.id)); setSel(null) }
    else if (s.kind === 'text') { commit('Remove text', removeText(p, s.id)); setSel(null) }
  }
  const doAddText = () => { const p = projRef.current; if (!p) return; const at = snapFrame(tRef.current, p.fps || 30), tx = newText(at, Math.max(projectLength(p), tRef.current + 3)); commit('Add text', addText(p, tx)); setSel({ kind: 'text', id: tx.id }) }
  const zoomBy = (k: number) => setPps(z => clampZoom(z * k))
  const fit = () => { const p = projRef.current; if (p) setPps(zoomToFit(Math.max(5, projectLength(p)), (tlBox.current?.clientWidth || 1100) - 110)) }

  // Playing stops between two frames. The playhead then rests on the nearest one, so what you add or cut starts on it.
  const fpsNow = project?.fps || 30
  useEffect(() => { if (!shuttle) setT(x => snapFrame(x, fpsNow)) }, [shuttle, fpsNow])

  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {})
  keyRef.current = (e: KeyboardEvent) => {
    const p = projRef.current; if (!p || !root.current || root.current.offsetParent === null || exportOpen) return
    const el = e.target as HTMLElement | null
    const tag = el?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return
    if (el?.closest?.('[role="dialog"]')) return
    if (e.altKey && selRef.current && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); nudge((e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1 : 1 / (p.fps || 30))); return }
    const a = actionFor(e); if (!a) return
    // Escape lets go of the clip and stops playing. It never leaves the project: that is what Projects is for.
    if (a === 'letGo') { if ([...document.querySelectorAll('[role="dialog"]')].some(d => d.getClientRects().length)) return; e.preventDefault(); setShuttle(0); setSel(null); return }
    // Space on a focused button presses that button, as everywhere else.
    if (a === 'playPause' && tag === 'BUTTON' && !el?.closest('[data-testid="editor-timeline"]')) return
    e.preventDefault()
    const fps = p.fps || 30
    if (a === 'undo') doUndo()
    else if (a === 'redo') doRedo()
    else if (a === 'split') doSplit()
    else if (a === 'ripple' || a === 'lift') doDelete(a === 'ripple')
    else if (a === 'duplicate') doDuplicate()
    else if (a === 'trimIn' || a === 'trimOut') doTrim(a === 'trimIn' ? 'in' : 'out')
    else if (a === 'toStart') { setShuttle(0); setT(0) }
    else if (a === 'toEnd') { setShuttle(0); setT(snapFrame(projectLength(p), fps)) }
    else if (a === 'zoomIn') zoomBy(1.4)
    else if (a === 'zoomOut') zoomBy(1 / 1.4)
    else if (a === 'frameBack') { setShuttle(0); setT(x => snapFrame(Math.max(0, x - 1 / fps), fps)) }
    else if (a === 'frameFwd') { setShuttle(0); setT(x => snapFrame(Math.min(projectLength(p), x + 1 / fps), fps)) }
    else if (a === 'playPause') setShuttle(s => (s > 0 ? 0 : 1))
    else if (a === 'stop') setShuttle(0)
    else if (a === 'shuttleFwd') setShuttle(s => nextShuttle(s, 1))
    else if (a === 'shuttleBack') setShuttle(s => nextShuttle(s, -1))
    else if (a === 'marker') { const r = addMarker(p, tRef.current); if (r.project !== p) commit('Add marker', r.project) }
    else if (a === 'nextMarker') { const m = nextMarker(p, tRef.current); if (m) { setShuttle(0); setT(m.t) } }
  }
  // On the way down, so Escape is ours before the app shell reads it as Back.
  useEffect(() => { const k = (e: KeyboardEvent) => keyRef.current(e); window.addEventListener('keydown', k, true); return () => window.removeEventListener('keydown', k, true) }, [])

  // --- media ------------------------------------------------------------------------------------
  const placeInfo = (info: DropInfo, at?: { track: string; start: number }) => {
    const p = projRef.current; if (!p) return
    const r = placeFile(addToBin(p, [info.file]), info, at)
    commit(info.video ? 'Add clip' : 'Add sound', r.project); setSel({ kind: 'item', id: r.id })
    if (!p.items.length) requestAnimationFrame(fit)
  }
  /** Bring files into the bin; with a spot, also put them on the timeline one after another from there. */
  const addFiles = async (paths: string[], at?: { track: string | null; start: number }) => {
    const p = projRef.current; if (!p) return
    const { good: given, note: refused } = sortDropped(paths)
    if (!given.length) { setErr(refused || 'No files came with that.'); return }
    if (refused) setErr(refused)
    // An empty timeline gets everything at once, one after another and the song under it, so it already plays.
    // Later files wait in the panel until you place them.
    const first = !p.items.length
    if (!at && first) at = { track: null, start: 0 }
    setBusy(true)
    // A file that cannot be read never gets into the project. The others do.
    const facts = await Promise.all(given.map(loadFacts))
    const files = given.filter((_, i) => facts[i].state === 'ok'), bad = given.filter((_, i) => facts[i].state !== 'ok')
    if (bad.length) setErr(couldNotRead(bad, facts.find(f => f.state !== 'ok')?.error))
    if (!files.length) { setBusy(false); return }
    if (!at) { setBusy(false); const now = projRef.current; if (now?.id === p.id) commit(files.length === 1 ? 'Import a file' : `Import ${files.length} files`, addToBin(now, files)); return }
    let cur = addToBin(p, files); const start = at.start; let pick = '', picked = ''
    let next: Record<string, number> = {}
    for (const f of files) {
      const x = facts[given.indexOf(f)]
      const info: DropInfo = { file: f, duration: x.duration, video: x.video, audio: x.audio }
      const lane = at.track && (info.video ? ['video', 'overlay'] : ['audio']).includes(trackKind(at.track) || '') ? at.track : info.video ? 'v1' : 'a1'
      const r = placeFile(cur, info, { track: lane, start: next[lane] ?? start }); cur = r.project; if (!pick || (info.video && picked !== 'video')) { pick = r.id; picked = info.video ? 'video' : 'sound' }
      const put = r.project.items.find(i => i.id === r.id); next = { ...next, [lane]: put ? itemEnd(put) : start }
    }
    setBusy(false)
    // Whatever was edited while the files were read stays: the new clips go on top of the project as it is now.
    if (projRef.current !== p) { const now = projRef.current; if (!now || now.id !== p.id) return; const added = cur.items.filter(i => !p.items.some(x => x.id === i.id)); cur = { ...addToBin(now, files), items: [...now.items, ...added.map(i => ({ ...i, start: freeStart(now, i.track, i.start, itemLen(i)) }))] } }
    commit(files.length === 1 ? 'Add a file' : `Add ${files.length} files`, cur); if (pick) setSel({ kind: 'item', id: pick })
    if (first) requestAnimationFrame(fit)
  }
  const importFiles = async () => {
    setBusy(true)
    const r = await api().editorPickMany?.().catch(() => null)
    setBusy(false)
    if (!r) return
    if (!r.ok) { if (r.error) setErr(r.error); return }
    await addFiles((r.files || []).map((f: { path: string }) => f.path))
  }
  const removeFromBin = (file: string) => { const p = projRef.current; if (p) commit('Take a file out of the bin', { ...p, bin: (p.bin || []).filter(f => f !== file) }) }

  const helpers = useHelpers()
  const makeCaptions = async () => {
    const p = projRef.current; if (!p) return
    await flushSave()
    setCapError(''); setCapBusy('Listening to the speech. This can take a minute.')
    const r = await api().editorTranscribe?.({ id: p.id })
    if (!r?.ok) { setCapBusy(''); setCapError(r?.error || 'The captions could not be made. Try again in a moment.') }
    else if (r.words != null) setCapBusy('')
  }
  const regen = async (itemId: string, prompt: string) => {
    const p = projRef.current; if (!p) return
    await flushSave()
    setRegenBusy('Waiting for ComfyUI to be free, then making the new take.')
    const r = await api().editorRegen?.({ projectId: p.id, itemId, prompt })
    if (!r?.ok) setRegenBusy('Could not start: ' + (r?.error || 'unknown'))
  }
  const startExport = async (o: { preset: string; fps: number; quality: string }): Promise<string> => {
    const p = projRef.current; if (!p) return 'Open a project first.'
    setShuttle(0)
    await flushSave()
    const r = await api().editorExport?.({ id: p.id, preset: o.preset, loudness: -14, fps: o.fps, quality: o.quality })
    if (!r?.ok) return r?.error || 'Could not start the export.'
    if (r.job) setExportJob(r.job)
    return ''
  }

  // ---------------------------------------------------------------------------------------------
  if (!project) {
    return (
      <div className="page" ref={root} data-testid="editor-home" onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropping(true) } }} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false) }} onDrop={dropStart}>
        <div className="page-inner space-y-6" data-width="wide">
          <PageHeader title="Editor" sub="Cut and join videos. Your own files never change." />
          {err && <p className="text-body text-bad" role="alert">{err}</p>}
          {helpers && !helpers.items.find(i => i.id === VIDEO_HELPER)?.ready && <HelpersNote need={[VIDEO_HELPER]} back="#/editor">Editing video needs a free video and sound helper. It is not on this PC yet.</HelpersNote>}
          <section aria-label="Start a project">
            <h2 className="section-title">Start a project</h2>
            <div className="mt-3 flex flex-wrap gap-2">
              {NEW_SHAPES.map(s => (
                <button key={s.id} type="button" className="btn" onClick={() => newProject(s)} data-new-shape={s.id}>
                  <span className="rounded-[2px] border-[1.5px] border-current" style={{ width: Math.round(14 * Math.min(1, s.width / s.height)), height: Math.round(14 * Math.min(1, s.height / s.width)) }} aria-hidden="true" />
                  {s.label} <span className="text-faint">{s.ratio}</span>
                </button>
              ))}
              <button type="button" className="btn btn-accent" onClick={openFiles} disabled={busy} data-testid="editor-open-files">{busy ? <Loader2 size={14} className="animate-spin" /> : <FolderOpen size={14} />} Start from files</button>
            </div>
            <p className={'mt-2 text-caption ' + (dropping ? 'text-ink' : 'text-dim')}>{dropping ? 'Let go to start a project with these files.' : 'You can also drop videos, pictures and songs anywhere on this page.'}</p>
          </section>
          <section aria-label="Your projects">
            <h2 className="section-title">Your projects</h2>
            {meta === null ? <p className="mt-2 text-caption text-faint" role="status">Loading your projects</p>
              : meta.length === 0 ? <p className="mt-2 text-caption text-faint">No projects yet. Pick a shape above, or start from files.</p>
              : <ul className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-4">{meta.map(m => <ProjectCard key={m.id} m={m} onOpen={() => openProject(m.id)} onDelete={() => delProject(m.id)} />)}</ul>}
          </section>
          {exports.length > 0 && (
            <section aria-label="Videos you exported">
              <h2 className="section-title">Videos you exported</h2>
              {homePlay && !homePlay.missing && <div className="mt-2 overflow-hidden rounded-lg bg-black"><video key={homePlay.outPath} src={fileUrl(homePlay.outPath)} controls autoPlay playsInline className="mx-auto max-h-[50vh] w-auto" /></div>}
              <ul className="mt-1 max-w-3xl divide-y divide-[var(--color-line)]">{exports.slice(0, 8).map(x => <ExportRow key={x.id} x={x} onPlay={setHomePlay} />)}</ul>
            </section>
          )}
        </div>
      </div>
    )
  }

  const total = projectLength(project)
  const files = binFiles(project)
  const exporting = exportJob?.status === 'running'
  const canDelete = sel?.kind === 'item' || sel?.kind === 'text'
  return (
    <div ref={root} className="@container flex h-full min-h-0 flex-col gap-2 overflow-y-auto px-4 pb-3 md:px-6" data-testid="editor-workspace">
      <h1 className="sr-only">Editor</h1>
      <div className="editor-topbar flex shrink-0 items-center gap-2 @max-3xl:gap-1" data-testid="editor-topbar">
        <button type="button" className="btn btn-sm btn-ghost" onClick={backHome} aria-label="Projects" title="Back to your projects"><ArrowLeft size={14} /><span className="bar-word">Projects</span></button>
        <input className="input !min-h-7 w-[200px] min-w-[90px] shrink font-semibold" defaultValue={project.name} key={project.id + project.name} aria-label="Project name"
          onBlur={e => { const v = e.target.value.trim(); if (v && v !== project.name) commit('Rename project', { ...project, name: v }) }} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
        <span className={'text-caption ' + (saved === 'error' ? 'text-bad' : 'text-faint')} data-testid="editor-saved" role="status">{savedWord(saved)}</span>
        <span className="mx-1 h-5 w-px shrink-0 bg-[var(--color-line)] @max-3xl:hidden" aria-hidden="true" />
        <button type="button" className="btn btn-sm btn-ghost btn-icon" onClick={doUndo} disabled={!history.undo.length} aria-label="Undo" title={history.undo.length ? 'Undo: ' + history.undo[history.undo.length - 1].label + ' (Ctrl+Z)' : 'Nothing to undo'} data-testid="editor-undo"><Undo2 size={14} /></button>
        <button type="button" className="btn btn-sm btn-ghost btn-icon" onClick={doRedo} disabled={!history.redo.length} aria-label="Redo" title={history.redo.length ? 'Redo: ' + history.redo[history.redo.length - 1].label + ' (Ctrl+Y)' : 'Nothing to redo'} data-testid="editor-redo"><Redo2 size={14} /></button>
        <span className="mx-1 h-5 w-px shrink-0 bg-[var(--color-line)] @max-3xl:hidden" aria-hidden="true" />
        <button type="button" className="btn btn-sm" onClick={doSplit} disabled={!project.items.length} aria-label="Split" title="Split at the playhead (S or Ctrl+B)" data-testid="editor-split"><Scissors size={14} /><span className="bar-word">Split</span></button>
        <button type="button" className="btn btn-sm" onClick={() => doDelete(true)} disabled={!canDelete} aria-label="Delete" title="Delete and close the gap (Delete). Shift+Delete leaves the gap." data-testid="editor-delete"><Trash2 size={14} /><span className="bar-word">Delete</span></button>
        <button type="button" className="btn btn-sm" onClick={doDuplicate} disabled={sel?.kind !== 'item'} aria-label="Copy" title="Make a copy right after it (Ctrl+D)" data-testid="editor-duplicate"><CopyPlus size={14} /><span className="bar-word">Copy</span></button>
        <button type="button" className="btn btn-sm" onClick={doAddText} aria-label="Text" title="Add text at the playhead" data-testid="editor-add-text"><Type size={14} /><span className="bar-word">Text</span></button>
        <button type="button" className="btn btn-sm" onClick={() => setSel({ kind: 'captions', id: 'c1' })} aria-label="Captions" title="Captions from the speech" data-testid="editor-captions"><Captions size={14} /><span className="bar-word">Captions</span></button>
        <span className="ml-auto min-w-0 max-w-[220px] truncate text-caption text-faint" role="status" data-testid="editor-note">{busy ? 'Reading the files' : note}</span>
        <Popover>
          <PopoverTrigger asChild><button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label="Keyboard keys" title="Keyboard keys"><Keyboard size={14} /></button></PopoverTrigger>
          <PopoverContent className="w-[330px]">
            <div className="text-body font-semibold text-ink">Keys</div>
            <dl className="mt-2 grid grid-cols-[112px_1fr] gap-x-3 gap-y-2 text-caption">
              {KEY_HELP.map(([k, d]) => <React.Fragment key={k}><dt className="font-mono text-micro text-ink">{k}</dt><dd className="text-dim">{d}</dd></React.Fragment>)}
            </dl>
          </PopoverContent>
        </Popover>
        <button type="button" className={`btn btn-sm shrink-0 ${recovery ? '' : 'btn-accent'}`} onClick={() => setExportOpen(true)} data-testid="editor-export">{exporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} {exporting ? `Exporting ${Math.round(exportJob!.pct || 0)}%` : 'Export'}</button>
      </div>

      {(err || recovery) && (
        <div className="shrink-0 space-y-2">
          {err && <p className="flex items-center gap-2 text-caption text-bad" role="alert">{err}<button type="button" className="btn btn-sm btn-ghost" onClick={() => setErr('')}>Hide</button></p>}
          {recovery && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-caption" role="status" data-testid="editor-recovery">
              <span className="text-ink">Edits from {whenWord(recovery.at)} were not saved to the project.</span>
              <button type="button" className="btn btn-sm btn-accent" onClick={() => { const r = recovery; enter(r.project, r.history); scheduleSave(); setNote('Brought the edits back') }}>Bring them back</button>
              <button type="button" className="btn btn-sm" onClick={async () => { await api().editorDiscardRecovery?.(project.id); setRecovery(null) }}>Drop them</button>
            </div>
          )}
        </div>
      )}

      {/* On a small window the bin and the details get narrower and the page scrolls, so the monitor never shrinks to a stamp (found in review). */}
      <div className="grid min-h-[320px] flex-1 grid-cols-[200px_minmax(0,1fr)_240px] gap-2 xl:grid-cols-[252px_minmax(0,1fr)_300px] @max-3xl:flex-none @max-3xl:grid-cols-2! @max-3xl:grid-rows-[320px_280px]">
        <EditorMediaBin files={files} usesOf={f => usesOf(project, f)} busy={busy} onImport={importFiles} onAddFiles={p => addFiles(p)} onRefused={setErr} onAdd={info => placeInfo(info)} onRemove={removeFromBin} />
        <div className="min-h-0 min-w-0 rounded-[var(--radius-panel)] border border-line bg-surface p-2 @max-3xl:order-first @max-3xl:col-span-2">
          <EditorLive project={project} t={t} shuttle={shuttle} onSeek={setT} onShuttle={setShuttle} pickedText={sel?.kind === 'text' ? sel.id : null} onPickText={id => setSel({ kind: 'text', id })} onMoveText={(id, x, y) => commit('Move text', setText(project, id, { x, y }))} />
        </div>
        <aside className="min-h-0 overflow-y-auto rounded-[var(--radius-panel)] border border-line bg-surface" aria-label="Details">
          <EditorInspector project={project} sel={sel} t={t} styles={styles} capBusy={capBusy} capError={capError} speechReady={helpers ? !!helpers.items.find(i => i.id === 'speech')?.ready : null} regenBusy={regenBusy} onCommit={commit} onReload={() => openProject(project.id)} onMakeCaptions={makeCaptions} onRegen={regen} />
        </aside>
      </div>

      <div className="shrink-0" ref={tlBox}>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-sm btn-ghost" aria-pressed={snapOn} onClick={() => setSnapOn(v => !v)} title="Snap edges to other clips, the playhead and markers" data-testid="editor-snap"><Magnet size={14} /> Snap {snapOn ? 'on' : 'off'}</button>
          <span className="text-caption text-faint">{project.items.length} {project.items.length === 1 ? 'clip' : 'clips'} · {fmtClock(total)} · {project.width} x {project.height} · {project.fps} frames a second</span>
          <span className="ml-auto" />
          <button type="button" className="btn btn-sm btn-ghost btn-icon" onClick={() => zoomBy(1 / 1.4)} aria-label="Zoom out" title="Zoom out (-)"><Minus size={14} /></button>
          <input type="range" className="ed-range w-28" min={Math.log(6)} max={Math.log(600)} step={0.01} value={Math.log(pps)} onChange={e => setPps(clampZoom(Math.exp(Number(e.target.value))))} aria-label="Zoom" data-testid="editor-zoom" />
          <button type="button" className="btn btn-sm btn-ghost btn-icon" onClick={() => zoomBy(1.4)} aria-label="Zoom in" title="Zoom in (+)"><Plus size={14} /></button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={fit} title="Show the whole edit">Fit</button>
        </div>
        <EditorTimeline project={project} playhead={t} pps={pps} sel={sel} waves={waves} strips={strips} snapOn={snapOn} playing={shuttle > 0}
          onSeek={x => { setShuttle(0); setT(x) }} onSelect={setSel} onCommit={commit} onZoom={setPps}
          onDropFile={(info, at) => placeInfo(info, at)} onRefused={setErr} onDropPaths={(paths, at) => { void addFiles(paths, at) }} />
      </div>

      <EditorExport project={project} open={exportOpen} onOpenChange={setExportOpen} job={exportJob} exports={exports} onStart={startExport} onCancel={() => { void api().editorCancelExport?.() }} />
    </div>
  )
}
