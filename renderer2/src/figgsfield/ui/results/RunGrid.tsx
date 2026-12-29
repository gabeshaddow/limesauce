// The grid of everything made. Tiles are all 4:3, so a row's height follows from the width and only the rows
// near the view have to exist.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";

import { GRAIN, tileArt } from "../../core/backdrop";
import { VIEW_NAME, type GridView } from "../../core/labels";
import { factsOf, runIdOf, type RunRow } from "../../core/runRows";
import type { PendingTile } from "../types";
import { gridShape, TILE_GAP } from "./resultText";
import { RunTile } from "./RunTile";
import { WaitingTile } from "./WaitingTile";
import "./grid.css";

/** Free space under the view bar. The same number stands in grid.css. */
const ABOVE = 72;

/** Heading and line of a view with nothing in it. */
const NOTHING: Record<GridView, [heading: string, line: string]> = {
  image: ["No pictures yet", "Type what you want to see, choose a model and press Generate. Your pictures are saved on this PC."],
  video: ["No videos yet", "Type what should happen, choose a model and press Generate. Your videos are saved on this PC."],
  assets: ["Nothing made yet", "All your pictures and videos come together here."],
  favorites: ["No favorites yet", "Press the heart on a picture or video you like. It is kept here, also when older ones are cleared away."],
};

interface Actions {
  onOpen(row: RunRow): void;
  onPick(id: string, range: boolean): void;
  onFavorite(id: string): void;
  onDelete(id: string): void;
  onDownload(row: RunRow): Promise<boolean>;
  onReuse(row: RunRow): void;
  onChange(row: RunRow): void;
}
interface GridProps extends Actions {
  view: GridView;
  rows: readonly RunRow[];
  pending: readonly PendingTile[];
  fresh: ReadonlySet<string>;
  picked: readonly string[];
  scroller: RefObject<HTMLDivElement | null>;
}
type Cell = { key: string; waits: PendingTile } | { key: string; row: RunRow };

export function RunGrid(props: GridProps) {
  const { view, rows, pending, fresh, picked, scroller } = props;
  const room = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const [opening, setOpening] = useState(true);
  const { columns, tileHeight, tight } = gridShape(width);

  const cells = useMemo<Cell[]>(() => [
    ...[...pending].sort((a, b) => b.facts.createdAt - a.facts.createdAt).map((waits) => ({ key: `new:${waits.id}`, waits })),
    ...rows.map((row) => ({ key: row.id, row })),
  ], [pending, rows]);
  const chosen = useMemo(() => new Set(picked), [picked]);

  // The page may hand over new functions on every render. The tiles get these, which never change.
  const latest = useRef<Actions>(props);
  latest.current = props;
  const act = useMemo<Actions>(() => ({
    onOpen: (row) => latest.current.onOpen(row),
    onPick: (id, range) => latest.current.onPick(id, range),
    onFavorite: (id) => latest.current.onFavorite(id),
    onDelete: (id) => latest.current.onDelete(id),
    onDownload: (row) => latest.current.onDownload(row),
    onReuse: (row) => latest.current.onReuse(row),
    onChange: (row) => latest.current.onChange(row),
  }), []);

  useLayoutEffect(() => {
    const box = room.current;
    if (!box) return;
    // Behind another tab the page has no width. The last real one stays then, so nothing jumps on the way back.
    const read = () => { if (box.clientWidth) setWidth(box.clientWidth); };
    read();
    const watch = new ResizeObserver(read);
    watch.observe(box);
    return () => watch.disconnect();
  }, []);

  const lines = useVirtualizer({
    count: Math.ceil(cells.length / columns),
    getScrollElement: () => scroller.current,
    estimateSize: () => tileHeight,
    gap: TILE_GAP,
    overscan: 4,
    scrollMargin: ABOVE,
  });
  useLayoutEffect(() => lines.measure(), [lines, tileHeight, columns]);

  // Tiles walk in one after the other the first time something shows, and only then.
  const filled = cells.length > 0;
  useEffect(() => {
    if (!filled) return;
    const timer = setTimeout(() => setOpening(false), 700);
    return () => clearTimeout(timer);
  }, [filled]);

  return (
    <div ref={scroller as RefObject<HTMLDivElement>} className="fg-grid fg-scrolls" role="region" aria-label={VIEW_NAME[view]} style={{ "--fg-grain": GRAIN } as CSSProperties}>
      <div ref={room} className="fg-grid-room" style={{ height: filled ? lines.getTotalSize() : undefined }}>
        {!filled && (
          <div key={view} className="fg-grid-empty">
            <h2>{NOTHING[view][0]}</h2>
            <p>{NOTHING[view][1]}</p>
          </div>
        )}
        {lines.getVirtualItems().map((line) => (
          <div key={line.key} className="fg-grid-line" style={{ height: line.size, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, transform: `translateY(${line.start - ABOVE}px)` }}>
            {cells.slice(line.index * columns, (line.index + 1) * columns).map((cell, place) => {
              if ("waits" in cell) return <WaitingTile key={cell.key} facts={cell.waits.facts} art={tileArt(cell.waits.facts.surface, cell.waits.id)} tight={tight} />;
              const { row } = cell;
              if (row.status === "running") return <WaitingTile key={cell.key} facts={factsOf(row)} art={row.art} runId={runIdOf(row)} tight={tight} />;
              return (
                <RunTile
                  key={cell.key}
                  row={row}
                  fresh={fresh.has(row.id) || fresh.has(runIdOf(row))}
                  picked={chosen.has(row.id)}
                  selecting={chosen.size > 0}
                  tight={tight}
                  entrance={opening ? line.index * columns + place : null}
                  {...act}
                />
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
