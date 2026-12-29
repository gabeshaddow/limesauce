// Names, short lines and shapes the screens share.
import type { InputSlot, MakeKind, StudioModel } from "./kinds.ts";

export type GridView = MakeKind | "assets" | "favorites";
/** Tab order. */
export const GRID_VIEWS: readonly GridView[] = ["image", "video", "assets", "favorites"];
export const KIND_NAME: Readonly<Record<MakeKind, string>> = { image: "Image", video: "Video" };
/** "All", not "Assets": the page around this one has a tab called Assets. */
export const VIEW_NAME: Readonly<Record<GridView, string>> = { ...KIND_NAME, assets: "All", favorites: "Favorites" };
/** True for the views that show pictures and videos together. */
export const showsBoth = (view: GridView): boolean => view === "assets" || view === "favorites";

export const PROMPT_HINT: Readonly<Record<MakeKind, string>> = {
  image: "What should the picture show? Add the style and the light if you like.",
  video: "What happens in the clip? Add how the camera moves if you like.",
};

export interface SlotInfo {
  name: string;
  /** Tag on the small tile. */
  tag: string;
  /** What the file is. */
  holds: MakeKind;
  /** File types for the file window's accept list. */
  accept: string;
}
const PICTURE_FILE = { holds: "image", accept: "image/jpeg,image/png,image/webp,image/gif" } as const;
export const SLOTS: Readonly<Record<InputSlot, SlotInfo>> = {
  start: { name: "Start frame", tag: "START", ...PICTURE_FILE },
  end: { name: "End frame", tag: "END", ...PICTURE_FILE },
  reference: { name: "Reference", tag: "REF", ...PICTURE_FILE },
  video: { name: "Video", tag: "VIDEO", holds: "video", accept: "video/mp4,video/webm" },
};
/** For the button that adds files: "start frame", or "references" for more than one. */
export function slotWords(slot: InputSlot, count: number): string {
  if (slot === "video") return count > 1 ? "clips" : "video";
  return SLOTS[slot].name.toLowerCase() + (count > 1 ? "s" : "");
}

/** Slots this model takes, in the model's own order. */
export const slotsOf = (model: StudioModel): InputSlot[] => (Object.keys(model.roles) as InputSlot[]).filter((slot) => model.roles[slot]);

/** The slot a new file goes in when nobody chose one. */
export function mainSlot(model: StudioModel): InputSlot {
  const slots = slotsOf(model);
  if (model.surface === "image" && slots.includes("reference")) return "reference";
  return slots.includes("start") ? "start" : slots[0] ?? "reference";
}

const SLOT_NOUN: Record<InputSlot, string> = { start: "a start frame", end: "an end frame", reference: "a reference", video: "a clip" };
/** One line about a model that has no card of its own. */
export function modelLine(model: StudioModel): string {
  const line = [model.surface === "video" ? "Makes videos." : "Makes pictures."];
  const nouns = slotsOf(model).map((slot) => SLOT_NOUN[slot]);
  const last = nouns.pop();
  if (last) line.push(`Takes ${nouns.length ? `${nouns.join(", ")} and ` : ""}${last}.`);
  const length = model.settings.duration;
  if (model.surface === "video" && length?.type === "range") line.push(`${length.min} to ${length.max} seconds.`);
  return line.join(" ");
}

const sides = (shape: unknown): [string, string] | null => {
  const m = typeof shape === "string" ? /^(\d+):(\d+)$/.exec(shape) : null;
  return m && Number(m[1]) && Number(m[2]) ? [m[1]!, m[2]!] : null;
};
/** "16:9" -> "16 / 9"; anything else gives the fallback. */
export const cssShape = (shape: unknown, fallback: string): string => sides(shape)?.join(" / ") ?? fallback;
/** The shape used when a run does not say. */
export const usualShape = (kind: MakeKind): string => (kind === "video" ? "16 / 9" : "4 / 3");
/** Sides of the little drawing of a shape in a 16 by 16 box, or null when the value is no shape. Every shape gets about the same area. */
export function shapeSides(shape: unknown): [width: number, height: number] | null {
  const pair = sides(shape);
  if (!pair) return null;
  const wide = Math.sqrt(Number(pair[0]) / Number(pair[1]));
  return [10 * wide, 10 / wide].map((side) => Math.round(Math.min(15, Math.max(4, side)) * 2) / 2) as [number, number];
}
