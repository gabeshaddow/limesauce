// Obsidian vault routes: part of the typed window.cc bridge (re-exported by ../api.ts)

export interface ObsidianSyncState {
  present: boolean
  file: string
  mtime: number | null
  entries: number
  error?: string
}
export interface ObsidianDiag {
  ok: boolean
  locked?: boolean
  vaultPath: string
  vaultName: string
  exists: boolean
  triedPaths: string[]
  noteCount: number
  folderCounts: Record<string, number>
  indexedAt: number | null
  indexAgeMs: number | null
  lastGraphBuildMs: number | null
  lastIndexBuildMs: number | null
  lastError: { at: number; message: string } | null
  lastClaudeSync?: ObsidianSyncState
  lastExportIngest?: ObsidianSyncState
  testNamespace?: string
  error?: string | null
}
export interface ObsidianCreateBody {
  folder?: string
  title: string
  content?: string
  tags?: string[]
  extra?: Record<string, string>
}
export interface ObsidianWriteResult {
  ok: boolean
  rel?: string
  path?: string
  title?: string
  mtime?: number
  size?: number
  backup?: string
  status?: number
  error?: string
  locked?: boolean
}

export interface ObsidianBridge {
  obsidianOpen(rel?: string): Promise<any>
  // Obsidian Phase 2: diagnostics + safe note routes (all behind the security gate)
  obsidianDiag?(): Promise<ObsidianDiag>
  obsidianCreate?(body: ObsidianCreateBody): Promise<ObsidianWriteResult>
  obsidianUpdate?(body: { rel: string; content: string; baseMtime: number }): Promise<ObsidianWriteResult>
  obsidianDelete?(body: { rel: string }): Promise<{ ok: boolean; rel?: string; deleted?: boolean; error?: string; locked?: boolean }>
}
