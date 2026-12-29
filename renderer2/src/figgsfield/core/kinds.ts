// Shapes the whole Figgsfield page shares. Types only.
import type { StudioEdit } from "../../lib/api.ts";
import type { ModelPresetSummary } from "../../lib/modelPresets.ts";

export type MakeKind = "image" | "video";
/** What an attached file is for. */
export type InputSlot = "start" | "end" | "reference" | "video";

/** One attached file. Saved in localStorage, so the field names are fixed. */
export interface PickedInput {
  id: string;
  /** data: link of an upload, or http://127.0.0.1:PORT/... of an earlier result. */
  url: string;
  role: InputSlot;
}

/** One setting a model offers. */
export type ChoiceDial = { type: "enum"; values: readonly string[]; default: string };
export type AmountDial = { type: "range"; min: number; max: number; default: number; step?: number };
export type Dial = ChoiceDial | AmountDial;

/** Values of a model's settings by name ("aspectRatio", "duration", "steps", ...). */
export type DialValues = Record<string, unknown>;

/** A model the page can run. lib/studioStyles, lib/promptLibrary and lib/modelCards read these fields by name. */
export interface StudioModel {
  id: string;
  surface: MakeKind;
  label: string;
  /** How many files each slot takes. A slot that is missing is not offered. */
  roles: Partial<Record<InputSlot, number>>;
  settings: Record<string, Dial>;
  preset?: ModelPresetSummary;
  /** Pictures only: the model's file name. A style names the model it runs on by this. */
  file?: string;
  /** Pictures only: name of the base model, for "Get more styles". */
  base?: string;
  /** A style (add-on), not a whole model. */
  isLora?: boolean;
  /** Can change a picture from words. */
  edits?: boolean;
  /** Cannot run without a start picture. */
  needsPicture?: boolean;
}

/** Everything one press of Generate needs, fixed at the moment of the press. */
export interface RunRequest {
  modelId: string;
  words: string;
  inputs: Partial<Record<InputSlot, PickedInput[]>>;
  dials: DialValues;
  /** Set: `words` say what should be different in inputs.reference[0]. */
  change?: StudioEdit;
}
