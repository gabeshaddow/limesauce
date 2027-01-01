// Connect AIs: which AI may see the notes, and the memory they share (brain-hub.cjs decides, this only shows it).
export type Access = 'off' | 'read' | 'write'
export interface HubAi { id: string; name: string; access: Access; /** null: every folder. */ folders: string[] | null; seenAt: number | null; online?: boolean; ready?: boolean; /** Uses a key saved in LimeSauce. */ ownKey?: boolean; connected?: boolean; custom?: boolean; found?: boolean }
export interface HubMemory { rel: string; title: string; by: string; at: number; text: string; /** AIs with only some folders that do not get this one. */ hiddenFrom?: string[] }
export interface HubEvent { id: string; at: number; ai: string; name: string; op: 'search' | 'read' | 'save'; what?: string; count?: number; rel?: string; undone?: number; archive?: boolean }
export interface HubState { ok: boolean; error?: string; locked?: boolean; broken?: boolean; writable: boolean; memoryDir: string; chats: HubAi[]; apps: HubAi[]; folders: { name: string; notes: number }[]; memories: HubMemory[]; log: HubEvent[] }

export const TOP = '(top level)'
export const folderName = (f: string) => (f === TOP ? 'Notes outside any folder' : f)

/** One line for the button that opens the folder list. */
export function folderLine(folders: string[] | null, all: number): string {
  if (!folders) return 'All folders'
  if (!folders.length) return 'Shared memory only'
  return folders.length === 1 ? '1 folder' : `${folders.length} of ${all} folders`
}
/** Ticking a folder. Every folder ticked goes back to "All folders" only through its own box, so a new folder is never let in by surprise. */
export function toggleFolder(folders: string[] | null, all: string[], name: string): string[] {
  const now = folders || all
  return now.includes(name) ? now.filter(f => f !== name) : [...now, name]
}
export function eventLine(e: HubEvent): string {
  if (e.op === 'save') return `${e.name} saved "${e.what || 'a memory'}"`
  if (e.op === 'search') return `${e.name} searched for "${e.what || ''}" and got ${e.count || 0} ${e.count === 1 ? 'note' : 'notes'}`
  return `${e.name} read ${e.what || 'a note'}`
}
/** Who the notes go to when this AI is switched on. Empty for the models on this PC. */
export const MAKER: Record<string, string> = { chatgpt: 'OpenAI', claude: 'Anthropic', gemini: 'Google', 'claude-code': 'Anthropic', 'claude-app': 'Anthropic', 'chatgpt-app': 'OpenAI', 'gemini-cli': 'Google' }
export const KEY_PAGE: Record<string, string> = { chatgpt: 'platform.openai.com/api-keys', claude: 'console.anthropic.com', gemini: 'aistudio.google.com/apikey' }
