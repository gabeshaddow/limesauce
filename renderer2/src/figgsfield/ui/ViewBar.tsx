// The floating bar at the top: which part of what was made is on show.
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { Film, Heart, Image, LayoutGrid } from "lucide-react";

import { GRID_VIEWS, VIEW_NAME } from "../core/labels";
import type { GridView } from "../core/labels";
import "./view-bar.css";

const ICON = { image: Image, video: Film, assets: LayoutGrid, favorites: Heart };

/** Where a key goes from the chosen view, or null when it is not one of ours. */
export function viewAfter(view: GridView, key: string): GridView | null {
  const at = GRID_VIEWS.indexOf(view), count = GRID_VIEWS.length;
  const to = { ArrowRight: (at + 1) % count, ArrowLeft: (at + count - 1) % count, Home: 0, End: count - 1 }[key];
  return to === undefined ? null : GRID_VIEWS[to]!;
}

export function ViewBar({ view, onView }: { view: GridView; onView(view: GridView): void }) {
  const bar = useRef<HTMLDivElement>(null);
  const [plate, setPlate] = useState<{ x: number; width: number } | null>(null);
  const tab = (id: GridView) => bar.current?.querySelector<HTMLElement>(`[data-view="${id}"]`);
  const measure = useCallback(() => {
    const chosen = bar.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    // No width while the page is behind another tab: the plate stays where it was.
    if (chosen?.offsetWidth) setPlate({ x: chosen.offsetLeft, width: chosen.offsetWidth });
  }, []);
  useLayoutEffect(measure, [view, measure]);
  useLayoutEffect(() => {
    const watch = new ResizeObserver(measure);
    watch.observe(bar.current!);
    void document.fonts?.ready.then(measure);
    return () => watch.disconnect();
  }, [measure]);

  const step = (event: KeyboardEvent) => {
    const next = viewAfter(view, event.key);
    if (!next || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    onView(next);
    tab(next)?.focus();
  };
  return (
    <div className="fg-view-space">
      <div ref={bar} className="fg-view-bar" role="group" aria-label="What to show" onKeyDown={step}>
        {plate && <span className="fg-view-plate" aria-hidden="true" style={{ width: plate.width, transform: `translateX(${plate.x}px)` }} />}
        {GRID_VIEWS.map((id) => {
          const Icon = ICON[id];
          return (
            <button key={id} type="button" className="fg-view-tab" data-view={id} aria-pressed={id === view} aria-label={VIEW_NAME[id]} tabIndex={id === view ? 0 : -1} onClick={() => onView(id)}>
              <Icon size={16} aria-hidden="true" />
              <span>{VIEW_NAME[id]}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
