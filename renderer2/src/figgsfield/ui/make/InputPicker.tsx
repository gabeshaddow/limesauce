/* The window that attaches files: what was picked from this PC before, and what was made here. A slot for one file takes it
   on the press. A slot for more only marks, and the button at the bottom applies. */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, Film, Image as Picture, Upload, X } from "lucide-react";
import { AssetPicker } from "../../../components/AssetPicker";
import { MediaThumb } from "../../../components/MediaThumb";
import { assetsApi, type Asset } from "../../../lib/assets";
import type { InputSlot, StudioModel } from "../../core/kinds";
import { SLOTS, slotWords } from "../../core/labels";
import type { RunRow } from "../../core/runRows";
import { Button, IconButton, Spinner, buttonClass } from "../controls";
import { Popover } from "../popover";
import { applyLabel, madeFiles, nextSlot } from "./inputRules";
import type { Attachments } from "./useAttachments";
import "./input-picker.css";

type Tab = "uploads" | "made";
const TABS: ReadonlyArray<{ id: Tab; name: string }> = [{ id: "uploads", name: "Uploads" }, { id: "made", name: "Generations" }];

export function InputPicker({ model, attachments, rows, slot, onSlot, onClose }: { model: StudioModel; attachments: Attachments; rows: readonly RunRow[]; slot: InputSlot; onSlot(slot: InputSlot): void; onClose(): void }) {
  const { items, slots, shelf, uploading, addFiles, addUrl, setSlot } = attachments;
  const { holds, accept } = SLOTS[slot];
  const room = attachments.room[slot] ?? 1;
  const attached = items.filter((item) => item.role === slot).map((item) => item.url);
  const files: Record<Tab, ReadonlyArray<{ url: string; name: string }>> = { uploads: shelf.filter((file) => file.kind === holds), made: madeFiles(rows, holds) };

  // Another slot starts over: its own files marked, and the tab that has something to show.
  const start = () => ({ slot, tab: (!files.uploads.length && files.made.length ? "made" : "uploads") as Tab, marked: attached });
  const [view, setView] = useState(start);
  const at = view.slot === slot ? view : start();
  if (at !== view) setView(at);
  const { tab } = at;
  const marked = room === 1 ? attached : at.marked;
  const full = marked.length >= room;

  const tabs = useRef<HTMLDivElement>(null);
  const system = useRef<HTMLInputElement>(null);
  const [lit, setLit] = useState("");
  const [trouble, setTrouble] = useState("");
  useEffect(() => tabs.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true }), []);

  const goOn = () => {
    const next = nextSlot(slot, model.roles, items);
    if (next) onSlot(next);
    else onClose();
  };
  /** Puts new files in: at once where the slot takes one, else as marks. */
  const take = (urls: string[]) => {
    if (!urls.length) return;
    if (room > 1) return setView((v) => (v.slot === slot ? { ...v, marked: [...v.marked, ...urls.filter((url) => !v.marked.includes(url))].slice(0, room) } : v));
    setSlot(slot, urls.slice(0, 1));
    goOn();
  };
  const press = (url: string) => {
    if (!marked.includes(url)) return take([url]);
    if (room === 1) setSlot(slot, []);
    else setView({ ...at, marked: marked.filter((one) => one !== url) });
  };
  const fromLibrary = async ([asset]: Asset[]) => {
    if (!asset) return;
    setTrouble("");
    const answer = await assetsApi.dataUrl(asset.id).catch(() => null);
    if (answer?.ok && answer.url) take([await addUrl(answer.url, asset.title, "image")]);
    else setTrouble(answer?.error || "That file could not be read.");
  };

  const label = applyLabel(slot, attached, marked);
  const apply = () => {
    if (label === "Done") return onClose();
    setSlot(slot, marked);
    if (marked.length) goOn();
    else onClose();
  };

  const onTabKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const next = TABS.find((one) => one.id !== tab)!.id;
    setView({ ...at, tab: next });
    tabs.current?.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
  };

  const uploadHint = full ? `No room for another ${slotWords(slot, 1)}. Take one out first.` : `Pick a ${slotWords(slot, 1)} from this PC`;
  const upload = (className: string) => (
    <button type="button" className={className} title={uploadHint} aria-label={uploadHint} aria-busy={uploading} disabled={full || uploading} onClick={() => system.current?.click()}>
      {uploading ? <Spinner /> : <Upload size={16} />}
      <span>Upload file</span>
    </button>
  );
  const library = (className: string) => holds === "image" && !full && <AssetPicker types={["image"]} label="From my files" title="Pick a still" className={className} onPick={(picked) => void fromLibrary(picked)} />;

  const shown = files[tab];
  return (
    <Popover label="Add input" width="wide" className="fg-inputs">
      <div className="fg-inputs-head">
        <div ref={tabs} role="tablist" aria-label="Where from" onKeyDown={onTabKey}>
          {TABS.map(({ id, name }) => (
            <button key={id} type="button" role="tab" id={`fg-inputs-${id}`} data-tab={id} aria-selected={tab === id} aria-controls="fg-inputs-files" tabIndex={tab === id ? 0 : -1} className="fg-inputs-tab" onClick={() => setView({ ...at, tab: id })}>
              {name} <small>{files[id].length}</small>
            </button>
          ))}
        </div>
        <IconButton label="Close" size={28} tone="bare" onClick={onClose}>
          <X size={14} />
        </IconButton>
      </div>

      {slots.length > 1 && (
        <div className="fg-inputs-slots" role="group" aria-label="Input slot">
          {slots.map((one) => (
            <button key={one} type="button" className="fg-inputs-slot" aria-pressed={one === slot} onClick={() => onSlot(one)}>
              {SLOTS[one].name}
              <small>
                {one === slot ? marked.length : items.filter((item) => item.role === one).length}/{attachments.room[one]}
              </small>
            </button>
          ))}
        </div>
      )}

      <input ref={system} type="file" hidden accept={accept} onChange={(e) => {
        const picked = [...(e.target.files ?? [])];
        e.target.value = "";
        if (picked.length) void addFiles(picked, slot).then(take);
      }} />

      <div id="fg-inputs-files" role="tabpanel" aria-labelledby={`fg-inputs-${tab}`} className="fg-inputs-body fg-scrolls">
        {trouble && <p className="fg-inputs-trouble" role="alert">{trouble}</p>}
        {shown.length === 0 ? (
          <Empty
            icon={tab === "uploads" ? <Upload size={16} /> : holds === "video" ? <Film size={16} /> : <Picture size={16} />}
            title={tab === "uploads" ? "No files here yet" : `No finished ${holds === "video" ? "videos" : "pictures"} yet`}
            text={tab === "uploads" ? "Files you pick from this PC are kept here for next time." : `Every ${holds === "video" ? "video" : "picture"} you make shows up here, ready to use again.`}
          >
            {tab === "uploads" && (
              <div className="fg-inputs-actions">
                {upload(buttonClass("plain"))}
                {library(buttonClass("plain"))}
              </div>
            )}
          </Empty>
        ) : (
          <div className="fg-inputs-grid">
            {tab === "uploads" && upload("fg-inputs-add")}
            {tab === "uploads" && library("fg-inputs-add")}
            {shown.map(({ url, name }) => {
              const on = marked.includes(url);
              return (
                <button key={url} type="button" className="fg-inputs-file" aria-pressed={on} aria-label={name} title={name} disabled={room > 1 && full && !on} onClick={() => press(url)} onFocus={() => setLit(url)} onBlur={() => setLit("")}>
                  <MediaThumb file={url} kind={holds} alt="" width={160} label={false} playing={lit === url} className="fg-inputs-thumb" />
                  {holds === "video" && <span className="fg-inputs-film"><Film size={12} /></span>}
                  {on && <span className="fg-inputs-check"><Check size={12} /></span>}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="fg-inputs-foot">
        <span role="status">
          {marked.length} of {room} {slotWords(slot, room)}
        </span>
        <Button look="main" data-quiet={label === "Done" || undefined} onClick={apply}>
          {label}
        </Button>
      </div>
    </Popover>
  );
}

function Empty({ icon, title, text, children }: { icon: ReactNode; title: string; text: string; children?: ReactNode }) {
  return (
    <div className="fg-inputs-empty">
      <span className="fg-inputs-empty-icon">{icon}</span>
      <strong>{title}</strong>
      <p>{text}</p>
      {children}
    </div>
  );
}
