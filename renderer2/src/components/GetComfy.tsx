// Get ComfyUI, the one component for it: the setup window, the empty Figgsfield page and every "needs ComfyUI" notice
// show this. One button gets it. Nothing is fetched until that button is pressed; the way by hand is under "I already have it".
import React, { useEffect, useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, Download, ExternalLink, FolderOpen, RotateCw } from 'lucide-react'
import { cc } from '../lib/api'
import { sizeWords } from '../lib/helpers'
import { useModelDownload } from '../lib/setupWindow'
import { comfyButton, comfyCall, comfyLine, comfyNow, comfyPercent, useComfyGet, type ComfyFix, type ComfyOp } from '../lib/getComfy'

const UNZIP = 'https://www.7-zip.org/'
const PAGE = 'https://github.com/Comfy-Org/ComfyUI/releases'
const quiet = 'min-h-6 text-caption text-dim underline underline-offset-2 hover:text-ink'
const open = (url: string) => void cc().openExternal(url)

const Fix = ({ fix }: { fix: ComfyFix }) => <p className="flex flex-wrap items-center gap-2 text-caption text-warn">{fix.text}<button type="button" className="btn btn-sm" onClick={() => open(fix.url)}><ExternalLink size={12} aria-hidden="true" />{fix.label}</button></p>

/**
 * why: one line on what needs it. next: what comes after it (the first model), shown when it is ready to use.
 * inWindow: the setup window, which has its own restart at the end. onReady: runs once when it can be used, so a page looks again.
 */
export function GetComfy({ why, next, inWindow = false, onReady, className = '' }: { why?: React.ReactNode; next?: React.ReactNode; inWindow?: boolean; onReady?: () => void; className?: string }) {
  const s = useComfyGet()
  const modelAt = useModelDownload()
  const [err, setErr] = useState('')
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const job = s?.job || null, plan = s?.plan || null, running = job?.state === 'running'
  const usable = !!s?.here && !running
  const was = useRef<boolean | null>(null), ready = useRef(onReady), done = useRef(false)
  ready.current = onReady
  done.current = job?.state === 'done'
  useEffect(() => { if (!s) return; if (was.current === false && usable) ready.current?.(); was.current = usable }, [!!s, usable]) // eslint-disable-line react-hooks/exhaustive-deps
  // "Ready" is said once; the next visit starts clean.
  useEffect(() => () => { if (done.current) void comfyCall('clear') }, [])
  if (!s) return <div className={'space-y-1 text-left ' + className}>{why && <p className="text-body text-ink">{why}</p>}<p className="text-caption text-dim" role="status">Looking at your PC</p></div>

  const ask = async (op: ComfyOp) => { setErr(''); setBusy(true); const r = await comfyCall(op); setBusy(false); if (!r.ok && !r.cancelled) setErr(r.error || 'That did not work. Try again.'); return r }
  const mine = async () => {
    setErr('')
    const r = await cc().folders?.('pick', { key: 'comfyRoot' })
    if (!r || r.cancelled) return
    if (!r.ok) return setErr(r.error || 'That folder could not be used.')
    await comfyCall('look')
    // Saved, but it has no Python of its own: another kind of ComfyUI.
    if ((await comfyNow())?.here === false) setErr('LimeSauce cannot start that one. It needs the Windows portable ComfyUI, unpacked.')
  }
  const failed = !running && job?.state === 'failed'
  return (
    <div className={'space-y-3 text-left ' + className} data-get-comfy={usable ? 'here' : running ? 'working' : 'none'}>
      {why && !usable && <p className="text-body text-ink">{why}</p>}

      {running && job && <div className="space-y-2" data-comfy-progress>
        <div className="h-2 overflow-hidden rounded-full bg-elevated" role="progressbar" aria-label="Getting ComfyUI" aria-valuenow={comfyPercent(job)} aria-valuemin={0} aria-valuemax={100}><div className="h-full rounded-full bg-accent transition-[width] duration-200 motion-reduce:transition-none" style={{ width: comfyPercent(job) + '%' }} /></div>
        <div className="flex flex-wrap items-center gap-3">
          <p className="min-w-[200px] flex-1 text-caption tabular-nums text-dim"><span role="status">{comfyLine(job)}</span>. You can do other things.</p>
          <button type="button" className="btn btn-sm" onClick={() => void ask('cancel')} data-comfy-stop>Stop</button>
        </div>
      </div>}

      {!running && !usable && plan && <>
        {failed && <p className="flex gap-2 text-body text-bad" role="alert"><AlertCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />{job!.error}</p>}
        {failed && job!.fix && <Fix fix={job!.fix} />}
        {job?.state === 'stopped' && <p className="text-caption text-dim" role="status">Stopped. What you have so far is kept.</p>}
        {!plan.manual && <p className={'text-caption ' + (plan.slow ? 'text-warn' : 'text-dim')} data-comfy-card>{plan.words}</p>}
        {plan.fix && !plan.manual && <Fix fix={plan.fix} />}
        {plan.ok
          ? <button type="button" className="btn btn-accent" disabled={busy} onClick={() => void ask('start')} data-comfy-get><Download size={14} aria-hidden="true" />{comfyButton(plan, failed)}</button>
          : <p className="flex gap-2 text-body text-warn" role="status"><AlertCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />{plan.error}</p>}
        <p className="text-caption text-faint [overflow-wrap:anywhere]">
          Free, from <button type="button" className={quiet} onClick={() => open(s.sourceUrl)}>{s.source}</button> (<button type="button" className={quiet} onClick={() => open(s.licenceUrl)}>{s.licence}</button>).
          {!plan.manual && plan.place && <> Goes in {plan.place} and takes {sizeWords(plan.unpacked)}. <button type="button" className={quiet} disabled={busy} onClick={() => void ask('pick')} data-comfy-place>Change</button></>}
          {!plan.manual && !plan.ok && <> <button type="button" className={quiet} disabled={busy} onClick={() => void ask('look')}>Look again</button></>}
          {plan.half > 0 && <> <button type="button" className={quiet} disabled={busy} onClick={() => void ask('remove')} data-comfy-drop>Delete the half download</button></>}
        </p>
        <details data-comfy-own open={!!plan.manual}>
          <summary className="min-h-6 cursor-pointer text-caption text-dim hover:text-ink">I already have it</summary>
          <div className="space-y-2 pt-1">
            <p className="text-caption text-dim">Pick its folder. To get it by hand: download the Windows portable file, {plan.manual ? 'open it with the free 7-Zip and press Extract' : 'right-click it and choose Extract All'}. Then pick that folder.</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn btn-sm" onClick={() => void mine()} data-setup-comfy-pick><FolderOpen size={12} aria-hidden="true" />Pick its folder</button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => open(PAGE)}><ExternalLink size={12} aria-hidden="true" />Download page</button>
              {plan.manual && <button type="button" className="btn btn-sm btn-ghost" onClick={() => open(UNZIP)} data-comfy-unzip><ExternalLink size={12} aria-hidden="true" />Get 7-Zip</button>}
            </div>
          </div>
        </details>
      </>}

      {usable && <>
        {(job?.state === 'done' || s.restart || !inWindow) && <p className="flex items-center gap-2 text-body text-ok" role="status" data-comfy-ready><CheckCircle2 size={14} aria-hidden="true" />{s.restart ? inWindow ? 'ComfyUI is here. It works after the restart at the end.' : 'ComfyUI is here. Restart LimeSauce to use it.' : 'ComfyUI is ready.'}</p>}
        {s.restart && !inWindow && (modelAt != null
          ? <p className="text-caption text-dim">A model is still coming ({modelAt}%). Restart when it is done.</p>
          : <button type="button" className="btn btn-accent" onClick={() => void cc().vaultSetup?.('restart')} data-comfy-restart><RotateCw size={14} aria-hidden="true" />Restart LimeSauce</button>)}
        {!s.restart && next}
        {inWindow && s.mine && (asking
          ? <p className="flex flex-wrap items-center gap-2 text-caption text-dim">Delete ComfyUI from this PC? <button type="button" className="btn btn-sm" disabled={busy} onClick={() => { setAsking(false); void ask('remove') }} data-comfy-remove-yes>Delete</button><button type="button" className="btn btn-sm btn-ghost" onClick={() => setAsking(false)}>Keep</button></p>
          : <p className="flex flex-wrap gap-4"><button type="button" className={quiet} disabled={busy} onClick={() => void ask('canRemove').then(r => setAsking(r.ok))} data-comfy-remove>{busy ? 'One moment' : 'Remove'}</button><button type="button" className={quiet} onClick={() => void ask('show')}>Show the folder</button></p>)}
      </>}
      {err && <p className="text-caption text-bad" role="alert">{err}</p>}
    </div>
  )
}
