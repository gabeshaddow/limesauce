// What can be done with the picked tiles. It stands where the prompt bar was and stays mounted, so it can leave
// with a movement; while it leaves it still shows the last selection.
import { useRef } from "react";
import { Check, Download, Heart, Play, Trash2, X } from "lucide-react";

import { MediaThumb } from "../../../components/MediaThumb";
import type { RunRow } from "../../core/runRows";
import { Spinner, Tip } from "../controls";
import type { SaveProgress } from "../types";
import { pickText } from "./resultText";
import "./pick-bar.css";

export function PickBar({ rows, saving, onDownload, onFavorite, onDelete, onClear }: {
  rows: readonly RunRow[];
  saving: SaveProgress | null;
  onDownload(): void;
  onFavorite(): void;
  onDelete(): void;
  onClear(): void;
}) {
  const on = rows.length > 0;
  const held = useRef(rows);
  const shown = on ? (held.current = rows) : held.current;
  const text = pickText(shown, saving);

  return (
    <div className="fg-picks-room" data-on={on || undefined} {...(on ? {} : { inert: "" })}>
      <div className="fg-picks" role="group" aria-label="Bulk actions">
        {/* The newest pick lies in front, so the stack is drawn from the oldest up. */}
        <div className="fg-picks-stack" aria-hidden="true">
          {shown.slice(-3).map((row, place, stack) => (
            <span key={row.id} data-depth={stack.length - 1 - place} style={{ background: row.art }}>
              {row.urls[0] && <MediaThumb file={row.urls[0]} kind={row.kind} alt="" width={160} hoverPlay={false} label={false} className="fg-picks-chip" />}
              {row.kind === "video" && <Play size={10} fill="currentColor" />}
            </span>
          ))}
        </div>
        <span className="fg-picks-count" role="status"><b key={shown.length}>{shown.length}</b> selected</span>
        <i className="fg-picks-line" aria-hidden="true" />
        <button type="button" className="fg-picks-act" disabled={!text.files} aria-busy={!!saving} onClick={() => { if (!saving) onDownload(); }}>
          {saving ? saving.done >= saving.total ? <Check size={16} aria-hidden="true" /> : <Spinner size={16} /> : <Download size={16} aria-hidden="true" />}
          <span>{text.download}</span>
        </button>
        <Tip text={text.favorite}>
          <button type="button" className="fg-picks-act" aria-label={text.favorite} aria-pressed={text.allKept} onClick={onFavorite}>
            <Heart size={16} fill={text.allKept ? "currentColor" : "none"} aria-hidden="true" />
          </button>
        </Tip>
        <Tip text={text.remove}>
          <button type="button" className="fg-picks-act fg-picks-act--delete" aria-label={text.remove} onClick={onDelete}>
            <Trash2 size={16} aria-hidden="true" />
          </button>
        </Tip>
        <Tip text="Clear selection" keys="Esc">
          <button type="button" className="fg-picks-act fg-picks-act--quiet" aria-label="Clear selection" onClick={onClear}>
            <X size={16} aria-hidden="true" />
          </button>
        </Tip>
      </div>
    </div>
  );
}
