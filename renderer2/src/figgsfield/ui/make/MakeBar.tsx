/* The prompt bar: attached files, the words, the settings and Generate, and every window that opens over them. */
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { BookOpen, ChevronDown, Palette, Plus, Repeat, RotateCcw, Sparkles, TriangleAlert, WandSparkles, X } from "lucide-react";
import { cc } from "../../../lib/api";
import { applyTrigger, changedLook, LOOK_KEYS, styleConflict } from "../../../lib/modelPresets";
import { unpinLook } from "../../../lib/remix";
import { addWord, moreWords } from "../../../lib/studioStyles";
import { framesHint, pictureNote, startPictureNote } from "../../core/attach";
import { useDials, usePick, usePictureWords, useVideoWords, wordsOf } from "../../core/choices";
import { dialName, dialValues, EXPERT_DIALS } from "../../core/dials";
import type { DialValues, InputSlot, StudioModel } from "../../core/kinds";
import { mainSlot, PROMPT_HINT } from "../../core/labels";
import type { RunRow } from "../../core/runRows";
import { IconButton, Spinner, Tip } from "../controls";
import { DialPanel, DialPill } from "../DialPill";
import { ModelMark } from "../ModelMark";
import { usePopover } from "../popover";
import { AttachedRow } from "./AttachedRow";
import { InputPicker } from "./InputPicker";
import { ModelPicker } from "./ModelPicker";
import { RenderBar } from "./RenderBar";
import { ResultCount } from "./ResultCount";
import { StylePicker } from "./StylePicker";
import { useAttachments } from "./useAttachments";
import { useStyle } from "./useStyle";
import "./make-bar.css";

/** Its list of looks is loaded the first time it opens. */
const TastePicker = lazy(() => import("./TastePicker"));

const MOD = /mac/i.test(navigator.platform) ? "⌘" : "Ctrl";
const LOOP_TITLE = "Seamless loop: the final frame returns to the first, so the clip plays on repeat with no visible seam";
const AI_OFF = "The local prompt AI is not running, start it and try again.";
const ADVANCED = "ohf.advanced";

/** Whether the expert settings are open, kept between launches where the browser allows it. */
function useAdvanced(): [boolean, () => void] {
  const [open, setOpen] = useState(() => {
    try { return localStorage.getItem(ADVANCED) === "1"; } catch { return false; }
  });
  return [open, () => {
    try { localStorage.setItem(ADVANCED, open ? "0" : "1"); } catch { /* only not remembered */ }
    setOpen(!open);
  }];
}

const Note = ({ warn, children, ...rest }: { warn?: boolean; children: ReactNode } & Record<`data-${string}`, boolean>) => (
  <p className={warn ? "fg-note fg-note--warn" : "fg-note"} {...rest}>{children}</p>
);

export function MakeBar({ model, rows, busy, busyIds, problem, onProblem, onGenerate, onPrompts, focusPrompt, stepBack, above, instead }: {
  model: StudioModel;
  /** Rows the input picker offers under Generations. */
  rows: readonly RunRow[];
  busy: boolean;
  busyIds: readonly string[];
  problem: string;
  onProblem(sentence: string): void;
  onGenerate(): void;
  onPrompts(): void;
  /** Goes up by one when the words should get the focus, caret at the end. */
  focusPrompt: number;
  /** Tiles are being picked: the bar steps back and is inert. */
  stepBack: boolean;
  /** On top of everything in the column. */
  above?: ReactNode;
  /** In the same place as the card, lined up at the bottom. */
  instead?: ReactNode;
}) {
  const kind = model.surface;
  const dock = useRef<HTMLDivElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const modelButton = useRef<HTMLButtonElement>(null);
  const styleButton = useRef<HTMLButtonElement>(null);
  const tasteButton = useRef<HTMLButtonElement>(null);
  const pop = usePopover(column, card);

  // ---- what the page is set to
  const pictureWords = usePictureWords((s) => s.text);
  const videoWords = useVideoWords((s) => s.text);
  const words = kind === "image" ? pictureWords : videoWords;
  const write = wordsOf(kind).getState().write;
  const results = usePick((s) => s.batch);
  const loop = usePick((s) => s.seamlessLoop);
  const saved = useDials((s) => s.byModel[model.id]);
  const files = useAttachments(model);
  const look = useStyle(model);
  const { style, base } = look;
  const has = (slot: InputSlot) => files.items.some((item) => item.role === slot);

  // ---- settings
  const [advanced, flipAdvanced] = useAdvanced();
  const values = dialValues({ ...model, settings: look.dials }, saved);
  // With a style on, the model button already names the model under it.
  const allNames = Object.keys(look.dials).filter((name) => !(style && name === "baseModel"));
  const expertNames = allNames.filter((name) => EXPERT_DIALS.has(name));
  const dialNames = advanced ? allNames : allNames.filter((name) => !EXPERT_DIALS.has(name));
  const changed = changedLook(look.dials, values);
  const turn = (name: string, value: unknown) => {
    useDials.getState().keep(model.id, { [name]: value });
    if ((LOOK_KEYS as readonly string[]).includes(name)) unpinLook(model.id, [name]);
  };
  const bestSettings = () => {
    useDials.getState().forget(model.id, LOOK_KEYS);
    unpinLook(model.id, LOOK_KEYS);
    // On a fast model a style does best with that model's few steps, which are not the style's own start values.
    const own: DialValues = {};
    for (const key of LOOK_KEYS) {
      const best = look.dials[key]?.default;
      if (best !== undefined && best !== model.settings[key]?.default) own[key] = best;
    }
    if (Object.keys(own).length) useDials.getState().keep(model.id, own);
  };

  // ---- Generate
  const missing = !words.trim() ? "Write a prompt first" : startPictureNote(model.needsPicture, has) ? "Add a start picture first" : "";
  const generate = () => {
    if (missing) return;
    pop.close();
    onGenerate();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || e.nativeEvent.isComposing) return;
    e.preventDefault();
    generate();
  };

  // ---- a fuller prompt from the local AI
  const [filling, setFilling] = useState(false);
  const fillOut = async () => {
    pop.close();
    onProblem("");
    setFilling(true);
    try {
      const answer = await cc().studioMaximizePrompt?.(words, kind);
      // Words that were changed in the meantime are not written over.
      if (answer?.ok && answer.text) { if (wordsOf(kind).getState().text === words) write(answer.text); }
      else onProblem(answer?.error || AI_OFF);
    } catch (e) {
      onProblem((e instanceof Error && e.message) || AI_OFF);
    } finally {
      setFilling(false);
    }
  };

  // ---- windows: closing one from inside gives the focus back to its button
  const [slot, setSlot] = useState<InputSlot>("reference");
  const back = useRef<HTMLButtonElement | null>(null);
  const leave = (button: HTMLButtonElement | null) => {
    back.current = button;
    pop.close();
  };
  useEffect(() => {
    if (pop.open || !back.current) return;
    (back.current.disabled ? field : back).current?.focus({ preventScroll: true });
    back.current = null;
  }, [pop.open]);
  const { close } = pop;
  useEffect(() => {
    if (stepBack) close();
  }, [stepBack, close]);

  useEffect(() => {
    if (files.problem) onProblem(files.problem);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one sentence, told once
  }, [files.problem]);

  useEffect(() => {
    const box = field.current;
    if (!focusPrompt || !box) return;
    box.focus({ preventScroll: true });
    box.setSelectionRange(box.value.length, box.value.length);
  }, [focusPrompt]);

  /* The grid and the draft card keep clear of the bar by this number. */
  useLayoutEffect(() => {
    const box = dock.current, page = box?.parentElement;
    if (!box || !page) return;
    const watch = new ResizeObserver(() => page.style.setProperty("--fg-dock", `${box.offsetHeight}px`));
    watch.observe(box);
    page.style.setProperty("--fg-dock", `${box.offsetHeight}px`);
    return () => {
      watch.disconnect();
      page.style.removeProperty("--fg-dock");
    };
  }, []);

  // ---- notes under the words
  const prefix = model.preset?.promptPrefix ?? "";
  const dual = pictureNote(files.items, files.slots);
  const frames = startPictureNote(model.needsPicture, has) ?? framesHint(files.items, files.slots, loop);
  const conflict = styleConflict(words, model.preset?.style, { triggers: model.preset?.triggerWords });
  const needsWords = !!prefix && !!words.trim() && !words.toLowerCase().includes(prefix.toLowerCase());
  const more = style ? moreWords(model.preset, words) : [];

  const full = files.slots.every((s) => files.items.filter((item) => item.role === s).length >= (files.room[s] ?? 0));
  const addLabel = files.uploading ? "Uploading" : files.items.length ? "Change the inputs" : "Add an input";
  const openDial = pop.open?.startsWith("dial:") ? pop.open.slice(5) : null;
  const dial = openDial ? look.dials[openDial] : undefined;
  const styleTitle = style ? `${style.label}, on ${base.label}` : "Pick a style, or get more";

  return (
    <div ref={dock} className="fg-dock">
      <div ref={column} className="fg-dock-column">
        {above}
        {busy && <RenderBar ids={busyIds} />}
        {problem && (
          <div className="fg-strip" role="alert">
            <TriangleAlert size={16} aria-hidden />
            <p>{problem}</p>
            <IconButton label="Dismiss error" size={24} tone="bare" onClick={() => onProblem("")}>
              <X size={14} />
            </IconButton>
          </div>
        )}

        <div className="fg-swap">
          <div ref={card} className="fg-card" data-back={stepBack || undefined} {...(stepBack ? { inert: "" } : {})}>
            <AttachedRow items={files.items} onRemove={files.remove} />

            <div className="fg-words">
              {files.slots.length > 0 && (
                <Tip text={addLabel}>
                  <button
                    ref={addButton}
                    type="button"
                    className="fg-square"
                    aria-label={addLabel}
                    aria-haspopup="dialog"
                    aria-expanded={pop.open === "input"}
                    disabled={full}
                    onClick={(e) => {
                      setSlot(mainSlot(model));
                      pop.toggle("input", e.currentTarget);
                    }}
                  >
                    {files.uploading ? <Spinner /> : <Plus size={16} />}
                  </button>
                </Tip>
              )}
              <Tip text={filling ? "Writing a fuller prompt" : "Let the local AI write a fuller prompt"}>
                <button type="button" className="fg-square" aria-label="Maximize prompt" aria-busy={filling} disabled={filling || !words.trim()} onClick={fillOut}>
                  {filling ? <Spinner /> : <Sparkles size={16} />}
                </button>
              </Tip>
              <button type="button" className="fg-square fg-prompts" aria-label="Prompts" title="Your saved prompts, and starters" data-studio-prompts onClick={() => { pop.close(); onPrompts(); }}>
                <BookOpen size={16} />
                <span>Prompts</span>
              </button>
              <button
                ref={tasteButton}
                type="button"
                className="fg-square fg-prompts"
                aria-label="Build a prompt"
                title="Build a prompt by clicking pictures"
                aria-haspopup="dialog"
                aria-expanded={pop.open === "taste"}
                data-taste-open
                onClick={(e) => pop.toggle("taste", e.currentTarget)}
              >
                <WandSparkles size={16} />
                <span>Build</span>
              </button>
              <textarea ref={field} rows={1} aria-label="Prompt" placeholder={PROMPT_HINT[kind]} value={words} onChange={(e) => write(e.target.value)} onFocus={pop.close} onKeyDown={onKeyDown} />
            </div>

            {dual && <Note warn data-picture-note>{dual}</Note>}
            {frames && <Note data-frames-note>{frames}</Note>}
            {conflict && <Note warn>{conflict.message}</Note>}
            {needsWords && (
              <Note>
                {style ? "This style works best with its own words in the prompt." : "This model's trigger words are not in the prompt."}
                <button type="button" className="fg-note-act" onClick={() => { pop.close(); write(applyTrigger(words, "", prefix)); }}>Add "{prefix}"</button>
              </Note>
            )}
            {more.length > 0 && (
              <Note data-style-words>
                More words for this style:
                {more.map((word) => (
                  <button key={word} type="button" className="fg-note-act" onClick={() => { pop.close(); write(addWord(words, prefix, word)); }}>{word}</button>
                ))}
              </Note>
            )}
            {look.note && <Note data-style-note>{look.note}</Note>}

            <div className="fg-foot">
              <div className="fg-controls">
                <Tip text="Change model">
                  <button ref={modelButton} type="button" className="fg-pill fg-model-button" aria-haspopup="dialog" aria-expanded={pop.open === "model"} onClick={(e) => pop.toggle("model", e.currentTarget)}>
                    <ModelMark model={base} />
                    <span>{base.label}</span>
                    <ChevronDown size={16} aria-hidden />
                  </button>
                </Tip>
                {kind === "image" && (
                  <span className="fg-style-pair" data-on={!!style}>
                    <button
                      ref={styleButton}
                      type="button"
                      className="fg-pill fg-style-button"
                      data-style-button
                      aria-label={style ? `Style: ${style.label}` : "Style"}
                      title={styleTitle}
                      aria-haspopup="dialog"
                      aria-expanded={pop.open === "style"}
                      onClick={(e) => pop.toggle("style", e.currentTarget)}
                    >
                      <Palette size={16} aria-hidden />
                      <span>{style ? style.label : "Style"}</span>
                      <ChevronDown size={16} aria-hidden />
                    </button>
                    {style && (
                      <button type="button" className="fg-pill fg-style-off" data-style-off aria-label="Take the style off" title="Take the style off" onClick={() => { look.pick(null, base); pop.close(); styleButton.current?.focus(); }}>
                        <X size={14} />
                      </button>
                    )}
                  </span>
                )}
                {dialNames.map((name) => (
                  <Tip key={name} text={dialName(name)}>
                    <DialPill name={name} dial={look.dials[name]!} value={values[name]} open={openDial === name} onToggle={(trigger) => pop.toggle(`dial:${name}`, trigger)} />
                  </Tip>
                ))}
                {expertNames.length > 0 && (
                  <button type="button" className="fg-pill" data-advanced-toggle aria-expanded={advanced} title={advanced ? "Hide the expert settings" : `Show expert settings: ${expertNames.map(dialName).join(", ")}`} onClick={() => { pop.close(); flipAdvanced(); }}>
                    {advanced ? "Less" : "Advanced"}
                  </button>
                )}
                {changed.length > 0 && (
                  <button type="button" className="fg-pill" data-best-settings title={`You changed: ${changed.map(dialName).join(", ")}. Click to go back to what this model is made for.`} onClick={bestSettings}>
                    <RotateCcw size={16} aria-hidden />
                    Best settings
                  </button>
                )}
                {kind === "video" && (
                  <button type="button" className="fg-pill fg-loop" aria-pressed={loop} title={LOOP_TITLE} onClick={() => usePick.getState().setLoop(!loop)}>
                    <Repeat size={16} aria-hidden />
                    Seamless loop
                  </button>
                )}
                <ResultCount value={results} onChange={usePick.getState().setResults} />
              </div>
              <Tip text={missing || `Generate · ${MOD}↵`}>
                <button type="button" className="fg-generate" data-busy={busy || undefined} disabled={!!missing} aria-label={results > 1 ? `Generate ${results} results` : undefined} onClick={generate}>
                  Generate
                  <kbd aria-hidden>{MOD} ↵</kbd>
                </button>
              </Tip>
            </div>
          </div>
          {instead}
        </div>

        {pop.open === "model" && (
          <ModelPicker
            kind={kind}
            selectedId={base.id}
            onPick={(next) => { look.pickModel(next); leave(modelButton.current); }}
            onClose={() => leave(modelButton.current)}
            onStyles={kind === "image" ? () => styleButton.current && pop.toggle("style", styleButton.current) : undefined}
          />
        )}
        {pop.open === "style" && (
          <StylePicker style={style} base={base} onPick={(next, on) => { look.pick(next, on); leave(styleButton.current); }} onClose={() => leave(styleButton.current)} />
        )}
        {pop.open === "taste" && (
          <Suspense fallback={null}>
            <TastePicker
              key={kind}
              kind={kind}
              words={words}
              headings={/h3|minimax/i.test(`${model.id} ${model.label}`)}
              startPicture={kind === "video" && has("start")}
              onUse={(text) => { write(text); leave(tasteButton.current); }}
              onClose={() => leave(tasteButton.current)}
            />
          </Suspense>
        )}
        {pop.open === "input" && <InputPicker model={model} attachments={files} rows={rows} slot={slot} onSlot={setSlot} onClose={() => leave(addButton.current)} />}
        {openDial && dial && <DialPanel key={openDial} name={openDial} dial={dial} value={values[openDial]} onChange={(value) => turn(openDial, value)} />}
      </div>
    </div>
  );
}
