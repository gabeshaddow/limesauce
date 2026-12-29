// Control > Settings in the renderer (redesign slice 12): typed wrapper over cc.settings (settings-core.cjs)
// plus the pure helpers the sheet and its tests share. No new renderer store: appearance stays in
// lib/theme.tsx, phone updates in cc.notify, the preview preference and password status in main.
import { cc } from './api.ts'

export type PreviewLevel = 'safe' | 'soft' | 'adult'
export interface SettingsStore { id: string; label: string; file: string; exists: boolean; updatedAt: string | null }
export interface SettingsSecurity { known: boolean; setupRequired: boolean | null; locked: boolean | null }
/** Settings > Folders > Backup (settings-backup.cjs). waiting: a backup goes in at the next start. last: how the newest one went. */
export interface BackupStatus {
  waiting: boolean
  last: { ok: boolean; at: string | null; made: string | null; count: number; folder: string | null; error: string | null } | null
  prefKeys: string[]
}
export interface BackupReply {
  ok: boolean
  error?: string
  cancelled?: boolean
  locked?: boolean
  /** Save: some files did not make it. */
  partial?: boolean
  folder?: string
  saved?: number
  skipped?: number
  secrets?: number
  /** Check: when it was made, how many files, and whether it was whole. */
  made?: string | null
  count?: number
  complete?: boolean
  missing?: string[]
}
export interface SettingsReply {
  ok: boolean
  error?: string
  locked?: boolean
  /** The settings bridge is not in the running app yet (it loads on the next app start). */
  missing?: boolean
  preview?: { maxLevel: PreviewLevel; levels: PreviewLevel[]; defaultLevel: PreviewLevel }
  security?: SettingsSecurity
  stores?: SettingsStore[]
  backup?: BackupStatus
}

interface SettingsBridge {
  settings?(op: 'read' | 'setPreview', arg?: unknown): Promise<SettingsReply>
  settings?(op: 'saveBackup' | 'pickBackup' | 'putBack' | 'cancelBack', arg?: unknown): Promise<BackupReply>
}
const bridge = (): SettingsBridge => cc() as unknown as SettingsBridge
export const SETTINGS_MISSING: SettingsReply = { ok: false, missing: true, error: 'Settings load on the next LimeSauce start. Nothing was changed.' }
const NO_BACKUP: BackupReply = { ok: false, error: SETTINGS_MISSING.error }

/** Sent when the preview level was saved, so an open page can follow it. */
export const PREVIEW_LEVEL_EVENT = 'ls:preview-level'

export const settingsApi = {
  available: () => !!bridge().settings,
  read: (): Promise<SettingsReply> => bridge().settings?.('read') ?? Promise.resolve(SETTINGS_MISSING),
  setPreview: async (level: PreviewLevel): Promise<SettingsReply> => {
    const r = await (bridge().settings?.('setPreview', level) ?? SETTINGS_MISSING)
    if (r.ok) window.dispatchEvent?.(new Event(PREVIEW_LEVEL_EVENT))
    return r
  },
  saveBackup: (keys: string[]): Promise<BackupReply> => bridge().settings?.('saveBackup', windowPrefs(keys)) ?? Promise.resolve(NO_BACKUP),
  pickBackup: (): Promise<BackupReply> => bridge().settings?.('pickBackup') ?? Promise.resolve(NO_BACKUP),
  putBack: (keys: string[]): Promise<BackupReply> => bridge().settings?.('putBack', windowPrefs(keys)) ?? Promise.resolve(NO_BACKUP),
  cancelBack: (): Promise<BackupReply> => bridge().settings?.('cancelBack') ?? Promise.resolve(NO_BACKUP),
}

/** The window's own settings (theme, Home layout) for a backup. main.js decides which keys. */
export function windowPrefs(keys: string[], store: Pick<Storage, 'getItem'> | undefined = typeof localStorage === 'undefined' ? undefined : localStorage): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of keys) { try { const v = store?.getItem(k); if (typeof v === 'string') out[k] = v } catch { /* denied store */ } }
  return out
}

export function backupDay(at: string | null | undefined): string {
  const d = new Date(at || '')
  return Number.isNaN(d.getTime()) ? 'an unknown day' : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}
/** What a save came to. Anything short of whole is never worded as done. */
export function backupLine(r: BackupReply): { tone: 'ok' | 'bad'; text: string } {
  const kept = r.secrets ? ` ${r.secrets} ${r.secrets === 1 ? 'thing that looked like a key or password was' : 'things that looked like keys or passwords were'} left out.` : ''
  if (!r.ok) return { tone: 'bad', text: r.locked ? 'Unlock LimeSauce first.' : (r.error || 'The backup was not saved.') + kept }
  const extra = r.skipped ? ` ${r.skipped} other ${r.skipped === 1 ? 'file' : 'files'} from your people folders stayed out, like videos.` : ''
  return { tone: 'ok', text: `Saved ${r.saved} ${r.saved === 1 ? 'file' : 'files'}.${extra}${kept}` }
}

/** Plain words for each persisted preview level; adult content is never a choice. */
export const PREVIEW_LEVEL_WORDS: Record<PreviewLevel, { label: string; hint: string }> = {
  safe: { label: 'Safe only', hint: 'Only previews rated safe by Civitai are shown.' },
  soft: { label: 'Safe and suggestive', hint: 'Also shows previews rated soft. Adult previews are hidden.' },
  adult: { label: 'Everything', hint: 'Default. Every Civitai preview is shown, nudity and sex included, so every model has its real example.' },
}

export function isPreviewLevel(v: unknown): v is PreviewLevel {
  return v === 'safe' || v === 'soft' || v === 'adult'
}

/** One line for the app password status. Never includes a value. */
export function securityLine(s: SettingsSecurity | null | undefined): string {
  if (!s || !s.known) return 'Password status is unavailable.'
  if (s.setupRequired) return 'Your notes have no password. You can add one on the Notes page.'
  if (s.locked) return 'Your notes are locked.'
  return 'Your notes have a password and are unlocked now.'
}

/** State machine for one async setting: what the sheet shows, never inferred from a click. */
export type SaveState = { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved'; at: string } | { kind: 'error'; message: string }

export function saveStateFrom(reply: SettingsReply, wanted: PreviewLevel, at = new Date().toISOString()): SaveState {
  if (reply.ok && reply.preview?.maxLevel === wanted) return { kind: 'saved', at }
  if (reply.locked) return { kind: 'error', message: 'Unlock LimeSauce to change this.' }
  return { kind: 'error', message: reply.error || 'The preference was not saved.' }
}

/** Keyboard shortcuts shown in Settings (the ones the shell actually binds). */
export const SHORTCUTS: { keys: string; does: string }[] = [
  { keys: 'Ctrl K', does: 'Search, ask and run anything' },
  { keys: 'Esc', does: 'Close the open panel, or go back to the destination' },
  { keys: 'Tab', does: 'Move focus; every control shows a focus ring' },
]
