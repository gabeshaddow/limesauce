// One source for "how big is the model library" (bug #20).
// The rail, Home and the Models page all read the same model catalog
// (cc.modelsCatalog / status.models) and describe it through these helpers,
// so the numbers always agree and each label says what it counts.

export interface SizedEntry { bytes: number; workspaces?: string[] }

export interface LibrarySummary {
  /** Every catalog entry on this PC (model files, LoRAs, workflows, helpers). */
  files: number
  /** Total bytes of all those files. */
  bytes: number
}

const GB = 1024 ** 3

export function gb(bytes: number, digits = 0): string {
  return (Math.max(0, bytes || 0) / GB).toFixed(digits) + ' GB'
}

export function summarizeLibrary(entries: SizedEntry[] | undefined | null): LibrarySummary {
  const list = Array.isArray(entries) ? entries : []
  return { files: list.length, bytes: list.reduce((s, m) => s + (Number(m.bytes) || 0), 0) }
}

/** Entries the given page shows (same rule ModelsGrid uses). */
export function entriesForWorkspace<T extends SizedEntry>(entries: T[], workspace: string): T[] {
  return entries.filter(m => m.workspaces ? m.workspaces.includes(workspace) : workspace === 'models')
}

/** Whole library, one wording everywhere: "105 files, 491 GB on this PC". */
export function libraryLabel(s: LibrarySummary): string {
  return `${s.files} ${s.files === 1 ? 'file' : 'files'}, ${gb(s.bytes)} on this PC`
}

/** A page that shows part of the library: "66 of 105 files shown (349 GB of 491 GB)". */
export function shownLabel(shown: LibrarySummary, all: LibrarySummary): string {
  if (shown.files === all.files) return libraryLabel(all)
  return `${shown.files} of ${all.files} files shown (${gb(shown.bytes)} of ${gb(all.bytes)})`
}
