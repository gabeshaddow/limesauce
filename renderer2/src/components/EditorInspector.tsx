// Editor inspector: what you can change about the thing you picked (a clip, a text, the captions), or
// about the project when nothing is picked. Sliders show the change while you drag and save one undo step
// when you let go. Every control here changes a number the export reads, so the monitor shows the result.
import React, { useEffect, useRef, useState } from 'react'
import { Diamond, Loader2, RefreshCw, Trash2 } from 'lucide-react'
import { cc, type EditorItem, type EditorKfProp, type EditorProject } from '../lib/api'
import { Switch } from '../design/ui/switch'
import { FADE_MAX, SPEEDS, captionChunks, fillScale, fmtTc, itemEnd, itemLen, removeKeyframe, removeText, setFades, setItem, setKeyframe, setSpeed, setText, setTransition, speedOf, trackKind, valueAt } from '../lib/editorTimeline'
import { TEXT_COLORS, TEXT_STYLES, TRANSITION_CHOICES, baseName, itemLine, textStyleOf, transitionNote } from '../lib/editorView'
import type { EditorSel } from './EditorTimeline'
import { HelpersButton, HelpersForError } from './GetHelpers'

const api = () => cc() as any
const PROPS: { k: EditorKfProp; label: string; min: number; max: number; step: number; fmt: (v: number) => string }[] = [
  { k: 'scale', label: 'Size', min: 0.1, max: 4, step: 0.01, fmt: v => `${Math.round(v * 100)}%` },
  { k: 'x', label: 'Left, right', min: -1, max: 1, step: 0.01, fmt: v => `${Math.round(v * 100)}%` },
  { k: 'y', label: 'Up, down', min: -1, max: 1, step: 0.01, fmt: v => `${Math.round(v * 100)}%` },
  { k: 'rotation', label: 'Turn', min: -180, max: 180, step: 1, fmt: v => `${Math.round(v)} deg` },
  { k: 'opacity', label: 'See-through', min: 0, max: 1, step: 0.01, fmt: v => `${Math.round(v * 100)}%` },
]
const VOLUME = { k: 'volume' as EditorKfProp, label: 'Volume', min: 0, max: 2, step: 0.01, fmt: (v: number) => `${Math.round(v * 100)}%` }
export const CANVASES = [
  { id: '9x16', label: 'Vertical 9:16', width: 1080, height: 1920 },
  { id: '1x1', label: 'Square 1:1', width: 1080, height: 1080 },
  { id: '16x9', label: 'Wide 16:9', width: 1920, height: 1080 },
]

/** A slider that shows the change while dragging and saves once on release. */
function CommitRange({ value, min, max, step, onCommit, label }: { value: number; min: number; max: number; step: number; onCommit: (v: number) => void; label: string }) {
  const [v, setV] = useState(value)
  const [drag, setDrag] = useState(false)
  useEffect(() => { if (!drag) setV(value) }, [value, drag])
  const done = () => { if (drag) { setDrag(false); if (v !== value) onCommit(v) } }
  return <input type="range" aria-label={label} min={min} max={max} step={step} value={v} className="ed-range w-full"
    onChange={e => { setDrag(true); setV(Number(e.target.value)) }} onPointerUp={done} onKeyUp={done} onBlur={done} />
}
const Group = ({ title, children, hint }: { title: string; children: React.ReactNode; hint?: string }) => (
  <section className="border-t border-line px-4 py-3 first:border-t-0">
    <h3 className="text-body font-semibold text-ink">{title}</h3>
    {hint && <p className="mt-1 text-caption text-faint">{hint}</p>}
    <div className="mt-2 space-y-2">{children}</div>
  </section>
)
const Row = ({ label, children, value }: { label: string; children: React.ReactNode; value?: string }) => (
  <div className="grid grid-cols-[84px_minmax(0,1fr)_48px] items-center gap-2 text-caption">
    <span className="text-dim">{label}</span>{children}<span className="text-right tabular-nums text-faint">{value}</span>
  </div>
)
const Chip = ({ on, children, ...rest }: { on: boolean; children: React.ReactNode } & React.ButtonHTMLAttributes<HTMLButtonElement>) => (
  <button type="button" aria-pressed={on} {...rest} className={'min-h-7 rounded-full border px-3 text-caption tabular-nums transition-colors ' + (on ? 'border-[var(--color-ink)] bg-elevated font-semibold text-ink' : 'border-line text-dim hover:border-line-strong hover:text-ink')}>{children}</button>
)

/** The words of a text. New text is picked, so typing replaces it. What you type shows on the picture a moment later. */
function WordsBox({ id, text, onCommit }: { id: string; text: string; onCommit: (text: string) => void }) {
  const [v, setV] = useState(text)
  const box = useRef<HTMLTextAreaElement>(null), sent = useRef(text), cb = useRef(onCommit)
  cb.current = onCommit
  // Undo and redo change the words from outside; what was just sent from here is not taken back in.
  useEffect(() => { if (text !== sent.current) { sent.current = text; setV(text) } }, [text])
  useEffect(() => { if (text === 'Your text') { box.current?.focus(); box.current?.select() } }, [id]) // eslint-disable-line react-hooks/exhaustive-deps
  const save = (now: string) => { if (now.trim() && now !== sent.current) { sent.current = now; cb.current(now) } }
  useEffect(() => { const h = setTimeout(() => save(v), 700); return () => clearTimeout(h) }, [v]) // eslint-disable-line react-hooks/exhaustive-deps
  // Clicking a clip right after typing takes this box away before it can say goodbye: keep the words.
  const last = useRef(v); last.current = v
  useEffect(() => () => save(last.current), []) // eslint-disable-line react-hooks/exhaustive-deps
  return <textarea ref={box} value={v} rows={2} aria-label="The words" className="input min-w-0 flex-1 resize-none !py-2" onChange={e => setV(e.target.value)} onBlur={() => save(v)} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); box.current?.blur() } }} />
}

export function EditorInspector({ project, sel, t, styles, capBusy, capError, speechReady, regenBusy, onCommit, onReload, onMakeCaptions, onRegen }: {
  project: EditorProject; sel: EditorSel; t: number; styles: { id: string; name: string }[]; capBusy: string; capError: string; speechReady: boolean | null; regenBusy: string
  onCommit: (label: string, next: EditorProject) => void; onReload: () => void; onMakeCaptions: () => void; onRegen: (itemId: string, prompt: string) => void
}) {
  const [prompt, setPrompt] = useState('')
  const fps = project.fps || 30

  if (sel?.kind === 'item') {
    const it = project.items.find(i => i.id === sel.id)
    if (!it) return <p className="px-4 py-3 text-caption text-faint" data-testid="editor-inspector">That clip is gone.</p>
    const local = Math.max(0, Math.min(itemLen(it), t - it.start))
    const inside = t >= it.start && t <= itemEnd(it)
    const isAudio = trackKind(it.track) === 'audio'
    const kfHere = (k: EditorKfProp) => (it.kf?.[k] || []).some(x => Math.abs(x.t - local) < 0.02)
    const setVal = (k: EditorKfProp, v: number) => {
      const list = it.kf?.[k] || []
      // No keyframes yet: the value is for the whole clip. With keyframes: set or add one at the playhead.
      if (!list.length) onCommit('Change ' + k, setItem(project, it.id, { kf: { ...it.kf, [k]: [{ t: 0, v }] } }))
      else onCommit('Keyframe ' + k, setKeyframe(project, it.id, k, local, v))
    }
    const prop = (p: typeof VOLUME) => {
      const v = valueAt(it, p.k, local); const n = (it.kf?.[p.k] || []).length
      const here = kfHere(p.k)
      return (
        <div key={p.k} className="grid grid-cols-[84px_minmax(0,1fr)_48px_24px] items-center gap-2 text-caption">
          <span className="text-dim">{p.label}</span>
          <CommitRange label={p.label} value={v} min={p.min} max={p.max} step={p.step} onCommit={nv => setVal(p.k, nv)} />
          <span className="text-right tabular-nums text-faint">{p.fmt(v)}</span>
          <button type="button" className={'grid h-6 w-6 place-items-center rounded-lg border ' + (here ? 'border-[var(--color-ink)] text-ink' : n ? 'border-line-strong text-dim hover:text-ink' : 'border-transparent text-faint hover:border-line hover:text-ink')} disabled={!inside}
            title={here ? 'Remove the keyframe at the playhead' : n ? `Add a keyframe at the playhead (${n} on this clip)` : 'Add a keyframe at the playhead, to change this over time'} aria-label={(here ? 'Remove keyframe for ' : 'Add keyframe for ') + p.label}
            onClick={() => onCommit(here ? 'Remove keyframe' : 'Add keyframe', here ? removeKeyframe(project, it.id, p.k, (it.kf?.[p.k] || []).find(x => Math.abs(x.t - local) < 0.02)!.t) : setKeyframe(project, it.id, p.k, local, v))}>
            <Diamond size={12} fill={here ? 'currentColor' : 'none'} aria-hidden="true" /></button>
        </div>
      )
    }
    const hasKf = Object.values(it.kf || {}).some(l => (l || []).length > 1)
    const note = transitionNote(project, it)
    return (
      <div data-testid="editor-inspector" data-inspect="item">
        <section className="px-4 py-3">
          <input className="input w-full" defaultValue={it.label} key={it.id + it.label} aria-label="Clip name"
            onBlur={e => { if (e.target.value !== it.label) onCommit('Rename clip', setItem(project, it.id, { label: e.target.value })) }} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
          <p className="mt-2 truncate text-caption text-faint" title={it.source}>{baseName(it.source)}</p>
          <p className="text-caption text-faint">{itemLine(it, fps)}</p>
        </section>
        <Group title="Speed" hint="The sound keeps its pitch. Clips after this one move with the new length.">
          <div className="flex flex-wrap gap-1" data-testid="editor-speed">
            {SPEEDS.map(s => <Chip key={s} on={Math.abs(speedOf(it) - s) < 1e-6} onClick={() => onCommit(`Speed ${s}x`, setSpeed(project, it.id, s))} aria-label={`Speed ${s}x`}>{s}x</Chip>)}
          </div>
        </Group>
        {it.hasAudio === false && !isAudio ? (
          <Group title="Sound"><p className="text-caption text-faint" data-no-sound>This file has no sound.</p></Group>
        ) : (
          <Group title="Sound">
            {prop(VOLUME)}
            <label className="flex items-center justify-between gap-2 text-caption text-dim">Mute this clip<Switch checked={it.muted} onCheckedChange={v => onCommit(v ? 'Mute' : 'Unmute', setItem(project, it.id, { muted: v }))} aria-label="Mute this clip" /></label>
          </Group>
        )}
        <Group title="Fades" hint={isAudio ? 'The sound comes up and goes down over these seconds.' : it.hasAudio === false ? 'The picture fades in and out.' : 'The picture and its sound come up and go down together.'}>
          <Row label="Fade in" value={`${(it.fadeIn || 0).toFixed(1)} s`}><CommitRange label="Fade in" value={it.fadeIn || 0} min={0} max={Math.min(FADE_MAX, Math.max(0.1, itemLen(it)))} step={0.1} onCommit={v => onCommit('Fade in', setFades(project, it.id, { fadeIn: v }))} /></Row>
          <Row label="Fade out" value={`${(it.fadeOut || 0).toFixed(1)} s`}><CommitRange label="Fade out" value={it.fadeOut || 0} min={0} max={Math.min(FADE_MAX, Math.max(0.1, itemLen(it)))} step={0.1} onCommit={v => onCommit('Fade out', setFades(project, it.id, { fadeOut: v }))} /></Row>
        </Group>
        {!isAudio && (
          <Group title="How it comes in">
            <div className="flex flex-wrap gap-1" data-testid="editor-transition">
              {TRANSITION_CHOICES.map(c => <Chip key={c.id || 'cut'} on={(it.tin?.type || '') === c.id} disabled={it.track !== 'v1'} title={c.hint}
                onClick={() => onCommit('Transition: ' + c.label, setTransition(project, it.id, c.id ? { type: c.id as any, dur: it.tin?.dur || 0.6 } : null))}>{c.label}</Chip>)}
            </div>
            {it.tin && <Row label="Length" value={`${it.tin.dur.toFixed(1)} s`}><CommitRange label="Transition length" value={it.tin.dur} min={0.1} max={3} step={0.1} onCommit={d => onCommit('Transition length', setTransition(project, it.id, { ...it.tin!, dur: d }))} /></Row>}
            {note && <p className="text-caption text-faint">{note}</p>}
          </Group>
        )}
        {!isAudio && (
          <Group title="Place and size" hint={hasKf ? 'This clip changes over time. The sliders set the value at the playhead.' : 'The diamond adds a keyframe, to change a value over time.'}>
            {!inside && <p className="text-caption text-warn">Move the playhead onto this clip to add keyframes.</p>}
            <div className="flex flex-wrap gap-1" data-testid="editor-fit">
              <Chip on={false} title="Show the whole picture" onClick={() => onCommit('Fit', setItem(project, it.id, { kf: { ...it.kf, scale: [], x: [], y: [] } }))}>Fit</Chip>
              <Chip on={false} title="Fill the frame. The edges are cut off, so there are no black bars." onClick={() => { void api().editorProbe?.(it.source).then((r: any) => { if (r?.ok && r.w && r.h) onCommit('Fill', setItem(project, it.id, { kf: { ...it.kf, scale: [{ t: 0, v: fillScale(project, r) }], x: [], y: [] } })) }) }}>Fill the frame</Chip>
            </div>
            {PROPS.map(prop)}
            {Object.keys(it.kf || {}).some(k => k !== 'volume' && (it.kf as any)[k]?.length) && <button type="button" className="btn btn-sm btn-ghost" onClick={() => { const kf: any = {}; if (it.kf?.volume) kf.volume = it.kf.volume; onCommit('Reset place and size', setItem(project, it.id, { kf })) }}>Reset place and size</button>}
          </Group>
        )}
        {!isAudio && (
          <Group title="Make this clip again" hint="Makes up to 5 seconds of this clip again on this PC, using your words. It waits until nothing else is being made. The old take is kept.">
            <textarea value={prompt} onChange={e => setPrompt(e.target.value)} rows={2} placeholder="Say what the new take should look like" className="input w-full resize-none !py-2" aria-label="What the new take should look like" />
            <button type="button" className="btn btn-sm" disabled={!!regenBusy || !prompt.trim()} onClick={() => onRegen(it.id, prompt)}>{regenBusy ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />} Make a new take</button>
            {regenBusy && <p className="text-caption text-dim" role="status" data-testid="editor-regen-status">{regenBusy}</p>}
            {(it.takes || []).map((tk, i) => (
              <div key={i} className="flex items-center gap-2 text-caption">
                <span className="min-w-0 flex-1 truncate text-faint" title={tk.source}>Take {i + 1}: {tk.label || baseName(tk.source)}</span>
                <button type="button" className="btn btn-sm" onClick={async () => { const r = await api().editorUseTake?.({ projectId: project.id, itemId: it.id, index: i }); if (r?.ok) onReload() }}>Use this take</button>
              </div>
            ))}
          </Group>
        )}
      </div>
    )
  }

  if (sel?.kind === 'text') {
    const x = (project.texts || []).find(y => y.id === sel.id)
    if (!x) return <p className="px-4 py-3 text-caption text-faint" data-testid="editor-inspector">That text is gone.</p>
    const commit = (label: string, p: Partial<typeof x>) => onCommit(label, setText(project, x.id, p))
    const style = textStyleOf(x)
    return (
      <div data-testid="editor-inspector" data-inspect="text">
        <section className="px-4 py-3">
          <div className="flex items-start gap-2">
            <WordsBox key={x.id} id={x.id} text={x.text} onCommit={text => commit('Edit text', { text })} />
            <button type="button" className="btn btn-sm btn-ghost btn-icon" onClick={() => onCommit('Remove text', removeText(project, x.id))} aria-label="Remove this text" title="Remove this text"><Trash2 size={14} /></button>
          </div>
          <p className="mt-2 text-caption text-faint">On screen from {fmtTc(x.startSec, fps)} to {fmtTc(x.endSec, fps)}. Drag its edges on the timeline to change that, and drag the words on the picture to move them.</p>
        </section>
        <Group title="Style">
          <div className="grid grid-cols-2 gap-2" data-testid="editor-text-styles">
            {TEXT_STYLES.map(s => (
              <button key={s.id} type="button" aria-pressed={style === s.id} onClick={() => commit('Text style: ' + s.label, s.patch)}
                className={'rounded-lg border px-3 py-2 text-left transition-colors ' + (style === s.id ? 'border-[var(--color-ink)] bg-elevated' : 'border-line hover:border-line-strong')}>
                <span className="block text-caption font-semibold text-ink">{s.label}</span><span className="block text-caption text-faint">{s.hint}</span>
              </button>
            ))}
          </div>
        </Group>
        <Group title="Colour">
          <div className="flex flex-wrap items-center gap-2">
            {TEXT_COLORS.map(c => <button key={c} type="button" aria-label={'Colour ' + c} aria-pressed={x.color.toLowerCase() === c} onClick={() => commit('Text colour', { color: c })}
              className={'h-7 w-7 rounded-full border ' + (x.color.toLowerCase() === c ? 'border-[var(--color-ink)] ring-2 ring-[var(--color-ink)] ring-offset-2 ring-offset-[var(--color-surface)]' : 'border-line-strong')} style={{ background: c }} />)}
            <label className="ml-1 inline-flex items-center gap-2 text-caption text-dim">Other<input type="color" value={x.color} onChange={e => commit('Text colour', { color: e.target.value })} aria-label="Pick another colour" className="h-7 w-8 cursor-pointer rounded border border-line bg-transparent p-0" /></label>
          </div>
          <label className="flex items-center justify-between gap-2 text-caption text-dim">Dark bar behind the words<Switch checked={x.box} onCheckedChange={v => commit('Text bar', { box: v })} aria-label="Dark bar behind the words" /></label>
        </Group>
        <Group title="Place and size">
          <Row label="Size" value={`${Math.round(x.size * 1000) / 10}`}><CommitRange label="Text size" value={x.size} min={0.03} max={0.2} step={0.005} onCommit={v => commit('Text size', { size: v })} /></Row>
          <Row label="Left, right" value={`${Math.round(x.x * 100)}%`}><CommitRange label="Text left or right" value={x.x} min={0.05} max={0.95} step={0.01} onCommit={v => commit('Move text', { x: v })} /></Row>
          <Row label="Up, down" value={`${Math.round(x.y * 100)}%`}><CommitRange label="Text up or down" value={x.y} min={0.05} max={0.95} step={0.01} onCommit={v => commit('Move text', { y: v })} /></Row>
        </Group>
      </div>
    )
  }

  if (sel?.kind === 'captions') {
    const c = project.captions || { enabled: false, styleId: null, words: [] }
    const chunks = captionChunks(c.words)
    const setCaps = (label: string, patch: Partial<typeof c>) => onCommit(label, { ...project, captions: { ...c, ...patch } })
    const hasSpeechClip = project.items.some(i => i.track === 'v1')
    return (
      <div data-testid="editor-inspector" data-inspect="captions">
        <Group title="Captions" hint="Made on this PC from the speech in the Video lane. Nothing is sent anywhere.">
          <button type="button" className="btn btn-sm" disabled={!!capBusy || !hasSpeechClip || speechReady === false} onClick={onMakeCaptions} data-testid="editor-make-captions">
            {capBusy && <Loader2 size={12} className="animate-spin" />}{c.words.length ? 'Make the captions again' : 'Make captions from the speech'}
          </button>
          {speechReady === false && <div className="space-y-2"><p className="text-caption text-dim">Captions need a free word listener. It is not on this PC yet.</p><HelpersButton need={['speech']} /></div>}
          {!hasSpeechClip && <p className="text-caption text-faint">Put a clip with speech on the Video lane first.</p>}
          {capBusy && <p className="text-caption text-dim" role="status" data-testid="editor-captions-status">{capBusy}</p>}
          {capError && !capBusy && <p className="text-caption text-warn" role="alert">{capError}</p>}
          {!capBusy && speechReady !== false && <HelpersForError error={capError} />}
          {c.words.length > 0 && <label className="flex items-center justify-between gap-2 text-caption text-dim">Show captions in the video<Switch checked={c.enabled} onCheckedChange={v => setCaps(v ? 'Show captions' : 'Hide captions', { enabled: v })} aria-label="Show captions in the video" /></label>}
        </Group>
        {c.words.length > 0 && (
          <Group title="Look">
            <select className="input w-full" value={c.styleId || ''} aria-label="Caption look" onChange={e => setCaps('Caption look', { styleId: e.target.value || null })} data-testid="editor-caption-style">
              <option value="">Pick a look</option>
              {styles.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Group>
        )}
        {chunks.length > 0 && (
          <Group title={`Words (${c.words.length})`} hint="Fix a word here. The timing stays.">
            <div className="max-h-[260px] space-y-1 overflow-y-auto pr-1">
              {chunks.map(ch => (
                <div key={ch.from + ch.text} className="grid grid-cols-[42px_minmax(0,1fr)] items-center gap-2">
                  <span className="font-mono text-micro tabular-nums text-faint">{ch.s.toFixed(1)}s</span>
                  <input defaultValue={ch.text} aria-label={'Caption at ' + ch.s.toFixed(1) + ' seconds'} className="input !min-h-7 w-full"
                    onBlur={e => {
                      const nw = e.target.value.trim().split(/\s+/).filter(Boolean); const n = ch.text.split(' ').length
                      if (!nw.length || e.target.value.trim() === ch.text) return
                      const span = c.words.slice(ch.from, ch.from + n); const s0 = span[0].s, e0 = span[span.length - 1].e
                      const rep = nw.length === n ? span.map((w, i) => ({ ...w, w: nw[i] })) : nw.map((w, i) => ({ w, s: s0 + ((e0 - s0) * i) / nw.length, e: s0 + ((e0 - s0) * (i + 1)) / nw.length }))
                      setCaps('Edit captions', { words: [...c.words.slice(0, ch.from), ...rep, ...c.words.slice(ch.from + n)] })
                    }} />
                </div>
              ))}
            </div>
          </Group>
        )}
      </div>
    )
  }

  // Nothing picked: the project.
  return (
    <div data-testid="editor-inspector" data-inspect="project">
      <Group title="Shape" hint="The shape you edit in. You can export any shape later.">
        <div className="flex flex-wrap gap-1">
          {CANVASES.map(cv => <Chip key={cv.id} on={project.width === cv.width && project.height === cv.height} onClick={() => onCommit('Shape: ' + cv.label, { ...project, width: cv.width, height: cv.height })}>{cv.label}</Chip>)}
        </div>
      </Group>
      <Group title="Frames a second">
        <div className="flex flex-wrap gap-1">
          {[24, 25, 30, 60].map(f => <Chip key={f} on={project.fps === f} onClick={() => onCommit('Frames a second: ' + f, { ...project, fps: f })}>{f}</Chip>)}
        </div>
      </Group>
      <section className="border-t border-line px-4 py-3 text-caption text-faint">Pick a clip, a text or the captions on the timeline to change it.</section>
    </div>
  )
}
export type { EditorItem }
