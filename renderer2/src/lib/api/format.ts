// Formatting helpers (re-exported by ../api.ts)

export function fmtGB(bytes: number): string {
  return (bytes / 1024 ** 3).toFixed(1) + ' GB'
}

export function timeAgo(ts: number | string): string {
  const t = typeof ts === 'string' ? new Date(ts).getTime() : ts
  if (!t || isNaN(t)) return ''
  const s = Math.max(1, Math.floor((Date.now() - t) / 1000))
  if (s < 60) return s + 's ago'
  if (s < 3600) return Math.floor(s / 60) + 'm ago'
  if (s < 86400) return Math.floor(s / 3600) + 'h ago'
  return Math.floor(s / 86400) + 'd ago'
}
