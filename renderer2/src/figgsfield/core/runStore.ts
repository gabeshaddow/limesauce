// The grid's records on disk, in two places so that one can be lost.
import { isRunRow, joinRows, runIdOf, trimRows } from "./runRows.ts";
import type { RunRow } from "./runRows.ts";
import { pageBox, pageText, readBoth, writeBoth } from "./storage.ts";
import type { AsyncBox, TextBox } from "./storage.ts";

const DISK_KEY = "history.v1", TEXT_KEY = "openhiggsfield.history.v1";

export async function loadRows(box: AsyncBox = pageBox(), text: TextBox | undefined = pageText()): Promise<RunRow[]> {
  const [disk, copy] = (await readBoth(DISK_KEY, TEXT_KEY, box, text)).map((list) => trimRows(list.filter(isRunRow))) as [RunRow[], RunRow[]];
  return disk.length && copy.length ? joinRows(disk, copy) : disk.length ? disk : copy;
}

export async function saveRows(rows: RunRow[], box: AsyncBox = pageBox(), text: TextBox | undefined = pageText()): Promise<void> {
  await writeBoth(DISK_KEY, TEXT_KEY, trimRows(rows.filter(isRunRow)), box, text);
}

/** Runs taken off the grid by hand, so the full log does not bring them back. */
const HIDDEN_KEY = "ls.studio.hidden";
export function hiddenRuns(store: TextBox | undefined = pageText()): Set<string> {
  try {
    const list: unknown = JSON.parse(store?.getItem(HIDDEN_KEY) || "[]");
    return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}
export function setHidden(records: RunRow[], hide: boolean, store: TextBox | undefined = pageText()): void {
  const ids = hiddenRuns(store);
  for (const record of records) {
    if (hide) ids.add(runIdOf(record));
    else ids.delete(runIdOf(record));
  }
  try {
    store?.setItem(HIDDEN_KEY, JSON.stringify([...ids].slice(-2000)));
  } catch {
    /* storage full or refused: the grid still works */
  }
}
