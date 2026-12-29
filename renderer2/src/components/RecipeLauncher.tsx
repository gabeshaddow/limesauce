// The one recipe launcher: prefilled from the last run, shows the estimate, one Start. Opened by the
// palette, the Home chat and pages through launchRecipe(); hosted once in App.tsx.
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Loader2, Play, X } from 'lucide-react'
import { KitPicker } from './KitPicker'
import { kitsApi, plainError } from '../lib/kits'
import { AssetPicker } from './AssetPicker'
import { assetsApi, type Asset } from '../lib/assets'
import { scriptLib, type SlScript } from '../lib/researchTools'
import { PresetsBar } from './PresetsBar'
import { estimateLine, LAUNCH_EVENT, recipesApi, RECIPE_TITLES, clock, launcherReady, type Estimate, type Recipe } from '../lib/recipes'

export function RecipeLauncherHost() {
  const [req, setReq] = useState<{ id: string; input: Record<string, unknown>; meta?: { idea?: string } } | null>(null)
  useEffect(() => {
    const on = (e: Event) => setReq((e as CustomEvent).detail)
    window.addEventListener(LAUNCH_EVENT, on)
    return () => window.removeEventListener(LAUNCH_EVENT, on)
  }, [])
  return req ? <RecipeLauncher key={req.id + JSON.stringify(req.input)} id={req.id} initial={req.input} idea={req.meta?.idea} onClose={() => setReq(null)} /> : null
}

export function RecipeLauncher({ id, initial, idea, onClose }: { id: string; initial: Record<string, unknown>; idea?: string; onClose: () => void }) {
  const [recipe, setRecipe] = useState<Recipe | null>(null)
  const [input, setInput] = useState<Record<string, unknown>>(initial)
  const [song, setSong] = useState<Asset | null>(null)
  const [est, setEst] = useState<Estimate | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [more, setMore] = useState(false)
  const [scripts, setScripts] = useState<SlScript[]>([])
  const box = useRef<HTMLDivElement>(null)
  // Raw video to finished edit: the caption styles the Editor can burn (Clips styles).
  const [capStyles, setCapStyles] = useState<{ id: string; name: string }[]>([])
  useEffect(() => { if (id === 'raw-to-edit') (window as any).cc?.editorStyles?.().then((r: any) => r?.ok && setCapStyles(r.styles || [])) }, [id])
  // 10 versions: an Editor project (keeps its own captions track, so caption looks can change) or a finished file.
  const [edProjects, setEdProjects] = useState<{ id: string; name: string; duration: number }[]>([])
  useEffect(() => { if (id === 'variants') (window as any).cc?.editorList?.().then((r: any) => r?.ok && setEdProjects((r.projects || []).filter((p: any) => !/^edp-vg-/.test(p.id)).slice(0, 40))) }, [id])
  const set = (k: string, v: unknown) => setInput(i => ({ ...i, [k]: v }))

  useEffect(() => {
    recipesApi.list().then(r => {
      const rc = r.recipes?.find(x => x.id === id) || null
      setRecipe(rc)
      if (rc) setInput(i => ({ ...rc.defaults, ...i }))
      if (!r.ok) setMsg({ ok: false, text: r.locked ? 'Unlock LimeSauce first.' : r.error || 'This is not available right now.' })
    })
    // Release a song starts on the newest Music Generator song: no picking needed for the usual case.
    if (id === 'release-song' && !initial.song) assetsApi.list({ types: ['audio'], origin: 'Music', limit: 200 }).then(r => { const a = r.assets?.find(x => x.kind !== 'sound effect'); if (a) { setSong(a); setInput(i => ({ ...i, song: a.file })) } })
    // Character reel: scripts from the script library to pick from (typed lines work too).
    if (id === 'character-reel' && scriptLib.available()) scriptLib.list().then(r => setScripts((r.scripts || []).slice(0, 30)))
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', esc); box.current?.focus()
    return () => window.removeEventListener('keydown', esc)
  }, [])
  const ready = launcherReady(id, input)
  useEffect(() => {
    if (!ready) { setEst(null); return }
    const t = setTimeout(() => { recipesApi.estimate(id, input).then(setEst) }, 350)
    return () => clearTimeout(t)
  }, [JSON.stringify(input), ready])

  const start = async () => {
    if (busy || !est?.ok) return
    setBusy(true); setMsg(null)
    const r = await recipesApi.start(id, input).catch(e => ({ ok: false, error: String(e?.message || e) }) as Awaited<ReturnType<typeof recipesApi.start>>)
    // Once it started, the button stays off until the window closes: a second press would start it twice.
    if (!r.ok) { setBusy(false); setMsg({ ok: false, text: r.locked ? 'Unlock LimeSauce first.' : plainError(r.error || 'Could not start.') }); return }
    // Started from an idea card: the idea remembers the job (YouTube > Ideas shows it).
    if (idea && r.id) void (window as any).cc?.ideas?.('made', { title: idea, kind: 'recipe', ref: r.id, label: RECIPE_TITLES[id] || id })?.then(() => window.dispatchEvent(new Event('cc:idea-made')))
    setMsg({ ok: true, text: 'Started. Watch it at the top right. Check it in Waiting for you when it is done.' })
    setTimeout(onClose, 1800)
  }
  const field = (k: string, label: string, type = 'text') => (
    <label className="block">
      <span className="field-label">{label}</span>
      <input className="input w-full mt-2" type={type} value={String(input[k] ?? '')} placeholder={est?.ok && est.input[k] != null ? String(est.input[k]) : ''} onChange={e => set(k, type === 'number' ? Number(e.currentTarget.value) : e.currentTarget.value)} />
    </label>
  )
  return createPortal(
    <div className="fixed inset-0 z-[70] bg-black/60 grid place-items-center p-6" role="dialog" aria-modal="true" aria-label={RECIPE_TITLES[id] || 'Do it all for me'} onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={box} tabIndex={-1} className="card w-full max-w-[560px] max-h-[calc(100vh-48px)] overflow-y-auto p-4 space-y-4 outline-none" data-recipe-launcher={id}>
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="text-heading font-semibold">{RECIPE_TITLES[id] || id}</h2>
            {recipe && <p className="text-body text-dim mt-1">{recipe.says}</p>}
            <PresetsBar panel="recipe" label="Saved setups" className="mt-2" />
          </div>
          <button className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close" title="Close"><X size={16} /></button>
        </div>
        {/* A person (kit) fills account, artist, style, scene and voice; the recipe records kitId (recipes.cjs normalize). */}
        <KitPicker value={typeof input.kitId === 'string' ? input.kitId : ''} onPick={async k => {
          if (!k) { setInput(i => { const { kitId: _drop, ...rest } = i; return rest }); return }
          const r = await kitsApi.recipeInput(k.id, id)
          setInput(i => ({ ...i, ...(r.ok && r.input ? r.input : { kitId: k.id }) }))
        }} />

        {id === 'character-reel' ? (
          <div className="space-y-4" data-character-reel>
            <label className="block"><span className="field-label">What do they say? One line for each clip (about 10 seconds)</span>
              <textarea className="input w-full mt-2 !py-2 !min-h-[88px]" value={String(input.script || '')} disabled={!!input.scriptId} onChange={e => set('script', e.currentTarget.value)} placeholder="Hey, I'm Ellis, an AI character made for this channel..." autoFocus /></label>
            {scripts.length > 0 && (
              <label className="block"><span className="field-label">Or pick a script</span>
                <select className="input w-full mt-2" value={String(input.scriptId || '')} onChange={e => set('scriptId', e.currentTarget.value || undefined)}>
                  <option value="">What I typed</option>
                  {scripts.map(s => <option key={s.id} value={s.id}>{s.script.title} ({s.lengthSec} s)</option>)}
                </select></label>
            )}
            <div className="grid grid-cols-2 gap-4">{field('character', 'Their name')}{field('backstory', 'Their story (made up)')}</div>
            <div className="flex gap-2 items-end">
              <div className="flex-1 min-w-0"><span className="field-label">Their face</span>
                <div className="text-body mt-2 truncate" title={String(input.image || '')}>{input.image ? String(input.image).split(/[\\/]/).pop() : input.kitId ? 'The face you saved' : 'Pick a person or a picture'}</div></div>
              <AssetPicker types={['image']} label="Pick" title="Pick their face" onPick={([a]) => set('image', a.file)} />
            </div>
            <label className="flex items-center gap-2 text-body"><input type="checkbox" checked={input.fictional === true} onChange={e => set('fictional', e.currentTarget.checked)} data-fictional /> This person is made up, not real</label>
            <label className="flex items-center gap-2 text-body"><input type="checkbox" checked={input.aiLabel !== false} onChange={e => set('aiLabel', e.currentTarget.checked)} /> Write "AI character" on the video and its posts</label>
          </div>
        ) : id === 'raw-to-edit' ? (
          <div className="space-y-4" data-raw-to-edit>
            <div className="flex gap-2 items-end">
              <div className="flex-1 min-w-0"><span className="field-label">Talking video</span>
                <div className="text-body mt-2 truncate" title={String(input.video || '')}>{input.video ? String(input.video).split(/[\\/]/).pop() : 'Pick a video of someone talking'}</div></div>
              <AssetPicker types={['video']} label="Pick" title="Pick a talking video" onPick={([a]) => set('video', a.file)} />
            </div>
            <label className="block"><span className="field-label">Caption style</span>
              <select className="input w-full mt-2" value={String(input.style || (est?.ok ? est.input.style : '') || '')} onChange={e => set('style', e.currentTarget.value)}>
                {(capStyles.length ? capStyles : [{ id: String(input.style || 'hormozi-education'), name: String(input.style || 'hormozi-education') }]).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select></label>
            {field('broll', 'How many extra shots', 'number')}
            <label className="flex items-center gap-2 text-body"><input type="checkbox" checked={input.generate !== false} onChange={e => set('generate', e.currentTarget.checked)} /> Make missing shots on this PC (your own videos are used first)</label>
            <label className="flex items-center gap-2 text-body"><input type="checkbox" checked={input.exportIt !== false} onChange={e => set('exportIt', e.currentTarget.checked)} /> Save a finished video too</label>
          </div>
        ) : id === 'variants' ? (
          <div className="space-y-4" data-variants>
            <div className="flex gap-2 items-end">
              <div className="flex-1 min-w-0"><span className="field-label">Finished video</span>
                <div className="text-body mt-2 truncate" title={String(input.video || '')}>{input.video ? String(input.video).split(/[\\/]/).pop() : input.editorProjectId ? 'From the Editor video below' : 'Pick a finished video'}</div></div>
              <AssetPicker types={['video']} label="Pick" title="Pick a finished video" onPick={([a]) => setInput(i => ({ ...i, video: a.file, editorProjectId: '' }))} />
            </div>
            {edProjects.length > 0 && (
              <label className="block"><span className="field-label">Or a video from the Editor (its words can change too)</span>
                <select className="input w-full mt-2" value={String(input.editorProjectId || '')} onChange={e => setInput(i => ({ ...i, editorProjectId: e.currentTarget.value, video: e.currentTarget.value ? '' : i.video }))} data-variants-project>
                  <option value="">None</option>
                  {edProjects.map(p => <option key={p.id} value={p.id}>{p.name} ({Math.round(p.duration)} s)</option>)}
                </select></label>
            )}
            <div className="grid grid-cols-2 gap-4">{field('count', 'How many versions', 'number')}{field('windowH', 'Hours to wait before picking the best', 'number')}</div>
            <p className="text-caption text-dim">Each one changes one thing, like the start, the words or the title. You check them in Schedule post and post the ones you like. The best one shows up in Waiting for you.</p>
          </div>
        ) : id === 'long-to-shorts' ? (
          <div className="flex gap-2 items-end">
            <label className="min-w-0 flex-1"><span className="field-label">Link or video</span>
              <input className="input w-full mt-2" placeholder="https://" value={String(input.video || '')} onChange={e => set('video', e.currentTarget.value)} autoFocus /></label>
            <AssetPicker types={['video']} label="Pick" title="Pick a long video" className="btn" onPick={([a]) => set('video', a.file)} />
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex gap-2 items-end">
              <div className="flex-1 min-w-0"><span className="field-label">Song</span>
                <div className="text-body mt-2 truncate" title={String(input.song || '')}>{song ? `${song.title}${song.probe?.duration ? ' (' + clock(song.probe.duration) + ')' : ''}` : input.song ? String(input.song).split(/[\\/]/).pop() : 'No song yet'}</div></div>
              <AssetPicker types={['audio']} label="Change" title="Pick the song" onPick={([a]) => { setSong(a); set('song', a.file) }} />
            </div>
            {field('title', 'Song title')}
          </div>
        )}

        <button className="btn btn-ghost btn-sm" aria-expanded={more} onClick={() => setMore(m => !m)}>{more ? 'Less' : 'More'}</button>
        {more && (
          <div className="grid grid-cols-2 gap-4">
            {field('account', 'Account')}
            {id === 'character-reel' && field('voice', 'Voice')}
            {id === 'character-reel' && field('style', 'Caption style')}
            {(id === 'release-song' || id === 'long-to-shorts') && field('count', id === 'release-song' ? 'Clips' : 'Shorts', 'number')}
            {id === 'release-song' && field('artist', 'Artist')}
            {id === 'long-to-shorts' && field('style', 'Edit style')}
          </div>
        )}

        {est && (est.ok ? (
          <div className="rounded-lg border border-line bg-elevated/50 p-3 text-caption space-y-1" data-estimate>
            <div className="text-ink">{estimateLine(est)}</div>
            <ol className="text-dim list-decimal pl-4">{est.steps.map(s => <li key={s}>{plainError(s)}</li>)}</ol>
            {est.gpuNote && <div className="text-warn">{est.gpuNote}</div>}
            <div className="text-faint">Nothing is posted. You check it all at the end.</div>
          </div>
        ) : <div className="text-caption text-bad">{plainError(est.error || '')}</div>)}
        {msg && <div className={`text-caption ${msg.ok ? 'text-ok' : 'text-bad'}`} role="status">{msg.text}</div>}
        <div className="flex justify-end">
          <button className="btn btn-accent" disabled={!est?.ok || busy} onClick={start} data-recipe-start>{busy ? <Loader2 size={14} className="spin" /> : <Play size={14} />} Start</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
