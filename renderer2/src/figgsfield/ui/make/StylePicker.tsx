/* The style window. A style is a small add-on file that changes the look of a picture model. The first
   tile takes the style off, the next ones fit the model in use, and "Get more styles" opens the app's
   one Civitai browser already set to that model. Styles for the visitor's other models come last, and
   each says which model it would switch to. */
import { useEffect, useRef, useState } from "react";

import { useDials } from "../../core/choices";
import type { StudioModel } from "../../core/kinds";
import { useModelList } from "../../core/models";
import { matchesQuery } from "../../../lib/modelCards";
import { OPEN_PAGE_EVENT } from "../../../lib/kits";
import { civitaiStylesUrl, getStylesRoute, splitStyles, styleBaseFile } from "../../../lib/studioStyles";

import { Check, ExternalLink, Palette, Plus, Search, X } from "lucide-react";
import { IconButton, buttonClass } from "../controls";
import { ModelExplainer } from "./ModelExplainer";
import { ModelPreview, PictureCredit } from "./ModelPreview";
import { useModelCards, type PickerCard } from "./modelCards";
import { useStageSize } from "../popover";
import { ExplicitWarning } from "../../../components/ExplicitWarning";
import { ModelInbox } from "../../../components/ModelInbox";
import "./pickers.css";

/** A search box is only worth its room once the tiles no longer fit on one look. */
const SEARCH_FROM = 9;

const modelByFile = (list: readonly StudioModel[], file: string | null) => (file ? list.find((m) => m.surface === "image" && !m.isLora && m.file === file) : undefined);

export function StylePicker({
  style,
  base,
  onPick,
  onClose,
}: {
  /* The style that is on, or null. */
  style: StudioModel | null;
  /* The picture model in use. */
  base: StudioModel;
  /* The style (null = none) and the model it will run on. */
  onPick: (style: StudioModel | null, on: StudioModel | undefined) => void;
  onClose(): void;
}) {
  const popRef = useRef<HTMLDivElement>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [search, setSearch] = useState<string>("");
  const saved = useDials((state) => state.byModel);
  useStageSize(popRef);
  useEffect(() => popRef.current?.focus({ preventScroll: true }), []);

  const list = useModelList((state) => state.list);
  const { fits, others } = splitStyles([...list], base.file);
  const all = [...fits, ...others];
  const cards = useModelCards(all);
  const found = cards.filter((c) => matchesQuery(c, search.trim()));
  const mine = found.filter((c) => fits.includes(c.model));
  const rest = found.filter((c) => !fits.includes(c.model));
  const more = () => {
    window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: getStylesRoute(base.base) }));
    onClose();
  };

  const tile = (card: PickerCard, on: StudioModel | undefined, other: boolean) => (
    <button type="button" key={card.id}
      className="fg-mp-tile"
      aria-current={style?.id === card.id || undefined}
      data-style-id={card.id}
      onMouseEnter={() => setPreviewId(card.id)}
      onMouseLeave={() => setPreviewId(null)}
      onFocus={() => setPreviewId(card.id)}
      onBlur={() => setPreviewId(null)}
      onClick={() => onPick(card.model, on)}
    >
      <ModelPreview card={card} active={previewId === card.id} />
      <span className="fg-mp-tile-text">
        <span className="fg-sp-name">
          <span className="fg-mp-title">{card.title}</span>
          {style?.id === card.id && (
            <span className="fg-mp-check" aria-label="On">
              <Check size={14} />
            </span>
          )}
        </span>
        <span className={other ? "fg-sp-uses" : "fg-mp-desc"} data-style-runs-on>
          {other ? `Switches to ${on?.label ?? "another model"}` : `Runs on ${on?.label ?? base.label}`}
        </span>
        {card.age?.dateOf === "this" && <span className="fg-age-line">{card.age.line}</span>}
        {card.model.preset?.promptPrefix && <span className="fg-mp-trig">Adds: {card.model.preset.promptPrefix}</span>}
        <PictureCredit card={card} />
      </span>
    </button>
  );

  return (
    <div ref={popRef} tabIndex={-1} className="fg-popover fg-popover--stage fg-popover--styles" role="dialog" aria-label="Styles">
      <div className="fg-sp-head">
        <div className="fg-sp-heading">
          <h3>Styles</h3>
          <p>
            For your model <strong>{base.label}</strong>
          </p>
        </div>
        {all.length >= SEARCH_FROM && (
          <label className="fg-sp-search">
            <Search size={14} />
            <input value={search} placeholder="Search your styles" aria-label="Search your styles" onChange={(event) => setSearch(event.target.value)} />
          </label>
        )}
        <a className={buttonClass("plain")} href={civitaiStylesUrl(base.base)} target="_blank" rel="noopener noreferrer" data-open-civitai>
          Open Civitai <ExternalLink size={12} />
        </a>
        {all.length > 0 && (
          <button type="button" className={buttonClass("main", "fg-sp-get")} onClick={more} data-get-styles>
            <Plus size={14} /> Get more styles
          </button>
        )}
        <IconButton label="Close" tone="bare" onClick={onClose}>
          <X size={16} />
        </IconButton>
      </div>

      <ModelExplainer kind="image" />
      <ModelInbox className="mx-3 mt-3 max-h-40 shrink-0 overflow-y-auto" />
      {all.length > 0 && <ExplicitWarning className="mx-4 mt-3" />}
      <div className="fg-sp-body fg-scrolls">
        {all.length === 0 ? (
          <div className="fg-sp-empty" data-no-styles>
            <span className="fg-sp-empty-ic">
              <Palette size={24} />
            </span>
            <h4>No styles yet</h4>
            <p>
              A style changes the look of your pictures, like ink, clay or old film. It is a small file that sits on top of your model. Styles are free on
              Civitai.
            </p>
            <button type="button" className={buttonClass("main", "fg-sp-get")} onClick={more} data-get-styles>
              <Plus size={14} /> Get more styles
            </button>
          </div>
        ) : (
          <>
            <div className="fg-mp-grid">
              {!search.trim() && (
                <button type="button"
                  className="fg-mp-tile fg-sp-plain"
                  aria-current={!style || undefined}
                  data-style-none
                  onClick={() => onPick(null, base)}
                >
                  <span className="fg-sp-plain-ic">
                    <X size={24} />
                  </span>
                  <span className="fg-mp-tile-text">
                    <span className="fg-sp-name">
                      <span className="fg-mp-title">No style</span>
                      {!style && (
                        <span className="fg-mp-check" aria-label="On">
                          <Check size={14} />
                        </span>
                      )}
                    </span>
                    <span className="fg-mp-desc">Just {base.label}</span>
                  </span>
                </button>
              )}
              {mine.map((card) => tile(card, base, false))}
              <button type="button" className="fg-mp-tile fg-sp-more" onClick={more} data-get-styles-tile>
                <span className="fg-sp-plain-ic">
                  <Plus size={24} />
                </span>
                <span className="fg-mp-tile-text">
                  <span className="fg-mp-title">Get more styles</span>
                  <span className="fg-mp-desc">Free ones from Civitai that work with {base.label}</span>
                </span>
              </button>
            </div>
            {search.trim() !== "" && found.length === 0 && <p className="fg-sp-none">None of your styles match “{search.trim()}”.</p>}
            {rest.length > 0 && (
              <section aria-label="Styles for your other models">
                <h4 className="fg-sp-sub">For your other models</h4>
                <div className="fg-mp-grid">
                  {rest.map((card) => tile(card, modelByFile(list, styleBaseFile(card.model, saved[card.id])), true))}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
