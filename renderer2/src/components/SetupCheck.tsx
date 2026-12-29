// First-run setup check: what this PC still needs (ComfyUI, models, ffmpeg, a graphics card, yt-dlp,
// OpenShorts, the word listener, the profile). SetupCard on Home opens the setup window until the required items are here or the person hides it;
// SetupList is the same list in Settings. Nothing here installs anything: it opens the Get helpers
// window or the setup window, picks a folder, opens a download page, or opens a page in the app.
import React, { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, CircleAlert, CircleDashed, Download, ExternalLink, FolderOpen, RefreshCw, X } from 'lucide-react'
import { cc, type SetupCheckItem, type SetupCheckReply } from '../lib/api'
import { HelpersButton } from './GetHelpers'
import { openSetup, useModelDownload } from '../lib/setupWindow'
import { useWhenHelpersChange, type HelperId } from '../lib/helpers'

const HIDE_KEY = 'ls.setupHidden'
const NEED_WORD: Record<SetupCheckItem['need'], string> = { required: 'Needed', recommended: 'Recommended', optional: 'Optional' }

export function useSetupCheck() {
  const [r, setR] = useState<SetupCheckReply | null>(null)
  const [busy, setBusy] = useState(false)
  const run = useCallback(async () => {
    if (!cc().setupCheck) return
    setBusy(true)
    try { setR(await cc().setupCheck!()) } catch (e) { setR({ ok: false, error: e instanceof Error ? e.message : String(e) }) } finally { setBusy(false) }
  }, [])
  useEffect(() => { void run() }, [run])
  useWhenHelpersChange(['ffmpeg', 'ytdlp', 'speech'], () => void run())
  return { r, run, busy }
}

function Fix({ it, need, onNote }: { it: SetupCheckItem; need?: HelperId[]; onNote: (t: string) => void }) {
  const f = it.fix
  if (!f) return null
  const pick = async () => {
    const r = await cc().folders?.('pick', { key: f.key as 'comfyRoot' | 'ffmpegDir' | 'ytdlpDir' | 'agentApps', ...(it.id === 'openshorts' ? { needs: 'openshorts' as const } : {}) })
    if (!r || r.cancelled) return
    onNote(r.ok ? `Saved ${r.path}. Restart LimeSauce to use it.` : (r.error || 'Could not use that folder.'))
  }
  return (
    <span className="flex flex-wrap items-center gap-2 pt-1">
      {f.kind === 'helpers' && <HelpersButton need={need || f.need || []} label={f.label} className="btn btn-sm" />}
      {f.kind === 'helpers' && f.key && <button type="button" className="min-h-6 text-caption text-dim underline underline-offset-2 hover:text-ink" onClick={() => void pick()} data-setup-pick={f.key}>{f.keyLabel}</button>}
      {f.key === 'comfyRoot' && <button type="button" className="btn btn-sm" onClick={() => openSetup('pictures')} data-setup-get-comfy><Download size={12} aria-hidden="true" />{f.urlLabel || 'Get it'}</button>}
      {f.kind === 'folder' && f.url && f.key !== 'comfyRoot' && <button type="button" className="btn btn-sm" onClick={() => void cc().openExternal(f.url!)}><ExternalLink size={12} aria-hidden="true" />{f.urlLabel || 'Get it'}</button>}
      {f.kind === 'folder' && <button type="button" className="btn btn-sm" onClick={() => void pick()} data-setup-pick={f.key}><FolderOpen size={12} aria-hidden="true" />{f.label}</button>}
      {f.kind === 'link' && f.url && <button type="button" className="btn btn-sm" onClick={() => void cc().openExternal(f.url!)}><ExternalLink size={12} aria-hidden="true" />{f.label}</button>}
      {f.kind === 'page' && f.hash && <button type="button" className="btn btn-sm" onClick={() => { window.location.hash = f.hash! }}>{f.label}</button>}
      {f.kind === 'settings' && <button type="button" className="btn btn-sm" onClick={() => window.dispatchEvent(new CustomEvent('ls:open-settings', { detail: it.id === 'profile' ? 'profile' : '' }))}>{f.label}</button>}
    </span>
  )
}

function Row({ it, need, showFix = true }: { it: SetupCheckItem; need?: HelperId[]; showFix?: boolean }) {
  const [note, setNote] = useState('')
  const Icon = it.ok ? CheckCircle2 : it.need === 'required' ? CircleAlert : CircleDashed
  return (
    <li className="flex items-start gap-3 py-2 border-b border-line/60 last:border-0" data-setup={it.id} data-ok={it.ok}>
      <Icon size={16} className={`mt-0.5 shrink-0 ${it.ok ? 'text-ok' : it.need === 'required' ? 'text-bad' : 'text-faint'}`} aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-body"><span className="font-medium">{it.name}</span> <span className="text-faint text-caption">{it.ok ? (it.id === 'comfyui' ? 'Found' : 'Ready') : NEED_WORD[it.need]}</span></p>
        <p className="text-caption text-dim">{it.text}{!it.ok && it.unlocks ? ` Unlocks: ${it.unlocks}.` : ''}</p>
        {showFix && !it.ok && <Fix it={it} need={need} onNote={setNote} />}
        {note && <p role="status" className="text-caption text-faint">{note}</p>}
      </div>
    </li>
  )
}

/** One honest line where pictures and video are offered, only on a PC where no NVIDIA card was found. */
export function NoCardNote({ className = '' }: { className?: string }) {
  const text = useNoCard()
  return text ? <p className={'text-caption text-warn ' + className} role="note" data-no-card>{text}</p> : null
}
/** That line, or '' when there is a card (or it is not known yet). */
export function useNoCard(): string {
  const { r } = useSetupCheck()
  const card = r?.items?.find(i => i.id === 'gpu')
  return card && !card.ok && /^(No|Could not read an) NVIDIA card/.test(card.text) ? card.text : ''
}

/** The full list, for Settings. */
export function SetupList() {
  const { r, run, busy } = useSetupCheck()
  if (!cc().setupCheck) return null
  return (
    <div className="space-y-2" data-setup-list>
      {!r ? <p className="text-caption text-faint">Checking this PC.</p> : !r.ok ? <p className="text-caption text-bad">{r.error || 'The check did not run.'}</p> : (
        <ul>{r.items!.map(it => <Row key={it.id} it={it} />)}</ul>
      )}
      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void run()}><RefreshCw size={12} aria-hidden="true" />{busy ? 'Checking' : 'Check again'}</button>
    </div>
  )
}

/** Home: shown while something needed is missing, until hidden. A new gap shows it again. One button opens the setup window. */
export function SetupCard() {
  const { r, run } = useSetupCheck()
  const modelAt = useModelDownload()
  useEffect(() => { if (modelAt == null) void run() }, [modelAt == null, run]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const again = () => void run(); window.addEventListener('focus', again); return () => window.removeEventListener('focus', again) }, [run])
  const sig = r?.missing?.join(',') || ''
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(HIDE_KEY) || '' } catch { return '' } })
  if (!r || !r.ok || r.ready || !sig || hidden === sig) return null
  const gaps = (r.items || []).filter(i => !i.ok && i.need !== 'optional' && i.fix)
  const helper = gaps.some(i => i.fix?.kind === 'helpers')
  const hide = () => { try { localStorage.setItem(HIDE_KEY, sig) } catch { /* private mode */ } setHidden(sig) }
  return (
    <section className="flex flex-wrap items-center gap-3 rounded-[var(--radius-card)] border border-accent/40 bg-surface px-4 py-3" aria-label="Finish setting up" data-setup-card>
      <div className="min-w-[240px] flex-1">
        <h2 className="section-title">Finish setting up</h2>
        <p className="mt-1 text-caption text-dim" data-setup-gaps>Still missing: {gaps.map(i => i.name === 'ComfyUI' ? i.name : i.name.toLowerCase()).join(', ')}. {helper ? 'Clips, the Editor and lyric videos need only the free helpers.' : 'Clips, the Editor and lyric videos are ready.'}</p>
      </div>
      <button type="button" className="btn btn-ghost" onClick={hide} aria-label="Hide the setup check"><X size={14} aria-hidden="true" />Hide</button>
      <button type="button" className="btn" onClick={() => openSetup(helper ? 'helpers' : 'pictures')} data-setup-open>Open setup</button>
    </section>
  )
}
