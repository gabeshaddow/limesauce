// The page as it is set right now, as one request.
import { fitSlots } from "./attach.ts";
import { inputsOf, useDials, usePick, wordsOf } from "./choices.ts";
import { dialValues } from "./dials.ts";
import type { RunRequest } from "./kinds.ts";
import { slotsOf } from "./labels.ts";
import { MODEL_GONE, modelById } from "./models.ts";

export function requestFromPage(): RunRequest {
  const model = modelById(usePick.getState().model);
  if (!model) throw new Error(MODEL_GONE);
  const attached = fitSlots(inputsOf(model.surface).getState().items, model.needsPicture);
  const inputs: RunRequest["inputs"] = {};
  for (const slot of slotsOf(model)) {
    const files = attached.filter((item) => item.role === slot).slice(0, model.roles[slot]);
    if (files.length) inputs[slot] = files;
  }
  return {
    modelId: model.id,
    words: wordsOf(model.surface).getState().text,
    inputs,
    dials: dialValues(model, useDials.getState().byModel[model.id]),
  };
}
