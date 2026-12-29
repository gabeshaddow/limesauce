// Which tiles are picked.
import { useCallback, useEffect, useRef, useState } from "react";

import { useViewVisible } from "../../lib/visibility";
import type { GridView } from "../core/labels";
import { useEscape } from "./popover";

export interface Picks {
  /** In the order they were picked. */
  ids: string[];
  has(id: string): boolean;
  /** `range` (Shift): adds everything between the last touched tile and this one. */
  toggle(id: string, range: boolean): void;
  clear(): void;
}

/** The picked ids after a press on `id`. A range only adds, from the last touched tile to this one. */
export function pickAfter(ids: string[], shown: readonly string[], last: string | null, id: string, range: boolean): string[] {
  const from = range && last !== null ? shown.indexOf(last) : -1, to = shown.indexOf(id);
  if (from < 0 || to < 0) return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
  const between = shown.slice(Math.min(from, to), Math.max(from, to) + 1);
  if (from > to) between.reverse();
  return [...ids, ...between.filter((x) => !ids.includes(x))];
}

/** `shown`: ids of the finished and failed rows on view, in order. A picked id that leaves it is dropped. */
export function usePicks(shown: readonly string[], view: GridView): Picks {
  const [picked, setPicked] = useState<string[]>([]);
  const last = useRef<string | null>(null);
  const now = useRef(shown);
  now.current = shown;
  const ids = picked.filter((id) => shown.includes(id));

  const clear = useCallback(() => {
    last.current = null;
    setPicked((was) => (was.length ? [] : was));
  }, []);
  const toggle = useCallback((id: string, range: boolean) => {
    const from = last.current;
    last.current = id;
    setPicked((was) => pickAfter(was, now.current, from, id, range));
  }, []);

  useEffect(clear, [view, clear]);
  useEffect(() => { setPicked((was) => (was.every((id) => shown.includes(id)) ? was : was.filter((id) => shown.includes(id)))); }, [shown]);
  useEscape("picks", useViewVisible() && ids.length > 0, clear);
  return { ids, has: (id) => ids.includes(id), toggle, clear };
}
