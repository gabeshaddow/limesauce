/* The model window: search on top, every model of this kind as a tile, and on the right what the one you point at does. */
import { useEffect, useRef, useState } from "react";
import { Check, Palette, Search, X } from "lucide-react";
import { ExplicitWarning } from "../../../components/ExplicitWarning";
import { ModelInbox } from "../../../components/ModelInbox";
import { bestFirst } from "../../../lib/modelAge";
import { groupBlocks, matchesQuery, previewCredit, runsOnLine, type ModelCard } from "../../../lib/modelCards";
import { modelProvenance } from "../../../lib/modelPresentation";
import type { MakeKind, StudioModel } from "../../core/kinds";
import { useModelList } from "../../core/models";
import { Button, IconButton, buttonClass } from "../controls";
import { useStageSize } from "../popover";
import { AgeRows, ModelExplainer, RatingNote, TileAge } from "./ModelExplainer";
import { ModelPreview, PictureCredit } from "./ModelPreview";
import { useModelCards, type PickerCard } from "./modelCards";
import "./pickers.css";

const KIND_WORD: Record<MakeKind, string> = { image: "image", video: "video" };

export function ModelPicker({ kind, selectedId, onPick, onClose, onStyles }: {
  kind: MakeKind;
  selectedId: string;
  onPick(model: StudioModel): void;
  onClose(): void;
  /** Pictures only: opens the style window. */
  onStyles?(): void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState("");
  const [focusId, setFocusId] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  useStageSize(frame);

  // Picture styles have a window of their own; a video add-on is picked here.
  const list = useModelList((s) => s.list);
  const cards = useModelCards(list.filter((m) => m.surface === kind && !(kind === "image" && m.isLora)));
  const words = search.trim();
  const found = words ? cards.filter((c) => matchesQuery(c, words)) : cards;
  const byId = (id: string | null) => cards.find((c) => c.id === id);
  const detail = byId(focusId) ?? byId(selectedId) ?? cards[0];

  // Another search, another list: it starts at its top.
  useEffect(() => { column.current?.scrollTo(0, 0); }, [words]);
  const showAll = () => { setSearch(""); field.current?.focus(); };

  return (
    <div ref={frame} role="dialog" aria-label="Models" className="fg-popover fg-popover--stage fg-popover--models">
      <div className="fg-mp-head">
        <label>
          <Search size={16} aria-hidden />
          <input ref={field} autoFocus aria-label="Search models" placeholder="Search by name, use or special word" value={search} onChange={({ target }) => setSearch(target.value)} />
        </label>
        <IconButton label="Close" size={28} tone="bare" onClick={onClose}><X size={14} /></IconButton>
      </div>
      <ModelExplainer kind={kind} />
      <ModelInbox className="mx-3 mt-3 max-h-40 shrink-0 overflow-y-auto" />
      <ExplicitWarning className="m-3" />
      <div className="fg-mp-body">
        <div ref={column} className="fg-mp-list fg-scrolls">
          <p className="fg-mp-count" role="status">{words && found.length > 0 && `${found.length} found`}</p>
          {found.length > 0 ? (
            <>
              <RatingNote />
              <ModelBlocks
                blocks={groupBlocks(bestFirst(found))}
                split={cards.some((c) => c.addOn)}
                selectedId={selectedId}
                previewId={previewId}
                setFocusId={setFocusId}
                setPreviewId={setPreviewId}
                onPick={onPick}
              />
            </>
          ) : words ? (
            <div className="fg-mp-none">
              <p>None of your {KIND_WORD[kind]} models fits “{words}”.</p>
              <Button onClick={showAll}>Show all {cards.length}</Button>
            </div>
          ) : null}
          {onStyles && (
            <button type="button" className="fg-mp-more" onClick={onStyles} data-open-styles>
              <Palette size={16} />
              <span>Want another look? Styles go on top of a model.</span>
              <strong>Open styles</strong>
            </button>
          )}
        </div>
        {detail && found.length > 0 && <About detail={detail} previewId={previewId} selectedId={selectedId} onPick={onPick} />}
      </div>
    </div>
  );
}

function Inputs({ card, compact }: { card: ModelCard; compact?: boolean }) {
  /* Tiles show what you must give; the optional extras collapse into one chip
     and are spelled out in the detail panel. */
  const shown = compact ? card.inputs.filter((i) => i.required) : card.inputs;
  const extra = compact ? card.inputs.length - shown.length : 0;
  return (
    <span className="fg-mp-inputs">
      {shown.map((i) => (
        <span key={i.name} className={`fg-mp-chip${i.required ? "" : " fg-mp-chip--opt"}`}>
          {i.name}
          {i.required ? "" : " (optional)"}
        </span>
      ))}
      {extra > 0 && <span className="fg-mp-chip fg-mp-chip--opt">+{extra} optional</span>}
    </span>
  );
}

interface BlocksProps {
  blocks: ReturnType<typeof groupBlocks<PickerCard>>;
  split: boolean;
  selectedId: string;
  previewId: string | null;
  setFocusId(id: string): void;
  setPreviewId(id: string | null): void;
  onPick(model: StudioModel): void;
}

/* The tiles. `split` is true when the list holds an add-on (videos only). */
function ModelBlocks({ blocks, split, selectedId, previewId, setFocusId, setPreviewId, onPick }: BlocksProps) {
  return (
    <>
      {blocks.map((block) => (
        <div key={block.addOns ? "add-ons" : "models"} className="fg-mp-block" data-block={block.addOns ? "add-ons" : "models"}>
          {split && (
            <div className="fg-mp-block-head">
              <h3>
                {block.addOns ? "Add-ons" : "Models"} <span>{block.count}</span>
              </h3>
              <p>
                {block.addOns
                  ? "An add-on changes how the video looks or moves. It runs on top of a model, and that model is picked for you."
                  : "Each one makes the whole video. No add-on needed."}
              </p>
            </div>
          )}
          {block.groups.map((group) => (
            <section key={group.section} className="fg-mp-section" aria-label={split ? `${block.addOns ? "Add-ons" : "Models"}: ${group.section}` : group.section}>
              <h4 className="fg-mp-section-title">
                {group.section} <span>{group.cards.length}</span>
              </h4>
              <div className="fg-mp-grid">
                {group.cards.map((card) => {
                  const selected = card.id === selectedId;
                  return (
                    <button type="button" key={card.id}
                      className="fg-mp-tile"
                      data-model-id={card.id}
                      aria-current={selected ? "true" : undefined}
                      onMouseEnter={() => { setFocusId(card.id); setPreviewId(card.id); }}
                      onMouseLeave={() => setPreviewId(null)}
                      onFocus={() => { setFocusId(card.id); setPreviewId(card.id); }}
                      onBlur={() => setPreviewId(null)}
                      onClick={() => onPick(card.model)}
                    >
                      <ModelPreview card={card} active={previewId === card.id} />
                      <span className="fg-mp-tile-text">
                        <span className="fg-mp-tile-top">
                          <span className="fg-mp-badge">{card.badge}</span>
                          {selected && (
                            <span className="fg-mp-check" aria-label="Selected">
                              <Check size={14} />
                            </span>
                          )}
                        </span>
                        <span className="fg-mp-title">{card.title}</span>
                        {card.runsOn && (
                          <span className="fg-sp-uses" data-runs-on={card.runsOn.family}>
                            {runsOnLine(card.runsOn, card.addOn)}
                          </span>
                        )}
                        <TileAge age={card.age} />
                        <span className="fg-mp-desc">{card.description}</span>
                        <PictureCredit card={card} />
                        <Inputs card={card} compact />
                        {card.triggers.length > 0 && (
                          <span className="fg-mp-trig">Special words: {card.triggers.slice(0, 2).join(", ")}</span>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      ))}
    </>
  );
}

/* The panel on the right: everything about the tile that is pointed at, else about the model in use. */
function About({ detail, previewId, selectedId, onPick }: { detail: PickerCard; previewId: string | null; selectedId: string; onPick(model: StudioModel): void }) {
  const credit = previewCredit(detail);
  const provenance = modelProvenance({ previewProvenance: detail.previewProvenance, previewMedia: detail.previewMedia, previewSource: detail.previewStatus });
  return (
    <aside className="fg-mp-detail fg-scrolls" aria-label={`About ${detail.title}`}>
      <ModelPreview key={detail.id} card={detail} active={previewId === detail.id} big />
      {credit && (
        <p className="fg-mp-src" data-preview-from={credit.from}>
          <strong>{credit.line}</strong>
          <span>{credit.label}</span>
          {credit.url && <a href={credit.url} target="_blank" rel="noopener noreferrer">Open the source page</a>}
        </p>
      )}
      <div className="fg-mp-detail-head">
        <span className="fg-mp-badge">{detail.badge}</span>
        <span className="fg-mp-section-tag">{detail.section}</span>
      </div>
      <h4 className="fg-mp-detail-title">{detail.title}</h4>
      <dl className="fg-mp-dl">
        <AgeRows age={detail.age} />
        {detail.runsOn && (
          <>
            <dt>Runs on</dt>
            <dd>
              {detail.runsOn.notLoaded
                ? `${detail.runsOn.label}. The app does not use this ${detail.addOn ? "add-on" : "file"} yet, so you get what ${detail.runsOn.label} makes.`
                : `${detail.runsOn.label}. The app picks it for you.`}
            </dd>
          </>
        )}
        <dt>Good for</dt>
        <dd>{detail.goodFor}</dd>
        <dt>You give</dt>
        <dd>{detail.give}</dd>
        <dt>You get</dt>
        <dd>{detail.get}</dd>
        {detail.triggers.length > 0 && (
          <>
            <dt>Special words</dt>
            <dd>{detail.triggers.join(", ")}. Put them in your prompt so it works. Their technical name is trigger words.</dd>
          </>
        )}
        {detail.tips.length > 0 && (
          <>
            <dt>Tips</dt>
            <dd>
              <ul>
                {detail.tips.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            </dd>
          </>
        )}
        <dt>Technical name</dt>
        <dd>
          {detail.technical}, {detail.name}
        </dd>
      </dl>
      {detail.previewProvenance && <p className="fg-mp-note">Creator: {provenance.creator} · Uploader: {provenance.uploader}</p>}
      <details className="fg-mp-note" data-model-provenance={detail.previewProvenance?.schemaVersion || 'missing'}>
        <summary>{provenance.verification} · {provenance.cache}</summary>
        <dl className="fg-mp-dl">
          <dt>Model creator</dt><dd>{provenance.creator}</dd>
          <dt>Media uploader</dt><dd>{provenance.uploader}</dd>
          <dt>Identity</dt><dd>{provenance.identity}</dd>
          <dt>Rating</dt><dd>{provenance.rating}</dd>
          <dt>Fetched</dt><dd>{provenance.checked}</dd>
        </dl>
      </details>
      <button type="button" className={buttonClass("plain", "fg-mp-use")} onClick={() => onPick(detail.model)}>
        {detail.id === selectedId ? "Selected · Use this" : "Use this"}
      </button>
    </aside>
  );
}
