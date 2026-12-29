// Model engines (the owner, 2026-10-18): files that are parts of one engine are ONE card with one plain
// sentence of what it makes and the page that uses it. Raw file cards live behind "Show files".
// Pure module so node --test can check the grouping against the real catalog names.
//
// Example slot: each engine shows a real example made on this PC once one exists. Fill
// config/model-examples.json (read by engineExamples.ts). Only local file:/// URLs are shown; creator
// samples are labelled 'Creator example', never passed off as renders from this PC.
import { ENGINE_EXAMPLES, ENGINE_NOTES } from './engineExamples.ts'

export interface EngineExample { url: string; type: 'image' | 'video' | 'audio'; /** own = a render made on this PC, new = test render made here, creator = sample shipped with the model. Default own. */ source?: 'own' | 'new' | 'creator'; prompt?: string; model?: string }
/** Shown instead of media: 'pending' = GPU was busy, 'none' = the engine makes no output on its own. */
export interface EngineNote { kind: 'pending' | 'none'; text: string }

export interface ModelEngine {
  id: string
  label: string
  /** One plain sentence: what it makes. */
  makes: string
  /** App pages that use it (plain names), empty when nothing uses it yet. */
  usedBy: string[]
  /** 'make' engines first, 'helper' files last. */
  kind: 'video' | 'image' | 'music' | 'brain' | 'helper'
  /** Lower-case substrings of official file names that belong to this engine. First matching engine wins. Any other file is
   *  placed by the kind of model it is made for (familyEngine), or where its owner put it (`own.engine` on the row). */
  parts: string[]
}

export const MODEL_ENGINES: ModelEngine[] = [
  { id: 'wan22-i2v', label: 'Wan 2.2 photo to video', kind: 'video', makes: 'Turns a photo into a short moving clip.', usedBy: ['Figgsfield'],
    parts: ['wan2.2_i2v_high_noise', 'wan2.2_i2v_low_noise', 'wan2.2_i2v_lightx2v_4steps'] },
  { id: 'wan22-animate', label: 'Wan 2.2 Animate', kind: 'video', makes: 'Makes the person in a photo move like the person in a video, with matching light.', usedBy: ['Figgsfield'],
    parts: ['wan2.2_animate_14b'] },
  { id: 'wan21-vace', label: 'Wan 2.1 VACE (loop repair)', kind: 'video', makes: 'Repaints the join of a loop so it plays without a jump.', usedBy: [],
    parts: ['wan2.1_vace_14b'] },
  { id: 'wan21-scail', label: 'Wan 2.1 SCAIL', kind: 'video', makes: 'Animates a character from a reference picture and a motion clip.', usedBy: ['Figgsfield'],
    parts: ['scail'] },
  { id: 'h3-ref', label: 'MiniMax H3 from your pictures', kind: 'video', makes: 'Makes a short clip with sound that keeps the faces and things from your reference pictures.', usedBy: ['Figgsfield'],
    parts: ['minimax_h3_ref2v', 'minimax_h3_ref2va', 'h3_character_swap'] },
  { id: 'h3-flf', label: 'MiniMax H3 first and last frame', kind: 'video', makes: 'Makes a clip that moves from one picture to another.', usedBy: ['Figgsfield'],
    parts: ['minimax_h3_fl2v', 'minimax_h3_fl2va'] },
  { id: 'h3', label: 'MiniMax H3 video', kind: 'video', makes: 'Makes a short video clip with sound from a sentence.', usedBy: ['Figgsfield'],
    parts: ['vdn-minimax-h3', 'minimax_h3_video_vae', 'minimax_h3_audio_vae', 'minimax_h3_fun_controlnet', 'qwen3vl_32b_minimax_h3'] },
  { id: 'h3-looks', label: 'H3 looks', kind: 'video', makes: 'Style add-ons for H3 clips (film look, retro, anime, smoother motion). Pick one in Figgsfield.', usedBy: ['Figgsfield'],
    parts: [] },
  { id: 'ltx25', label: 'LTX 2.5 video', kind: 'video', makes: 'Makes a video clip with sound from a sentence (second video engine).', usedBy: ['Figgsfield'],
    parts: ['ltx-2.5', 'ltx25', 'gemma4-12b-with-proj-ltx'] },
  { id: 'photo-fast', label: 'Fast photo models', kind: 'image', makes: 'Makes a photoreal still in seconds, good for a room or a scene.', usedBy: ['Figgsfield'],
    parts: [] },
  { id: 'krea2', label: 'Krea 2 images', kind: 'image', makes: 'Makes detailed, high quality pictures, with optional style add-ons.', usedBy: ['Figgsfield'],
    parts: ['krea2', 'krea_2', 'krea-2'] },
  { id: 'anima', label: 'Anima anime images', kind: 'image', makes: 'Makes anime and cartoon style pictures, with optional style add-ons.', usedBy: ['Figgsfield'],
    parts: ['anima'] },
  { id: 'illustrious', label: 'Illustration images', kind: 'image', makes: 'Makes illustrated and anime pictures, with optional style add-ons.', usedBy: ['Figgsfield'],
    parts: ['illustrious'] },
  { id: 'qwen-image', label: 'Qwen-Image 2.1', kind: 'image', makes: 'Makes pictures with readable text, and changes a picture from what you type.', usedBy: ['Figgsfield'],
    parts: ['qwen-image', 'qwen_image_2', 'qwen_image_vae', 'qwen21'] },
  { id: 'upscale', label: 'SeedVR2 and Real-ESRGAN upscale', kind: 'image', makes: 'Sharpens a picture or video and makes it up to 4K (Real-ESRGAN for fast drafts, SeedVR2 for the best quality).', usedBy: ['Make it sharper'],
    parts: ['seedvr2', 'realesrgan', 'realesr-general'] },
  { id: 'yue2', label: 'YuE2 songs', kind: 'music', makes: 'Writes and sings a full song from lyrics and a style.', usedBy: ['Music'],
    parts: ['yue2'] },
  { id: 'brain', label: 'The chat model', kind: 'brain', makes: 'Answers chat, writes titles, captions and plans.', usedBy: ['Home', 'Agents', 'Clips', 'Post', 'YouTube'],
    parts: ['qwen3.8-27b'] },
  { id: 'vision', label: 'Picture checker (Qwen3-VL)', kind: 'brain', makes: 'Looks at pictures and says what is in them, so bad stills get thrown out.', usedBy: ['Post'],
    parts: ['qwen3vl_4b'] },
  { id: 'cutout', label: 'SAM cut-out', kind: 'helper', makes: 'Cuts a person or object out of a picture or video.', usedBy: ['Figgsfield'],
    parts: ['sam2.1', 'sam3.1'] },
  { id: 'spare-llm', label: 'Spare language models', kind: 'brain', makes: 'Other chat models on disk. No page uses them.', usedBy: [],
    parts: [] },
  { id: 'unused-addons', label: 'Add-ons with no engine', kind: 'helper', makes: 'Style add-ons for engines that are not installed. Nothing uses them.', usedBy: [],
    parts: ['lightx2v_i2v_14b_480p'] },
  { id: 'helpers', label: 'Helper files', kind: 'helper', makes: 'Parts other engines need to read text and decode pictures. Nothing to do here.', usedBy: [],
    parts: ['clip_vision', 'ema_vae', 'umt5', 'wan_2.1_vae', 'taesd', 'taef1', 'qwen_3_06b', 'qwen_3_4b'] },
]

/** What the catalog knows about a file, enough to place one nobody named here. */
export interface EngineHint { name: string; title?: string; base?: string; kind?: string; action?: string; role?: string; modelFamily?: string; own?: { engine?: string } }
export interface EngineFile extends EngineHint { id: string; name: string; bytes: number; previewUrl?: string; compatible?: boolean; lastReadAt?: string }
export interface EngineCard<F extends EngineFile = EngineFile> { engine: ModelEngine; files: F[]; bytes: number; ready: boolean; example: EngineExample | null; note: EngineNote | null }

/** Graphics memory each engine needs, from config/vram-estimates.json (the job queue's own numbers).
 *  Only engines whose figure is known; source says whether it was measured on this card or estimated. */
export const ENGINE_VRAM: Record<string, { gb: number; measured: boolean }> = {
  'wan22-i2v': { gb: 20, measured: false }, 'wan22-animate': { gb: 20, measured: false }, 'wan21-vace': { gb: 20, measured: false }, 'wan21-scail': { gb: 20, measured: false },
  'h3': { gb: 30, measured: true }, 'h3-ref': { gb: 30, measured: true }, 'h3-flf': { gb: 30, measured: true },
  'upscale': { gb: 25, measured: true }, 'yue2': { gb: 14, measured: false }, 'brain': { gb: 29, measured: false },
  'vision': { gb: 10, measured: false }, 'photo-fast': { gb: 9, measured: false }, 'krea2': { gb: 18, measured: false },
}

export const UNUSED_DAYS = 60
/** The newest last-read time over the files, or null when none is known. */
export function lastRead(files: { lastReadAt?: string }[]): number | null {
  const ts = files.map(f => Date.parse(f.lastReadAt || '')).filter(Number.isFinite)
  return ts.length ? Math.max(...ts) : null
}
/** Not read from disk in 60 days (only when every file has a known time). */
export function isUnused(files: { lastReadAt?: string }[], now = Date.now()): boolean {
  if (!files.length || files.some(f => !Number.isFinite(Date.parse(f.lastReadAt || '')))) return false
  const t = lastRead(files)
  return t != null && now - t > UNUSED_DAYS * 86400000
}
/** Disk use by engine, largest first; files no engine claims are one "Other files" row. */
export function diskBreakdown(cards: { engine: { id: string; label: string }; bytes: number }[], loose: { bytes: number }[]): { id: string; label: string; bytes: number }[] {
  const rows = cards.map(c => ({ id: c.engine.id, label: c.engine.label, bytes: c.bytes }))
  const other = loose.reduce((s, f) => s + (f.bytes || 0), 0)
  if (other > 0) rows.push({ id: 'other', label: 'Other files', bytes: other })
  return rows.filter(r => r.bytes > 0).sort((a, b) => b.bytes - a.bytes)
}

/** The engine a model belongs to by what it is made for: its base model's name, else words in the file name. */
function familyEngine(m: EngineHint): string | null {
  if (m.role === 'dependency' || m.role === 'workflow') return m.role === 'workflow' && /minimax|(^|[^a-z])h3(?!\d)/i.test(m.name) ? 'h3' : null
  if (m.modelFamily === 'language') return 'spare-llm'
  const base = (m.base || '').toLowerCase(), t = base || m.name.toLowerCase()
  const addOn = /lora/i.test(`${m.kind || ''} ${m.name}`) || m.action === 'lora' || m.action === 'lora-load'
  if (/minimax|(^|[^a-z])(mm)?h3(?!\d)/.test(t)) return !addOn ? 'h3' : /swap|ref2v/i.test(m.name) ? 'h3-ref' : 'h3-looks'
  if (/ltx/.test(t)) return 'ltx25'
  if (/krea/.test(t)) return 'krea2'
  if (/anima(?!te)/.test(t)) return 'anima'
  if (/illustrious|noobai|pony/.test(t)) return 'illustrious'
  if (/qwen.*2[\s_.-]?1/.test(t)) return 'qwen-image'
  if (/z-?image/.test(t.replace(/[\s_]/g, ''))) return addOn ? 'unused-addons' : null
  if (/^sd 1\.5|sdxl/.test(base)) return addOn ? null : 'photo-fast'
  return null
}

export function engineFor(model: string | EngineHint): ModelEngine | null {
  const m: EngineHint = typeof model === 'string' ? { name: model } : model
  const n = String(m.name || '').toLowerCase(), by = (id?: string | null) => (id && MODEL_ENGINES.find(e => e.id === id)) || null
  return by(m.own?.engine) || MODEL_ENGINES.find(e => e.parts.some(p => n.includes(p))) || by(familyEngine({ ...m, name: n }))
}

/** Group catalog files into engine cards (in MODEL_ENGINES order). Files no engine claims come back in `loose`. */
export function groupEngines<F extends EngineFile>(files: F[], ex: Record<string, EngineExample> = ENGINE_EXAMPLES, notes: Record<string, EngineNote> = ENGINE_NOTES): { cards: EngineCard<F>[]; loose: F[] } {
  const by = new Map<string, F[]>()
  const loose: F[] = []
  for (const f of files) {
    const e = engineFor(f)
    if (!e) { loose.push(f); continue }
    by.set(e.id, [...(by.get(e.id) || []), f])
  }
  const cards = MODEL_ENGINES.filter(e => by.has(e.id)).map(engine => {
    const fs = by.get(engine.id)!
    const x = ex[engine.id]
    return { engine, files: fs, bytes: fs.reduce((s, f) => s + (f.bytes || 0), 0), ready: fs.some(f => f.compatible), example: x && /^file:\/\/\//.test(x.url) ? x : null, note: notes[engine.id] || null }
  })
  return { cards, loose }
}

/** "Makes a photoreal still. Used by Figgsfield." */
export function engineSentence(e: ModelEngine): string {
  return e.usedBy.length ? `${e.makes} Used by ${e.usedBy.join(', ')}.` : e.makes
}

/** Search on the Models page: a file is found by its name and by what its engine is called and makes. */
export function foundBy(m: EngineHint, query: string): boolean {
  const q = query.trim().toLowerCase(), e = q ? engineFor(m) : null
  return !q || `${m.name} ${e?.label || ''} ${e?.makes || ''}`.toLowerCase().includes(q)
}
