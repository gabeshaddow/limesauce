// The models this page can run, read from the app's own list.
import { create } from "zustand";
import { cc } from "../../lib/api.ts";
import type { MakeKind, StudioModel } from "./kinds.ts";
import { toStudioModel } from "./modelRows.ts";

export interface ModelListState {
  list: readonly StudioModel[];
  /** Rows the last good read returned, usable here or not. */
  found: number;
  /** Why the last read failed, or "". */
  problem: string;
}

/** Said wherever something asks for a model that has gone. */
export const MODEL_GONE = "That model is not here any more. Pick another one.";

export const useModelList = create<ModelListState>(() => ({ list: [], found: 0, problem: "" }));
const all = () => useModelList.getState().list;

/** A model that did not change stays the same object, and so does the list. Else reading again would look like another pick. */
function keepSame(before: readonly StudioModel[], now: StudioModel[]): readonly StudioModel[] {
  const old = new Map(before.map((model) => [model.id, model]));
  const next = now.map((model) => {
    const was = old.get(model.id);
    return was && JSON.stringify(was) === JSON.stringify(model) ? was : model;
  });
  return next.length === before.length && next.every((model, i) => model === before[i]) ? before : next;
}

let reads = 0, shown = 0;
/** The list. Read once; `again` reads it again. Never rejects, and a failed read keeps the list that is there. */
export async function readModels(again = false): Promise<readonly StudioModel[]> {
  if (all().length && !again) return all();
  if (!cc().modelsCatalog) {
    useModelList.setState({ problem: "The model list is not available in this window." });
    return all();
  }
  const mine = ++reads;
  useModelList.setState({ problem: "" });
  let news: Partial<ModelListState>;
  try {
    const rows = await cc().modelsCatalog();
    const usable = rows.map(toStudioModel).filter((model) => model !== null);
    news = { found: rows.length, list: keepSame(all(), usable) };
  } catch (e) {
    news = { problem: e instanceof Error ? e.message : String(e) };
  }
  // Two reads can overlap. An older one that comes in last must not undo the newer.
  if (mine > shown) {
    shown = mine;
    useModelList.setState(news);
  }
  return all();
}

export function modelById(id: string | null | undefined): StudioModel | undefined {
  return id ? all().find((model) => model.id === id) : undefined;
}

/** The first plain model of this kind; the first style only when there is no plain one. */
export function firstModel(kind: MakeKind): StudioModel | undefined {
  const fit = all().filter((model) => model.surface === kind);
  return fit.find((model) => !model.isLora) ?? fit[0];
}

/** The picture model that can change a picture from words, or null when none is ready. */
export function changeModel(): StudioModel | null {
  return all().find((model) => model.surface === "image" && model.edits) ?? null;
}
