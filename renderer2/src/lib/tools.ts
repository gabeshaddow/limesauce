// The Tools page model: which tools exist, how they group, how one is addressed
// (#/tools?tool=<id>) and what the command palette lists. Pure data and helpers,
// so the page (views/Tools.tsx), the palette (App.tsx) and the tests share one truth.
import { webLink } from './webLink.ts'
import pages from '../../../config/tool-pages.json' with { type: 'json' }
import { place, placeLabel } from './routeContract.ts'
import { acceptsFile } from './shrink.ts'

/** Local apps that are really a page (ComfyUI is Figgsfield, OpenShorts is Clips, Postiz is Post...).
 *  They are not tool cards. An old link to one opens the page instead (lib/routes.ts). */
export const TOOL_PAGES: Readonly<Record<string, string>> = (pages as { pages: Record<string, string> }).pages
/** The page an old tool link now opens, or null when the id is a real tool. */
export const toolPage = (id: string | null | undefined): string | null => (id && Object.prototype.hasOwnProperty.call(TOOL_PAGES, id.toLowerCase()) ? TOOL_PAGES[id.toLowerCase()] : null)

/** A tool card as the main process lists it (local-tools.cjs publicItem + tool-guides). */
export interface ToolCard {
  id: string; label: string; description: string; type: string; installed: boolean; running: boolean; url?: string; blocker?: string; path?: string | null
  plain?: string; give?: string | null; get?: string | null; steps?: string[]
  exampleUrl?: string | null; exampleKind?: 'video' | 'image' | 'audio' | 'file' | null; examplePath?: string | null
  canStart?: boolean
  canStop?: boolean
  repo?: string
}

/** The five tools built into LimeSauce. They always exist, with or without the card list. */
export const QUICK_TOOLS = [
  { id: 'downloader', label: 'Downloader', hint: 'Save a video or song from a link.' },
  { id: 'shrink', label: 'File shrinker', hint: 'Make a big file smaller.' },
  { id: 'gif', label: 'GIF maker', hint: 'Turn a bit of video into a GIF.' },
  { id: 'thumbnail', label: 'Thumbnail maker', hint: 'Get four covers for your video.' },
  { id: 'prompts', label: 'Prompt library', hint: 'Good words to start from, ready to use.' },
] as const
export type QuickToolId = (typeof QUICK_TOOLS)[number]['id']
export const isQuickTool = (id: string): id is QuickToolId => QUICK_TOOLS.some(q => q.id === id)

/** Schedule post is a page of its own (views/Post.tsx) that is listed with the tools. */
export const POST_TOOL = { id: 'post', label: placeLabel('post'), hint: place('post').hint || '' }

export interface ToolEntry { id: string; label: string; hint: string; /** What pick() opens. */ to: string }

/** Every tool the page lists, in list order: the built-in tools, then the tool cards of this PC. */
export function toolEntries(cards: readonly ToolCard[]): ToolEntry[] {
  const quick: ToolEntry[] = QUICK_TOOLS.map(q => ({ ...q, to: toolRoute(q.id) }))
  const taken = new Set<string>(quick.map(q => q.id))
  const rest: ToolEntry[] = []
  for (const c of cards) {
    if (!c || !c.id || taken.has(c.id) || toolPage(c.id)) continue
    taken.add(c.id)
    rest.push({ id: c.id, label: c.label || c.id, hint: c.plain || c.description || '', to: toolRoute(c.id) })
  }
  return [...quick, ...rest]
}
/** The cards on the Tools page and the pills above every tool: Schedule post first, then each tool. */
export const toolPlaces = (cards: readonly ToolCard[]): ToolEntry[] => [{ ...POST_TOOL, to: 'post' }, ...toolEntries(cards)]

/** What pick() takes to open one tool on the Tools page. */
export const toolRoute = (id: string): string => 'tools?tool=' + encodeURIComponent(id)

/**
 * Which tool shows, or null for the page that lists them all. A link to a tool that does not
 * exist opens that list (the page then corrects the address). While the card list is still
 * loading (cards === null) an unknown id is kept, so a deep link to a card waits for the list.
 */
export function pickTool(requested: string | null | undefined, cards: readonly ToolCard[] | null): string | null {
  if (!requested || toolPage(requested)) return null
  if (isQuickTool(requested) || cards === null) return requested
  // Card ids keep their config spelling (some are capitalised); links may be typed in any case.
  return (cards.find(c => c.id === requested) || cards.find(c => c.id.toLowerCase() === requested.toLowerCase()))?.id || null
}

// ---------- "Drop a file or paste a link" ----------
export type StartAction = { id: 'shrink' | 'gif' | 'clips' | 'editor' | 'post' | 'downloader' | 'scrapling' | 'upscale' | 'easyvideo' | 'lyrics'; label: string }
const VIDEO = /\.(mp4|mov|m4v|webm|mkv|avi)$/i
const PICTURE = /\.(png|jpe?g|webp)$/i
const SONG = /\.(mp3|wav|flac|m4a)$/i
/** The tools that take this file or link, best guess first. Empty when nothing here takes it. */
export function startActions(input: string, cards: readonly ToolCard[]): StartAction[] {
  const s = input.trim()
  if (webLink(s)) return [{ id: 'downloader', label: 'Download it' }, ...(cards.some(c => c.id === 'scrapling') ? [{ id: 'scrapling' as const, label: 'Get the words of the page' }] : [])]
  if (!acceptsFile(s)) return []
  if (PICTURE.test(s)) return [{ id: 'upscale', label: 'Make it sharper' }, { id: 'easyvideo', label: 'Turn it into a video' }, { id: 'shrink', label: 'Make it smaller' }, { id: 'editor', label: 'Open in Editor' }, { id: 'post', label: 'Schedule a post' }]
  if (SONG.test(s)) return [{ id: 'lyrics', label: 'Make a lyric video' }, { id: 'shrink', label: 'Make it smaller' }, { id: 'editor', label: 'Open in Editor' }]
  if (!VIDEO.test(s)) return [{ id: 'shrink', label: 'Make it smaller' }]
  return [{ id: 'shrink', label: 'Make it smaller' }, { id: 'gif', label: 'Make a GIF' }, { id: 'clips', label: 'Cut it into clips' }, { id: 'editor', label: 'Open in Editor' }, { id: 'post', label: 'Schedule a post' }]
}

/** Everyday words that should find each built-in tool, next to its name and hint. */
const TOOL_WORDS: Record<string, string> = {
  downloader: 'youtube tiktok instagram save video mp3 rip grab link url',
  shrink: 'compress resize reduce too big discord email size convert zip',
  gif: 'loop animate webp meme convert',
  thumbnail: 'covers four youtube picture remove background cut out cutout',
  prompts: 'keep best prompts saved ideas words templates template',
}
export interface ToolPaletteEntry { id: string; label: string; hint: string; keywords?: string; to: string }

/** One Ctrl K entry per tool. Each opens that tool directly on the Tools page. */
export function toolPaletteEntries(cards: readonly ToolCard[]): ToolPaletteEntry[] {
  return toolEntries(cards).map(t => ({ id: t.id, label: 'Tools · ' + t.label, hint: t.hint, ...(TOOL_WORDS[t.id] ? { keywords: TOOL_WORDS[t.id] } : {}), to: toolRoute(t.id) }))
}
