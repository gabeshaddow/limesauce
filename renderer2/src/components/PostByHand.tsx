import { useState } from 'react'
import { Copy, Download, ExternalLink, FolderOpen } from 'lucide-react'
import { cc } from '../lib/api'
import { post } from '../lib/postApi'
import { uploadPage, type PostVersion } from '../lib/post'

/** Upload it yourself: save the file, copy the caption, open the page. Nothing is sent from here. */
export function ByHand({ v, text, what = 'caption' }: { v: PostVersion; text: string; /** What the copy button copies. */ what?: string }) {
  const [note, setNote] = useState('')
  const files = (v.files?.length ? v.files : [v.output]).filter(Boolean) as string[]
  const page = uploadPage(v.platform)
  const save = async () => {
    if (files.length > 1) { await post('showFile', files[0]); setNote('The pictures are in this folder.'); return }
    const r = await post<{ ok: boolean; canceled?: boolean; error?: string }>('saveCopy', files[0], `${v.title || v.hook || 'post'} ${v.platformLabel}`)
    setNote(r.ok ? 'Saved.' : r.canceled ? '' : r.error || 'Could not save it.')
  }
  const copy = async () => { try { await navigator.clipboard.writeText(text); setNote('Copied. Paste it on the upload page.') } catch { setNote('Could not copy. Select the caption and press Ctrl C.') } }
  return (
    <div className="space-y-2" data-by-hand>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-sm" disabled={!files.length} onClick={save}>{files.length > 1 ? <FolderOpen size={12} aria-hidden="true" /> : <Download size={12} aria-hidden="true" />} {files.length > 1 ? 'Show the pictures' : v.kind === 'video' ? 'Save the video' : 'Save the picture'}</button>
        <button type="button" className="btn btn-sm" disabled={!text} onClick={copy}><Copy size={12} aria-hidden="true" /> Copy {what}</button>
        {page && <button type="button" className="btn btn-sm" onClick={() => void cc().openExternal?.(page)}><ExternalLink size={12} aria-hidden="true" /> Open {v.platformLabel.split(' ')[0]}</button>}
      </div>
      {note && <div className="text-caption text-dim" role="status">{note}</div>}
    </div>
  )
}
