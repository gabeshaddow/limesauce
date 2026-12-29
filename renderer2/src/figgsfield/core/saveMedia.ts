// Saving a result to the downloads folder.
import { cc } from "../../lib/api.ts";
import type { RunRow } from "./runRows.ts";

async function bytesOf(url: string): Promise<Blob> {
  try {
    const answer = await fetch(url);
    if (answer.ok) return await answer.blob();
  } catch { /* the window may not read this link itself; the main process may */ }
  const { dataUrl } = (await cc().studioFetchMedia?.(url)) ?? {};
  const comma = dataUrl?.indexOf(",") ?? -1;
  if (!dataUrl?.startsWith("data:") || comma < 0) throw new Error("no bytes");
  const type = dataUrl.slice(5, comma).split(";")[0] || "application/octet-stream";
  return new Blob([Uint8Array.from(atob(dataUrl.slice(comma + 1)), (char) => char.charCodeAt(0))], { type });
}

/** Whether the file behind `href` was written. An app that cannot tell counts as yes. */
function written(href: string): Promise<boolean> {
  const listen = cc().onFileSaved;
  if (!listen) return Promise.resolve(true);
  return new Promise((settle) => {
    const end = (ok: boolean) => { clearTimeout(timer); stop(); settle(ok); };
    const stop = listen((one) => { if (one.url === href) end(one.ok); });
    const timer = setTimeout(() => end(false), 60_000);
  });
}

/** Saves a result to the downloads folder. False when it could not be read or written. Never throws. */
export async function saveMedia(url: string, fileName: string): Promise<boolean> {
  try {
    return await saveBlob(await bytesOf(url), fileName);
  } catch {
    return false;
  }
}

export async function saveBlob(blob: Blob, fileName: string): Promise<boolean> {
  try {
    const href = URL.createObjectURL(blob);
    // Freed later: right away, the download can break off.
    setTimeout(() => URL.revokeObjectURL(href), 60_000);
    const done = written(href);
    const link = Object.assign(document.createElement("a"), { href, download: fileName });
    document.body.append(link);
    link.click();
    link.remove();
    return await done;
  } catch {
    return false;
  }
}

/** "studio-a-red-barn-1.png": the first six words of the prompt, or what it is when there are none. `place`: 0 for the first file. */
export function mediaFileName(row: RunRow, place: number): string {
  const words = (row.prompt.toLowerCase().match(/[a-z0-9]+/g) ?? []).slice(0, 6).map((word) => word.slice(0, 24));
  const file = (row.urls[0] ?? "").split(/[?#]/)[0]!.toLowerCase();
  const ending = file.slice(file.lastIndexOf(".") + 1);
  const usual = row.kind === "video" ? "mp4" : "png";
  return `${["studio", ...(words.length ? words : [row.kind]), place + 1].join("-")}.${/^[a-z0-9]{2,4}$/.test(ending) ? ending : usual}`;
}
