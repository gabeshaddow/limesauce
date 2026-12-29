// The app's own record of every picture and video it made, folded into the grid.
import { cc } from "../../lib/api.ts";
import type { StudioActiveJob } from "../../lib/api.ts";
import { fixMediaDeep } from "../../lib/mediaUrl.ts";
import { repairTrayRuns } from "../../lib/studioWait.ts";
import type { DialValues, MakeKind } from "./kinds.ts";
import { joinRows, runIdOf } from "./runRows.ts";
import type { ChangedFrom, RunRow } from "./runRows.ts";
import type { RunResult } from "./runs.ts";

export interface LoggedRun {
  id: string | null; uiId?: string; jobId?: string | null; ts: number;
  modelId: string; modelName: string; modelTitle?: string; prompt: string;
  media: { url: string; type: string }[]; status: string; error?: string;
  repaired?: { at: number; from?: string } | null;
  ratio?: string; favorite?: boolean; settings?: DialValues | null;
  request?: { aspectRatio?: string; prompt?: string; edit?: { look?: string } } | null;
  editOf?: { id: string; url?: string };
}
export type ActiveJob = Pick<StudioActiveJob, "jobId" | "modelId" | "startedAt"> & Partial<Pick<StudioActiveJob, "modelTitle" | "prompt" | "kind" | "ratio" | "duration">>;
/** `active` is null when the engine could not be asked. */
export interface EngineState { log: LoggedRun[]; jobs: ActiveJob[]; active: Set<string> | null }

/** Where a logged change came from, with the look and its words when it was a look. */
function editedFrom(run: LoggedRun): ChangedFrom | undefined {
  if (!run.editOf) return undefined;
  const look = run.request?.edit?.look, words = run.request?.prompt;
  return { id: run.editOf.id, url: run.editOf.url, ...(look && words ? { look, words } : {}) };
}

/** The app keeps its own log of every picture and video it ever made. This turns the ones the grid does not have
    yet into grid rows, so past work shows even after a new install or a cleared window. */
export function rowsFromLog(log: LoggedRun[], rows: RunRow[], hidden: ReadonlySet<string>, art: (kind: MakeKind, id: string) => string): RunRow[] {
  const have = new Set(rows.map(runIdOf));
  const urls = new Set(rows.flatMap((row) => row.urls));
  const out: RunRow[] = [];
  for (const run of log) {
    const id = (run.uiId || run.jobId || run.id || "").split("#")[0]!;
    const media = mediaOf(run);
    if (!id || run.status !== "success" || !media.length || /^music-/.test(run.modelId) || have.has(id) || hidden.has(id)) continue;
    if (media.some((m) => urls.has(m.url))) continue;
    have.add(id);
    const kind = media[0]!.type as "image" | "video";
    const asked = /^(\d+):(\d+)$/.exec(run.request?.aspectRatio || "");
    out.push({
      id: `${id}#0`, requestId: id, surface: kind, kind, modelId: run.modelId, modelLabel: run.modelTitle || run.modelName, prompt: run.prompt || "",
      ratio: run.ratio || (asked ? `${asked[1]} / ${asked[2]}` : kind === "image" ? "4 / 3" : "16 / 9"),
      meta: run.editOf ? "Changed" : "", urls: media.map((m) => m.url), status: "completed", art: art(kind, id), createdAt: run.ts,
      ...(run.favorite ? { favorite: true } : {}), ...(run.settings ? { settings: run.settings } : {}),
      ...(run.editOf ? { editOf: editedFrom(run) } : {}),
    });
  }
  return out;
}

/** The grid with a running tile for every picture and video started somewhere else (the chat, Effects, a recipe).
    Runs that have a tile, runs this page started (`own`), runs taken off by hand, and sound are left out. The tile
    carries the run's own id, so its Cancel, its progress and the log's finished record all find it. Same array when
    nothing is new. */
export function foldActive(rows: RunRow[], jobs: ActiveJob[], hidden: ReadonlySet<string>, own: (requestId: string) => boolean, art: (kind: MakeKind, id: string) => string): RunRow[] {
  const have = new Set(rows.map(runIdOf));
  const added: RunRow[] = [];
  for (const job of jobs) {
    const { jobId: id, kind } = job;
    if (!id || (kind !== "image" && kind !== "video") || /^music-/.test(job.modelId) || have.has(id) || hidden.has(id) || own(id)) continue;
    have.add(id);
    const shape = /^(\d+)\s*[:/]\s*(\d+)$/.exec(job.ratio || "");
    const settings = { ...(shape && job.ratio!.includes(":") ? { aspectRatio: job.ratio } : {}), ...(kind === "video" && job.duration ? { duration: job.duration } : {}) };
    added.push({
      id, requestId: id, surface: kind, kind, modelId: job.modelId, modelLabel: job.modelTitle || job.modelId, prompt: job.prompt || "",
      ratio: shape ? `${shape[1]} / ${shape[2]}` : kind === "image" ? "4 / 3" : "16 / 9",
      meta: "", urls: [], status: "running", art: art(kind, id), createdAt: job.startedAt,
      ...(Object.keys(settings).length ? { settings } : {}),
    });
  }
  return added.length ? joinRows(rows, added) : rows;
}

const NO_RESULT = "LimeSauce closed before this run finished, and no result was found for it. Press Try again to fill it in once more.";

const mediaOf = (run: LoggedRun) => (run.media || []).filter((m) => m?.url && (m.type === "image" || m.type === "video"));

/** Rows still on Rendering that no run of this session owns (the app closed under them), matched to the engine log
    by job id. A run the engine is still working on is left out, so its tile keeps waiting. `active` is null when the
    engine could not be asked; then a run without a record is left waiting too. */
export function settledRuns(rows: RunRow[], log: LoggedRun[], active: ReadonlySet<string> | null, own: (requestId: string) => boolean): Map<string, RunResult> {
  const out = new Map<string, RunResult>();
  for (const row of rows) {
    const id = row.requestId;
    if (row.status !== "running" || !id || out.has(id) || active?.has(id) || own(id)) continue;
    const run = log.find((entry) => entry.jobId === id);
    const media = run ? mediaOf(run) : [];
    if (run?.status === "success" && media.length) {
      // Of a video only the first file counts, as with a run of this window.
      out.set(id, { status: "completed", urls: (media[0]!.type === "video" ? media.slice(0, 1) : media).map((m) => m.url) });
    } else if (run ? run.status !== "running" : active) {
      out.set(id, { status: "failed", error: run?.error || NO_RESULT });
    }
  }
  return out;
}

/** The grid brought up to date with the engine log: results made anywhere else in the app are added, and a run
    that was called failed but finished after all gets its result. Same array when nothing changed. */
export function foldLog(rows: RunRow[], log: LoggedRun[], hidden: ReadonlySet<string>, art: (kind: MakeKind, id: string) => string): RunRow[] {
  const finished = new Map(log.filter((run) => run.jobId && run.status === "success" && mediaOf(run).length).map((run) => [run.jobId!, run]));
  const late = (row: RunRow) => (row.status === "failed" ? finished.get(runIdOf(row)) : undefined);
  const placed = new Set<string>();
  const byJob = rows.some(late) ? rows.flatMap((row) => {
    const run = late(row);
    if (!run) return [row];
    if (placed.has(run.jobId!)) return [];
    placed.add(run.jobId!);
    return [{ ...row, status: "completed" as const, error: undefined, urls: mediaOf(run).map((m) => m.url) }];
  }) : rows;
  const kept = withDials(withLooks(repairTrayRuns(byJob, log), log), log);
  const added = rowsFromLog(log, kept, hidden, art);
  return added.length ? joinRows(kept, added) : kept;
}

/** A tile that came from the list of running work knows only its shape and length. The log has what else the run was made
    with (steps, seed, add-on strength), and its shape when the list had none. The page's own runs (local-) keep theirs. */
function withDials(rows: RunRow[], log: LoggedRun[]): RunRow[] {
  const made = new Map(log.filter((run) => run.jobId && run.status !== "running").map((run) => [run.jobId!, run]));
  let changed = false;
  const next = rows.map((row) => {
    const id = runIdOf(row);
    const run = id.startsWith("local-") ? undefined : made.get(id);
    if (!run) return row;
    const dials = run.settings ?? {};
    const missing = Object.keys(dials).some((key) => dials[key] !== undefined && row.settings?.[key] === undefined);
    const asked = /^(\d+):(\d+)$/.exec(run.request?.aspectRatio || "");
    const ratio = row.settings?.aspectRatio ? row.ratio : run.ratio || (asked ? `${asked[1]} / ${asked[2]}` : row.ratio);
    if (!missing && ratio === row.ratio) return row;
    changed = true;
    return { ...row, ratio, ...(missing ? { settings: { ...dials, ...row.settings } } : {}) };
  });
  return changed ? next : rows;
}

/** Looks saved in the grid before their words were kept get them from the log. So does a changed picture whose tile
    came from the list of running work, which does not say what it was changed from. */
function withLooks(rows: RunRow[], log: LoggedRun[]): RunRow[] {
  const edits = new Map(log.filter((run) => run.editOf && run.jobId).map((run) => [run.jobId!, run]));
  if (edits.size && rows.some((row) => !row.editOf && edits.has(runIdOf(row)))) {
    rows = rows.map((row) => {
      const run = row.editOf ? undefined : edits.get(runIdOf(row));
      return run ? { ...row, prompt: run.prompt || row.prompt, meta: "Changed", editOf: editedFrom(run) } : row;
    });
  }
  const bare = (row: RunRow) => !!row.editOf && !row.editOf.look;
  if (!rows.some(bare)) return rows;
  const looks = new Map(log.filter((run) => run.request?.edit?.look).map((run) => [(run.uiId || run.jobId || run.id || "").split("#")[0], editedFrom(run)]));
  let changed = false;
  const next = rows.map((row) => {
    const from = bare(row) ? looks.get(runIdOf(row)) : undefined;
    if (!from?.look) return row;
    changed = true;
    return { ...row, editOf: { ...row.editOf!, look: from.look, words: from.words } };
  });
  return changed ? next : rows;
}

/** The engine's own record of every run, and what it is working on now. Active is read first: a run that ends in between is then in the log. */
export async function readActive(): Promise<ActiveJob[] | null> {
  try { return (await cc().studioActive?.()) ?? null; } catch { return null; }
}
export async function readEngine(): Promise<EngineState | null> {
  const jobs = await readActive();
  let log: LoggedRun[] | null = null;
  try { log = (await cc().studioHistory?.()) ?? null; } catch { /* the page keeps what it has */ }
  return log ? { log: fixMediaDeep(log), active: jobs ? new Set(jobs.map((job) => job.jobId)) : null, jobs: jobs ?? [] } : null;
}
