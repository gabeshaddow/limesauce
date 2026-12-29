// The grid's records: one row is one tile.
import { tileArt } from "./backdrop.ts";
import { dialText } from "./dials.ts";
import type { DialValues, MakeKind, RunRequest, StudioModel } from "./kinds.ts";
import { cssShape, usualShape } from "./labels.ts";
import { firstOfEach, newer } from "./newest.ts";
import type { RunResult } from "./runs.ts";

/** What a changed picture was made from. `look`: name of the photo look, `words`: its full words. */
export interface ChangedFrom { id: string; url?: string; look?: string; words?: string }
/** One tile. Saved, and also read by studio-history.cjs, so the field names are fixed. */
export interface RunRow {
  id: string;
  requestId?: string;
  surface: MakeKind;
  kind: MakeKind;
  modelId: string;
  modelLabel: string;
  prompt: string;
  /** CSS shape, "16 / 9". */
  ratio: string;
  /** Short facts, joined with " · ". */
  meta: string;
  /** Length on a video tile, "0:05". */
  badge?: string;
  urls: string[];
  status: "running" | "completed" | "failed";
  error?: string;
  /** CSS background behind the picture. */
  art: string;
  createdAt: number;
  favorite?: boolean;
  settings?: DialValues;
  editOf?: ChangedFrom;
}
/** The part of a row that does not depend on how the run ends. */
export type RunFacts = Pick<RunRow, "surface" | "modelId" | "modelLabel" | "prompt" | "ratio" | "meta" | "badge" | "settings" | "editOf" | "createdAt">;

export const MAX_ROWS = 500;
/** The main process writes the same word, and the page knows by it that this was no failure. */
export const CANCELLED = "Cancelled.";

const isText = (value: unknown): value is string => typeof value === "string";

export function isRunRow(value: unknown): value is RunRow {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return isText(row.id) && isText(row.prompt) && isText(row.ratio)
    && (row.surface === "image" || row.surface === "video")
    && Array.isArray(row.urls) && typeof row.createdAt === "number"
    // A running tile without the id of its run could never end.
    && (row.status === "completed" || row.status === "failed" || (row.status === "running" && isText(row.requestId)))
    && (row.requestId === undefined || isText(row.requestId))
    && (row.favorite === undefined || typeof row.favorite === "boolean")
    && (row.settings === undefined || (typeof row.settings === "object" && row.settings !== null));
}

/** Older rows have no requestId. The run's id is then what stands before the "#". */
export const runIdOf = (row: RunRow): string => row.requestId || row.id.split("#")[0]!;

export function factsOf(row: RunRow): RunFacts {
  const { surface, modelId, modelLabel, prompt, ratio, meta, badge, settings, editOf, createdAt } = row;
  return { surface, modelId, modelLabel, prompt, ratio, meta, createdAt, ...(badge && { badge }), ...(settings && { settings }), ...(editOf && { editOf }) };
}

/** 5 -> "0:05" */
function clock(seconds: number): string {
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** Facts for a request that is about to start. */
export function factsFor(request: RunRequest, model: StudioModel, now = Date.now()): RunFacts {
  const { change, dials, words } = request;
  const length = model.surface === "video" && typeof dials.duration === "number" ? dials.duration : 0;
  const from = request.inputs.reference?.[0]?.url;
  return {
    surface: model.surface,
    modelId: model.id,
    modelLabel: model.label,
    prompt: change?.look || words.trim(),
    ratio: change?.ratio || cssShape(dials.aspectRatio, usualShape(model.surface)),
    meta: change ? "Changed" : length ? dialText("duration", length) : "",
    ...(length && { badge: clock(length) }),
    settings: change ? {} : { ...dials },
    ...(change && { editOf: { id: change.of, ...(from && { url: from }), ...(change.look && { look: change.look, words }) } }),
    createdAt: now,
  };
}

const rowOf = (id: string, runId: string, facts: RunFacts, rest: Pick<RunRow, "status" | "urls" | "error">): RunRow =>
  ({ ...facts, id, requestId: runId, kind: facts.surface, art: tileArt(facts.surface, id), ...rest });

export const runningRow = (runId: string, facts: RunFacts): RunRow => rowOf(runId, runId, facts, { status: "running", urls: [] });

/** One tile per file made; one failed tile when nothing was made. All keep the time of the press, so they stay in place. */
export function finishedRows(runId: string, facts: RunFacts, result: RunResult): RunRow[] {
  const urls = result.status === "completed" ? result.urls : [];
  if (!urls.length) {
    const error = result.status === "failed" ? result.error : "The picture maker stopped without saying why.";
    return [rowOf(runId, runId, facts, { status: "failed", urls: [], error })];
  }
  return urls.map((url, i) => rowOf(urls.length > 1 ? `${runId}#${i}` : runId, runId, facts, { status: "completed", urls: [url] }));
}

/** Cuts the oldest. Favorites and running tiles always stay and do not count. */
export function trimRows(rows: RunRow[], max: number = MAX_ROWS): RunRow[] {
  const over = new Set(rows.filter((row) => !row.favorite && row.status !== "running").slice(max));
  return over.size ? rows.filter((row) => !over.has(row)) : rows;
}

/** Files of one run carry the same time, so they go by their number: "local-x#0" before "local-x#1". */
const inGridOrder = (rows: RunRow[]) => trimRows(rows.sort((a, b) =>
  newer(a, b) || (runIdOf(a) === runIdOf(b) ? a.id.localeCompare(b.id, "en", { numeric: true }) : 0)));

/** One row per id: a finished one before a running one, else the later one, `live` on a tie. */
export function joinRows(saved: RunRow[], live: RunRow[]): RunRow[] {
  const waits = (row: RunRow) => Number(row.status === "running");
  return inGridOrder(firstOfEach([...live, ...saved], (a, b) => waits(a) - waits(b) || newer(a, b)));
}

/** Swaps the running tile of a run for its finished ones. A tile that was deleted meanwhile does not come back. */
export function settleRow(rows: RunRow[], runId: string, finished: RunRow[]): RunRow[] {
  const others: RunRow[] = [];
  let waited = false;
  for (const row of rows) {
    if (runIdOf(row) !== runId) others.push(row);
    else waited ||= row.status === "running";
  }
  return waited ? inGridOrder(others.concat(finished)) : rows;
}

/** The picture a changed one was made from, while it is still in the grid. The same run can be stored as "local-x" or "local-x#0". */
export function originalOf(records: RunRow[], editOf: RunRow["editOf"]): RunRow | null {
  if (!editOf) return null;
  const hit = records.find((record) => record.id === editOf.id) ?? records.find((record) => runIdOf(record) === editOf.id.split("#")[0]);
  return hit?.urls[0] ? hit : null;
}

/** The row `step` places on, or null past either end. */
export function neighbour(rows: RunRow[], id: string, step: number): RunRow | null {
  const here = rows.find((row) => row.id === id);
  return (here && rows[rows.indexOf(here) + step]) ?? null;
}

/* Minutes in each unit, longest first. */
const UNITS = [[1440, "d"], [60, "hr"], [1, "min"]] as const;

export function agoText(time: number, now = Date.now()): string {
  const minutes = (now - time) / 60_000;
  const unit = UNITS.find(([size]) => minutes >= size);
  return unit ? `${Math.floor(minutes / unit[0])} ${unit[1]} ago` : "just now";
}
