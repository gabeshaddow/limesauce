// What other pages send here: a Remix from the Library, a setup from the chat or Home, a model from the Models page.
// All of them fill the page in. None of them starts a run.
import { useEffect, useRef } from "react";

import { onHandoff } from "../../lib/handoff";
import { applyTrigger, FAST_CFG_MAX } from "../../lib/modelPresets";
import { acceptedDials, setRemixPin } from "../../lib/remix";
import { fitsOn, moveStyle, styleBaseFile, USE_MODEL } from "../../lib/studioStyles";
import { applySetup } from "../core/chatSetup";
import type { CreateSetup } from "../core/chatSetup";
import { useDials, usePick, wordsOf } from "../core/choices";
import type { MakeKind, StudioModel } from "../core/kinds";
import type { GridView } from "../core/labels";
import { modelById, readModels, useModelList } from "../core/models";
import { startWords } from "./useModelStart";

const REMIX_GONE = "The model that made it is not in the studio any more. The prompt and seed are in; pick a model.";
const NOT_USABLE = "The Studio cannot use this one yet. Open Models to see what it needs.";
const TRIES = 5;
const TRY_MS = 1000;

type Values = Record<string, unknown>;
const record = (value: unknown): Values => (value && typeof value === "object" ? (value as Values) : {});

/** The engine values a Remix pins. Without its model only the seed and the avoid words mean anything, and a fast model
 *  cannot take a guidance above its own. */
export function remixEngine(engine: Values, model: StudioModel | undefined): Values {
  const known = Object.entries(engine).filter(([name]) => model || name === "seed" || name === "negative");
  const cfg = model?.settings.cfg;
  const most = cfg?.type === "range" && cfg.max <= FAST_CFG_MAX ? cfg.max : Infinity;
  return Object.fromEntries(known.filter(([name, value]) => !(name === "cfg" && typeof value === "number" && value > most)));
}

/** `showView` is asked for the kind that has to be on show; a view that shows it already stays. */
export function useHandoffs(actions: {
  ready: boolean;
  tell(sentence: string): void;
  noteWords(model: StudioModel | undefined): void;
  showView(view: GridView): void;
  focusPrompt(): void;
}): void {
  const { ready } = actions;
  const page = useRef(actions);
  page.current = actions;

  useEffect(() => {
    if (!ready) return;
    let left = false;
    let asked = 0;

    const offRemix = onHandoff("creative", ({ text, settings }) => {
      const sent = settings ?? {};
      const id = typeof sent.modelId === "string" ? sent.modelId : "";
      const model = modelById(id);
      if (model) {
        page.current.noteWords(model);
        usePick.getState().pickModel(model.id);
        useDials.getState().keep(model.id, acceptedDials(model.settings, record(sent.composer)));
      }
      if (text) wordsOf(model?.surface ?? usePick.getState().surface).getState().write(text);
      setRemixPin({ modelId: model?.id ?? null, label: typeof sent.label === "string" ? sent.label : "", engine: remixEngine(record(sent.engine), model) });
      page.current.tell(id && !model ? REMIX_GONE : "");
      page.current.focusPrompt();
    });

    const offChat = onHandoff("studio", ({ settings }) => {
      const kind: MakeKind = settings?.kind === "video" ? "video" : "image";
      const setup = settings?.setup as CreateSetup | undefined;
      page.current.showView(kind);
      if (!setup) return;
      void applySetup(setup).then((problem) => {
        if (left) return;
        // The chat writes the whole prompt itself. Without one, the new model's start words still belong in.
        if (setup.prompt) page.current.noteWords(modelById(usePick.getState().model));
        page.current.tell(problem ?? "");
        page.current.focusPrompt();
      });
    });

    const offModel = onHandoff(USE_MODEL, async ({ text }) => {
      const turn = ++asked;
      const find = () => useModelList.getState().list.find((m) => m.id === text || m.file === text);
      // A file that has just arrived can take a moment to show up.
      for (let i = 0; i < TRIES && !find(); i++) {
        if (i) await new Promise((next) => setTimeout(next, TRY_MS));
        await readModels(true);
        if (left || turn !== asked) return;
      }
      const model = find();
      if (!model) return page.current.tell(NOT_USABLE);
      const before = modelById(usePick.getState().model);
      if (model.isLora) keepBase(model, before);
      const words = wordsOf(model.surface).getState();
      words.write(applyTrigger(words.text, startWords(before), startWords(model)));
      page.current.noteWords(model);
      usePick.getState().pickModel(model.id);
      page.current.tell("");
      page.current.focusPrompt();
    });

    return () => {
      left = true;
      offRemix();
      offChat();
      offModel();
    };
  }, [ready]);
}

/** A style that works on the model in use goes on that one, with the settings that fit it. */
function keepBase(style: StudioModel, before: StudioModel | undefined): void {
  const { byModel, keep, forget } = useDials.getState();
  const byFile = (file: string | null | undefined) => (file ? useModelList.getState().list.find((m) => m.file === file && !m.isLora) : undefined);
  const base = before?.isLora ? byFile(styleBaseFile(before, byModel[before.id])) : before;
  if (!base || !fitsOn(style, base.file)) return;
  const { set, clear } = moveStyle(style, byFile(styleBaseFile(style, byModel[style.id])), base, byFile(styleBaseFile(style)));
  forget(style.id, clear);
  keep(style.id, set);
}
