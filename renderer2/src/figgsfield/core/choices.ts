// What the page is set to, kept between launches. The names of the saved things and their fields hold people's work: never change them.
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { dropOldDefaults } from "./dials.ts";
import { isRecord, reading } from "./drafts.ts";
import type { SavedStore } from "./drafts.ts";
import type { DialValues, MakeKind } from "./kinds.ts";
import { firstModel, modelById, useModelList } from "./models.ts";
import { savedJson } from "./storage.ts";

export { inputsOf, setReferenceEverywhere, usePictureInputs, usePictureWords, useVideoInputs, useVideoWords, wordsOf } from "./drafts.ts";
export type { InputsState, WordsState } from "./drafts.ts";

export const MAX_RESULTS = 4;

export interface PickState {
  surface: MakeKind;
  model: string;
  batch: number;
  seamlessLoop: boolean;
  /** The model each kind was left on, so going to videos and back brings the same one. */
  leftOn: Partial<Record<MakeKind, string>>;
  /** Picks a model and its kind. An id that is not in the list is ignored. */
  pickModel(id: string): void;
  /** Shows the picture side or the video side, with a model that fits it. */
  showKind(kind: MakeKind): void;
  /** Results per press, rounded and kept between 1 and MAX_RESULTS. */
  setResults(count: number): void;
  setLoop(on: boolean): void;
}
export interface DialState {
  byModel: Record<string, DialValues>;
  /** Adds or replaces these values for one model. */
  keep(modelId: string, values: DialValues): void;
  /** Forgets these values for one model, so its own defaults count again. */
  forget(modelId: string, names: readonly string[]): void;
}

const inBounds = (count: number) => Math.min(MAX_RESULTS, Math.max(1, Math.round(count) || 1));

/** What each kind was left on, with the model that is picked now noted for its own kind. */
function noted(s: Pick<PickState, "model" | "leftOn">): PickState["leftOn"] {
  const now = modelById(s.model);
  return now && s.leftOn[now.surface] !== now.id ? { ...s.leftOn, [now.surface]: now.id } : s.leftOn;
}

export const usePick: SavedStore<PickState> = create<PickState>()(persist((set) => ({
  surface: "image",
  model: "",
  batch: 1,
  seamlessLoop: false,
  leftOn: {},
  pickModel: (id) => set((s) => {
    const model = modelById(id);
    return !model || (s.model === id && s.surface === model.surface) ? s : { model: id, surface: model.surface, leftOn: noted(s) };
  }),
  showKind: (kind) => set((s) => {
    const fits = modelById(s.model)?.surface === kind;
    if (fits || !useModelList.getState().list.length) return s.surface === kind ? s : { surface: kind };
    const before = modelById(s.leftOn[kind]);
    const next = before?.surface === kind ? before : firstModel(kind);
    return next ? { model: next.id, surface: kind, leftOn: noted(s) } : s;
  }),
  setResults: (count) => set((s) => (s.batch === inBounds(count) ? s : { batch: inBounds(count) })),
  setLoop: (on) => set((s) => (s.seamlessLoop === on ? s : { seamlessLoop: on })),
}), {
  name: "openhiggsfield.active.v2",
  storage: savedJson(),
  partialize: ({ surface, model, batch, seamlessLoop, leftOn }) => ({ surface, model, batch, seamlessLoop, ...(Object.keys(leftOn).length && { leftOn }) }),
  merge: reading<PickState>((saved) => ({
    ...((saved.surface === "image" || saved.surface === "video") && { surface: saved.surface }),
    ...(typeof saved.model === "string" && { model: saved.model }),
    ...(typeof saved.batch === "number" && { batch: inBounds(saved.batch) }),
    ...(typeof saved.seamlessLoop === "boolean" && { seamlessLoop: saved.seamlessLoop }),
    ...(isRecord(saved.leftOn) && { leftOn: Object.fromEntries(Object.entries(saved.leftOn).filter(([kind, id]) => (kind === "image" || kind === "video") && typeof id === "string")) }),
  })),
}));

export const useDials: SavedStore<DialState> = create<DialState>()(persist((set) => ({
  byModel: {},
  keep: (id, values) => set((s) => {
    const had = s.byModel[id] ?? {};
    const same = Object.entries(values).every(([name, value]) => name in had && Object.is(had[name], value));
    return same ? s : { byModel: { ...s.byModel, [id]: { ...had, ...values } } };
  }),
  forget: (id, names) => set((s) => {
    const had = s.byModel[id];
    if (!had || !names.some((name) => name in had)) return s;
    return { byModel: { ...s.byModel, [id]: Object.fromEntries(Object.entries(had).filter(([name]) => !names.includes(name))) } };
  }),
}), {
  name: "openhiggsfield.settings.v1",
  version: 1,
  storage: savedJson(),
  partialize: ({ byModel }) => ({ byModel }),
  migrate: dropOldDefaults,
  merge: reading<DialState>(({ byModel }) => (isRecord(byModel)
    ? { byModel: Object.fromEntries(Object.entries(byModel).filter((entry): entry is [string, DialValues] => isRecord(entry[1]))) } : {})),
}));
