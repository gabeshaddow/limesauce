// A button that saves one file to the downloads folder and says how that went.
import { useEffect, useState, type ReactNode } from 'react'
import { Check, Download, Loader2, TriangleAlert } from 'lucide-react'
import { saveBlob, saveMedia } from '../figgsfield/core/saveMedia'

type State = 'ready' | 'saving' | 'saved' | 'failed'
const WORDS: Record<Exclude<State, 'ready'>, string> = { saving: 'Saving', saved: 'Saved to Downloads', failed: 'Could not save' }

/** `url` is a file the app made; `text` is saved as it is. Without `children` it is only an icon. */
export function SaveFile({ url, text, name, className, label = 'Download', disabled, children }: {
  url?: string | null; text?: string; name: string; className: string; label?: string; disabled?: boolean; children?: ReactNode
}) {
  const [state, setState] = useState<State>('ready')
  useEffect(() => {
    if (state !== 'saved' && state !== 'failed') return
    const timer = setTimeout(() => setState('ready'), 2500)
    return () => clearTimeout(timer)
  }, [state])
  const save = async () => {
    if (state === 'saving') return
    setState('saving')
    const ok = text != null ? await saveBlob(new Blob([text], { type: 'text/plain' }), name) : url ? await saveMedia(url, name) : false
    setState(ok ? 'saved' : 'failed')
  }
  const says = state === 'ready' ? label : WORDS[state]
  const Icon = state === 'saving' ? Loader2 : state === 'saved' ? Check : state === 'failed' ? TriangleAlert : Download
  return (
    <button type="button" className={className} title={says} aria-label={children ? undefined : says} aria-busy={state === 'saving'} disabled={disabled || (text == null && !url)} onClick={() => void save()}>
      <Icon size={14} aria-hidden="true" className={state === 'saving' ? 'animate-spin' : undefined} />
      {children && (state === 'ready' ? children : says)}
    </button>
  )
}
