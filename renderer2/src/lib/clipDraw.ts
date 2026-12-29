// Draws a clip on a canvas the way the export will look. Nothing is decided here: which part of the video goes
// where, every word, its place, size, colour and moment come ready made from clipper.cjs scene() (clip-looks.cjs and
// clip-core.cjs), the same lists ffmpeg gets. This file only knows how to paint them. scripts/clip-examples uses it too.

export type DrawItem = {
  k: 't' | 'b'; l: number; s: number; e: number; x: number; y: number; fill: string; alpha?: number
  t?: string; f?: number; z?: number; line?: string; lw?: number; blur?: number
  w?: number; h?: number; r?: number
  grow?: [number, number][]; fade?: [number, number]; from?: [number, number]; sweep?: [number, number, string]
  rot?: number; ox?: number; oy?: number
}
export type DrawFont = { family: string; file: string; em: number; ascent: number }
export type Drawing = { w: number; h: number; fonts: DrawFont[]; items: DrawItem[] }
export type ViewPart = { id: string; sx: number; sy: number; sw: number; sh: number; dx: number; dy: number; dw: number; dh: number; path?: { t: number; x: number; d: number }[] }
export type View = { bg: boolean; parts: ViewPart[]; seam: number | null }
export type Keep = { a: number; b: number }[] | null

/** A place of the video that is wiped away, in the video's own pixels. */
export type Wipe = { x: number; y: number; w: number; h: number }

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

/** The name a caption font has on the page, so it never mixes with a font installed on the PC. */
export const fontName = (family: string) => 'Clip ' + family

const clamp01 = (n: number) => Math.min(1, Math.max(0, n))
/** The size of a growing thing, ms after it appears. */
export function growAt(grow: [number, number][] | undefined, ms: number): number {
  if (!grow || !grow.length) return 1
  for (let i = 1; i < grow.length; i++) if (ms < grow[i][0]) { const [t0, a] = grow[i - 1], [t1, b] = grow[i]; return a + (b - a) * clamp01((ms - t0) / Math.max(1, t1 - t0)) }
  return grow[grow.length - 1][1]
}
/** Where the moving frame's left edge is, t seconds into the clip (before any pause is cut). */
export function edgeAt(p: Pick<ViewPart, 'sx' | 'path'>, t: number): number {
  if (!p.path) return p.sx
  let x = p.path[0].x
  for (let i = 1; i < p.path.length; i++) { const m = p.path[i]; x += (m.x - p.path[i - 1].x) * (m.d > 0 ? clamp01((t - m.t) / m.d) : t >= m.t ? 1 : 0) }
  return x
}
/** Playing time to the clip's own time, and back, around the pauses that are cut. */
export function toSource(t: number, keep: Keep): number {
  if (!keep) return t
  for (const k of keep) { const n = k.b - k.a; if (t < n) return k.a + t; t -= n }
  return keep[keep.length - 1].b
}
export function toPlay(t: number, keep: Keep): number {
  if (!keep) return t
  let n = 0
  for (const k of keep) { if (t < k.a) return n; if (t <= k.b) return n + t - k.a; n += k.b - k.a }
  return n
}
/** The next moment that stays, when t is inside a cut. null = t stays, or the clip is over. */
export function skipTo(t: number, keep: Keep): number | null {
  if (!keep) return null
  for (const k of keep) { if (t < k.a - 0.02) return k.a; if (t < k.b - 0.01) return null }
  return null
}

/** How much of a wiped spot comes from above and below (the rest from left and right), as ffmpeg's delogo mixes them. */
export const wipeShare = (u: number, v: number, w: number, h: number): number => { const a = w * u * (1 - u), b = h * v * (1 - v); return a + b > 0 ? a / (a + b) : 0.5 }
const masks = new Map<string, OffscreenCanvas>()
function wipeMask(w: number, h: number): OffscreenCanvas {
  const N = 48, key = (w / h).toFixed(2)
  let m = masks.get(key)
  if (!m) {
    m = new OffscreenCanvas(N, N)
    const g = m.getContext('2d')!, d = g.createImageData(N, N)
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) d.data[(y * N + x) * 4 + 3] = Math.round(255 * wipeShare((x + 0.5) / N, (y + 0.5) / N, w, h))
    g.putImageData(d, 0, 0)
    if (masks.size > 60) masks.clear()
    masks.set(key, m)
  }
  return m
}
type Patch = Wipe & { pic: OffscreenCanvas }
const kept: OffscreenCanvas[] = []
/** What fills each wiped place: the lines of the picture right around it, run into each other the way the export does it. */
function patches(source: CanvasImageSource, wipe: Wipe[] | undefined, k: number): Patch[] {
  return (wipe || []).map((b, i) => {
    const z = Math.min(1, 320 / Math.max(b.w, b.h)), w = Math.max(2, Math.round(b.w * z)), h = Math.max(2, Math.round(b.h * z))
    const page = (n: number) => { const at = i * 3 + n, c = (kept[at] ??= new OffscreenCanvas(w, h)); if (c.width !== w || c.height !== h) { c.width = w; c.height = h } const g = c.getContext('2d')!; g.globalCompositeOperation = 'copy'; g.globalAlpha = 1; return { c, g } }
    const side = (g: OffscreenCanvasRenderingContext2D, x: number, y: number, sw: number, sh: number) => g.drawImage(source, x * k, y * k, sw * k, sh * k, 0, 0, w, h)
    /** The far side over the near one, stronger the closer it gets. */
    const over = (on: OffscreenCanvasRenderingContext2D, x: number, y: number, sw: number, sh: number, dx: number, dy: number) => {
      const t = page(2), f = t.g.createLinearGradient(0, 0, dx, dy); f.addColorStop(0, 'rgba(0,0,0,0)'); f.addColorStop(1, '#000')
      side(t.g, x, y, sw, sh); t.g.globalCompositeOperation = 'destination-in'; t.g.fillStyle = f; t.g.fillRect(0, 0, w, h)
      on.globalCompositeOperation = 'source-over'; on.drawImage(t.c, 0, 0)
    }
    const a = page(0), c = page(1)
    side(a.g, b.x - 1, b.y, 1, b.h); over(a.g, b.x + b.w, b.y, 1, b.h, w, 0)
    side(c.g, b.x, b.y - 1, b.w, 1); over(c.g, b.x, b.y + b.h, b.w, 1, 0, h)
    c.g.globalCompositeOperation = 'destination-in'; c.g.drawImage(wipeMask(b.w, b.h), 0, 0, w, h)
    a.g.drawImage(c.c, 0, 0)
    return { ...b, pic: a.c }
  })
}
/** A part of the video on the canvas, with the wiped places filled in. */
function put(c: Ctx, source: CanvasImageSource, fill: Patch[], k: number, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number) {
  c.drawImage(source, sx * k, sy * k, sw * k, sh * k, dx, dy, dw, dh)
  const here = fill.filter((f) => f.x < sx + sw && f.x + f.w > sx && f.y < sy + sh && f.y + f.h > sy)
  if (!here.length) return
  c.save(); c.beginPath(); c.rect(dx, dy, dw, dh); c.clip()
  for (const f of here) c.drawImage(f.pic, dx + ((f.x - sx) * dw) / sw, dy + ((f.y - sy) * dh) / sh, (f.w * dw) / sw, (f.h * dh) / sh)
  c.restore()
}
/** The whole picture with the wiped places filled in, for drawing boxes on. */
export function paintWhole(c: Ctx, source: CanvasImageSource, src: { w: number; h: number }, wipe: Wipe[], w: number, h: number, k: number) { put(c, source, patches(source, wipe, k), k, 0, 0, src.w, src.h, 0, 0, w, h) }

let soft: OffscreenCanvas | null = null
/** The video itself: its parts in their places, over a soft copy of itself when the shape leaves room. t = the clip's own seconds,
 *  k = how big the picture given here is next to the video itself (a poster is smaller). */
export function paintView(c: Ctx, source: CanvasImageSource, view: View, t: number, w: number, h: number, k = 1, wipe?: Wipe[]) {
  const fill = patches(source, wipe, k)
  if (view.bg) {
    const p = view.parts[0], sw = Math.round(w / 8), sh = Math.round(h / 8)
    if (!soft || soft.width !== sw || soft.height !== sh) soft = new OffscreenCanvas(sw, sh)
    const s = soft.getContext('2d')!, z = Math.max(sw / p.sw, sh / p.sh), bw = p.sw * z, bh = p.sh * z
    s.filter = `blur(${Math.max(1, w / 290)}px) brightness(.8) saturate(1.15)`
    put(s, source, fill, k, p.sx, p.sy, p.sw, p.sh, (sw - bw) / 2, (sh - bh) / 2, bw, bh)
    c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high'
    c.drawImage(soft, 0, 0, w, h)
  }
  for (const p of view.parts) put(c, source, fill, k, edgeAt(p, t), p.sy, p.sw, p.sh, p.dx, p.dy, p.dw, p.dh)
}

/** Words, boxes and the headline at one moment of the finished clip. The canvas is in the drawing's own pixels. */
export function paintItems(c: Ctx, d: Drawing, t: number) {
  const now = d.items.filter((i) => t >= i.s && t < i.e).sort((a, b) => a.l - b.l)
  for (const i of now) {
    const ms = (t - i.s) * 1000, left = (i.e - t) * 1000, g = growAt(i.grow, ms)
    let a = i.alpha ?? 1
    if (i.fade) a *= Math.min(i.fade[0] ? clamp01(ms / i.fade[0]) : 1, i.fade[1] ? clamp01(left / i.fade[1]) : 1)
    c.save()
    c.globalAlpha = a
    if (i.rot) { c.translate(i.ox || 0, i.oy || 0); c.rotate((i.rot * Math.PI) / 180); c.translate(-(i.ox || 0), -(i.oy || 0)) }
    c.translate(i.x, i.y + (i.from ? i.from[0] * (1 - clamp01(ms / i.from[1])) : 0))
    if (g !== 1) c.scale(g, g)
    if (i.k === 'b') {
      const w = i.w || 0, h = i.h || 0
      c.fillStyle = i.fill; c.beginPath(); c.roundRect(-w / 2, -h / 2, w, h, Math.min(i.r || 0, w / 2, h / 2)); c.fill()
    } else {
      const f = d.fonts[i.f || 0], size = (i.z || 0) / f.em, base = size * (f.ascent - 0.5), text = i.t || ''
      if (i.blur) c.filter = `blur(${i.blur * 0.6}px)`
      c.font = `${i.z}px "${fontName(f.family)}", sans-serif`
      c.fontKerning = 'none'; c.textAlign = 'center'; c.textBaseline = 'alphabetic'
      if (i.lw) { c.lineJoin = 'round'; c.lineWidth = i.lw * 2; c.strokeStyle = i.line || '#000'; c.strokeText(text, 0, base) }
      c.fillStyle = i.fill; c.fillText(text, 0, base)
      if (i.sweep) {
        const k = clamp01((ms - i.sweep[0]) / Math.max(1, i.sweep[1] - i.sweep[0]))
        if (k > 0) { const w = c.measureText(text).width; c.beginPath(); c.rect(-w / 2, -size, w * k, size * 2); c.clip(); c.fillStyle = i.sweep[2]; c.fillText(text, 0, base) }
      }
    }
    c.restore()
  }
}
