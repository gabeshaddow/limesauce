/* The prompt builder: click pictures, get a prompt. Made from "taste", a prompt site by the maker of LimeSauce. It writes words only and
   never starts anything. */
import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ExternalLink, Search, X } from "lucide-react";

import maker from "../../../../../config/maker.json" with { type: "json" };
import { itemsFor, keepDraft, openDraft, searchTaste, stepsFor, TASTE_STARTS, TASTE_STEPS, tasteItem, tastePrompt } from "../../core/taste";
import type { TasteItem, TastePicks, TasteStep } from "../../core/taste";
import type { MakeKind } from "../../core/kinds";
import { Button, IconButton } from "../controls";
import { useStageSize } from "../popover";
import "./taste.css";

const IDEA_HINT: Record<MakeKind, string> = { image: "A fox runs a night bakery", video: "A fox takes bread out of the oven" };

function TastePicture({ item }: { item: TasteItem }) {
  if (item.colors) return <span className="fg-ts-pic fg-ts-colors" aria-hidden="true">{item.colors.map((color, at) => <i key={at} style={{ background: `#${color}` }} />)}</span>;
  return (
    <span className="fg-ts-pic" data-strip={item.strip || undefined} data-square={item.step === "style" || undefined}>
      <img src={`./taste/${item.img}`} alt="" loading="lazy" decoding="async" draggable={false} />
    </span>
  );
}

export default function TastePicker({ kind, words, headings, startPicture, onUse, onClose }: {
  kind: MakeKind;
  /** What is in the prompt box now. */
  words: string;
  headings: boolean;
  startPicture: boolean;
  onUse(prompt: string): void;
  onClose(): void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [draft] = useState(() => openDraft(kind, words));
  const [idea, setIdea] = useState(draft.idea);
  const [picks, setPicks] = useState<TastePicks>(draft.picks);
  const steps = useMemo(() => stepsFor(kind, startPicture), [kind, startPicture]);
  const [step, setStep] = useState<TasteStep | "ready">(startPicture ? "move" : "ready");
  const [search, setSearch] = useState("");
  useStageSize(frame);
  // Closing the window in any way loses nothing. What "Use this prompt" saved is not written over.
  const used = useRef(false);
  useEffect(() => {
    if (!used.current) keepDraft(kind, { idea, picks, built: draft.built, builtIdea: draft.builtIdea }, words);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the words in the box do not change while this is open
  }, [idea, picks]);
  useEffect(() => frame.current?.focus({ preventScroll: true }), []);
  useEffect(() => { if (list.current) list.current.scrollTop = 0; }, [step, search]);

  const all = useMemo(() => itemsFor(kind, steps), [kind, steps]);
  const looking = search.trim();
  const shown = useMemo(() => (looking ? searchTaste(all, looking) : all.filter((item) => item.step === step)), [all, looking, step]);
  const groups = useMemo(() => {
    const by = new Map<string, TasteItem[]>();
    for (const item of shown) {
      const name = looking ? TASTE_STEPS[item.step].name : item.group;
      by.set(name, [...(by.get(name) ?? []), item]);
    }
    return [...by];
  }, [shown, looking]);

  const prompt = tastePrompt({ kind, idea, picks, headings, startPicture });
  const picked = steps.filter((name) => picks[name]);
  const flip = (item: TasteItem) => setPicks((now) => ({ ...now, [item.step]: now[item.step] === item.id ? undefined : item.id }));
  const drop = (name: TasteStep) => setPicks((now) => ({ ...now, [name]: undefined }));
  const use = () => {
    used.current = true;
    keepDraft(kind, { idea, picks, built: prompt, builtIdea: idea }, prompt);
    onUse(prompt);
  };
  const go = (next: TasteStep | "ready") => { setSearch(""); setStep(next); };

  return (
    <div ref={frame} tabIndex={-1} className="fg-popover fg-popover--stage fg-popover--taste" role="dialog" aria-label="Prompt builder">
      <div className="fg-ts-head">
        <div className="fg-ts-heading">
          <h3>Prompt builder</h3>
          <p>Click what you like. The prompt writes itself.</p>
        </div>
        <label className="fg-ts-search">
          <Search size={14} aria-hidden />
          <input value={search} placeholder={`Search ${all.length} looks`} aria-label="Search looks" onChange={(event) => setSearch(event.target.value)} />
        </label>
        <a className="fg-ts-site" href={maker.taste.url} target="_blank" rel="noopener noreferrer" title="The full builder on the web: many scenes, editing styles and animations">
          taste by {maker.taste.name} <ExternalLink size={12} aria-hidden />
        </a>
        <IconButton label="Close" tone="bare" onClick={onClose}><X size={16} /></IconButton>
      </div>

      <label className="fg-ts-idea">
        <span>Your idea</span>
        <input value={idea} placeholder={IDEA_HINT[kind]} onChange={(event) => setIdea(event.target.value)} data-taste-idea />
      </label>

      <div className="fg-ts-body">
        <nav className="fg-ts-steps fg-scrolls" aria-label="What to pick">
          {!startPicture && (
            <button type="button" aria-current={!looking && step === "ready" ? "true" : undefined} onClick={() => go("ready")}>
              <span>Ready looks</span>
            </button>
          )}
          {steps.map((name) => (
            <button key={name} type="button" data-taste-step={name} aria-current={!looking && step === name ? "true" : undefined} onClick={() => go(name)}>
              <span>{TASTE_STEPS[name].name}</span>
              {picks[name] && <small>{tasteItem(picks[name])?.title}</small>}
            </button>
          ))}
        </nav>

        <div ref={list} className="fg-ts-list fg-scrolls">
          {startPicture && <p className="fg-ts-note">Your start picture already sets the look and the light, so here you pick only how it moves.</p>}
          {!looking && step === "ready" ? (
            <>
              <h4>Start from a ready look, then change anything</h4>
              <div className="fg-ts-grid">
                {TASTE_STARTS.map((start) => (
                  <button key={start.name} type="button" className="fg-ts-tile" data-taste-start onClick={() => { setPicks(start.picks); go(steps[0]!); }}>
                    <TastePicture item={tasteItem(start.cover)!} />
                    <span className="fg-ts-name">{start.name}</span>
                    <span className="fg-ts-text">{start.line}</span>
                  </button>
                ))}
              </div>
            </>
          ) : (
            <>
              {!looking && <h4>{TASTE_STEPS[step as TasteStep].ask}</h4>}
              {looking && !shown.length && <p className="fg-ts-note" role="status">Nothing matches “{looking}”. Try one simple word, like night, zoom or paper.</p>}
              {groups.map(([name, items]) => (
                <section key={name} aria-label={name}>
                  {groups.length > 1 && <h5>{name}</h5>}
                  <div className="fg-ts-grid">
                    {items.map((item) => {
                      const on = picks[item.step] === item.id;
                      return (
                        <button key={item.id} type="button" className="fg-ts-tile" aria-pressed={on} data-taste-id={item.id} title={item.text} onClick={() => flip(item)}>
                          <TastePicture item={item} />
                          <span className="fg-ts-name">{item.title}</span>
                          {on && <span className="fg-ts-check"><Check size={14} aria-hidden /></span>}
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))}
            </>
          )}
        </div>
      </div>

      <div className="fg-ts-foot">
        {picked.length > 0 && (
          <div className="fg-ts-picked" role="group" aria-label="Your picks">
            {picked.map((name) => (
              <button key={name} type="button" title={`Take out ${tasteItem(picks[name])?.title}`} aria-label={`Take out ${TASTE_STEPS[name].name}: ${tasteItem(picks[name])?.title}`} onClick={() => drop(name)}>
                {tasteItem(picks[name])?.title} <X size={12} aria-hidden />
              </button>
            ))}
            <button type="button" className="fg-ts-clear" onClick={() => setPicks({})}>Clear all</button>
          </div>
        )}
        <div className="fg-ts-result">
          <p className="fg-ts-prompt fg-scrolls" tabIndex={0} aria-label="Your prompt" data-taste-prompt data-empty={!prompt || undefined}>{prompt || "Your prompt shows here."}</p>
          <Button look="main" disabled={!prompt} onClick={use} data-taste-use>Use this prompt</Button>
        </div>
      </div>
    </div>
  );
}
