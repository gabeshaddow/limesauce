// App shell, system, tools, security and integrations: part of the typed window.cc bridge (re-exported by ../api.ts)

export interface Workspace {
  id: string
  label: string
  color: string
  folder?: string
  note?: string
  pins?: { name: string; url: string }[]
  /** Keep the record (other modules key on the id) but show no rail button. */
  hidden?: boolean
}

export interface AgentInfo {
  id: string
  name: string
  status: string // online | ready | off | no-creds | offline | unknown
  detail: string
}

export interface CronJob {
  id: string
  name: string
  schedule: string
  enabled: boolean
}

export interface MissionData {
  ts: number
  brain?: {
    total: number
    folders: { name: string; count: number }[]
    recent: { title: string; rel: string; mtime: number }[]
    /** Set when the security gate is locked: vault fields are withheld. */
    locked?: boolean
    error?: string
  }
  agents?: AgentInfo[]
  automation?: { jobs: CronJob[]; runs: { ts: string; job: string; tokens: number }[] }
  models?: { name: string; bytes: number }[]
  modelsTotal?: number
  accounts?: { name: string; connected: boolean }[]
}

export interface LlmStatus {
  ok: boolean
  id?: string | null
  modelFile?: string | null
  error?: string
}

export interface AppStatus {
  id: string
  name: string
  port?: number
  running: boolean
}

export type HealthSeverity = 'green' | 'amber' | 'red' | 'na'
export interface HealthStatus {
  ok: boolean
  verdict: 'good' | 'busy' | 'strained' | 'unknown'
  verdictText: string
  systemLoad: number | null
  cpu: { usage: number | null; text: string; severity: HealthSeverity }
  ram: { usedGB: number | null; totalGB: number | null; freeGB: number | null; pct: number | null; text: string; severity: HealthSeverity }
  gpu: { name: string | null; usage: number | null; vramUsedGB: number | null; vramTotalGB: number | null; tempC: number | null; powerW: number | null; vramPct: number | null; text: string; severity: HealthSeverity }
  disk: { usedGB: number | null; totalGB: number | null; freeGB: number | null; pct: number | null; text: string; severity: HealthSeverity }
  uptimeH?: number | null
  hostname?: string
  timestamp?: string
  error?: string
}

export interface LlmProvider { id: string; name: string; kind: string; status: 'online' | 'offline' | 'needs-key'; detail?: string }

export interface LocalTool {
  id: string
  label?: string
  name?: string
  type?: string
  url?: string | null
  path?: string | null
  repo?: string
  description?: string
  blocker?: string | null
  status?: string
  running?: boolean
  installed?: boolean
  [k: string]: unknown
}

// Integrations & System Health (Phase 4): one record per external service.
export type IntegrationStatus = 'connected' | 'disconnected' | 'needs_auth' | 'error' | 'unknown'
export interface IntegrationRepair {
  label: string
  kind: 'open-url' | 'open-path' | 'run-ipc' | 'user-action'
  target: string
}
export interface IntegrationRecord {
  id: string
  name: string
  status: IntegrationStatus
  /** Shown instead of the usual status word when that word would mislead (running, but messages not arriving). */
  statusText?: string
  /** Set up by the person but not working right now, so not "off". */
  setUp?: boolean
  capabilities: string[]
  lastVerified: string | null
  configComplete: boolean
  /** Config/key NAMES only, never values. */
  missing: string[]
  error: string | null
  repair: IntegrationRepair | null
  evidence: string
  durationMs?: number
}
export interface IntegrationsStatusResult { ok: boolean; records: IntegrationRecord[]; at?: string; error?: string; locked?: boolean }
export interface IntegrationsRepairResult { ok: boolean; performed?: boolean; action?: IntegrationRepair; record?: IntegrationRecord; error?: string; locked?: boolean }

/** Machine roots resolved in the main process (paths.cjs). Folders only. */
export interface CcPaths {
  modelsRoot: string
  modelsLibrary: string
  comfyRoot?: string
  ffmpegDir?: string
  agentApps: string
  facelessRoot: string
  higgsfieldDir: string
  vaultBackups: string
}

export interface SystemBridge {
  config(): Promise<{ workspaces: Workspace[]; daily: any[] }>
  paths?(): Promise<CcPaths>
  llmStatus(): Promise<LlmStatus>
  /** fast: live dials are on screen, so the graphics card is read every few seconds. */
  healthStatus?(o?: { fast?: boolean }): Promise<HealthStatus>
  missionData(): Promise<MissionData>
  openExternal(url: string): Promise<boolean>
  /** Real path of a dropped or picked file (Electron 32+ removed File.path). Empty when unknown. */
  pathForFile?(file: File): string
  openPath(p: string): Promise<string>
  /** Settings > Look > Text size: zooms the whole window, 100 to 200 percent. */
  setTextSize?(percent: number): void
  // v2 — real apps
  appsStatus(): Promise<AppStatus[]>
  llmChat(messages: { role: string; content: string }[], provider?: string): Promise<{ ok: boolean; content?: string; error?: string; needsKey?: boolean; memorySources?: { note: string; score: number; snippet: string }[]; providerModel?: string; provider?: string }>
  toolsList?(workspace?: string): Promise<LocalTool[]>
  toolRun?(id: string, input?: string): Promise<{ ok: boolean; url?: string; file?: string; output?: string; error?: string }>
  llmProviders?(): Promise<LlmProvider[]>
  llmSetKey?(provider: string, key: string): Promise<{ ok: boolean; error?: string }>
  openApp(id: string): Promise<boolean>
  xport?: import('../xport').XportApi
  /** Shared Hyperframes render queue (hyperframes-ipc.cjs): jobs, cancel, resume, remove, lyric. */
  hf?: (op: 'jobs' | 'cancel' | 'resume' | 'remove', ...args: any[]) => Promise<any>
  onHfChanged?: (cb: (jobs: any[]) => void) => () => void
  // Fleet bridge (optional — feature-detected; parent wires it to allowlisted routes on 127.0.0.1:8800)
  vaultRequest?(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown>
  // Security gate — protects the Obsidian brain (vault graph, brain capture, local-brain chat)
  securityStatus?(): Promise<{ setupRequired: boolean; locked: boolean }>
  // True when the Hermes command is installed: Control > Agents (Hermes agents and schedule) shows only then.
  hermesInstalled?(): Promise<boolean>
  // Settings > Profile: the owner profile (channel, artist, main account, socials). Saved on this PC only.
  // First-run setup check: what this PC still needs (ComfyUI, models, ffmpeg, graphics card, yt-dlp, OpenShorts, profile).
  setupCheck?(): Promise<SetupCheckReply>
  owner?(op: 'get' | 'set', a?: { owner: Partial<OwnerProfile> }): Promise<{ ok: boolean; owner?: OwnerProfile; platforms?: string[]; restart?: boolean; error?: string }>
  // Settings > Local folders: pick or forget the ComfyUI / model library folder. Takes effect after a restart.
  folders?(op: 'pick' | 'reset', a: { key: 'comfyRoot' | 'modelsRoot' | 'agentApps' | 'ffmpegDir' | 'ytdlpDir' | 'vaultRoot'; needs?: 'openshorts' }): Promise<{ ok: boolean; path?: string; restart?: boolean; cancelled?: boolean; error?: string }>
  /** Knowledge first run (main.js cc:vault:setup): vault status, pick or make one, restart to use it. */
  vaultSetup?(op: 'status' | 'pick' | 'create' | 'restart'): Promise<{ ok: boolean; vault?: string; found?: boolean; obsidian?: string | null; path?: string; agents?: string | null; restart?: boolean; cancelled?: boolean; error?: string; locked?: boolean }>
  securitySet?(pw: string): Promise<{ ok: boolean; error?: string }>
  securityUnlock?(pw: string): Promise<{ ok: boolean; error?: string }>
  /** Change the Knowledge password: verifies the current one first. */
  securityChange?(current: string, next: string): Promise<{ ok: boolean; error?: string }>
  securityLock?(): Promise<{ ok: boolean }>
  /** Keep Knowledge open across restarts on this PC (true), or ask again next time (false). */
  securityRemember?(on: boolean): Promise<{ ok: boolean; error?: string }>
  // Integrations & System Health (Phase 4): gated like obsidianDiag
  integrationsStatus?(opts?: { force?: boolean }): Promise<IntegrationsStatusResult>
  integrationsRepair?(id: string): Promise<IntegrationsRepairResult>
  // Phone updates (components/PhoneUpdates.tsx) and variant groups (10 versions, keep the winner)
  notify?(op: 'status' | 'set' | 'test' | 'retry', arg?: unknown): Promise<{ ok: boolean; locked?: boolean; error?: string; [k: string]: unknown }>
  variants?(op: 'list' | 'get' | 'check', ...args: unknown[]): Promise<{ ok: boolean; locked?: boolean; error?: string; [k: string]: unknown }>
  // Post Studio (views/Post.tsx, types in lib/post.ts)
  post?(op: string, ...args: unknown[]): Promise<{ ok: boolean; locked?: boolean; error?: string; [k: string]: unknown }>
  onPostChanged?(cb: (p: { jobs: unknown[]; job: unknown }) => void): () => void
  /** Money pipeline (cc:pipeline:*); typed wrappers live in lib/pipeline.ts. */
  pipeline?(op: string, ...args: unknown[]): Promise<unknown>
  /** Auto research (cc:research:*); typed wrappers live in lib/research.ts. */
  research?(op: string, ...args: unknown[]): Promise<unknown>
}

/** Who this copy of LimeSauce belongs to (owner.json). Every field may be blank on a fresh install. */
export interface OwnerProfile {
  name: string
  artist: string
  mainAccount: string
  about: string
  /** GitHub username — the top bar links github.com/<github>. */
  github?: string
  youtube: { id: string; handle: string; name: string }
  socials: { platform: string; handle: string }[]
}

export interface SetupCheckItem {
  id: string
  name: string
  need: 'required' | 'recommended' | 'optional'
  ok: boolean
  text: string
  /** It is here, but LimeSauce uses it only after a restart. */
  restart?: boolean
  unlocks?: string
  fix?: { kind: 'folder' | 'link' | 'page' | 'settings' | 'helpers'; key?: string; keyLabel?: string; need?: import('../helpers').HelperId[]; label: string; url?: string; urlLabel?: string; hash?: string } | null
}
export interface SetupCheckReply { ok: boolean; items?: SetupCheckItem[]; missing?: string[]; ready?: boolean; at?: string; error?: string }
