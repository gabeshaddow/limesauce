// One run, large, with everything that can be done with it. A native modal <dialog>, so the page behind it is out
// of reach by itself. Closing, and every button that leaves, waits for the fade before it acts.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { BookmarkPlus, Check, Copy, Download, ExternalLink, Heart, RotateCcw, Trash2, X } from "lucide-react";

import { PerfectLoop } from "../../../components/PerfectLoop";
import { SendTo } from "../../../components/SendTo";
import { cc } from "../../../lib/api";
import { savePromptFromRun } from "../../../lib/promptLibrary";
import { sendMedia, type SendItem } from "../../../lib/sendTo";
import { motionStill } from "../../../lib/thumbs";
import { GRAIN } from "../../core/backdrop";
import { dialFacts } from "../../core/dials";
import { usualShape } from "../../core/labels";
import { agoText, type RunRow } from "../../core/runRows";
import { mediaFileName } from "../../core/saveMedia";
import { Button, buttonClass, IconButton, Spinner } from "../controls";
import type { ChangeOpen, ChangeStart, MediaSize } from "../types";
import { ChangedFrom, ChangePicture } from "./ChangePicture";
import { RemoveText } from "./RemoveText";
import { shapeSize } from "./resultText";
import "./viewer.css";

interface ViewerProps {
  row: RunRow;
  original: RunRow | null;
  change: ChangeOpen | null;
  canChange: boolean;
  onStep(step: -1 | 1): void;
  onOpen(row: RunRow): void;
  onFavorite(id: string): void;
  onDelete(id: string): void;
  onDownload(row: RunRow): Promise<boolean>;
  onReuse(row: RunRow): void;
  onStartChange(start: ChangeStart): void;
  onClose(): void;
}
type Leave = (then: () => void) => void;

export function RunViewer(props: ViewerProps) {
  const { row, change, onStep, onClose } = props;
  const box = useRef<HTMLDialogElement>(null);
  const inside = useRef<HTMLDivElement>(null);
  const [leaving, setLeaving] = useState(false);
  /** What to do once the fade is over. Also the sign that a way out was taken already. */
  const after = useRef<(() => void) | null>(null);
  const over = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  // Kept with the id of its row, so the size of one picture is never used for the next.
  const [measured, setMeasured] = useState<(MediaSize & { id: string }) | null>(null);
  const size = measured?.id === row.id ? { width: measured.width, height: measured.height } : undefined;

  useLayoutEffect(() => {
    const dialog = box.current!;
    if (!dialog.open) dialog.showModal();
    // Not on the first button: that would open with a ring around Close.
    const words = change && inside.current?.querySelector<HTMLElement>('[data-testid="change-picture"] textarea');
    (words || inside.current)?.focus();
    return () => {
      clearTimeout(timer.current);
      dialog.close(); // gives the focus back to the tile
    };
  }, []);

  // The panel is new for every row. When the focus was on one of its buttons, the arrow keys still have to work.
  useLayoutEffect(() => {
    if (!box.current?.contains(document.activeElement)) inside.current?.focus();
  }, [row.id]);

  const finish = useCallback(() => {
    const then = after.current;
    if (!then) return;
    after.current = null;
    over.current = true;
    clearTimeout(timer.current);
    box.current?.close();
    then();
  }, []);
  const leave = useCallback<Leave>((then) => {
    if (after.current || over.current) return;
    after.current = then;
    if (motionStill()) return finish();
    setLeaving(true);
    timer.current = setTimeout(finish, 420);
  }, [finish]);

  const keys = (event: KeyboardEvent) => {
    const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (!step || after.current || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    if ((event.target as Element).closest("video, audio, textarea, input, select, [contenteditable]")) return;
    event.preventDefault();
    onStep(step);
  };
  const pressBeside = (event: MouseEvent) => {
    if (!(event.target as Element).closest(".fg-view-frame")) leave(onClose);
  };

  return (
    <dialog
      ref={box}
      className="fg-viewer"
      aria-label={`Run, ${row.modelLabel}`}
      data-leaving={leaving || undefined}
      style={{ "--fg-grain": GRAIN } as CSSProperties}
      onKeyDown={keys}
      onCancel={(event) => { event.preventDefault(); leave(onClose); }}
      onClose={() => { if (!over.current && box.current && !box.current.open) onClose(); }}
      onAnimationEnd={(event) => { if (event.target === box.current && leaving) finish(); }}
    >
      <div ref={inside} className="fg-view" tabIndex={-1}>
        <div className="fg-view-stage" onClick={pressBeside}>
          <Media key={row.id} row={row} size={size} onSize={(read) => setMeasured({ id: row.id, ...read })} />
        </div>
        <Panel key={`panel:${row.id}`} {...props} size={size} leave={leave} />
      </div>
    </dialog>
  );
}

function Media({ row, size, onSize }: { row: RunRow; size?: MediaSize; onSize(size: MediaSize): void }) {
  const url = row.urls[0];
  const { width, height } = size ?? shapeSize(row.ratio) ?? shapeSize(usualShape(row.kind))!;
  const read = (w: number, h: number) => { if (w && h) onSize({ width: w, height: h }); };
  return (
    <div className="fg-view-fit">
      <div className="fg-view-frame" style={{ "--w": width, "--h": height } as CSSProperties}>
        {!(size && url) && <div className="fg-view-art" style={{ background: row.art }} />}
        {url && row.kind === "image" && (
          <img src={url} alt={row.prompt} onLoad={({ currentTarget: at }) => read(at.naturalWidth, at.naturalHeight)} />
        )}
        {url && row.kind === "video" && (
          <video src={url} aria-label={row.prompt} controls autoPlay loop playsInline onLoadedMetadata={({ currentTarget: at }) => read(at.videoWidth, at.videoHeight)} />
        )}
      </div>
    </div>
  );
}

/** Everything beside the picture. Made anew for every row, so nothing said about one run shows on the next. */
function Panel({ row, original, change, canChange, size, leave, onOpen, onFavorite, onDelete, onDownload, onReuse, onStartChange, onClose }: ViewerProps & { size?: MediaSize; leave: Leave }) {
  const url = row.urls[0];
  const picture = row.kind === "image" && !!url;
  const file: SendItem = { type: row.kind, url, title: row.prompt, origin: "Figgsfield" };
  const [sharpProblem, setSharpProblem] = useState("");
  const loopFile = useLocalFile(row.kind === "video" ? url : undefined);
  const facts = dialFacts(row.settings);
  if (!facts.length && row.meta) facts.push(["Output", row.meta]);

  const sharper = () => void sendMedia("upscale", file).then((r) => {
    if (r.ok) leave(onClose);
    else setSharpProblem(r.note);
  });

  return (
    <aside className="fg-view-panel">
      <header className="fg-view-head">
        <div>
          <h2 title={row.modelLabel}>{row.modelLabel}</h2>
          <p>{agoText(row.createdAt)}</p>
        </div>
        <IconButton label="Close" tone="bare" onClick={() => leave(onClose)}><X size={16} /></IconButton>
      </header>

      <div className="fg-view-parts fg-scrolls">
        {row.editOf && (
          <ChangedFrom before={original?.urls[0] ?? row.editOf.url} after={url} width={size?.width} height={size?.height} onOpen={original ? () => onOpen(original) : undefined} />
        )}
        <PromptPart row={row} />
        {picture && (
          <ChangePicture
            available={canChange}
            initialText={change?.words}
            fromOriginal={!!change?.from}
            onStart={(words) => leave(() => { onClose(); onStartChange({ row, words, size }); })}
          />
        )}
        <section className="fg-part">
          <h3 className="fg-caps">Details</h3>
          <dl className="fg-view-facts">
            <Fact name="Model">{row.modelLabel}</Fact>
            {facts.map(([name, value]) => <Fact key={name} name={name}>{value}</Fact>)}
            <Fact name="Created">{new Date(row.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</Fact>
          </dl>
        </section>
        {picture && <RemoveText key={row.id} url={url} />}
        {url && (
          <section className="fg-part">
            <h3 className="fg-caps">Send on</h3>
            <div className="fg-view-row">
              <Button look="small" data-testid="studio-upscale" title="Make a bigger, sharper copy" onClick={sharper}>Make it sharper</Button>
              <SendTo key={row.id} className={buttonClass("small")} item={file} />
            </div>
            {sharpProblem && <p className="fg-small-note" role="alert">{sharpProblem}</p>}
          </section>
        )}
        {loopFile && (
          <section className="fg-part" data-testid="studio-perfect-loop">
            <h3 className="fg-caps">Perfect loop</h3>
            <p className="fg-small-note">Join the first and last frames into a seamless loop. Repairs the seam on the local engine, then plays it three times so both joins are visible.</p>
            <PerfectLoop file={loopFile} kind="video" />
          </section>
        )}
      </div>

      <footer className="fg-view-foot">
        <Button look="main" className="fg-view-again" onClick={() => leave(() => { onClose(); onReuse(row); })}>
          <RotateCcw size={16} aria-hidden="true" />
          Recreate
        </Button>
        <SaveRow row={row} onDownload={onDownload}>
          <IconButton label="Delete run" danger onClick={() => leave(() => { onClose(); onDelete(row.id); })}><Trash2 size={16} /></IconButton>
          <IconButton label={row.favorite ? "Remove from favorites" : "Save to favorites"} aria-pressed={!!row.favorite} data-on={row.favorite || undefined} onClick={() => onFavorite(row.id)}>
            <Heart size={16} fill={row.favorite ? "currentColor" : "none"} />
          </IconButton>
        </SaveRow>
      </footer>
    </aside>
  );
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return <div><dt>{name}</dt><dd>{children}</dd></div>;
}

function PromptPart({ row }: { row: RunRow }) {
  const [copied, setCopied] = useState(0);
  const [saving, setSaving] = useState(false);
  const [said, setSaid] = useState<{ ok: boolean; message: string } | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(0), 1600);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(row.prompt);
      setCopied((n) => n + 1);
    } catch { /* then it does not say Copied */ }
  };
  const keep = async () => {
    if (saving) return;
    setSaving(true);
    setSaid(await savePromptFromRun(row));
    setSaving(false);
  };

  return (
    <section className="fg-part">
      <div className="fg-view-row">
        <h3 className="fg-caps">Prompt</h3>
        <Button look="small" onClick={() => void copy()}>
          {copied ? <Check size={14} className="fg-view-took" aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          {copied ? "Copied" : "Copy"}
        </Button>
        {!row.editOf && (
          <Button look="small" data-testid="studio-save-prompt" title="Keep this prompt, its model and its settings in your prompt library" aria-busy={saving} onClick={() => void keep()}>
            <BookmarkPlus size={14} aria-hidden="true" />
            Save prompt
          </Button>
        )}
      </div>
      <p className="fg-view-words">{row.prompt}</p>
      {said && <p className="fg-small-note" role={said.ok ? "status" : "alert"}>{said.message}</p>}
    </section>
  );
}

/** Download stays a link, so the right mouse button offers to save it too. When saving fails it opens the file instead. */
function SaveRow({ row, onDownload, children }: { row: RunRow; onDownload(row: RunRow): Promise<boolean>; children: ReactNode }) {
  const [state, setState] = useState<"ready" | "saving" | "saved" | "failed">("ready");
  const failed = state === "failed", saving = state === "saving", done = state === "saved";
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setState("ready"), 2500);
    return () => clearTimeout(timer);
  }, [done]);
  const press = async (event: MouseEvent) => {
    if (failed) return;
    event.preventDefault();
    if (saving) return;
    setState("saving");
    const saved = await onDownload(row).catch(() => false);
    setState(saved ? "saved" : "failed");
  };
  return (
    <>
      {failed && <p className="fg-view-unsaved" role="status">The file could not be saved from here. Press Open file and save it from there.</p>}
      <div className="fg-view-row">
        {row.urls[0] ? (
          <a
            href={row.urls[0]}
            className={buttonClass("plain", failed ? "fg-view-save fg-view-save--failed" : "fg-view-save")}
            title={failed ? "Opens the file in a new tab" : "Save it to your downloads"}
            aria-busy={saving}
            onClick={(event) => void press(event)}
            {...(failed ? { target: "_blank", rel: "noreferrer" } : { download: mediaFileName(row, 0) })}
          >
            {saving ? <Spinner size={16} /> : failed ? <ExternalLink size={16} aria-hidden="true" /> : done ? <Check size={16} aria-hidden="true" /> : <Download size={16} aria-hidden="true" />}
            {saving ? "Saving" : failed ? "Open file" : done ? "Saved to Downloads" : "Download"}
          </a>
        ) : <span className="fg-view-save" />}
        {children}
      </div>
    </>
  );
}

/** Where a result lies on this PC, once the app has found it. */
function useLocalFile(url: string | undefined): string | null {
  const [path, setPath] = useState<string | null>(null);
  useEffect(() => {
    if (!url) return;
    let gone = false;
    void cc().comfyLocalPath?.(url).then((found) => { if (!gone) setPath(found); }, () => {});
    return () => { gone = true; };
  }, [url]);
  return path;
}
