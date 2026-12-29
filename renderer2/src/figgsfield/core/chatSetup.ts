// What the Figgsfield page is set to, for the chat, and the way the chat fills the page in. Both go through the
// page's own stores, so they work whether or not the page is on screen.
import { usePick, useDials, wordsOf } from "./choices.ts";
import { dialValues } from "./dials.ts";
import type { MakeKind } from "./kinds.ts";
import { modelById, readModels } from "./models.ts";
import { acceptedDials, unpinLook } from "../../lib/remix.ts";

export interface CreateSnapshot { kind: MakeKind; model: string; shape?: string; seconds?: number; loop: boolean; prompt: string }
/** What the chat asks the page to change. Only what is there is changed. */
export interface CreateSetup { kind: MakeKind; model: string; prompt?: string; shape?: string; seconds?: number; loop?: boolean }

/** Sent with every chat message. Null while no model is picked or the list cannot be read. */
export async function createSnapshot(): Promise<CreateSnapshot | null> {
  try {
    await readModels();
    const { model: id, seamlessLoop } = usePick.getState();
    const model = modelById(id);
    if (!model) return null;
    const dials = dialValues(model, useDials.getState().byModel[id]);
    return {
      kind: model.surface,
      model: id,
      shape: typeof dials.aspectRatio === "string" ? dials.aspectRatio : undefined,
      seconds: typeof dials.duration === "number" ? dials.duration : undefined,
      loop: model.surface === "video" && seamlessLoop,
      prompt: wordsOf(model.surface).getState().text.slice(0, 12000),
    };
  } catch {
    return null;
  }
}

/** Puts the chat's choices into the page. Starts nothing. Returns what went wrong, or null. */
export async function applySetup(setup: CreateSetup): Promise<string | null> {
  const models = await readModels();
  if (!setup.model) {
    // Words typed on Home without a chat: the model stays, unless it makes the other kind of thing.
    const now = models.find((m) => m.id === usePick.getState().model);
    const fit = now?.surface === setup.kind ? now : models.find((m) => m.surface === setup.kind);
    if (fit && fit !== now) usePick.getState().pickModel(fit.id);
    if (setup.prompt) wordsOf(setup.kind).getState().write(setup.prompt);
    return null;
  }
  const model = models.find((m) => m.id === setup.model);
  if (!model) return "The model the chat picked is not in the studio any more, so nothing was filled in.";
  usePick.getState().pickModel(model.id);
  const dials = acceptedDials(model.settings, { aspectRatio: setup.shape, duration: setup.seconds });
  if (Object.keys(dials).length) {
    useDials.getState().keep(model.id, dials);
    // A value kept from an earlier Remix would win over the one just asked for.
    unpinLook(model.id, Object.keys(dials));
  }
  if (model.surface === "video" && typeof setup.loop === "boolean") usePick.getState().setLoop(setup.loop);
  if (setup.prompt) wordsOf(model.surface).getState().write(setup.prompt);
  return null;
}
