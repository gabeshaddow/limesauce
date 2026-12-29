// Editor monitor + text track: pure timeline helpers (no DOM, unit-tested).
import type { EditorClip, EditorText } from './api'

export function timelineLength(p: { clips?: EditorClip[] }): number {
  return (p.clips || []).reduce((s, c) => s + Math.max(0, c.outSec - c.inSec), 0)
}
/** The clip under timeline time t: { clip, index, start (timeline), offset (inside the clip) } or null. */
export function clipAt(p: { clips?: EditorClip[] }, t: number): { clip: EditorClip; index: number; start: number; offset: number } | null {
  let acc = 0
  const clips = p.clips || []
  for (let i = 0; i < clips.length; i++) {
    const d = Math.max(0, clips[i].outSec - clips[i].inSec)
    if (t < acc + d) return { clip: clips[i], index: i, start: acc, offset: Math.max(0, t - acc) }
    acc += d
  }
  return clips.length ? { clip: clips[clips.length - 1], index: clips.length - 1, start: acc - Math.max(0, clips[clips.length - 1].outSec - clips[clips.length - 1].inSec), offset: Math.max(0, clips[clips.length - 1].outSec - clips[clips.length - 1].inSec - 0.01) } : null
}
/** Text items on screen at t (the export goes by the nearest frame). */
export function activeTexts(texts: EditorText[], t: number): EditorText[] {
  return (texts || []).filter(x => x.text.trim() && t >= x.startSec && t <= x.endSec)
}
/** A new text item at the playhead, 3 s long, clamped to the timeline. */
export function newText(t: number, total: number): EditorText {
  const start = Math.max(0, Math.min(Number(t) || 0, Math.max(0, total - 0.5)))
  return { id: 'tx-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), text: 'Your text', startSec: Math.round(start * 1000) / 1000, endSec: Math.round(Math.min(total || start + 3, start + 3) * 1000) / 1000, x: 0.5, y: 0.82, size: 0.065, color: '#ffffff', box: false }
}
