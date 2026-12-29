// The windows that open over the prompt bar, and who gets the Escape key.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import "./popover.css";

// ---- Escape --------------------------------------------------------------------------------------------

/** Lowest first. One press reaches only the highest that is there. A dialog over the page comes before all of them. */
const LEVELS = ["picks", "undo", "popover"] as const;
export type EscapeLevel = (typeof LEVELS)[number];
const waiting = new Map<EscapeLevel, () => void>();

/** The one that gets the next Escape. */
export const escapeTurn = (levels: Iterable<EscapeLevel>): EscapeLevel | undefined => {
  const here = new Set(levels);
  return [...LEVELS].reverse().find((level) => here.has(level));
};

const DIALOGS = 'dialog[open], [role="dialog"]:not(.fg-popover), [role="alertdialog"], [role="menu"]';
const isShown = (element: Element) => element.getClientRects().length > 0;
let covered = false;
// Looked at on the way down: the window that takes this key may be gone by the time it comes up again.
const look = (event: KeyboardEvent) => {
  if (event.key === "Escape") covered = [...document.querySelectorAll(DIALOGS)].some(isShown);
};
const press = (event: KeyboardEvent) => {
  if (event.key !== "Escape" || event.defaultPrevented || covered) return;
  const level = escapeTurn(waiting.keys());
  if (!level) return;
  event.preventDefault();
  waiting.get(level)!();
};

/** Runs `act` on Escape while `on`, but only when nothing above it is open. */
export function useEscape(level: EscapeLevel, on: boolean, act: () => void): void {
  const latest = useRef(act);
  latest.current = act;
  useEffect(() => {
    if (!on) return;
    const run = () => latest.current();
    if (!waiting.size) {
      window.addEventListener("keydown", look, true);
      document.addEventListener("keydown", press);
    }
    waiting.set(level, run);
    return () => {
      if (waiting.get(level) === run) waiting.delete(level);
      if (waiting.size) return;
      window.removeEventListener("keydown", look, true);
      document.removeEventListener("keydown", press);
    };
  }, [level, on]);
}

// ---- place ---------------------------------------------------------------------------------------------

export type PopoverName = "model" | "style" | "taste" | "input" | `dial:${string}`;
export interface PopoverAnchor {
  /** The open one, or null. */
  open: PopoverName | null;
  /** The same trigger closes it, another one swaps it. Works out the place from the trigger. */
  toggle(name: PopoverName, trigger: HTMLElement): void;
  close(): void;
}

/** One open popover per prompt bar. `column`: the box it is placed in. `card`: presses in there do not close it, nor do
 *  presses in the popover itself. Sets --fg-pop-x and --fg-pop-y on the column. Closes on Escape and on a press outside. */
export function usePopover(column: RefObject<HTMLElement | null>, card: RefObject<HTMLElement | null>): PopoverAnchor {
  const [open, setOpen] = useState<PopoverName | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const now = useRef(open);
  now.current = open;

  const close = useCallback(() => setOpen(null), []);
  const place = useCallback((name: PopoverName) => {
    const box = column.current, from = trigger.current;
    if (!box || !from) return;
    if (!from.isConnected) return setOpen(null);
    const outer = box.getBoundingClientRect(), button = from.getBoundingClientRect();
    // Files open over the whole card, so what is attached stays in view. Everything else opens over its own button.
    // The prompt builder needs the room and shows the prompt itself, so it stands over the card.
    const area = (card.current ?? from).getBoundingClientRect();
    const top = name === "input" ? area.top : name === "taste" ? area.bottom : button.top;
    box.style.setProperty("--fg-pop-x", `${Math.max(0, Math.round(button.left - outer.left))}px`);
    box.style.setProperty("--fg-pop-y", `${Math.round(outer.bottom - top)}px`);
  }, [column, card]);
  const toggle = useCallback((name: PopoverName, from: HTMLElement) => {
    if (now.current === name) return setOpen(null);
    trigger.current = from;
    place(name);
    setOpen(name);
  }, [place]);

  useLayoutEffect(() => {
    const box = column.current;
    if (!open || !box) return;
    const again = new ResizeObserver(() => place(open));
    again.observe(box);
    if (card.current) again.observe(card.current);
    const outside = (event: PointerEvent) => {
      const at = event.target;
      if (!(at instanceof Element) || card.current?.contains(at) || at.closest(".fg-popover")) return;
      // A file window or a menu that was opened from the popover is drawn outside the page.
      if (document.getElementById("root")?.contains(at) === false) return;
      setOpen(null);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => {
      again.disconnect();
      document.removeEventListener("pointerdown", outside, true);
    };
  }, [open, column, card, place]);

  useEscape("popover", open !== null, () => {
    setOpen(null);
    trigger.current?.focus();
  });
  return { open, toggle, close };
}

/** Small frame over a trigger. wide: 560 px (inputs). list: 216 px. slider: 268 px. */
export function Popover({ label, width, className, children }: { label: string; width: "wide" | "list" | "slider"; className?: string; children: ReactNode }) {
  return (
    <div className={`fg-popover fg-popover--${width}${className ? ` ${className}` : ""}`} role="dialog" aria-label={label}>
      {children}
    </div>
  );
}

/** For the two big windows (models, styles): sets --fg-stage-w and --fg-stage-h on the element to the size of the page. */
export function useStageSize(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const frame = ref.current, stage = frame?.closest<HTMLElement>(".fg-root");
    if (!frame || !stage) return;
    const measure = () => {
      frame.style.setProperty("--fg-stage-w", `${stage.clientWidth}px`);
      frame.style.setProperty("--fg-stage-h", `${stage.clientHeight}px`);
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(stage);
    return () => watch.disconnect();
  }, [ref]);
}
