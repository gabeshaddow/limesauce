// Fallback caption preview for when libass in WebAssembly (JASSUB) cannot start: an HTML/CSS overlay that mirrors
// the ASS the engine writes (same safe-zone position, font, size, colours, outline, karaoke/pop highlight, emphasis
// colour and size, typewriter, phrase, title card). Known gaps against the burned video: libass outline and shadow
// shape, letter spacing, the pop and bounce scale-in and the fades are not animated, and long lines can wrap
// differently. The editor labels this preview as approximate whenever it is used.
import React, { useEffect, useRef, useState } from 'react'
import { SAFE, fontFamily, linesOf, safePosition, shownText, wordAt, type CaptionTrack } from '../lib/liveCaptions'

export function CssCaptionOverlay({ track, time, fonts }: { track: CaptionTrack; time: number; fonts: { family: string; bytes: Uint8Array; lineEm?: number | null }[] | null }) {
  const box = useRef<HTMLDivElement | null>(null)
  const [h, setH] = useState(0)
  useEffect(() => {
    const el = box.current; if (!el) return
    const ro = new ResizeObserver(() => setH(el.clientHeight)); ro.observe(el); setH(el.clientHeight)
    return () => ro.disconnect()
  }, [])
  useEffect(() => {
    for (const f of fonts || []) {
      try { const ff = new FontFace(f.family, f.bytes.slice().buffer); ff.load().then(x => { (document as unknown as { fonts: { add: (f: FontFace) => void } }).fonts.add(x) }).catch(() => {}) } catch { /* unreadable font */ }
    }
  }, [fonts])
  const c = track.captions
  const k = h / track.H
  const style = c.style || 'pop'
  const line = track.enabled && style !== 'none' ? linesOf(track).find(l => time >= track.words[l.start].s && time < track.words[l.end - 1].e + 0.08) : null
  const all = { top: Math.max(SAFE.tiktok.top, SAFE.reels.top, SAFE.shorts.top), bottom: Math.max(SAFE.tiktok.bottom, SAFE.reels.bottom, SAFE.shorts.bottom), right: Math.max(SAFE.tiktok.right, SAFE.reels.right, SAFE.shorts.right), left: Math.max(SAFE.tiktok.left, SAFE.reels.left, SAFE.shorts.left) }
  const z = track.platform === 'all' ? all : SAFE[track.platform]
  const y = safePosition(c.positionPct || 62, track.platform, c.size || 0.055, 2)
  const x = (z.left + (1 - z.left - z.right) / 2) * 100
  // libass makes the font's Windows ascent + descent equal to the ASS size; CSS sizes the em box, so divide.
  const emOf = (fam: string) => (fonts || []).find(f => f.family.toLowerCase() === fam.toLowerCase())?.lineEm || 1.25
  const size = ((c.size || 0.055) * track.H * k) / emOf(fontFamily(c.font))
  const stroke = (c.stroke != null ? Number(c.stroke) : Math.round((c.size || 0.055) * track.H * 0.09)) * k
  const shadow = (c.shadow != null ? Number(c.shadow) : 2) * k
  const color = c.color || '#FFFFFF', hi = c.highlight || '#FFE600', em = c.emphasisColor || hi
  const font = `'${fontFamily(c.font)}', sans-serif`
  const shown = (i: number) => { let t = shownText(track, i); if (c.stripPunctuation !== false) t = t.replace(/[.,!?;:]+$/, ''); return t }
  const words = line ? Array.from({ length: line.end - line.start }, (_, n) => line.start + n).filter(i => style !== 'typewriter' || track.words[i].s <= time) : []
  const active = wordAt(track, time)
  return (
    <div ref={box} className="absolute inset-0 pointer-events-none overflow-hidden rounded-lg" data-testid="css-captions" aria-hidden="true">
      {line && h > 0 && (
        <div style={{
          position: 'absolute', left: `${x}%`, top: `${y}%`, transform: 'translate(-50%, -50%)', width: `${(1 - z.left - z.right) * 100}%`, textAlign: 'center',
          fontFamily: font, fontSize: size, lineHeight: 1.15, fontWeight: c.bold === false ? 400 : 700, color,
          WebkitTextStroke: `${stroke * 2}px ${c.strokeColor || '#000000'}`, paintOrder: 'stroke fill', textShadow: `${shadow}px ${shadow}px 0 rgba(0,0,0,0.5)`,
        }}>
          {words.map((i, n) => {
            const w = track.words[i]
            const on = (style === 'karaoke' || style === 'pop') && i === active
            const sc = w.emph ? (Number(c.emphasisScale) || 125) / 100 : 1
            return <React.Fragment key={i}>{n ? ' ' : ''}<span style={{ color: w.emph ? em : on ? hi : color, fontSize: size * sc }}>{shown(i)}</span></React.Fragment>
          })}
        </div>
      )}
      {track.hook && time < track.hook.seconds && h > 0 && (
        <div style={{ position: 'absolute', left: '10%', right: '10%', top: `${(z.top + 0.04) * 100}%`, textAlign: 'center' }}>
          <span style={{ background: '#FFFFFF', color: '#000000', fontFamily: font, fontWeight: 700, fontSize: (track.H * 0.045 * k) / emOf(fontFamily(c.font)), padding: `0 ${track.H * 0.012 * k}px`, boxDecorationBreak: 'clone', WebkitBoxDecorationBreak: 'clone', lineHeight: 1.35 }}>{track.hook.text.toUpperCase()}</span>
        </div>
      )}
    </div>
  )
}
