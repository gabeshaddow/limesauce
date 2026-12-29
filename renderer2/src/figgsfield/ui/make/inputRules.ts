// What is attached, what a press in the input window would change, and which files the window offers. Pure, so the tests can run it.
import type { InputSlot, MakeKind, PickedInput } from "../../core/kinds.ts";
import { fitSlots } from "../../core/attach.ts";
import { slotWords } from "../../core/labels.ts";
import type { RunRow } from "../../core/runRows.ts";

/** Every attached file as this model reads it, and the ones it will really use: only its own slots, no more than each takes. */
export function readInputs(stored: PickedInput[], roles: Partial<Record<InputSlot, number>>, needsPicture?: boolean): { all: PickedInput[]; used: PickedInput[] } {
  const all = fitSlots(stored, needsPicture);
  const taken: Partial<Record<InputSlot, number>> = {};
  const used = all.filter((item) => (taken[item.role] = (taken[item.role] ?? 0) + 1) <= (roles[item.role] ?? 0));
  return { all, used };
}

/** These links, in this order, become the whole content of the slot. A link that stays keeps its record, and its place when nothing new comes in. */
export function fillSlot(all: PickedInput[], slot: InputSlot, urls: readonly string[], newId: () => string = () => crypto.randomUUID()): PickedInput[] {
  const before = all.filter((item) => item.role === slot);
  const next = [...new Set(urls)].map((url) => before.find((item) => item.url === url) ?? { id: newId(), url, role: slot });
  const kept = before.filter((item) => next.includes(item));
  if (sameOrder(kept, next)) return all.filter((item) => item.role !== slot || next.includes(item));
  return [...all.filter((item) => item.role !== slot), ...next];
}

const sameOrder = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** The button at the bottom of the window: what it does to the slot, or "Done" when that is nothing. */
export function applyLabel(slot: InputSlot, attached: readonly string[], marked: readonly string[]): string {
  if (sameOrder(attached, marked)) return "Done";
  const stay = marked.filter((url) => attached.includes(url)).length;
  const come = marked.length - stay, go = attached.length - stay;
  if (!come === !go) return `Replace ${slotWords(slot, marked.length)}`;
  const count = come || go;
  return [come ? "Add" : "Remove", count > 1 && count, slotWords(slot, count)].filter(Boolean).join(" ");
}

/** After a file went into the start slot the window goes on to an empty end slot. Null: it can close. */
export const nextSlot = (slot: InputSlot, roles: Partial<Record<InputSlot, number>>, used: readonly PickedInput[]): InputSlot | null =>
  slot === "start" && roles.end && !used.some((item) => item.role === "end") ? "end" : null;

export interface OfferedFile { url: string; name: string }
/** Every file of every finished run of this kind, newest first, each once. */
export function madeFiles(rows: readonly RunRow[], kind: MakeKind): OfferedFile[] {
  const files = new Map<string, OfferedFile>();
  for (const row of rows) {
    if (row.kind !== kind || row.status !== "completed") continue;
    for (const url of row.urls) if (!files.has(url)) files.set(url, { url, name: row.prompt.trim() || row.modelLabel });
  }
  return [...files.values()];
}

/** Why a file from the system window cannot go in a slot, or "". A type the system does not know is given a try. */
export function wrongFile(type: string, holds: MakeKind): string {
  if (!type || type.startsWith(`${holds}/`)) return "";
  return holds === "image" ? "That file is not a picture. Pick a JPG, PNG, WebP or GIF." : "That file is not a video. Pick an MP4 or WebM.";
}
