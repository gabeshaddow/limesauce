// Files the person picked from this PC, kept so they can be used again. They never leave the PC.
import type { MakeKind } from "./kinds.ts";
import { firstOfEach, newer } from "./newest.ts";
import { pageBox, pageText, readBoth, writeBoth } from "./storage.ts";
import type { AsyncBox, TextBox } from "./storage.ts";

/** Saved, so the field names are fixed. */
export interface ShelfFile { id: string; url: string; kind: MakeKind; name: string; createdAt: number }

const DISK_KEY = "uploads.v1", TEXT_KEY = "openhiggsfield.uploads.v1";
const MAX_FILES = 40, MB = 1024 * 1024, MAX_MB = 150;

/** Reads a picked file as a data: link. Rejects with a full plain sentence. */
export function readPickedFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    // Just over the limit still says more than the limit.
    if (file.size > MAX_MB * MB) return reject(new Error(`That file is ${Math.max(MAX_MB + 1, Math.round(file.size / MB))} MB. Files up to ${MAX_MB} MB can be used.`));
    const unreadable = () => reject(new Error("That file could not be read."));
    const reader = new FileReader();
    reader.onload = () => (file.size && typeof reader.result === "string" ? resolve(reader.result) : unreadable());
    reader.onerror = reader.onabort = unreadable;
    reader.readAsDataURL(file);
  });
}

export const fileKind = (file: Pick<File, "type">): MakeKind => (file.type.startsWith("video/") ? "video" : "image");

/** The usable entries, with their own fields only. Sound from an older version is left out: no slot takes it. */
function usable(list: unknown[]): ShelfFile[] {
  return list.flatMap((entry) => {
    const { id, url, name, kind, createdAt } = (entry ?? {}) as Record<string, unknown>;
    if (typeof id !== "string" || typeof url !== "string" || typeof name !== "string" || typeof createdAt !== "number" || kind === "audio") return [];
    return [{ id, url, kind: kind === "video" ? "video" as const : "image" as const, name, createdAt }];
  });
}

/** One entry per id, the later one, `live` on a tie. Newest first. */
export const joinShelves = (saved: ShelfFile[], live: ShelfFile[]): ShelfFile[] =>
  firstOfEach([...live, ...saved], newer).slice(0, MAX_FILES);

/** Puts a file in front; an older entry with the same link goes. */
export function putOnShelf(files: ShelfFile[], file: ShelfFile): ShelfFile[] {
  const shelf = files.filter(({ url }) => url !== file.url);
  shelf.unshift(file);
  shelf.length = Math.min(shelf.length, MAX_FILES);
  return shelf;
}

export async function loadShelf(box: AsyncBox = pageBox(), text: TextBox | undefined = pageText()): Promise<ShelfFile[]> {
  const [disk, copy] = (await readBoth(DISK_KEY, TEXT_KEY, box, text)).map(usable) as [ShelfFile[], ShelfFile[]];
  return disk.length && copy.length ? joinShelves(disk, copy) : (disk.length ? disk : copy).slice(0, MAX_FILES);
}

export async function saveShelf(files: ShelfFile[], box: AsyncBox = pageBox(), text: TextBox | undefined = pageText()): Promise<void> {
  await writeBoth(DISK_KEY, TEXT_KEY, usable(files).slice(0, MAX_FILES), box, text);
}
