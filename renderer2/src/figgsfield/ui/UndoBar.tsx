// Six seconds to take a delete back. usePageRuns keeps the time; the line only shows it.
import { Undo2, X } from "lucide-react";

import { useViewVisible } from "../../lib/visibility";
import type { RunRow } from "../core/runRows";
import { Button, IconButton } from "./controls";
import { useEscape } from "./popover";
import "./page.css";

export function removedWords(rows: readonly RunRow[]): string {
  if (rows.length !== 1) return `Deleted ${rows.length} runs`;
  const prompt = rows[0]!.prompt.trim();
  return prompt ? `Deleted “${prompt}”` : `Deleted ${rows[0]!.modelLabel} run`;
}

export function UndoBar({ rows, onUndo, onClose }: { rows: readonly RunRow[]; onUndo(): void; onClose(): void }) {
  useEscape("undo", useViewVisible(), onClose);
  return (
    <div className="fg-undo" role="status">
      <span className="fg-undo-text">{removedWords(rows)}</span>
      <Button look="compact" onClick={onUndo}><Undo2 size={14} aria-hidden="true" />Undo</Button>
      <IconButton label="Dismiss" size={28} tone="bare" onClick={onClose}><X size={14} aria-hidden="true" /></IconButton>
      <span key={rows.map((row) => row.id).join()} className="fg-undo-line" aria-hidden="true" />
    </div>
  );
}
