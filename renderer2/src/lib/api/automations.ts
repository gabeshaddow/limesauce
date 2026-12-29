// Automations: part of the typed window.cc bridge (re-exported by ../api.ts)

// Automations (Phase 6)
export type AutomationStatus = 'ok' | 'failed' | 'undelivered' | 'never'
export interface AutomationJob {
  id: string
  name: string
  schedule: string
  scheduleExpr: string
  enabled: boolean
  state: string
  type: 'script' | 'agent'
  script: string | null
  deliver: string | null
  failureDeliver: string | null
  lastRunAt: string | null
  lastStatus: AutomationStatus
  lastError: string | null
  /** Why the last message did not arrive, in plain words (only when lastStatus is 'undelivered'). */
  deliveryError?: string | null
  failureStreak: number
  nextRunAt: string | null
  completed: number | null
  runCount: number
  lastRunFile: string | null
  promptPreview: string | null
}
export interface AutomationRunSupport { supported: boolean; mechanism: string; reason: string | null; manual: string }
export type DailyItemState = 'due' | 'upcoming' | 'done' | 'not-today' | 'disabled'
export interface DailyItem {
  id: string
  name: string
  time: string | null
  desc: string
  action: 'url' | 'open-path' | 'shell' | null
  target: string | null
  runnable: boolean
  autoRun: boolean
  state: DailyItemState
  date: string
}
export interface AutomationsListResult { ok: boolean; jobs: AutomationJob[]; needs?: { id: string; title: string; why: string; at?: string | null; jobIds: string[] }[]; daily?: DailyItem[]; updatedAt: string | null; runSupport: AutomationRunSupport; at?: string; error?: string; locked?: boolean }
export interface AutomationRun { file: string; at: string; status: 'ok' | 'failed' | 'silent' | 'unknown'; mode: 'script' | 'agent'; size: number }
export interface AutomationRunsResult { ok: boolean; jobId?: string; runs: AutomationRun[]; error?: string; locked?: boolean }
export interface AutomationRunDoc { ok: boolean; jobId?: string; file?: string; size?: number; truncated?: boolean; status?: string; mode?: string; content?: string; error?: string; locked?: boolean }
export interface AutomationTriggerResult { ok: boolean; jobId?: string; output?: string; error?: string | null; manual?: string; locked?: boolean }

export interface AutomationsBridge {
  // Automations (Phase 6): Hermes cron jobs, per-run output, daily checklist. Gated like obsidianDiag.
  automationsList?(): Promise<AutomationsListResult>
  automationsRuns?(jobId: string): Promise<AutomationRunsResult>
  automationsRunRead?(jobId: string, file: string): Promise<AutomationRunDoc>
  automationsRun?(jobId: string): Promise<AutomationTriggerResult>
}
