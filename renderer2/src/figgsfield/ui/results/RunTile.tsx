// One finished or failed run in the grid. Everything on it is a real button beside the others, never one inside another.
import { memo, useEffect, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { Check, Download, Heart, Play, RotateCcw, Sparkles, Trash2, TriangleAlert } from "lucide-react";

import { MediaThumb } from "../../../components/MediaThumb";
import { SendTo } from "../../../components/SendTo";
import { CANCELLED, type RunRow } from "../../core/runRows";
import { Button, IconButton, Spinner } from "../controls";
import { shortPrompt } from "./resultText";
import "./grid.css";

interface TileProps {
  row: RunRow;
  fresh: boolean;
  picked: boolean;
  selecting: boolean;
  tight: boolean;
  entrance: number | null;
  onOpen(row: RunRow): void;
  onPick(id: string, range: boolean): void;
  onFavorite(id: string): void;
  onDelete(id: string): void;
  onDownload(row: RunRow): Promise<boolean>;
  onReuse(row: RunRow): void;
  onChange(row: RunRow): void;
}

export const RunTile = memo(function RunTile(props: TileProps) {
  const { row, fresh, picked, selecting, tight, entrance, onOpen, onPick } = props;
  const [pointed, setPointed] = useState(false);
  const failed = row.status === "failed";
  const named = shortPrompt(row.prompt) || row.modelLabel;
  const pickLabel = `${picked ? "Deselect" : "Select"} run, ${named}`;
  const pick = (event: MouseEvent) => onPick(row.id, event.shiftKey);

  return (
    <article
      className="fg-tile"
      data-kind={row.kind}
      data-failed={failed || undefined}
      data-picked={picked || undefined}
      data-selecting={selecting || undefined}
      data-tight={tight || undefined}
      data-fresh={fresh || undefined}
      data-entering={entrance !== null || undefined}
      style={entrance !== null ? ({ "--fg-late": `${Math.min(entrance * 35, 280)}ms` } as CSSProperties) : undefined}
      onPointerEnter={() => setPointed(true)}
      onPointerLeave={() => setPointed(false)}
    >
      {failed ? <Failure row={row} still={selecting} onReuse={props.onReuse} /> : <Picture row={row} playing={pointed} />}
      {(!failed || selecting) && (
        <button
          type="button"
          className="fg-tile-open"
          aria-label={selecting ? pickLabel : `Open run, ${row.modelLabel}: ${row.prompt}`}
          onClick={(event) => (selecting ? pick(event) : onOpen(row))}
        />
      )}
      {!failed && row.kind === "video" && row.badge && (
        <span className="fg-tile-badge"><Play size={8} fill="currentColor" aria-hidden="true" />{row.badge}</span>
      )}
      <button type="button" role="checkbox" aria-checked={picked} aria-label={`Select run, ${named}`} title={picked ? "Deselect" : "Select"} className="fg-tile-check" onClick={pick}>
        <span>{picked && <Check size={12} strokeWidth={3} aria-hidden="true" />}</span>
      </button>
      {!selecting && <Actions {...props} named={named} />}
    </article>
  );
});

function Picture({ row, playing }: { row: RunRow; playing: boolean }) {
  return (
    <>
      {!row.urls[0] && <div className="fg-tile-art" style={{ background: row.art }} />}
      {row.urls[0] && <MediaThumb file={row.urls[0]} kind={row.kind} alt={row.prompt} fit="contain" width={480} playing={playing} label={false} className="fg-tile-media" />}
      <div className="fg-tile-caption" aria-hidden="true">
        <p>{row.prompt}</p>
        <div>
          <b>{row.modelLabel}</b>
          {row.meta.split(" · ").filter(Boolean).map((fact) => <span key={fact}>{fact}</span>)}
        </div>
      </div>
    </>
  );
}

function Failure({ row, still, onReuse }: { row: RunRow; still: boolean; onReuse(row: RunRow): void }) {
  const cancelled = row.error === CANCELLED;
  return (
    <div className="fg-fail" {...(still ? { inert: "" } : {})}>
      <span className="fg-fail-mark"><TriangleAlert size={14} aria-hidden="true" /></span>
      <p className="fg-fail-title">{cancelled ? "Cancelled" : `${row.modelLabel} could not finish this one`}</p>
      {!cancelled && row.error && <p className="fg-fail-why" title={row.error}>{row.error}</p>}
      <Button look="plain" title="Reuse prompt and settings" onClick={() => onReuse(row)}>
        <RotateCcw size={14} aria-hidden="true" />
        Try again
      </Button>
    </div>
  );
}

function Actions({ row, named, tight, onFavorite, onDelete, onDownload, onReuse, onChange }: TileProps & { named: string }) {
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const busy = useRef(false);
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), 2500);
    return () => clearTimeout(timer);
  }, [saved]);
  const [beats, setBeats] = useState(0);
  const url = row.urls[0];
  const tool = { tone: "plate", size: tight ? 28 : 32, className: "fg-tile-tool" } as const;

  const save = async () => {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setSaved(false);
    const ok = await onDownload(row).catch(() => false);
    busy.current = false;
    setSaving(false);
    setSaved(ok);
  };
  const say = (what: string) => ({ label: `${what}, ${named}`, title: what });

  return (
    <div className="fg-tile-tools" data-busy={saving || undefined}>
      <IconButton {...tool} {...say("Delete run")} danger onClick={() => onDelete(row.id)}><Trash2 size={16} /></IconButton>
      {row.status === "completed" && (
        <>
          <IconButton {...tool} {...say("Reuse prompt and settings")} onClick={() => onReuse(row)}><RotateCcw size={16} /></IconButton>
          {row.kind === "image" && url && (
            <IconButton {...tool} {...say("Change this picture")} onClick={() => onChange(row)}><Sparkles size={16} /></IconButton>
          )}
          {url && (
            <IconButton {...tool} label={`${saving ? "Saving" : saved ? "Saved to Downloads" : "Download run"}, ${named}`} title={saving ? "Saving" : saved ? "Saved to Downloads" : "Download"} aria-busy={saving} onClick={() => void save()}>
              {saving ? <Spinner size={16} /> : saved ? <Check size={16} /> : <Download size={16} />}
            </IconButton>
          )}
          {url && <SendTo iconOnly className={`fg-icon-button fg-icon-button--plate${tight ? " fg-icon-button--28" : ""} fg-tile-tool`} title={named} item={{ type: row.kind, url, title: row.prompt, origin: "Figgsfield" }} />}
          <IconButton
            {...tool}
            {...say(row.favorite ? "Remove from favorites" : "Save to favorites")}
            aria-pressed={!!row.favorite}
            data-on={row.favorite || undefined}
            className="fg-tile-tool fg-tile-heart"
            onClick={() => { setBeats((n) => n + 1); onFavorite(row.id); }}
          >
            <Heart key={beats} data-beat={beats > 0 || undefined} size={16} fill={row.favorite ? "currentColor" : "none"} />
          </IconButton>
        </>
      )}
    </div>
  );
}
