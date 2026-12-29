// Figgsfield > Describe: give it a picture and the vision model on this PC (Qwen3-VL 4B in ComfyUI) writes four
// prompts that describe it, so using one makes the same picture again, or close. Under "Copy the camera" is the
// older tool: about 20 prompts that keep the framing and change the setting and outfit.
import React, { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, Camera, Check, Copy, Film, ImagePlus, Loader2, Sparkles, Trash2, Wand2 } from 'lucide-react'
import { EmptyState, PageHeader, Pill } from '../components/ui'
import { KitPicker } from '../components/KitPicker'
import { usePick, usePictureWords } from '../figgsfield/core/choices'
import { shotLib, waitTask, ShotRef, ShotSet } from '../lib/researchTools'

const focus = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'
const LABELS: [keyof NonNullable<ShotRef['description']>, string][] = [['angle', 'Angle'], ['lens', 'Lens'], ['framing', 'Framing'], ['lighting', 'Light'], ['setting', 'Setting'], ['wardrobe', 'Wardrobe'], ['subject', 'Subject'], ['mood', 'Mood']]

function Thumb({ id, full = false }: { id: string; full?: boolean }) {
  const [url, setUrl] = useState('')
  useEffect(() => { let on = true; shotLib.image(id).then(r => { if (on && r.ok && r.url) setUrl(r.url) }); return () => { on = false } }, [id])
  return url ? <img src={url} alt="" className={full ? 'w-full max-h-[420px] object-contain rounded-xl bg-elevated' : 'w-full h-28 object-cover rounded-lg bg-elevated'} /> : <div className="w-full h-28 rounded-lg skeleton" aria-hidden="true" />
}

export function Describe({ onUsePrompt }: { onUsePrompt: () => void }) {
  const [refs, setRefs] = useState<ShotRef[] | null>(null)
  const [sets, setSets] = useState<ShotSet[]>([])
  const [sel, setSel] = useState<string | null>(null)
  const [frames, setFrames] = useState<{ video: string; frames: { t: number; file: string; url?: string }[] } | null>(null)
  const [busy, setBusy] = useState(false)
  const [step, setStep] = useState('')
  const [err, setErr] = useState('')
  const [kitId, setKitId] = useState<string | null>(null)
  const [subject, setSubject] = useState('')
  const [copied, setCopied] = useState<number | null>(null)
  const [drag, setDrag] = useState(false)
  const load = useCallback(async () => { const r = await shotLib.list(); if (r.ok && r.refs) { setRefs(r.refs); setSets(r.sets || []) } else setErr(r.locked ? 'Unlock LimeSauce to describe pictures.' : (r.error || 'Could not read your pictures.')) }, [])
  useEffect(() => { load(); void shotLib.warm() }, [load])
  /** Pictures just added: show the first one and write its four prompts straight away. */
  const added = async (rows: ShotRef[]) => {
    if (!rows.length) return
    setSel(rows[0].id); await load()
    if (!rows[0].recreate) void run(() => shotLib.recreate(rows[0].id))
  }
  const run = async (start: () => ReturnType<typeof shotLib.describe>) => {
    if (busy) return
    setBusy(true); setErr(''); setStep('Starting')
    try { const r = await start(); if (!r.ok || !r.taskId) { setErr(r.error || 'Could not start.'); return } let last = ''; const t = await waitTask(shotLib.task, r.taskId, s => { if (s !== last) { last = s; setStep(s); void load() } }, 400); if (t.status !== 'done') setErr(t.error || 'It stopped.'); await load() }
    finally { setBusy(false); setStep('') }
  }
  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault(); setDrag(false)
    const rows: ShotRef[] = []
    const all = Array.from(e.dataTransfer.files), good = all.filter(f => /^image\/(png|jpe?g|webp)$/.test(f.type))
    if (all.length > good.length) setErr(good.length ? 'Only the pictures were added. Use PNG, JPG or WebP.' : 'That is not a picture this can read. Use a PNG, JPG or WebP file.')
    else setErr('')
    for (const f of good.slice(0, 12)) {
      const url = await new Promise<string>((ok) => { const rd = new FileReader(); rd.onload = () => ok(String(rd.result)); rd.readAsDataURL(f) })
      const r = await shotLib.addData(url, f.name); if (!r.ok) setErr(r.error || 'Could not add ' + f.name); else if (r.ref) rows.push(r.ref)
    }
    await added(rows)
  }
  const ref = refs?.find(r => r.id === sel) || null
  const refSets = sets.filter(s => s.refId === sel)
  const use = (p: string) => { usePictureWords.getState().write(p); usePick.getState().showKind('image'); onUsePrompt() }
  return (
    <div className="page-inner space-y-6">
      <PageHeader title="Describe" sub="Turn a picture into four prompts that can remake it." />
      <div onDragOver={e => { e.preventDefault(); setDrag(true) }} onDragLeave={() => setDrag(false)} onDrop={onDrop} className={`rounded-2xl border-2 border-dashed px-4 py-6 flex items-center justify-center gap-3 flex-wrap ${drag ? 'border-accent bg-accent/5' : 'border-line-strong'}`} aria-label="Drop a picture here">
        <ImagePlus size={20} className="text-accent" aria-hidden="true" /><span className="text-body">Drop a picture here</span>
        <button className={`btn btn-accent ${focus}`} disabled={busy} onClick={async () => { const r = await shotLib.addImages(); if (!r.ok) { if (!r.cancelled) setErr(r.error || ''); return } await added(r.added || []) }} data-describe-pick>Choose a picture</button>
        <button className={`btn ${focus}`} onClick={async () => { const r = await shotLib.pickVideo(); if (r.ok && r.frames) { const fr = await Promise.all(r.frames.map(async f => ({ ...f, url: (await shotLib.frameImage(f.file)).url }))); setFrames({ video: r.video || '', frames: fr }) } else if (!r.cancelled) setErr(r.error || '') }}><Film size={14} /> Use a frame from a video</button>
      </div>
      {frames && <section aria-label="Frames to pick" className="space-y-2">
        <div className="flex items-center gap-2"><h2 className="min-w-0 flex-1 truncate text-section font-semibold">Pick frames from {frames.video.split(/[\\/]/).pop()}</h2><button className={`btn btn-sm btn-ghost ${focus}`} onClick={() => setFrames(null)}>Done</button></div>
        <ul className="grid grid-cols-2 sm:grid-cols-4 gap-2">{frames.frames.map(f => <li key={f.file} className="space-y-1">{f.url ? <img src={f.url} alt={`frame at ${f.t} s`} className="w-full h-24 object-cover rounded-lg" /> : null}<button className={`btn btn-sm w-full ${focus}`} onClick={async () => { const r = await shotLib.addFrame(f.file, frames.video, f.t); if (!r.ok || !r.ref) { setErr(r.error || ''); return } setFrames(null); await added([r.ref]) }}>Describe the frame at {f.t} s</button></li>)}</ul>
      </section>}
      {busy && <p className="text-caption text-dim flex items-center gap-2" role="status"><Loader2 size={12} className="spin" /> {step}</p>}
      {err && <p className="text-caption text-bad flex items-center gap-2" role="alert"><AlertTriangle size={12} /> {err}</p>}
      {ref && <section className="card p-4 grid gap-4 md:grid-cols-[minmax(0,300px)_minmax(0,1fr)] items-start" aria-label="Your picture and its prompts" data-describe-result>
        <div className="space-y-2">
          <Thumb id={ref.id} full />
          <p className="text-caption text-dim truncate" title={ref.name}>{ref.name}</p>
          <div className="flex gap-2">
            <button className={`btn btn-sm ${focus}`} disabled={busy} onClick={() => void run(() => shotLib.recreate(ref.id))} data-describe-run><Wand2 size={14} /> {ref.recreate ? 'Describe again' : 'Describe this picture'}</button>
            <button className={`btn btn-sm btn-ghost btn-icon ${focus}`} aria-label="Remove this picture" title="Remove this picture" onClick={async () => { await shotLib.remove(ref.id); setSel(null); void load() }}><Trash2 size={14} /></button>
          </div>
        </div>
        <div className="space-y-2">
          {ref.recreate ? <ol className="grid gap-2" aria-label="Prompts">{ref.recreate.prompts.map((p, i) => <li key={i} className="rounded-xl border border-line bg-bg p-3 flex items-start gap-3" data-describe-prompt>
            <span className="text-faint tabular-nums text-body">{i + 1}</span><p className="flex-1 min-w-0 text-body leading-relaxed">{p}</p>
            <span className="flex gap-2 shrink-0"><button className={`btn btn-sm ${focus}`} onClick={() => use(p)}>Use</button>
              <button className={`btn btn-sm btn-ghost btn-icon ${focus}`} aria-label="Copy prompt" title="Copy" onClick={() => { void navigator.clipboard.writeText(p); setCopied(i); setTimeout(() => setCopied(null), 1400) }}>{copied === i ? <Check size={14} /> : <Copy size={14} />}</button></span>
          </li>)}</ol> : !busy && <p className="text-body text-dim">No prompts yet. Press Describe this picture.</p>}
          <details className="rounded-xl border border-line p-3 space-y-2">
            <summary className="cursor-pointer text-body font-medium">Copy the camera: 20 prompts, same shot, new scene</summary>
            <div className="pt-2 space-y-2">
              <button className={`btn btn-sm ${focus}`} disabled={busy} onClick={() => void run(() => shotLib.describe(ref.id))}><Camera size={14} /> {ref.description ? 'Read the camera again' : 'Read the camera'}</button>
              {ref.description ? <dl className="grid sm:grid-cols-2 gap-x-4 gap-y-0.5 text-caption">{LABELS.filter(([k]) => ref.description![k]).map(([k, l]) => <div key={k} className="flex gap-2"><dt className="text-faint w-16 shrink-0">{l}</dt><dd>{String(ref.description![k])}</dd></div>)}</dl> : <p className="text-caption text-dim">Read the camera first. It waits while another render holds the GPU and never cancels it.</p>}
              {ref.description && <div className="flex items-center gap-2 flex-wrap">
                <KitPicker value={kitId} onPick={(k) => setKitId(k ? k.id : null)} />
                {!kitId && <input className="input w-full sm:w-64" value={subject} onChange={e => setSubject(e.target.value)} placeholder="Or a plain subject, for example a jazz singer" aria-label="Subject" />}
                <button className={`btn ${focus}`} disabled={busy} onClick={() => run(() => shotLib.prompts(ref.id, { kitId, subject, count: 20 }))}><Sparkles size={14} /> Write 20 shot prompts</button>
              </div>}
              {refSets.slice(0, 2).map(s => <div key={s.id} className="space-y-2" data-set={s.id}>
                <p className="text-caption text-dim">{s.kitName ? `For ${s.kitName}` : `For ${s.subject || 'the same subject'}`}, local {s.model}, {new Date(s.at).toLocaleString()}. <Pill tone={s.check.ok ? 'ok' : 'warn'}>{s.check.detail}</Pill></p>
                <ol className="space-y-1">{s.prompts.map((p, i) => <li key={i} className="flex items-start gap-2 text-caption rounded-lg border border-line p-2"><span className="text-faint tabular-nums w-5">{i + 1}.</span><span className="flex-1">{p.prompt}{(p.setting || p.outfit) && <span className="block text-caption text-faint">{p.setting}{p.setting && p.outfit ? ', ' : ''}{p.outfit}</span>}</span>
                  <button className={`btn btn-sm ${focus}`} onClick={() => use(p.prompt)}>Use</button>
                  <button className={`btn btn-sm btn-ghost btn-icon ${focus}`} aria-label="Copy prompt" title="Copy" onClick={() => navigator.clipboard.writeText(p.prompt)}><Copy size={14} /></button></li>)}</ol>
              </div>)}
            </div>
          </details>
        </div>
      </section>}
      {!refs ? <div className="h-28 rounded-2xl skeleton" aria-hidden="true" /> : !refs.length ? <EmptyState icon={<Camera size={16} />} title="No pictures yet" body="Drop one above. The four prompts are kept here with it." />
        : <ul className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-2" aria-label="Your pictures">{refs.map(r => <li key={r.id}><button className={`w-full text-left rounded-xl border p-2 space-y-1 ${sel === r.id ? 'border-accent' : 'border-line'} ${focus}`} aria-pressed={sel === r.id} onClick={() => setSel(r.id)}><Thumb id={r.id} /><span className="block text-caption truncate">{r.name}</span><span className={`block text-caption ${r.recreate ? 'text-ok' : 'text-faint'}`}>{r.recreate ? 'Described' : 'Not described yet'}</span></button></li>)}</ul>}
    </div>
  )
}
