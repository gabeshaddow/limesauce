// The model list and the model the page opens with, and the start words that go with a model.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { applyTrigger } from "../../lib/modelPresets";
import { usePick, wordsOf } from "../core/choices";
import type { StudioModel } from "../core/kinds";
import { firstModel, modelById, readModels, useModelList } from "../core/models";

/** How long after the last sign of a new file the list is read again. */
const FILE_REST_MS = 1000;

export const startWords = (model: StudioModel | undefined) => model?.preset?.promptPrefix ?? "";
/** Takes out the words of the model before, when they still stand in front, and puts in those of this one. */
export function swapStartWords(before: string, model: StudioModel): void {
  const words = wordsOf(model.surface).getState();
  const next = applyTrigger(words.text, before, startWords(model));
  if (next !== words.text) words.write(next);
}

export function useModelStart({ visible, openModel }: { visible: boolean; openModel?: string }): {
  /** False while the list is read for the first time. */
  ready: boolean;
  /** Undefined when no model can run. */
  model: StudioModel | undefined;
  again(): Promise<void>;
  /** Notes the start words of a model so they are not put in a second time (Remix, a prompt from the list). */
  noteWords(model: StudioModel | undefined): void;
} {
  const list = useModelList((s) => s.list);
  const picked = usePick((s) => s.model);
  const model = list.find((m) => m.id === picked);
  const [ready, setReady] = useState(false);
  /** The model whose start words are in the prompt now. */
  const noted = useRef<{ id: string; words: string } | null>(null);
  const noteWords = useCallback((next: StudioModel | undefined) => {
    if (next) noted.current = { id: next.id, words: startWords(next) };
  }, []);
  const again = useCallback(async () => { await readModels(true); }, []);

  // A model another page asks for wins once. Reading the list later never undoes the person's own pick.
  useEffect(() => {
    let left = false;
    const asked = (models: readonly StudioModel[]) => models.find((m) => m.id === openModel || (!!m.file && m.file === openModel));
    void (async () => {
      let models = await readModels();
      // Not there: it may have been downloaded a moment ago.
      if (openModel && !asked(models)) models = await readModels(true);
      if (left) return;
      const next = openModel ? asked(models) : undefined;
      if (next) {
        swapStartWords(noted.current?.words ?? startWords(modelById(usePick.getState().model)), next);
        noteWords(next);
        usePick.getState().pickModel(next.id);
      }
      setReady(true);
    })();
    return () => { left = true; };
  }, [openModel, noteWords]);

  // Nothing picked yet, or the picked one is gone.
  useLayoutEffect(() => {
    const first = ready && !model ? firstModel("image") ?? list[0] : undefined;
    if (first) usePick.getState().pickModel(first.id);
  }, [ready, model, list]);

  useEffect(() => {
    if (!ready || !model) return;
    const last = noted.current;
    noteWords(model);
    if (last && last.id !== model.id) swapStartWords(last.words, model);
  }, [ready, model?.id, noteWords]); // eslint-disable-line react-hooks/exhaustive-deps

  // Back in view, or a file has arrived.
  const seen = useRef(visible);
  useEffect(() => {
    if (visible && !seen.current) void again();
    seen.current = visible;
  }, [visible, again]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bridge = window.cc as { onCivitaiChanged?(heard: () => void): () => void } | undefined;
    const off = bridge?.onCivitaiChanged?.(() => {
      clearTimeout(timer);
      timer = setTimeout(() => void again(), FILE_REST_MS);
    });
    return () => {
      clearTimeout(timer);
      off?.();
    };
  }, [again]);

  return { ready, model: ready ? model : undefined, again, noteWords };
}
