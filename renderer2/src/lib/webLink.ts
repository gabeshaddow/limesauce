// A link a person typed or pasted. People leave https:// off, so "youtube.com/watch?v=1" counts; a file name,
// a folder or plain words do not.
const FILE_END = /\.(mp4|mov|mkv|webm|avi|m4v|mp3|wav|flac|m4a|ogg|png|jpe?g|webp|gif|bmp|heic|txt|srt|json|zip|pdf|docx?|safetensors|exe)$/i

export function webLink(raw: string): string | null {
  const t = String(raw || '').trim().replace(/^<|>$/g, '')
  if (!t || /\s/.test(t)) return null
  if (/^https?:\/\/[^\s/]+/i.test(t)) return t
  if (/^[a-z][a-z0-9+.-]*:/i.test(t) && !/^[^/:]+:\d+(\/|$)/.test(t)) return null // C:\..., file:, mailto:
  if (/[\\@]/.test(t.split(/[/?#]/)[0])) return null
  const host = t.replace(/^\/\//, '').split(/[/?#]/)[0]
  if (!/^([a-z0-9-]+\.)+[a-z]{2,24}(:\d+)?$/i.test(host)) return null
  if (host === t && FILE_END.test(host)) return null
  return 'https://' + t.replace(/^\/\//, '')
}
