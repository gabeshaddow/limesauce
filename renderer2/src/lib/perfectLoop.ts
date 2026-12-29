// Perfect loop shared UI logic (Slice 11). Pure - no React/DOM - so it runs
// under `node --test`. The backend op `cc().loop('perfect', ...)` returns a
// LoopPerfectResult (typed in lib/api.ts); these helpers turn that result into
// the small UI pieces the shared <PerfectLoop/> component renders:
//   - the 3-copy preview (play the looped output 3x so both seams are visible)
//   - the seam status badge
//   - the music "Advanced" 4/8/16-bar control + inspector readout
//   - the flat report rows
// This module is deliberately dependency-free (its own minimal result shape) so
// the node test runner never has to resolve any other import.

export type PerfectKind = 'video' | 'music'

// Minimal shape of the loop result we read. Kept local (not imported from
// lib/api.ts) so this file has zero import edges; the api type is structurally
// compatible and assignable to it.
export interface LoopPerfectShape {
  /** What happened to the sound of a video: kept, lost, none (it had none) or same (nothing was changed). */
  sound?: string
  ok: boolean
  error?: string
  needsBpm?: boolean
  proof?: string | null // the 3-copy file
  file?: string
  kind?: string
  durationMs?: number
  loopInMs?: number
  loopOutMs?: number
  verification?: {
    maxJumpRatio?: number
    summary?: string
    seamless?: boolean
    pass?: boolean
    seamQuality?: string
    [k: string]: unknown
  }
  plan?: {
    bars?: number
    beats?: number
    barMs?: number
    cutInMs?: number
    cutOutMs?: number
    bpm?: number
    [k: string]: unknown
  }
  note?: string
}

// The 3-copy preview: play the SAME looped output 3 times in a row so the two
// seam crossings (copy 1->2 and copy 2->3) are both visible. Returns the
// ordered copy descriptors the component cycles through.
export function loopPreviewCopies(file: string, copies = 3): { copy: number; file: string }[] {
  const n = Math.max(1, Math.min(3, Math.floor(copies)))
  return Array.from({ length: n }, (_, i) => ({ copy: i + 1, file }))
}

// Seam status derived from the verification summary. 'verified' = the backend
// confirmed a seamless 3-copy join; 'looped' = it looped but did not claim
// seamless; 'failed' = the op did not produce a file.
export function seamBadge(r: LoopPerfectShape): 'verified' | 'looped' | 'failed' {
  if (!r.ok || !r.file) return 'failed'
  const v = r.verification
  if (v && v.pass === true) return 'verified'
  const text = [v && v.summary, v && v.seamQuality, r.note].filter(Boolean).join(' ')
  if (/seamless/i.test(text)) return 'verified'
  return 'looped'
}

export function seamBadgeLabel(badge: 'verified' | 'looped' | 'failed', kind: PerfectKind = 'video'): string {
  if (kind === 'music') return badge === 'verified' ? 'No click at the join' : badge === 'looped' ? 'Click at the join' : 'No loop made'
  if (badge === 'verified') return 'Seam verified'
  if (badge === 'looped') return 'Looped (unverified)'
  return 'Seam failed - check the 3-copy preview'
}

// The spec fixes the music "Advanced" bar control to 4/8/16 bars. 0 means auto
// (let the engine pick from the measured beat grid).
export const MUSIC_BAR_CHOICES = [4, 8, 16] as const
export type MusicBarChoice = (typeof MUSIC_BAR_CHOICES)[number]

export function clampMusicBarChoice(bars: number): MusicBarChoice | 0 {
  if (bars === 4 || bars === 8 || bars === 16) return bars
  if (bars === 0) return 0
  return 0
}

// Inspector readout for a music loop result: bars, beats, bar length, and the
// loop cut points in ms. All fields are optional (video results have none).
export function musicLoopReadout(r: LoopPerfectShape): {
  bars?: number
  beats?: number
  barMs?: number
  bpm?: number
  loopPoints?: string
  durationMs?: number
} {
  const p = r.plan || {}
  const loopPoints =
    p.cutInMs != null && p.cutOutMs != null ? `${p.cutInMs}ms -> ${p.cutOutMs}ms` : undefined
  return {
    bars: p.bars,
    beats: p.beats,
    barMs: p.barMs,
    bpm: p.bpm,
    loopPoints,
    durationMs: r.durationMs,
  }
}

// The "3-copy amplitude discontinuity" listening note (music only). Prefers the
// backend note (which reports whether the 3-copy join is seamless), then the
// verification summary.
export function musicCopyNote(r: LoopPerfectShape): string | undefined {
  if (r.kind !== 'music') return undefined
  if (typeof r.note === 'string' && r.note) return r.note
  const v = r.verification
  if (v && typeof v.summary === 'string' && v.summary) return v.summary
  return undefined
}

// Where the tempo came from, so a wrong one is easy to spot and correct.
export function tempoSource(r: LoopPerfectShape): string | undefined {
  const from = r.plan && r.plan.bpmFrom
  return from === 'typed' ? 'you typed it' : from === 'tag' ? 'from the file' : from === 'beat' ? 'found by the beat finder' : undefined
}

// Flat label/value rows for the report panel.
export function loopReportRows(r: LoopPerfectShape): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = []
  if (r.error) rows.push({ label: 'Error', value: r.error })
  if (r.file) rows.push({ label: 'File', value: r.file })
  if (r.durationMs != null) rows.push({ label: 'Duration', value: `${(r.durationMs / 1000).toFixed(2)} s` })
  if (r.loopInMs != null && r.loopOutMs != null) {
    rows.push({ label: 'Loop points', value: `${r.loopInMs}ms - ${r.loopOutMs}ms` })
  }
  const v = r.verification
  if (v) {
    if (typeof v.summary === 'string' && v.summary) rows.push({ label: 'Verification', value: v.summary })
    if (v.maxJumpRatio != null) rows.push({ label: 'Max jump ratio', value: String(v.maxJumpRatio) })
    if (v.seamQuality) rows.push({ label: 'Seam quality', value: String(v.seamQuality) })
  }
  const p = r.plan
  if (p && r.kind === 'music') {
    if (p.bpm != null) rows.push({ label: 'BPM', value: String(p.bpm) })
    if (p.bars != null) rows.push({ label: 'Bars', value: String(p.bars) })
    if (p.beats != null) rows.push({ label: 'Beats', value: String(p.beats) })
    if (p.barMs != null) rows.push({ label: 'Bar length', value: `${(p.barMs / 1000).toFixed(2)} s` })
  }
  if (r.note && r.kind !== 'music') rows.push({ label: 'Note', value: r.note })
  return rows
}
