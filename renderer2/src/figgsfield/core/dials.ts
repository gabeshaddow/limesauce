// Values of a model's settings, and how they read on screen.
import { FAST_CFG_MAX } from "../../lib/modelPresets.ts";
import { acceptedDials } from "../../lib/remix.ts";
import type { DialValues, StudioModel } from "./kinds.ts";

type SavedDials = { byModel: Record<string, DialValues> };

/** Every setting of the model with a value it can run: the saved one when it is allowed, else the default. */
export function dialValues(model: StudioModel, saved: DialValues | undefined): DialValues {
  const usable = acceptedDials(model.settings, saved);
  return Object.fromEntries(Object.entries(model.settings).map(([name, dial]) => [name, usable[name] ?? dial.default]));
}

/** One style add-on started at 15 steps with CFG 2, which came out damaged. A saved copy of exactly that pair, which no other
    model starts with, goes back to the new normal. Anything a person picked stays. */
export function dropOldDefaults(saved: unknown): SavedDials {
  const byModel = (saved as Partial<SavedDials> | null)?.byModel ?? {};
  return { byModel: Object.fromEntries(Object.entries(byModel).map(([id, v]) => {
    if (v?.steps !== 15 || v?.cfg !== 2) return [id, v];
    const { steps: _steps, cfg: _cfg, ...rest } = v;
    return [id, rest];
  })) };
}

/* One plain line per setting, shown under its name. Short: it sits in a narrow panel. */
const HINTS: Record<string, string> = {
  aspectRatio:
    "Shape of the result. 1:1 square, 16:9 widescreen, 9:16 vertical for phones.",
  duration: "How long the clip runs, in seconds.",
  steps: "Refinement passes. Fewer = faster but rougher, more = slower but cleaner. The default is tuned.",
  cfg: "How hard it follows your words. Low = freer and often prettier, high = strict but stiff. 4-7 is safe.",
  sampler: "The refinement engine. Subtle look differences only; the default is tuned for this model.",
  scheduler: "The noise-removal plan that pairs with the sampler. Leave at default unless something looks off.",
  loraStrength: "How strongly the style applies. 1.0 = full, lower = subtle, higher = exaggerated.",
  baseModel: "The base model this one rides on. Use the one it was trained for.",
};

/** Knobs most people never need: they sit behind Advanced in the composer. */
export const EXPERT_DIALS: ReadonlySet<string> = new Set<string>(["steps", "cfg", "sampler", "scheduler", "loraStrength", "baseModel", "seed"]);

export function dialHint(name: string, dial?: object): string | null {
  const max = (dial as { max?: unknown } | undefined)?.max;
  if (name === "cfg" && typeof max === "number" && max <= FAST_CFG_MAX) return "How hard it follows your words. This fast model is made for 1. Higher burns the picture.";
  return HINTS[name] ?? null;
}

const NAMES = new Map([["aspectRatio", "Aspect ratio"], ["cfg", "CFG"], ["loraStrength", "LoRA strength"], ["baseModel", "Base model"]]);

/** The engine's log brings names the page never offers, so any name reads well: "clipType" is "Clip Type". */
export function dialName(name: string): string {
  const spaced = name.replace(/[A-Z]/g, " $&").trim();
  return NAMES.get(name) ?? spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export function dialText(name: string, value: unknown): string {
  switch (typeof value) {
    case "boolean": return value ? "On" : "Off";
    case "number": return value + (name === "duration" ? "s" : "");
    // Sizes read "2K", and the engine's own word for "you choose" gets a capital.
    default: return String(value).replace(/^(auto$|[\d.]+k$)/, (word) => (word === "auto" ? "Auto" : word.toUpperCase()));
  }
}

/** Name and value of everything a finished run was made with, for the viewer. */
export function dialFacts(values: DialValues | undefined): Array<[name: string, value: string]> {
  return Object.entries(values ?? {})
    .filter(([, value]) => value !== null && value !== undefined && typeof value !== "object")
    .map(([name, value]) => [dialName(name), dialText(name, value)]);
}
