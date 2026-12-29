// Pointer spotlight (idea from Aceternity's card spotlight and Magic UI's magic card, written here from
// scratch): one listener for the whole app writes the pointer position onto the card under it as
// --mx / --my, and index.css draws a soft lime light there. Off when the user asks for less motion.

const SELECTOR = 'button.card, a.card, .card[data-clickable], [data-spotlight]'

export function initSpotlight(doc: Document = document): () => void {
  let frame = 0
  let last: HTMLElement | null = null
  let x = 0, y = 0, target: HTMLElement | null = null
  const paint = () => {
    frame = 0
    if (last && last !== target) last.removeAttribute('data-spot-on')
    last = target
    if (!target) return
    const r = target.getBoundingClientRect()
    target.style.setProperty('--mx', `${x - r.left}px`)
    target.style.setProperty('--my', `${y - r.top}px`)
    target.setAttribute('data-spot-on', '')
  }
  const onMove = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return
    x = e.clientX; y = e.clientY
    target = (e.target as Element | null)?.closest?.(SELECTOR) as HTMLElement | null
    if (!frame) frame = requestAnimationFrame(paint)
  }
  const onLeave = () => { target = null; if (!frame) frame = requestAnimationFrame(paint) }
  doc.addEventListener('pointermove', onMove, { passive: true })
  doc.addEventListener('pointerleave', onLeave)
  return () => { doc.removeEventListener('pointermove', onMove); doc.removeEventListener('pointerleave', onLeave); if (frame) cancelAnimationFrame(frame) }
}
