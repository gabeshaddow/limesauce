// Figgsfield: pictures and videos made on this PC. This file holds the parts together; what they do is in the hooks and in ../core.
import "./base.css";
import "./page.css";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";

import { PromptPicker } from "../../components/PromptPicker";
import type { PickedPrompt } from "../../components/PromptPicker";
import { studioPlan } from "../../lib/promptLibrary";
import { acceptedDials, pinAvoid, unpinLook } from "../../lib/remix";
import { useViewVisible } from "../../lib/visibility";
import { GRAIN } from "../core/backdrop";
import { useDials, usePick, wordsOf } from "../core/choices";
import { showsBoth } from "../core/labels";
import type { GridView } from "../core/labels";
import { changeModel, modelById, useModelList } from "../core/models";
import { neighbour, originalOf } from "../core/runRows";
import type { RunRow } from "../core/runRows";
import { Spinner } from "./controls";
import { DraftPreview } from "./make/DraftPreview";
import { MakeBar } from "./make/MakeBar";
import { NoModels } from "./NoModels";
import { PickBar } from "./results/PickBar";
import { RunGrid } from "./results/RunGrid";
import { RunViewer } from "./results/RunViewer";
import type { ChangeAgain, ChangeOpen, ChangeStart } from "./types";
import { UndoBar } from "./UndoBar";
import { useHandoffs } from "./useHandoffs";
import { useModelStart } from "./useModelStart";
import { usePageRuns } from "./usePageRuns";
import { usePicks } from "./usePicks";
import { ViewBar } from "./ViewBar";

const ORIGINAL_GONE = "The original picture could not be found, so this change cannot be made again from here. Run again in Jobs and History may still work.";
const MODEL_GONE = "The model that made this is not here any more. The prompt is in; pick a model.";

const isStill = () => document.documentElement.dataset.motion === "static" || matchMedia("(prefers-reduced-motion: reduce)").matches;

export function FiggsfieldPage({ openModel }: { /** Model id asked for by another page, once. */ openModel?: string }) {
  const visible = useViewVisible();
  const kind = usePick((s) => s.surface);
  const found = useModelList((s) => s.found);
  const listProblem = useModelList((s) => s.problem);
  const { ready, model, again, noteWords } = useModelStart({ visible, openModel });

  const [view, setView] = useState<GridView>("assets");
  const [openId, setOpenId] = useState<string | null>(null);
  const [change, setChange] = useState<ChangeOpen | null>(null);
  const changes = useRef(0);
  const [promptsOpen, setPromptsOpen] = useState(false);
  const [focusPrompt, setFocusPrompt] = useState(0);
  const scroller = useRef<HTMLDivElement | null>(null);
  const toPrompt = () => setFocusPrompt((n) => n + 1);

  const runs = usePageRuns({ visible, view, showAll: () => showView("assets") });

  // ---- what is on show
  const showView = (next: GridView) => {
    if (next === "image" || next === "video") usePick.getState().showKind(next);
    setView(next);
    if (scroller.current) scroller.current.scrollTop = 0;
  };
  // Something else changed the kind: the view goes along, unless it shows both.
  useEffect(() => setView((now) => (showsBoth(now) ? now : kind)), [kind]);

  const shows = useCallback((what: { surface: string; favorite?: boolean }) => (view === "favorites" ? !!what.favorite : view === "assets" || what.surface === view), [view]);
  const rows = useMemo(() => runs.rows.filter(shows), [runs.rows, shows]);
  const pending = useMemo(() => runs.pending.filter((tile) => shows(tile.facts)), [runs.pending, shows]);
  const settled = useMemo(() => rows.filter((row) => row.status !== "running"), [rows]);
  const picks = usePicks(useMemo(() => settled.map((row) => row.id), [settled]), view);
  const pickedRows = picks.ids.flatMap((id) => settled.find((row) => row.id === id) ?? []);

  useHandoffs({
    ready,
    tell: runs.tell,
    noteWords,
    // The kind that has to be seen. A view that shows it already stays.
    showView: (wanted) => setView((now) => (now === wanted || now === "assets" ? now : "assets")),
    focusPrompt: toPrompt,
  });

  // ---- the viewer
  const openRow = openId === null ? null : runs.rows.find((row) => row.id === openId && row.status !== "running") ?? null;
  const close = () => {
    setOpenId(null);
    setChange(null);
  };
  useEffect(() => { if (openId !== null && !openRow) close(); }, [openId, openRow]);
  const openChange = (row: RunRow, words = "", more: ChangeAgain = {}) => {
    changes.current += 1;
    setChange({ ...more, rowId: row.id, seq: changes.current, words });
    setOpenId(row.id);
  };

  const toTop = () => scroller.current?.scrollTo({ top: 0, behavior: isStill() ? "auto" : "smooth" });
  const generate = () => {
    runs.generate();
    toTop();
  };
  const startChange = (start: ChangeStart) => {
    const asked = change?.rowId === start.row.id ? change : null;
    // Other words are no longer that look.
    const look = asked && start.words.trim() === asked.words.trim() ? asked.look : undefined;
    close();
    if (runs.change(start, { look, from: asked?.from })) toTop();
  };

  /** Puts a run back as it was asked for. Starts nothing. */
  const reuse = (row: RunRow) => {
    const from = row.editOf;
    if (from) {
      const original = originalOf(runs.rows, from);
      const words = from.words ?? row.prompt;
      if (original) openChange(original, words, { look: from.look });
      else if (from.url) openChange(row, words, { look: from.look, from: { id: from.id, url: from.url } });
      else {
        close();
        runs.tell(ORIGINAL_GONE);
      }
      return;
    }
    close();
    const made = modelById(row.modelId);
    if (made) {
      const dials = acceptedDials(made.settings, row.settings);
      noteWords(made);
      usePick.getState().pickModel(made.id);
      useDials.getState().keep(made.id, dials);
      unpinLook(made.id, Object.keys(dials)); // or a Remix from before would still win
    } else usePick.getState().showKind(row.surface);
    wordsOf(row.surface).getState().write(row.prompt);
    runs.tell(made ? "" : MODEL_GONE);
    toPrompt();
  };

  // ---- saved prompts
  const usePrompt = (picked: PickedPrompt) => {
    const plan = studioPlan(picked, useModelList.getState().list, usePick.getState().model);
    if (plan.model) {
      noteWords(plan.model);
      usePick.getState().pickModel(plan.model.id);
      useDials.getState().keep(plan.model.id, plan.settings);
      unpinLook(plan.model.id, Object.keys(plan.settings));
      pinAvoid(plan.model, plan.negative);
      wordsOf(picked.kind).getState().write(picked.text);
    }
    runs.tell(plan.note);
    setPromptsOpen(false);
    toPrompt();
  };
  const openPrompts = () => setPromptsOpen(true);
  const closePrompts = () => setPromptsOpen(false);

  const remove = (ids: readonly string[]) => {
    runs.remove(ids);
    if (openId !== null && ids.includes(openId)) close();
  };

  return (
    <div className="fg-root" style={{ "--fg-grain": GRAIN } as CSSProperties}>
      <h1 className="fg-sr">Figgsfield, made on this PC</h1>
      {!ready && (
        <div className="fg-page-wait" role="status" aria-live="polite">
          <Spinner />
          Getting your models
        </div>
      )}
      {ready && !model && <NoModels found={found} problem={listProblem} onAgain={again} />}
      {/* Before the grid, so Tab does not have to pass every tile first. */}
      {ready && model && <ViewBar view={view} onView={showView} />}
      {ready && model && runs.ready && (
        <RunGrid
          view={view}
          rows={rows}
          pending={pending}
          fresh={runs.fresh}
          picked={picks.ids}
          scroller={scroller}
          onOpen={(row) => setOpenId(row.id)}
          onPick={picks.toggle}
          onFavorite={runs.toggleFavorite}
          onDelete={(id) => remove([id])}
          onDownload={runs.download}
          onReuse={reuse}
          onChange={(row) => openChange(row)}
        />
      )}
      {ready && model && (
        <>
          <MakeBar
            model={model}
            rows={runs.rows}
            busy={runs.busy}
            busyIds={runs.busyIds}
            problem={runs.problem}
            onProblem={runs.tell}
            onGenerate={generate}
            onPrompts={openPrompts}
            focusPrompt={focusPrompt}
            stepBack={picks.ids.length > 0}
            above={runs.removed && <UndoBar rows={runs.removed} onUndo={runs.undoRemove} onClose={runs.dropUndo} />}
            instead={
              <PickBar
                rows={pickedRows}
                saving={runs.saving}
                onDownload={() => void runs.downloadMany(pickedRows)}
                onFavorite={() => runs.toggleFavorites(picks.ids)}
                onDelete={() => { remove(picks.ids); picks.clear(); }}
                onClear={picks.clear}
              />
            }
          />
          <DraftPreview modelId={model.id} modelTitle={model.label} kind={model.surface} />
        </>
      )}
      {openRow && (
        <RunViewer
          key={change?.seq ?? 0}
          row={openRow}
          original={originalOf(runs.rows, openRow.editOf)}
          change={change?.rowId === openRow.id ? change : null}
          canChange={changeModel() !== null}
          onStep={(step) => { const next = neighbour(settled, openRow.id, step); if (next) setOpenId(next.id); }}
          onOpen={(row) => setOpenId(row.id)}
          onFavorite={runs.toggleFavorite}
          onDelete={(id) => remove([id])}
          onDownload={runs.download}
          onReuse={reuse}
          onStartChange={startChange}
          onClose={close}
        />
      )}
      <PromptPicker kind={kind} open={promptsOpen} onClose={closePrompts} onUse={usePrompt} />
    </div>
  );
}
