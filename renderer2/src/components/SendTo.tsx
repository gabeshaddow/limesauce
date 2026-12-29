// The one "Send to" menu. Put <SendTo> beside any finished file, or <SendToItems> inside a menu that is
// already there. Where a file can go, and how it gets there, is in lib/sendTo.ts.
import React, { useState } from 'react'
import { Send } from 'lucide-react'
import { destsFor, sendMedia, type SendDestId, type SendItem, type SendResult } from '../lib/sendTo'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '../design/ui/dropdown-menu'

export function SendToItems({ item, exclude, onSent }: { item: SendItem; exclude?: SendDestId[]; onSent?: (r: SendResult) => void }) {
  const dests = destsFor(item, exclude)
  if (!dests.length) return null
  return (
    <>
      <DropdownMenuLabel className="flex items-center gap-2"><Send size={12} aria-hidden /> Send to</DropdownMenuLabel>
      {dests.map(d => (
        <DropdownMenuItem key={d.id} data-send-dest={d.id} onSelect={() => { void sendMedia(d.id, item).then(r => onSent?.(r)) }}>
          <span className="min-w-0"><span className="block truncate">{d.label}</span><span className="block truncate text-caption text-faint">{d.says}</span></span>
        </DropdownMenuItem>
      ))}
    </>
  )
}

export function SendTo({ item, exclude, extra = [], onSent, className = 'btn btn-sm', iconOnly, title }: {
  item: SendItem
  /** Places not to offer, such as the page the file is already on. */
  exclude?: SendDestId[]
  /** Rows only this page has, such as adding a download to the Library. */
  extra?: { id: string; label: string; onSelect(): void }[]
  onSent?: (r: SendResult) => void
  className?: string
  iconOnly?: boolean
  /** The name read out for the button. The file name is used without it. */
  title?: string
}) {
  const [button, setButton] = useState<HTMLButtonElement | null>(null)
  const [error, setError] = useState('')
  const some = destsFor(item, exclude).length > 0
  if (!some && !extra.length) return null
  // A <dialog> opened as a modal sits above the whole page, so the menu has to be drawn inside it.
  const dialog = button?.closest('dialog') || null
  const sent = (r: SendResult) => {
    setError(r.ok ? '' : r.note)
    // Leave that dialog the way Escape does, or it would keep the page the file went to out of reach.
    if (r.ok && dialog?.open && dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close()
    onSent?.(r)
  }
  const name = title || item.title || String(item.file || '').split(/[\\/]/).pop() || 'this file'
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button ref={setButton} type="button" className={className} data-send-to aria-label={`Send ${name} to`} title={iconOnly ? 'Send to' : undefined}
            onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
            <Send size={14} aria-hidden="true" />{!iconOnly && ' Send to'}
          </button>
        </DropdownMenuTrigger>
        {/* Clicks and keys in the menu belong to the menu, not to the card or viewer the button sits in. */}
        <DropdownMenuContent container={dialog} className="z-[95] max-h-[70vh] w-60 overflow-y-auto" onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
          <SendToItems item={item} exclude={exclude} onSent={sent} />
          {some && extra.length > 0 && <DropdownMenuSeparator />}
          {extra.map(x => <DropdownMenuItem key={x.id} data-send-dest={x.id} onSelect={x.onSelect}>{x.label}</DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu>
      {error && <span role="alert" className="text-caption text-bad">{error}</span>}
    </>
  )
}
