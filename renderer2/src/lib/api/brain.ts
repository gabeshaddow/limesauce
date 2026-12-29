// Brain chat, prompt library and evolve: part of the typed window.cc bridge (re-exported by ../api.ts)

// Brain chat (cc:brain:chat)
export type BrainProvider = 'qwen' | 'chatgpt' | 'claude' | 'gemini' | 'compare'
export interface BrainMode { id: string; label: string; hint: string }
export interface BrainAnswer { provider: 'qwen' | 'claude' | 'chatgpt' | 'gemini'; ok: boolean; /** The owner has not let this AI see the notes. */ noAccess?: boolean; saved?: { title: string; note: string }[]; content?: string; error?: string; needsKey?: boolean; blocked?: boolean; stopped?: boolean; providerModel?: string; ms?: number; firstTokenMs?: number }
export interface PromptTarget { id: string; label: string; group: string; hint: string; send: string[] }
export interface EnhanceResult { ok: boolean; locked?: boolean; error?: string; target?: string; targetLabel?: string; detected?: string; before?: string; after?: string; negative?: string; changes?: string[]; send?: string[]; notes?: string[]; missingNotes?: string[]; ms?: number }
export interface PromptVersion { v: number; text: string; negative?: string; source: string; date: string; approved: boolean; score: number | null; scoreLabel?: string; note?: string; plain?: boolean }
export interface SavedPrompt { id: string; title: string; target: string; feature?: string | null; evaluator?: string | null; createdAt: string; updatedAt: string; current: number | null; versions: PromptVersion[]; tags?: string[]; favorite?: boolean }
export interface EvolveCandidate { idx: number; text: string; score: number; full: boolean; minibatch: number[] }
export interface EvolveJob { id: string; promptId: string; title: string; evaluator: string; status: 'queued' | 'waiting' | 'running' | 'done' | 'error' | 'cancelled' | 'interrupted'; stage?: string; candidates: number; evals: number; budget?: number; reflections?: number; leaderboard: EvolveCandidate[]; baseline: number | null; best: { text: string; score: number; idx: number } | null; error?: string; createdAt: string; startedAt?: string; finishedAt?: string; approvedVersion?: number; approvedIdx?: number; samples?: { candidate: number; scores: number[]; outputs: any[]; feedback: string[] }[] }
export interface BrainStreamEvent { id: string; type: 'delta' | 'status'; piece?: string; state?: 'context' | 'waiting' | 'streaming'; reasons?: string[]; waitedSec?: number; tokens?: number; notes?: number; firstTokenMs?: number }
export interface BrainContextChunk { id: string; label: string; path: string | null; paths: string[]; tokens: number; trimmed?: boolean }
export interface BrainChatResult {
  ok: boolean; error?: string; locked?: boolean; mode?: string; answers?: BrainAnswer[]
  context?: { tokens: number; budget: number; sources: string[]; chunks: BrainContextChunk[]; dropped: { id: string; path: string | null; tokens: number }[] }
}

export interface BrainBridge {
  brainCapture(text: string): Promise<{ ok: boolean; file?: string; error?: string; locked?: boolean }>
  // Brain chat: thinking partner over the vault (same context pack for every provider)
  brainChat?(payload: { messages: { role: 'user' | 'assistant'; content: string; /** Which AI answered that turn. */ by?: string }[]; mode: string; provider: BrainProvider; maxTokens?: number; streamId?: string }): Promise<BrainChatResult>
  brainStop?(id: string): Promise<{ ok: boolean; error?: string }>
  brainHistory?(op: 'load' | 'save' | 'clear', turns?: unknown[]): Promise<{ ok: boolean; error?: string; locked?: boolean; turns?: any[]; saved?: number }>
  promptTargets?(): Promise<{ ok: boolean; locked?: boolean; targets: PromptTarget[] }>
  promptEnhance?(a: { text: string; target?: string; previous?: string }): Promise<EnhanceResult>
  promptLib?(op: 'list' | 'get' | 'save' | 'approve' | 'remove' | 'current' | 'status' | 'update' | 'duplicate' | 'restore' | 'previews' | 'export' | 'import' | 'importText', ...args: unknown[]): Promise<any>
  evolveStart?(a: { promptId: string; candidates?: number }): Promise<{ ok: boolean; id?: string; error?: string; locked?: boolean }>
  evolveList?(): Promise<{ ok: boolean; jobs: EvolveJob[]; locked?: boolean }>
  evolveCancel?(id: string): Promise<{ ok: boolean; error?: string; note?: string }>
  evolveApprove?(id: string, idx?: number): Promise<{ ok: boolean; version?: number; error?: string }>
  onEvolveChanged?(cb: (jobs: EvolveJob[]) => void): () => void
  brainHub?(op: string, a?: unknown): Promise<any>
  onBrainHub?(cb: () => void): () => void
  onBrainStream?(cb: (ev: BrainStreamEvent) => void): () => void
  brainModes?(): Promise<{ ok: boolean; error?: string; modes: BrainMode[] }>
}
