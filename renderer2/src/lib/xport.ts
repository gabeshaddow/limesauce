// The Xport Studio room in Create > Music: card catalog and the rules for what shows.
// Bridge, not bundle: tools run in Xport's own app/engine or on xportstudio.com/freetools (opened in a LimeSauce
// window); LimeSauce itself only has its offline ffmpeg convert and trim.

export interface XportStatus {
  installed: boolean
  running: boolean
  /** Running, but this Xport build keeps its engine to its own window (no session file). */
  locked?: boolean
  version?: string | null
  licensed?: boolean
  tier?: string | null
  trialActive?: boolean
  trialDaysRemaining?: number | null
  proCheckout?: string | null
  foundingCheckout?: string | null
}
export interface XportPromo { code: string; percent: number | null; amountOff?: number | null; expires: string | null; checkoutUrl: string | null }
export interface XportPromoReply { promo: XportPromo | null; prices: { free?: number; pro?: number; founding?: number; currency?: string } | null; downloadUrl: string; source: 'local' | 'remote' }
export interface XportCount { view: number; click: number; claim: number; last?: string }

export interface XportApi {
  status(): Promise<XportStatus>
  promo(): Promise<XportPromoReply>
  open(o: { card: string; url?: string | null; app?: boolean; claim?: boolean; code?: string | null }): Promise<{ ok: boolean; opened?: 'app' | 'web'; url?: string; error?: string }>
  openTool?(o: { card: string; path: string }): Promise<{ ok: boolean; opened?: 'window'; url?: string; error?: string }>
  track(event: 'view' | 'click' | 'claim', card: string): Promise<{ ok: boolean }>
  dismiss(card: string): Promise<{ ok: boolean; until?: number }>
  dismissed(): Promise<string[]>
  counts(): Promise<Record<string, XportCount>>
  run?(o: { tool: string; file: string; opts?: object; jobId?: string }): Promise<XportRunResult>
  cancel?(jobId: string): Promise<{ ok: boolean }>
  start?(): Promise<{ ok: boolean; running?: boolean; error?: string }>
  onProgress?(fn: (d: { jobId: string; progress: number }) => void): () => void
}
export interface XportRunResult { ok: boolean; error?: string; cancelled?: boolean; files?: { name: string; file: string; assetId: string | null }[]; analysis?: { key: string | null; altKey: string | null; bpm: number | null; halfBpm: number | null; doubleBpm: number | null; timeSignature: string | null; durationSec: number | null } | null }

export type Fallback = 'convert' | 'trim' | null
/** web: the matching free tool on xportstudio.com/freetools (opened in a LimeSauce window). */
export interface XportCard { id: string; tier: 'free' | 'pro'; title: string; line: string; fallback: Fallback; web: string | null }

export const XPORT_CARDS: XportCard[] = [
  { id: 'stems', tier: 'free', title: 'Stem splitter', line: 'Vocals and instrumental on their own tracks.', fallback: null, web: 'stem-splitter' },
  { id: 'denoise', tier: 'free', title: 'Noise remover', line: 'Clear hiss, hum and room noise off a take.', fallback: null, web: 'ai-noise-remover' },
  { id: 'keybpm', tier: 'free', title: 'Key and BPM finder', line: 'Know the key and tempo before you write over it.', fallback: null, web: 'key-bpm-finder' },
  { id: 'master', tier: 'free', title: 'Mix and master', line: 'Loudness, limiter and a reference match for a finished track.', fallback: null, web: 'mix-and-master' },
  { id: 'tts', tier: 'free', title: 'Text to speech', line: 'Spoken lines from a script, 28 voices, WAV or MP3.', fallback: null, web: 'text-to-speech' },
  { id: 'convert', tier: 'free', title: 'Audio converter', line: 'MP3, WAV, FLAC, M4A or OGG from any audio or video.', fallback: 'convert', web: 'audio-converter' },
  { id: 'trim', tier: 'free', title: 'Trimmer', line: 'Cut a clean section out of a longer file.', fallback: 'trim', web: 'audio-cutter' },
  { id: 'pitch', tier: 'free', title: 'Pitch and speed', line: 'Change key or tempo, or make a slowed and reverb version.', fallback: null, web: 'pitch-shifter' },
  { id: 'voice', tier: 'pro', title: 'Voice conversion and cloning', line: 'Put your own voice, or a trained one, on any vocal.', fallback: null, web: null },
  { id: 'train', tier: 'pro', title: 'Voice training', line: 'Train a voice model from your own recordings, on your PC.', fallback: null, web: null },
]

/** Tools the Xport engine runs for LimeSauce (Run here); the rest open on xportstudio.com. */
export const ENGINE_TOOLS = new Set(['stems', 'denoise', 'keybpm', 'convert', 'trim'])

export const XPORT_FREE_LINE = 'Faster and cleaner in Xport Studio, free'
export const XPORT_DISCLOSURE = 'Xport Studio is a commercial app made by the creator of LimeSauce. Using it is optional: LimeSauce works fully without it, and the song generator is always free.'

/** What a card's main button does right now. Licensed users and running engines never see an upsell. */
// Free tools open inside LimeSauce: through the Xport engine when it is running and lets us in (Run here),
// otherwise the same free tool on xportstudio.com in a LimeSauce window. Paid tools go to the Xport site.
export function cardAction(c: XportCard, s: XportStatus | null): { kind: 'run-xport' | 'start-xport' | 'open-app' | 'open-web' | 'fallback' | 'get-free' | 'try-pro'; label: string; upsell: boolean } {
  const has = !!s && (s.running || s.installed)
  if (c.tier === 'free') {
    if (s?.running && !s.locked && ENGINE_TOOLS.has(c.id)) return { kind: 'run-xport', label: 'Run here', upsell: false }
    if (c.web) return { kind: 'open-web', label: 'Open', upsell: false }
    if (s?.running) return { kind: 'open-app', label: 'Open in Xport Studio', upsell: false }
    if (has) return { kind: 'start-xport', label: 'Start Xport Studio', upsell: false }
    if (c.fallback) return { kind: 'fallback', label: 'Use it here', upsell: true }
    return { kind: 'get-free', label: 'Get Xport Studio (free)', upsell: true }
  }
  if (s?.licensed) return { kind: 'open-app', label: 'Open in Xport Studio', upsell: false }
  return { kind: 'try-pro', label: 'Get it on xportstudio.com', upsell: true }
}

/** "$15 off" or "20% off" for the promo line. */
export function promoOff(p: XportPromo): string {
  if (p.amountOff != null && p.amountOff > 0) return `$${Number.isInteger(p.amountOff) ? p.amountOff : p.amountOff.toFixed(2)} off`
  return p.percent != null ? `${p.percent}% off` : ''
}

/** The promo card shows at most once per screen, never to licensed users, and only when the owner has filled it in. */
export function showPromo(p: XportPromoReply | null, s: XportStatus | null, dismissed: string[]): boolean {
  return !!p?.promo && !s?.licensed && !dismissed.includes('promo')
}

export function fmtPrice(n: number | undefined, cur = 'USD'): string {
  if (n == null || !Number.isFinite(n)) return ''
  return n === 0 ? 'Free' : new Intl.NumberFormat('en-US', { style: 'currency', currency: cur, maximumFractionDigits: 0 }).format(n)
}
