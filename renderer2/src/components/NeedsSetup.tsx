// One calm notice for a page whose program or model is not on this PC yet: what is missing, and the button that
// leads to it. A missing ComfyUI is fetched right here (GetComfy), a missing model opens Models.
import { CircleAlert } from 'lucide-react'
import { OPEN_PAGE_EVENT } from '../lib/kits'
import { useComfyGet } from '../lib/getComfy'
import { openSetup } from '../lib/setupWindow'
import { GetComfy } from './GetComfy'

export const openSettingsOn = (section: string) => window.dispatchEvent(new CustomEvent('ls:open-settings', { detail: section }))
export const openPage = (id: string) => window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: id }))

/** need left out means ComfyUI; null means something else, and why says what. onReady: ComfyUI arrived, so the page can look again
    (left out: the page is told as if the person came back to the window, which is when pages look again). */
const lookAgain = () => window.dispatchEvent(new Event('focus'))
export function NeedsSetup({ why, need = 'engine', onReady = lookAgain, className = '' }: { why: string; need?: 'engine' | 'model' | null; onReady?: () => void; className?: string }) {
  const comfy = useComfyGet()
  const models = <button type="button" className="btn btn-accent btn-sm" onClick={() => openPage('models')}>Get models</button>
  if (need === 'engine' && comfy && (!comfy.here || comfy.restart || comfy.job)) return (
    <div className={'card p-4 ' + className} data-needs-setup="engine"><GetComfy why={why} onReady={onReady} next={models} /></div>
  )
  return (
    <div className={'card p-4 flex items-center gap-3 flex-wrap ' + className} role="status" data-needs-setup={need || 'other'}>
      <CircleAlert size={16} className="text-warn shrink-0" aria-hidden="true" />
      <p className="flex-1 min-w-[220px] text-body text-ink">{why}</p>
      {need === 'model' ? models : <button type="button" className="btn btn-accent btn-sm" onClick={() => openSetup('pictures')}>Set it up</button>}
    </div>
  )
}
