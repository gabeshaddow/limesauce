// Everything the grid holds: reading and saving the rows, looking at the engine, starting runs, deleting and saving files.
import { useCallback, useEffect, useRef, useState } from "react";

import { tileArt } from "../core/backdrop";
import { usePick } from "../core/choices";
import { foldActive, foldLog, readActive, readEngine, settledRuns } from "../core/engineLog";
import type { EngineState } from "../core/engineLog";
import type { RunRequest, StudioModel } from "../core/kinds";
import type { GridView } from "../core/labels";
import { changeModel, modelById } from "../core/models";
import { requestFromPage } from "../core/request";
import { CANCELLED, factsFor, factsOf, finishedRows, joinRows, runIdOf, runningRow, settleRow } from "../core/runRows";
import type { RunRow } from "../core/runRows";
import { hiddenRuns, loadRows, saveRows, setHidden } from "../core/runStore";
import { adoptResult, isOwnRun, startRun, waitForRun } from "../core/runs";
import { mediaFileName, saveMedia } from "../core/saveMedia";
import { CHANGE_MISSING } from "./results/ChangePicture";
import type { ChangeAgain, ChangeStart, PendingTile, SaveProgress } from "./types";

const FRESH_MS = 900;
const UNDO_MS = 6000;
const LOOK_MS = 3000;
/** Every how many looks the whole log is read again while a run of another part of the app is on its way. */
const FULL_LOOK = 4;

export interface PageRuns {
  /** False until the saved rows are read. */
  ready: boolean;
  rows: RunRow[];
  pending: PendingTile[];
  /** Run ids and row ids that finished less than 900 ms ago. */
  fresh: ReadonlySet<string>;
  /** Something is on its way: a pending tile or a running row. */
  busy: boolean;
  /** Run ids of the running rows. */
  busyIds: string[];
  /** The strip above the prompt bar, or "". */
  problem: string;
  /** Puts a sentence in the strip; "" takes it away. */
  tell(sentence: string): void;
  /** One press of Generate, read from the page as it is now. */
  generate(): void;
  /** Starts a change of a picture. False when it could not start; the strip says why. */
  change(start: ChangeStart, again?: ChangeAgain): boolean;
  toggleFavorite(id: string): void;
  /** Keeps all of them, or lets all of them go when every one is kept already. */
  toggleFavorites(ids: readonly string[]): void;
  remove(ids: readonly string[]): void;
  /** Rows taken away less than 6 s ago, or null. */
  removed: RunRow[] | null;
  undoRemove(): void;
  dropUndo(): void;
  /** Saves every file of one row. The promise is for the button's spinner; false means at least one file failed. */
  download(row: RunRow): Promise<boolean>;
  downloadMany(rows: readonly RunRow[]): Promise<void>;
  saving: SaveProgress | null;
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What the strip says when a run just asked for did not work. A reason that already says what to do stands alone. */
export function failureLine(reason: string): string {
  const words = reason.trim();
  if (/[.!?]\s+\S/.test(words) || /^The (attached|picture to change) /.test(words)) return words;
  return `Nothing was made. ${words.replace(/[.!?]+$/, "")}. Change the prompt or the settings and try again.`;
}

/** What the strip says when files could not be saved, or "" when all were. */
export function unsavedLine(failed: number, total: number): string {
  if (!failed) return "";
  if (total === 1) return "This file could not be saved. Open it and save it from there.";
  if (failed === total) return "None of these files could be saved. Open one and save it from there.";
  return `${failed} of ${total} files could not be saved. Open those and save them from there.`;
}

/** `visible`: the page is on screen. `showAll`: called when a change starts from Favorites. */
export function usePageRuns({ visible, view, showAll }: { visible: boolean; view: GridView; showAll(): void }): PageRuns {
  const [ready, setReady] = useState(false);
  const [rows, setRows] = useState<RunRow[]>([]);
  const [pending, setPending] = useState<PendingTile[]>([]);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const [problem, setProblem] = useState("");
  const [removed, setRemoved] = useState<RunRow[] | null>(null);
  const [saving, setSaving] = useState<SaveProgress | null>(null);

  /** The rows as they are at this moment. State is only for drawing. */
  const live = useRef<RunRow[]>([]);
  const page = useRef({
    /** The saved rows are in, so writing cannot lose them. */
    open: false,
    left: new AbortController().signal,
    waits: new Set<string>(),
    /** Runs somebody pressed for on this page. Only these may show a failure in the strip. */
    asked: new Set<string>(),
    saving: false,
  }).current;

  const tell = setProblem;

  /** The one way rows change. Saves them and waits for every run that is on its way. */
  const put = useCallback((next: (rows: RunRow[]) => RunRow[]) => {
    const after = next(live.current);
    if (after !== live.current) {
      live.current = after;
      setRows(after);
      if (page.open) void saveRows(after);
    }
    if (page.open) for (const row of after) if (row.status === "running") watch(runIdOf(row));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const watch = (runId: string) => {
    if (page.waits.has(runId)) return;
    page.waits.add(runId);
    const left = page.left;
    void waitForRun(runId, left).then((result) => {
      page.waits.delete(runId);
      if (left.aborted) return;
      const row = live.current.find((r) => r.status === "running" && runIdOf(r) === runId);
      if (!row) return; // taken off the grid while it ran
      const records = finishedRows(runId, factsOf(row), result);
      put((now) => settleRow(now, runId, records));
      const ids = [runId, ...records.map((r) => r.id)];
      setFresh((now) => new Set([...now, ...ids]));
      setTimeout(() => setFresh((now) => new Set([...now].filter((id) => !ids.includes(id)))), FRESH_MS);
      const failed = records.find((r) => r.status === "failed" && r.error !== CANCELLED);
      if (page.asked.has(runId) && failed) {
        const sentence = failureLine(failed.error ?? "The picture maker stopped without saying why.");
        setProblem((now) => now || sentence);
      }
    }, () => { page.waits.delete(runId); }); // the page was left; the run goes on and is found again
  };

  const settle = (waiting: RunRow[], engine: EngineState) => {
    for (const [runId, result] of settledRuns(waiting, engine.log, engine.active, isOwnRun)) adoptResult(runId, result);
  };

  // Opening. Nothing is saved before the saved rows are in, or an empty list would be written over them.
  useEffect(() => {
    const leaving = new AbortController();
    page.left = leaving.signal;
    void (async () => {
      let saved = await loadRows();
      const engine = await readEngine();
      if (leaving.signal.aborted) return;
      if (engine) {
        settle(saved, engine);
        saved = foldLog(saved, engine.log, hiddenRuns(), tileArt);
      }
      page.open = true;
      put((now) => joinRows(saved, now));
      setReady(true);
    })();
    return () => {
      leaving.abort();
      page.open = false;
      page.waits.clear();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = useCallback(async () => {
    // Noted first: a run that starts while the engine answers is not in that answer and must not be ended by it.
    const before = live.current;
    const engine = await readEngine();
    if (!engine || !page.open) return;
    settle(before, engine);
    const hidden = hiddenRuns();
    put((now) => foldActive(foldLog(now, engine.log, hidden, tileArt), engine.jobs, hidden, isOwnRun, tileArt));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // While in view: what other parts of the app have running gets a tile, and its result when it is done.
  useEffect(() => {
    if (!ready || !visible) return;
    let known = new Set<string>();
    let looks = 0;
    let asking = false;
    let stopped = false;
    void refresh();
    const timer = setInterval(async () => {
      if (asking) return;
      asking = true;
      const jobs = await readActive();
      asking = false;
      if (stopped || !jobs) return;
      put((now) => foldActive(now, jobs, hiddenRuns(), isOwnRun, tileArt));
      const ids = new Set(jobs.map((job) => job.jobId));
      const ended = [...known].some((id) => !ids.has(id));
      known = ids;
      looks += 1;
      const others = live.current.some((row) => row.status === "running" && !isOwnRun(runIdOf(row)));
      if (ended || (others && looks % FULL_LOOK === 0)) void refresh();
    }, LOOK_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [ready, visible, refresh, put]);

  /** Tiles stand there at once; each becomes a running row as soon as its run has an id. */
  const launch = (request: RunRequest, model: StudioModel, count: number) => {
    const facts = factsFor(request, model);
    const tiles = Array.from({ length: count }, () => ({ id: `pending-${crypto.randomUUID()}`, facts }));
    setProblem("");
    setPending((now) => [...tiles, ...now]);
    for (const tile of tiles) {
      void startRun(request).then(
        (runId) => {
          page.asked.add(runId);
          put((now) => joinRows(now, [runningRow(runId, facts)]));
        },
        (error) => setProblem(reasonOf(error)),
      ).finally(() => setPending((now) => now.filter((t) => t.id !== tile.id)));
    }
  };

  const generate = () => {
    try {
      const request = requestFromPage();
      const model = modelById(request.modelId);
      if (model && request.words.trim()) launch(request, model, usePick.getState().batch);
    } catch (error) {
      setProblem(reasonOf(error));
    }
  };

  const change = ({ row, words, size }: ChangeStart, again?: ChangeAgain): boolean => {
    const model = changeModel();
    const url = again?.from?.url ?? row.urls[0];
    if (!model || !url || !words.trim()) {
      setProblem(!model ? CHANGE_MISSING : !url ? "This picture has no file any more, so it cannot be changed." : "Say what should be different first.");
      return false;
    }
    if (view === "favorites") showAll(); // the new picture is no favourite, so it would not show there
    launch({
      modelId: model.id,
      words: words.trim(),
      inputs: { reference: [{ id: crypto.randomUUID(), url, role: "reference" }] },
      dials: {},
      change: { of: again?.from?.id ?? row.id, ratio: size ? `${size.width} / ${size.height}` : row.ratio, ...(again?.look ? { look: again.look } : {}) },
    }, model, 1);
    return true;
  };

  const toggleFavorites = useCallback((ids: readonly string[]) => {
    const chosen = live.current.filter((row) => ids.includes(row.id));
    const keep = !chosen.every((row) => row.favorite);
    put((now) => now.map((row) => (ids.includes(row.id) && !!row.favorite !== keep ? { ...row, favorite: keep } : row)));
  }, [put]);
  const toggleFavorite = useCallback((id: string) => toggleFavorites([id]), [toggleFavorites]);

  const remove = useCallback((ids: readonly string[]) => {
    const gone = live.current.filter((row) => ids.includes(row.id));
    if (!gone.length) return;
    setHidden(gone, true);
    put((now) => now.filter((row) => !gone.includes(row)));
    setRemoved(gone);
  }, [put]);
  const dropUndo = useCallback(() => setRemoved(null), []);
  const undoRemove = () => {
    if (!removed) return;
    setHidden(removed, false);
    put((now) => joinRows(removed, now));
    setRemoved(null);
  };
  useEffect(() => {
    if (!removed) return;
    const timer = setTimeout(dropUndo, UNDO_MS);
    return () => clearTimeout(timer);
  }, [removed, dropUndo]);

  const download = useCallback(async (row: RunRow): Promise<boolean> => {
    let all = row.urls.length > 0;
    for (const [place, url] of row.urls.entries()) if (!(await saveMedia(url, mediaFileName(row, place)))) all = false;
    return all;
  }, []);
  const downloadMany = async (chosen: readonly RunRow[]) => {
    const files = chosen.flatMap((row) => row.urls.map((url, place) => ({ url, name: mediaFileName(row, place) })));
    if (page.saving || !files.length) return;
    page.saving = true;
    let failed = 0;
    for (const [done, file] of files.entries()) {
      setSaving({ done, total: files.length });
      if (!(await saveMedia(file.url, file.name))) failed += 1;
    }
    if (!failed) {
      setSaving({ done: files.length, total: files.length }); // says so for a moment
      await new Promise((go) => setTimeout(go, 1500));
    }
    page.saving = false;
    setSaving(null);
    if (failed) setProblem(unsavedLine(failed, files.length));
  };

  const busyIds = rows.filter((row) => row.status === "running").map(runIdOf);
  return {
    ready, rows, pending, fresh, busy: pending.length + busyIds.length > 0, busyIds, problem, tell, generate, change,
    toggleFavorite, toggleFavorites, remove, removed, undoRemove, dropUndo, download, downloadMany, saving,
  };
}
