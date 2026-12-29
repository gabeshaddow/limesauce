// Small shared helpers for pages that show local files (formerly in lib/fireplace.ts).

/** Seconds as "1:02:03" or "2:03". */
export function fmtHms(sec: number): string {
  const t = Math.max(0, Math.floor(Number(sec) || 0))
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60
  const p = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`
}

/** A Windows path as a file:// URL: keeps the drive letter, encodes spaces and #. */
export function fileUrl(p: string): string {
  return 'file:///' + String(p || '').replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/').replace(/^([A-Za-z])%3A/, '$1:')
}
