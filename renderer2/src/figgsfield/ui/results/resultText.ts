// Small sums and words the result screens share. No React, so the tests load it with plain node.

/** Room between two tiles, and how high a row counts while the width is not known. */
export const TILE_GAP = 16;
const UNKNOWN_ROW = 240;

/** How the grid lies in this width: columns, the size of a tile, and whether its buttons have to be small. */
export function gridShape(width: number) {
  const columns = width >= 820 ? 4 : width >= 640 ? 3 : width >= 420 ? 2 : 1;
  const tile = width > 0 ? (width - TILE_GAP * (columns - 1)) / columns : 0;
  return { columns, tileHeight: tile ? tile * 0.75 : UNKNOWN_ROW, tight: tile > 0 && tile < 240 };
}

/** The prompt as it is said in the name of a button. */
export function shortPrompt(prompt: string, most = 48): string {
  const words = prompt.trim();
  return words.length > most ? `${words.slice(0, most).trimEnd()}…` : words;
}

/** Seconds as m:ss. */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** The two numbers of a CSS shape such as "16 / 9", or null when it is none. */
export function shapeSize(shape: string): { width: number; height: number } | null {
  const [width, height] = shape.split("/").map(Number);
  return width > 0 && height > 0 ? { width, height } : null;
}

const runs = (count: number) => (count === 1 ? "1 run" : `${count} runs`);

/** What the selection bar says about the picked rows. */
export function pickText(rows: ReadonlyArray<{ urls: readonly string[]; favorite?: boolean }>, saving: { done: number; total: number } | null) {
  const files = rows.filter((row) => row.urls.length).length;
  const allKept = rows.length > 0 && rows.every((row) => row.favorite);
  return {
    files,
    allKept,
    download: saving
      ? saving.done >= saving.total ? "Saved to Downloads" : `Saving ${Math.min(saving.done + 1, saving.total)} of ${saving.total}`
      : !files ? "No files to save" : files < rows.length ? `Download ${files} of ${rows.length}` : "Download",
    favorite: allKept ? `Remove ${runs(rows.length)} from favorites` : `Save ${runs(rows.length)} to favorites`,
    remove: `Delete ${runs(rows.length)}`,
  };
}
